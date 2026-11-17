import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { recoverSitesMigrations } from './sites-migration-recovery.mjs';

const migrations = readMigrationFiles({ migrationsFolder: 'drizzle' });
const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8'));
const fixture = async () => {
  const runtime = new Miniflare({ modules: true, script: 'export default {fetch(){return new Response("recovery fixture")}}', d1Databases: ['DB'], r2Buckets: ['BUCKET'] });
  return { runtime, db: await runtime.getD1Database('DB'), bucket: await runtime.getR2Bucket('BUCKET') };
};
const run = (db, statements) => db.batch(statements.filter(s => s.trim()).map(s => db.prepare(s)));
const prefix = async (db, head) => { for (const migration of migrations.slice(0, head + 1)) await run(db, migration.sql); };
const rows = (db, table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all().then(r => r.results);
const schema = db => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_METADATA', 'eddy_migration_recovery') ORDER BY type, name").all().then(r => r.results);
const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().then(r => r.results.map(c => c.name));
const originalFields = (before, after) => after.map(row => Object.fromEntries(Object.keys(before[0] ?? {}).map(key => [key, row[key]])));
const tableNames = ['assets', 'benchmark_campaigns', 'benchmark_deletions', 'benchmark_runs', 'browser_operations', 'composition_builds', 'composition_sessions', 'projects', 'revisions', 'session_events', 'session_summaries', 'source_snapshots', 'store_generation', 'store_maintenance'];
const observed = async db => ({
  tables: (await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> '_cf_METADATA' ORDER BY name").all()).results.map(r => r.name),
  projects: await columns(db, 'projects'),
  control: await rows(db, 'store_maintenance'),
  generation: await db.prepare('SELECT generation FROM store_generation').first(),
});

const reference = await fixture();
try {
  await prefix(reference.db, 15);
  const expectedSchema = await schema(reference.db);
  for (const startingPoint of ['0006', '0010-before-view', '0010-complete']) {
    const f = await fixture();
    try {
      await prefix(f.db, 6);
      await run(f.db, [
        "INSERT INTO projects(id,owner_id,title,revision,mutation_id,updated_at,execution_revoked_at) VALUES('recovery-project','alice','Synthetic history',2,'original-mutation','2026-10-06','revocation-evidence')",
        ...[1, 2].map(n => `INSERT INTO revisions(project_id,revision,document,source_files,label,created_at) VALUES('recovery-project',${n},'{"id":"recovery-project","version":${n}}','{"index.ts":"original source ${n}"}','Editor save','2026-10-06')`),
        `INSERT INTO composition_sessions(id,project_id,owner_id,status,version,lease_until,data,updated_at) VALUES('recovery-run','recovery-project','alice','cancelled',2,0,'{"request":"original request"}','2026-10-06')`,
        "INSERT INTO assets(id,project_id,filename,content_type,size,created_at) VALUES('recovery-asset','recovery-project','fixture.png','image/png',12,'2026-10-06')",
        "INSERT INTO benchmark_campaigns(id,owner_id,name,type,cases_json,repeats,created_at) VALUES('recovery-campaign','alice','Protected evidence','generation','[]',1,'2026-10-06')",
      ]);
      await f.bucket.put('recovery-project/recovery-asset', 'original R2 bytes');
      const retainedTables = ['projects', 'revisions', 'composition_sessions', 'assets', 'benchmark_campaigns'];
      const before = await Promise.all(retainedTables.map(t => rows(f.db, t)));
      if (startingPoint !== '0006') {
        for (const migration of migrations.slice(7, 10)) await run(f.db, migration.sql);
        await run(f.db, migrations[10].sql.slice(0, startingPoint === '0010-before-view' ? 7 : undefined));
        const state = await observed(f.db);
        assert.deepEqual(state.tables, tableNames);
        assert.deepEqual(state.projects, ['id','owner_id','title','revision','mutation_id','updated_at','active_session_id','context_json','is_benchmark','execution_revoked_at','committed_revision','working_revision']);
        assert.deepEqual(state.control, [{ id: 1, mutations_enabled: 1, retention_enabled: 0, restore_evidence: null }]);
        assert.deepEqual(state.generation, { generation: 1 });
        // Existing accepted C/W values and deletion receipts must never be re-backfilled.
        await f.db.prepare("UPDATE projects SET committed_revision=1,working_revision=2 WHERE id='recovery-project'").run();
        await f.db.prepare("INSERT INTO benchmark_deletions(id,owner_id,campaign_id,keys_json,operations_json,state,created_at) VALUES('prior-deletion','alice','recovery-campaign','[]','[]','pending','2026-10-06')").run();
        const statement = migrations[10].sql[7].trim();
        if (startingPoint === '0010-before-view') {
          await assert.rejects(f.db.exec(statement), /incomplete input: SQLITE_ERROR/);
          console.log('Reproduced 0010 newline-split view:', statement.split('\n')[0]);
        } else {
          await assert.rejects(run(f.db, migrations[11].sql.flatMap(s => s.split(';'))), /incomplete input: SQLITE_ERROR/);
          console.log('Reproduced 0011 semicolon-split project_delete_accept; its batch rolls back all 0011 effects.');
        }
        assert.deepEqual(await observed(f.db), { ...state });
      }
      const baseline = startingPoint === '0006' ? 6 : 9;
      let resumedAfter = baseline;
      if (startingPoint === '0010-complete') {
        let batches = 0;
        const lostAcknowledgement = { prepare: sql => f.db.prepare(sql), batch: async statements => {
          const result = await f.db.batch(statements);
          if (++batches === 5) throw new Error('Injected lost 0013 commit acknowledgement');
          return result;
        } };
        await assert.rejects(recoverSitesMigrations(lostAcknowledgement, baseline), /lost 0013/);
        resumedAfter = 13;
      }
      const applied = await recoverSitesMigrations(f.db, baseline);
      assert.deepEqual(applied, journal.entries.slice(resumedAfter + 1).map(e => e.tag));
      assert.deepEqual(await schema(f.db), expectedSchema);
      for (const [i, table] of retainedTables.entries()) assert.deepEqual(originalFields(before[i], await rows(f.db, table)), before[i], `${table} original fields changed`);
      assert.deepEqual(await f.db.prepare("SELECT committed_revision,working_revision,archived_at,deleted_at,execution_revoked_at FROM projects WHERE id='recovery-project'").first(), { committed_revision: baseline === 6 ? null : 1, working_revision: 2, archived_at: null, deleted_at: null, execution_revoked_at: 'revocation-evidence' });
      assert.deepEqual(await columns(f.db, 'store_maintenance'), ['id','mutations_enabled','retention_enabled','restore_evidence','reclamation_enabled','reclamations_active','reclamation_holders']);
      assert.equal((await f.db.prepare("SELECT disposable FROM benchmark_campaigns WHERE id='recovery-campaign'").first()).disposable, 0);
      if (baseline === 9) assert.equal((await f.db.prepare("SELECT state FROM benchmark_deletions WHERE id='prior-deletion'").first()).state, 'pending');
      assert.equal(await (await f.bucket.get('recovery-project/recovery-asset')).text(), 'original R2 bytes');
      const accounting = await rows(f.db, 'storage_usage');
      assert.equal(accounting.find(r => r.scope === 'project').history_count, 2);
      await f.db.prepare("UPDATE store_maintenance SET retention_enabled=1,restore_evidence='retained-evidence' WHERE id=1").run();
      const controls = await rows(f.db, 'store_maintenance');
      assert.deepEqual(await recoverSitesMigrations(f.db, baseline), []);
      assert.deepEqual(await rows(f.db, 'storage_usage'), accounting);
      assert.deepEqual(await rows(f.db, 'store_maintenance'), controls);
      assert.deepEqual(await schema(f.db), expectedSchema);
      assert.equal((await rows(f.db, 'eddy_migration_recovery')).length, 16 - baseline);
      const identity = await f.db.prepare("SELECT id,owner_id,revision,committed_revision,working_revision FROM projects WHERE id='recovery-project'").first();
      await f.db.prepare("UPDATE projects SET archived_at='archive-evidence' WHERE id='recovery-project'").run();
      await f.db.prepare("UPDATE projects SET archived_at=NULL WHERE id='recovery-project'").run();
      assert.deepEqual(await f.db.prepare("SELECT id,owner_id,revision,committed_revision,working_revision FROM projects WHERE id='recovery-project'").first(), identity);
      await f.db.prepare("UPDATE composition_sessions SET request_key='accepted-request' WHERE id='recovery-run'").run();
      await f.db.prepare("INSERT INTO project_deletions(project_id,owner_id,decision_id,keys_json,operations_json,sessions_json,state,created_at) VALUES('recovery-project','alice','delete-decision','[]','[]','[]','pending','delete-evidence')").run();
      assert.equal((await f.db.prepare("SELECT deleted_at FROM projects WHERE id='recovery-project'").first()).deleted_at, 'delete-evidence');
      assert.deepEqual(await rows(f.db, 'deleted_session_requests'), [{ owner_id: 'alice', request_key: 'accepted-request', project_id: 'recovery-project' }]);
      await assert.rejects(f.db.prepare("UPDATE projects SET deleted_at=NULL WHERE id='recovery-project'").run(), /irreversibly deleted/);
      await assert.rejects(f.db.prepare("INSERT INTO revisions(project_id,revision,document,label,created_at) VALUES('recovery-project',3,'{}','forbidden','now')").run(), /irreversibly deleted/);
      await assert.rejects(f.db.prepare("INSERT INTO composition_sessions(id,project_id,owner_id,request_key,status,version,lease_until,data,updated_at) VALUES('forbidden-run','recovery-project','alice','accepted-request','pending',1,0,'{}','now')").run(), /irreversibly deleted/);
      console.log(`PASS ${startingPoint} -> 0015: identical schema, retained IDs/owners/history/revocation/C/W/R2/control, fenced rerun, unchanged accounting.`);
    } finally { await f.runtime.dispose(); }
  }
} finally { await reference.runtime.dispose(); }
