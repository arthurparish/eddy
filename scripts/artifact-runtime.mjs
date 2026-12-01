// The artifact's in-process platform behind the same interface as the Miniflare test runtime, so Eddy's own
// store/session/executor checks judge it. Select with EDDY_TEST_RUNTIME=artifact.
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import initSqlJs from 'sql.js';

let platform;
const loadPlatform = () => platform ??= (async () => {
  const outfile = path.join(await mkdir(path.join(os.tmpdir(), `eddy-artifact-platform-${process.pid}`), { recursive: true }) ?? path.join(os.tmpdir(), `eddy-artifact-platform-${process.pid}`), 'platform.mjs');
  await build({ stdin: { contents: "export * from './d1'; export * from './r2'; export * from './request';", resolveDir: path.resolve('artifact/platform'), loader: 'ts' }, bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', outfile });
  return import(pathToFileURL(outfile).href);
})();
const loadWorker = async script => (await import(pathToFileURL(path.resolve(script)).href)).default;

export async function artifactRuntime(persist, migrationDirectory, bindings, outputDirectory) {
  const { SqlD1, MemoryR2, migrate, installFixedLengthStream, workerRequest } = await loadPlatform();
  installFixedLengthStream();
  const SQL = await initSqlJs(), file = path.join(persist, 'artifact.sqlite'), objectsFile = path.join(persist, 'artifact-objects.json');
  const saved = await readFile(file).catch(() => null);
  const db = new SqlD1(new SQL.Database(saved ?? undefined)), bucket = new MemoryR2();
  for (const object of JSON.parse(await readFile(objectsFile, 'utf8').catch(() => '[]'))) bucket.objects.set(object.key, { ...object, bytes: new Uint8Array(Buffer.from(object.bytes, 'base64')) });
  const journal = JSON.parse(await readFile(path.join(migrationDirectory, 'meta/_journal.json'), 'utf8'));
  migrate(db, await Promise.all(journal.entries.map(async entry => ({ tag: entry.tag, sql: await readFile(path.join(migrationDirectory, entry.tag + '.sql'), 'utf8') }))));
  const worker = await loadWorker(path.join(outputDirectory, 'server/index.js'));
  const env = { DB: db, BUCKET: bucket, ASSETS: { fetch: async request => new URL(request.url).pathname === '/' ? new Response(await readFile(path.join(outputDirectory, 'client/index.html')), { headers: { 'content-type': 'text/html' } }) : new Response('Not found', { status: 404 }) }, ...bindings };
  return {
    getD1Database: async () => db, getR2Bucket: async () => bucket,
    dispatchFetch: async (url, init = {}) => {
      const target = new URL(url);
      if (target.pathname === '/cdn-cgi/handler/scheduled') { await worker.scheduled({}, env); return new Response('ok'); }
      return worker.fetch(workerRequest(target.href, init), env);
    },
    dispose: async () => {
      await mkdir(persist, { recursive: true }); await writeFile(file, db.sql.export());
      await writeFile(objectsFile, JSON.stringify([...bucket.objects.values()].map(object => ({ ...object, bytes: Buffer.from(object.bytes).toString('base64') }))));
      db.sql.close();
    },
  };
}
