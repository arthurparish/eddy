import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Miniflare } from 'miniflare';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { packageDeploymentMigrations } from './sites-deployment-migrations.mjs';

const original = readMigrationFiles({ migrationsFolder: 'drizzle' });
const directory = await mkdtemp(path.join(os.tmpdir(), 'eddy-deployment-migrations-'));
const fixture = () => new Miniflare({ modules: true, script: 'export default {fetch(){return new Response("fixture")}}', d1Databases: ['DB'] });
const applyOriginal = async (db, start, end) => { for (const m of original.slice(start, end)) await db.batch(m.sql.filter(s => s.trim()).map(s => db.prepare(s))); };
const rows = (db, table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all().then(r => r.results);
const definition = db => db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> '_cf_METADATA' ORDER BY type,name").all().then(r => r.results.map(row => ({ ...row, sql: row.sql?.replace(/IF NOT EXISTS /g, '').replace(/\s+/g, ' ').trim() })));
const capture = async db => {
  const tables = {};
  for (const { name } of (await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> '_cf_METADATA'").all()).results) tables[name] = (await db.prepare(`PRAGMA table_info(${name})`).all()).results.map(c => c.name);
  return { tables };
};
const applyPackage = async (db, target) => {
  for (const migration of readMigrationFiles({ migrationsFolder: target }).slice(7)) {
    for (const sql of migration.sql.map(s => s.trim()).filter(Boolean)) {
      assert.ok(!/[\r\n]/.test(sql), 'Each full SQL statement must be one exec line.');
      await db.exec(sql);
    }
  }
};
const reference = fixture();
try {
  const referenceDb = await reference.getD1Database('DB');
  await applyOriginal(referenceDb, 0, original.length);
  const expected = await definition(referenceDb);
  for (const state of ['0006', 'partial-0010', 'complete-0010', 'complete-current']) {
    const runtime = fixture();
    try {
      const db = await runtime.getD1Database('DB'), target = path.join(directory, state);
      await applyOriginal(db, 0, 7);
      await db.prepare("INSERT INTO projects(id,owner_id,title,revision,mutation_id,updated_at,execution_revoked_at) VALUES('kept','alice','Preserved Project',2,'kept-mutation','now','kept-revocation')").run();
      for (const revision of [1, 2]) await db.prepare("INSERT INTO revisions(project_id,revision,document,label,created_at) VALUES('kept',?,'{\"kept\":true}','Editor save','now')").bind(revision).run();
      const history = await rows(db, 'revisions');
      if (state !== '0006') {
        if (state === 'complete-current') await applyOriginal(db, 7, original.length);
        else {
          await applyOriginal(db, 7, 10);
          await db.batch(original[10].sql.slice(0, state === 'partial-0010' ? 7 : undefined).map(s => db.prepare(s)));
        }
        await db.prepare("UPDATE projects SET committed_revision=1,working_revision=2 WHERE id='kept'").run();
      }
      await packageDeploymentMigrations('drizzle', target, await capture(db));
      assert.equal(await readFile(path.join(target, 'meta/_journal.json'), 'utf8'), await readFile('drizzle/meta/_journal.json', 'utf8'));
      for (let i = 0; i < 7; i++) assert.equal((await readMigrationFiles({ migrationsFolder: target }))[i].hash, original[i].hash);
      await applyPackage(db, target);
      assert.deepEqual(await definition(db), expected);
      assert.deepEqual((await rows(db, 'revisions')).map(r => Object.fromEntries(Object.keys(history[0]).map(k => [k, r[k]]))), history);
      assert.deepEqual(await db.prepare("SELECT id,owner_id,mutation_id,execution_revoked_at,committed_revision,working_revision,archived_at,deleted_at FROM projects WHERE id='kept'").first(), { id: 'kept', owner_id: 'alice', mutation_id: 'kept-mutation', execution_revoked_at: 'kept-revocation', committed_revision: state === '0006' ? null : 1, working_revision: 2, archived_at: null, deleted_at: null });
      await db.prepare("UPDATE store_maintenance SET retention_enabled=1,restore_evidence='keep' WHERE id=1").run();
      const accounting = await rows(db, 'storage_usage'), controls = await rows(db, 'store_maintenance');
      await packageDeploymentMigrations('drizzle', target, await capture(db));
      await applyPackage(db, target);
      assert.deepEqual(await rows(db, 'storage_usage'), accounting);
      assert.deepEqual(await rows(db, 'store_maintenance'), controls);
      assert.deepEqual(await definition(db), expected);
      await db.prepare("INSERT INTO project_deletions(project_id,owner_id,decision_id,keys_json,operations_json,sessions_json,state,created_at) VALUES('kept','alice','delete','[]','[]','[]','pending','deleted')").run();
      await assert.rejects(db.prepare("UPDATE projects SET deleted_at=NULL WHERE id='kept'").run(), /irreversibly deleted/);
      console.log(`PASS packaged ${state} -> current, D1 exec views/triggers, history/owner/CW/revocation preservation, regenerated-package rerun, unchanged control/accounting and Delete fence.`);
    } finally { await runtime.dispose(); }
  }
} finally {
  await reference.dispose();
  assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep + 'eddy-deployment-migrations-'));
  await rm(directory, { recursive: true, force: true });
}
