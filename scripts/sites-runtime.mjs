import { Miniflare } from 'miniflare';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export async function sitesRuntime(persist, migrationDirectory = process.env.EDDY_TEST_MIGRATIONS ?? 'drizzle', bindings = {}, options = {}) {
  const { outputDirectory: output = process.env.EDDY_TEST_DIST ?? 'dist', ...runtimeOptions } = options;
  if (process.env.EDDY_TEST_RUNTIME === 'artifact') return (await import('./artifact-runtime.mjs')).artifactRuntime(persist, migrationDirectory, { EDDY_LOCAL_OWNER: 'local-owner', ...(bindings.EDDY_LOCAL_OWNER ? {} : { EDDY_TEST_OWNER_HEADER: 'oai-authenticated-user-email' }), ...bindings }, output);
  const client = path.resolve(output, 'client');
  const runtime = new Miniflare({
    name: 'eddy', modules: true, scriptPath: path.resolve(output, 'server/index.js'), compatibilityDate: '2026-05-15',
    d1Databases: { DB: 'eddy-local-projects' }, r2Buckets: { BUCKET: 'eddy-local-assets' },
    // Callers that name EDDY_LOCAL_OWNER (npm start) get single-owner identity; disposable test runtimes read a per-request owner header.
    bindings: { EDDY_LOCAL_OWNER: 'local-owner', ...(bindings.EDDY_LOCAL_OWNER ? {} : { EDDY_TEST_OWNER_HEADER: 'oai-authenticated-user-email' }), ...bindings },
    d1Persist: path.join(persist, 'd1'), r2Persist: path.join(persist, 'r2'),
    assets: { directory: client, binding: 'ASSETS', routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true } },
    ...runtimeOptions,
  });
  const db = await runtime.getD1Database('DB');
  await db.prepare('CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)').run();
  const journal = JSON.parse(await readFile(path.join(migrationDirectory,'meta/_journal.json'), 'utf8'));
  for (const entry of journal.entries) {
    if (await db.prepare('SELECT name FROM local_migrations WHERE name = ?').bind(entry.tag).first()) continue;
    const sql = await readFile(path.join(migrationDirectory,entry.tag+'.sql'), 'utf8');
    const statements = sql.split('--> statement-breakpoint').map((part) => part.trim()).filter(Boolean);
    try { await db.batch([...statements.map((statement) => db.prepare(statement)), db.prepare('INSERT INTO local_migrations (name) VALUES (?)').bind(entry.tag)]); }
    catch (error) { await runtime.dispose(); throw error; }
  }
  return runtime;
}
