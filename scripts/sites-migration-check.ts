import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { syntheticDocument } from '../tests/synthetic';
import { sourceForDocument } from '../src/shared/compositionSession';
// @ts-expect-error Shared local D1/R2 runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'eddy-sites-migration-'));
const freshDirectory = await mkdtemp(path.join(os.tmpdir(), 'eddy-sites-fresh-'));
const intermediateDirectory = await mkdtemp(path.join(os.tmpdir(), 'eddy-sites-intermediate-'));
const currentDirectory = await mkdtemp(path.join(os.tmpdir(), 'eddy-sites-current-'));
const origin = 'https://eddy.test';
const projectId = 'v6-project';
const assetId = 'v6-asset';
const legacySessionId = 'v6-session';
const assetUrl = `/api/projects/${projectId}/assets/${assetId}`;
const document = syntheticDocument();
document.id = projectId;
const documentText = JSON.stringify({ ...document, migrationAssetReference: assetUrl });
let runtime: any = await sitesRuntime(directory, 'tests/fixtures/sites-v6-drizzle');
const close = async () => { if (runtime) { await runtime.dispose(); runtime = null; } };
try {
  const db = await runtime.getD1Database('DB');
  await db.batch([
    db.prepare('INSERT INTO projects (id, owner_id, title, revision, mutation_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)').bind(projectId, 'alice', document.name, 1, 'v6-mutation', '2026-09-22T00:00:00.000Z'),
    db.prepare('INSERT INTO revisions (project_id, revision, document, label, created_at) VALUES (?, ?, ?, ?, ?)').bind(projectId, 1, documentText, 'Editor save', '2026-09-22T00:00:00.000Z'),
    db.prepare('INSERT INTO assets (id, project_id, filename, content_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(assetId, projectId, 'v6.png', 'image/png', 68, '2026-09-22T00:00:00.000Z'),
    db.prepare("INSERT INTO composition_sessions (id, project_id, status, version, lease_until, data, updated_at) VALUES (?, ?, 'cancelled', 1, 0, '{}', ?)").bind(legacySessionId, projectId, '2026-09-22T00:00:00.000Z'),
    db.prepare('INSERT INTO source_snapshots (session_id, revision, files, hash, created_at) VALUES (?, 0, ?, ?, ?)').bind(legacySessionId, JSON.stringify({ 'index.ts': 'hello' }), 'legacy-hash', '2026-09-22T00:00:00.000Z'),
  ]);
  await close();

  await cp('drizzle', intermediateDirectory, { recursive: true });
  const journal = JSON.parse(await readFile(path.join(intermediateDirectory, 'meta/_journal.json'), 'utf8'));
  await writeFile(path.join(intermediateDirectory, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, 5) }));
  runtime = await sitesRuntime(directory, intermediateDirectory);
  const prior = await runtime.getD1Database('DB');
  await prior.batch(['session-start','source-write','build-success','preview-frame','source-write','build-success'].map((event, index) => prior.prepare('INSERT INTO session_events (session_id, at, event, source_revision, details) VALUES (?, ?, ?, 0, ?)')
    .bind(legacySessionId, `2026-09-22T00:00:0${index}.000Z`, event, '{}')));
  await prior.batch([
    prior.prepare('INSERT INTO projects (id, owner_id, title, revision, mutation_id, updated_at) VALUES (?, ?, ?, 0, ?, ?)').bind('v6-benchmark', 'alice', 'Benchmark project', 'benchmark-mutation', '2026-09-23T00:00:00.000Z'),
    prior.prepare("INSERT INTO composition_sessions (id, project_id, status, version, lease_until, data, updated_at) VALUES (?, ?, 'cancelled', 1, 0, '{}', ?)").bind('v6-benchmark-session', 'v6-benchmark', '2026-09-23T00:00:00.000Z'),
    prior.prepare('INSERT INTO benchmark_campaigns (id, owner_id, name, type, cases_json, repeats, notes, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').bind('v6-campaign', 'alice', 'Legacy campaign', 'generation', '["case"]', '', '2026-09-23T00:00:00.000Z'),
    prior.prepare('INSERT INTO benchmark_runs (id, campaign_id, blind_id, brief_id, repeat, project_id, session_id) VALUES (?, ?, ?, ?, 1, ?, ?)').bind('v6-run', 'v6-campaign', 'blind', 'case', 'v6-benchmark', 'v6-benchmark-session'),
  ]);
  const provedDocument = JSON.stringify({ ...document, id: 'v6-published' });
  const provedSource = JSON.stringify(sourceForDocument(JSON.parse(provedDocument)));
  const checksum = (value: string) => createHash('sha256').update(value).digest('hex');
  await prior.batch([
    prior.prepare("INSERT INTO projects (id, owner_id, title, revision, mutation_id, updated_at) VALUES ('v6-published', 'alice', 'Proved publication', 2, 'legacy-published', '2026-09-23')"),
    ...[1, 2].map(revision => prior.prepare("INSERT INTO revisions (project_id, revision, document, source_files, label, created_at) VALUES ('v6-published', ?, ?, ?, 'Editor save', '2026-09-23')").bind(revision, provedDocument, provedSource)),
    prior.prepare("INSERT INTO composition_sessions (id, project_id, status, version, lease_until, data, updated_at) VALUES ('v6-published-run', 'v6-published', 'completed', 4, 0, ?, '2026-09-23')").bind(JSON.stringify({ startedAt: '2026-09-23', sourceRevision: 0, buildId: 'v6-published-build' })),
    prior.prepare("INSERT INTO source_snapshots (session_id, revision, files, hash, created_at) VALUES ('v6-published-run', 0, ?, ?, '2026-09-23')").bind(provedSource, checksum(provedSource)),
    prior.prepare("INSERT INTO composition_builds (id, session_id, source_revision, source_hash, document, document_hash, created_at) VALUES ('v6-published-build', 'v6-published-run', 0, ?, ?, ?, '2026-09-23')").bind(checksum(provedSource), provedDocument, checksum(provedDocument)),
    prior.prepare("INSERT INTO session_events (session_id, at, event, source_revision, build_id, details) VALUES ('v6-published-run', '2026-09-23', 'complete', 0, 'v6-published-build', '{\"projectRevision\":1}')"),
  ]);
  await close();

  runtime = await sitesRuntime(directory);
  const upgraded = await runtime.getD1Database('DB');
  const columns = async (table: string) => (await upgraded.prepare(`PRAGMA table_info(${table})`).all()).results.map((row: { name: string }) => row.name);
  assert.deepEqual(await columns('projects'), ['id', 'owner_id', 'title', 'revision', 'mutation_id', 'updated_at', 'active_session_id', 'context_json', 'is_benchmark', 'execution_revoked_at', 'committed_revision', 'working_revision', 'archived_at', 'deleted_at']);
  assert.deepEqual(await columns('revisions'), ['project_id', 'revision', 'document', 'label', 'created_at', 'source_files', 'kind', 'source_format', 'source_session_id', 'source_revision', 'document_build_id']);
  for (const table of ['composition_sessions', 'source_snapshots', 'composition_builds', 'session_events', 'store_generation', 'browser_operations', 'benchmark_campaigns', 'benchmark_runs', 'benchmark_deletions']) {
    assert.ok((await upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").bind(table).first()), `${table} is missing`);
  }
  assert.equal((await upgraded.prepare('SELECT generation FROM store_generation').first<{ generation: number }>())?.generation, 1);
  assert.deepEqual(await upgraded.prepare('SELECT document FROM revisions WHERE project_id = ?').bind(projectId).first(), { document: documentText });
  const preservedAsset = await upgraded.prepare('SELECT id, project_id, filename FROM assets WHERE id = ?').bind(assetId).first<{ id: string; project_id: string; filename: string }>();
  assert.deepEqual(preservedAsset, { id: assetId, project_id: projectId, filename: 'v6.png' });
  assert.equal(JSON.parse((await upgraded.prepare('SELECT document FROM revisions WHERE project_id = ?').bind(projectId).first<{ document: string }>())!.document).migrationAssetReference, assetUrl);
  const request = (route: string, method = 'GET', data?: unknown) => runtime.dispatchFetch(origin + route, { method, headers: { 'oai-authenticated-user-email': 'alice@example.test', Origin: origin, 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  assert.equal((await (await request('/api/projects')).json()).items.length, 2, 'Existing projects must remain listable.');
  assert.deepEqual(await upgraded.prepare("SELECT committed_revision, working_revision FROM projects WHERE id = 'v6-published'").first(), { committed_revision: 1, working_revision: 2 });
  assert.deepEqual((await upgraded.prepare("SELECT kind, document, source_files FROM revisions WHERE project_id = 'v6-published' ORDER BY revision").all()).results, [
    { kind: 'agent', document: provedDocument, source_files: provedSource },
    { kind: 'unclassified', document: provedDocument, source_files: provedSource },
  ], 'Exact publication provenance classifies only its accepted revision; identical later Editor-save history remains unclassified and byte-for-byte intact.');
  assert.equal((await upgraded.prepare('SELECT is_benchmark FROM projects WHERE id = ?').bind('v6-benchmark').first<{is_benchmark:number}>())?.is_benchmark, 1);
  assert.equal((await upgraded.prepare('SELECT disposable FROM benchmark_campaigns WHERE id = ?').bind('v6-campaign').first<{disposable:number}>())?.disposable, 0, 'Migration must protect existing benchmark evidence.');
  const workspace = await (await request(`/api/projects/${projectId}/workspace`)).json();
  assert.equal(workspace.document.id, projectId, 'Existing revision must remain readable.');
  assert.equal(workspace.committedRevision, null, 'Ambiguous historical saves must not be invented commits.');
  assert.equal(workspace.workingRevision, 1);
  assert.equal((await upgraded.prepare('SELECT kind FROM revisions WHERE project_id = ?').bind(projectId).first()).kind, 'unclassified');
  assert.equal((await (await request(`/api/composition/sessions/${legacySessionId}`)).json()).id, legacySessionId, 'Existing session must remain readable.');
  const legacySummary = await (await request(`/api/composition/sessions?projectId=${projectId}`)).json();
  assert.equal(legacySummary.items[0].metrics.selfRevisionPasses, 1, 'Migration backfills ordered historical metrics.');
  assert.equal(legacySummary.items[0].metrics.editBuildInspectLoops, 1);
  assert.equal(legacySummary.items[0].metrics.finalSourceBytes, Buffer.byteLength(JSON.stringify({ 'index.ts': 'hello' })));
  const session = await (await request('/api/composition/sessions', 'POST', { projectId, expectedRevision: 1, workingState: 'commit', request: 'Verify upgraded session storage.' })).json();
  assert.ok(session.id, 'CompositionSessionStore must create a session after upgrade.');
  assert.deepEqual(await upgraded.prepare('SELECT document, kind FROM revisions WHERE project_id = ? AND revision = 1').bind(projectId).first(), { document: documentText, kind: 'unclassified' }, 'Accepting this working baseline copies it without reclassifying ambiguous history.');
  await close();
  runtime = await sitesRuntime(directory);
  assert.equal((await (await request(`/api/composition/sessions/${session.id}`)).json()).id, session.id, 'Composition session must survive restart.');
  const migrations = await (await (await runtime.getD1Database('DB')).prepare('SELECT name FROM local_migrations ORDER BY name').all()).results;
  const trackedJournal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8'));
  assert.deepEqual(migrations.map((row: { name: string }) => row.name), trackedJournal.entries.map((entry: { tag: string }) => entry.tag));

  // Also upgrade the known pre-integration 0008 schema, retaining C/W/R and compact transport.
  const currentJournal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8'));
  await writeFile(path.join(intermediateDirectory, 'meta/_journal.json'), JSON.stringify({ ...currentJournal, entries: currentJournal.entries.slice(0, 9) }));
  let current = await sitesRuntime(currentDirectory, intermediateDirectory);
  try {
    const currentDb = await current.getD1Database('DB');
    await currentDb.batch([
      currentDb.prepare("INSERT INTO projects (id, owner_id, title, revision, committed_revision, working_revision, active_session_id, mutation_id, updated_at) VALUES ('current-project', 'alice', 'C/W/R fixture', 2, 1, 2, 'current-run', 'current-mutation', '2026-10-01')"),
      ...[1, 2].map(revision => currentDb.prepare("INSERT INTO revisions (project_id, revision, document, source_files, kind, label, created_at) VALUES ('current-project', ?, ?, ?, ?, 'Synthetic fixture', '2026-10-01')").bind(revision, documentText, provedSource, revision === 1 ? 'manual' : 'checkpoint')),
      currentDb.prepare("INSERT INTO composition_sessions (id, project_id, owner_id, status, version, lease_until, data, updated_at) VALUES ('current-run', 'current-project', 'alice', 'pending', 1, 0, '{\"baseProjectRevision\":2}', '2026-10-01')"),
      currentDb.prepare("INSERT INTO browser_operations (id, session_id, owner_id, kind, payload, status, result, expires_at) VALUES ('current-operation', 'current-run', 'alice', 'build', '{\"transportVersion\":1}', 'done', '{\"buildId\":\"synthetic-build\"}', 0)"),
      currentDb.prepare("INSERT INTO browser_operations (id, session_id, owner_id, kind, payload, status, result, expires_at) VALUES ('unclassified-operation', 'current-run', 'alice', 'inspect', 'opaque legacy payload', 'done', 'opaque legacy outcome', 0)"),
      currentDb.prepare("INSERT INTO benchmark_campaigns (id, owner_id, name, type, cases_json, repeats, created_at) VALUES ('current-campaign', 'alice', 'Retained evidence', 'generation', '[]', 1, '2026-10-01')"),
    ]);
    const tables = ['projects', 'revisions', 'composition_sessions', 'browser_operations'];
    const before = await Promise.all(tables.map(table => currentDb.prepare(`SELECT * FROM ${table}`).all()));
    await current.dispose();
    await writeFile(path.join(intermediateDirectory,'meta/_journal.json'),JSON.stringify({...currentJournal,entries:currentJournal.entries.slice(0,14)}));
    current = await sitesRuntime(currentDirectory,intermediateDirectory);
    const migrated = await current.getD1Database('DB');
    for (const [i, table] of tables.entries()) {
      const after = (await migrated.prepare(`SELECT * FROM ${table}`).all()).results;
      assert.deepEqual(after.map((row: any) => Object.fromEntries(Object.keys(before[i].results[0] ?? {}).map(key => [key, row[key]]))), before[i].results, 'Additive upgrade preserves every original field.');
    }
    assert.equal((await migrated.prepare("SELECT disposable FROM benchmark_campaigns WHERE id = 'current-campaign'").first()).disposable, 0);
    assert.equal((await migrated.prepare('SELECT COUNT(*) n FROM benchmark_deletions').first()).n, 0);
    await migrated.batch([
      migrated.prepare("INSERT INTO projects(id,owner_id,title,revision,mutation_id,updated_at) VALUES('request-fence-project','alice','Synthetic request fence',0,'fixture','now')"),
      migrated.prepare("INSERT INTO composition_sessions(id,project_id,owner_id,request_key,status,version,lease_until,data,updated_at) VALUES('request-fence-run','request-fence-project','alice','prior-delete-request','pending',1,0,'{}','now')"),
      migrated.prepare("INSERT INTO project_deletions(project_id,owner_id,decision_id,keys_json,operations_json,sessions_json,state,created_at) VALUES('request-fence-project','alice','fixture-delete','[]','[]','[\"request-fence-run\"]','pending','now')"),
    ]);
    const deletedBefore=await migrated.prepare("SELECT * FROM projects WHERE id='request-fence-project'").first();
    await current.dispose();
    await writeFile(path.join(intermediateDirectory,'meta/_journal.json'),JSON.stringify({...currentJournal,entries:currentJournal.entries.slice(0,15)}));
    current=await sitesRuntime(currentDirectory,intermediateDirectory);
    await (await current.getD1Database('DB')).prepare('UPDATE store_maintenance SET reclamations_active = 2 WHERE id = 1').run();
    await current.dispose();current=await sitesRuntime(currentDirectory);
    const reviewed=await current.getD1Database('DB');
    assert.deepEqual(await reviewed.prepare('SELECT reclamations_active, reclamation_holders FROM store_maintenance WHERE id = 1').first(),{reclamations_active:2,reclamation_holders:'{}'},'0015 must retain unidentified pre-upgrade cleanup counters.');
    await assert.rejects(reviewed.prepare('UPDATE store_maintenance SET mutations_enabled = 0 WHERE id = 1').run(),/quiescent/);
    assert.deepEqual(await reviewed.prepare("SELECT * FROM projects WHERE id='request-fence-project'").first(),deletedBefore);
    assert.deepEqual(await reviewed.prepare("SELECT * FROM deleted_session_requests WHERE owner_id='alice' AND request_key='prior-delete-request'").first(),{owner_id:'alice',request_key:'prior-delete-request',project_id:'request-fence-project'});
    await reviewed.prepare("UPDATE browser_operations SET lease_until=1 WHERE id='unclassified-operation'").run();
    assert.deepEqual(await reviewed.prepare("SELECT payload,result,lease_until FROM browser_operations WHERE id='unclassified-operation'").first(),{payload:'opaque legacy payload',result:'opaque legacy outcome',lease_until:1},'Accounting upgrades preserve updates to unclassified legacy outcomes.');
  } finally { await current.dispose(); }

  const fresh = await sitesRuntime(freshDirectory);
  try {
    const freshDb = await fresh.getD1Database('DB');
    assert.equal((await freshDb.prepare('SELECT generation FROM store_generation').first<{ generation: number }>())?.generation, 1, 'Fresh bootstrap must include the v7 schema.');
    const snapshot = JSON.parse(await readFile(`drizzle/meta/${String(trackedJournal.entries.at(-1).idx).padStart(4, '0')}_snapshot.json`, 'utf8'));
    for (const table of Object.values(snapshot.tables) as any[]) {
      const actual = (await freshDb.prepare(`PRAGMA table_info(${table.name})`).all()).results;
      assert.deepEqual(actual.map((column: any) => [column.name, column.type.toLowerCase()]).sort(), Object.values(table.columns).map((column: any) => [column.name, column.type]).sort(), `${table.name} must agree with the generated runtime schema.`);
      const indexes = (await freshDb.prepare(`PRAGMA index_list(${table.name})`).all()).results.filter((index: any) => !index.name.startsWith('sqlite_autoindex'));
      assert.deepEqual(indexes.map((index: any) => [index.name, !!index.unique]).sort(), Object.values(table.indexes).map((index: any) => [index.name, index.isUnique]).sort());
    }
    // The historical fixture uses spaces where shipped SQL uses tabs.
    const schema = (database: any) => database.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'trigger') ORDER BY name").all().then((result: any) => result.results.map((row: any) => ({ ...row, sql: row.sql?.replace(/\s+/g, ' ').trim() ?? null })));
    assert.deepEqual(await schema(await runtime.getD1Database('DB')), await schema(freshDb), 'Upgraded and fresh databases must have identical runtime schema.');
  } finally { await fresh.dispose(); }
  // 0019 take tree: a batch saved before it becomes a scratch round of its own set, and accounting stays balanced, so
  // deleting that batch afterwards returns the owner's D1 bytes to what they were before it was inserted.
  {
    let treeBefore = 0;
    const treeDirectory = await mkdtemp(path.join(os.tmpdir(), 'eddy-sites-take-tree-')), migrations = path.join(treeDirectory, 'migrations'), persist = path.join(treeDirectory, 'store');
    try {
      await cp('drizzle', migrations, { recursive: true });
      const journal = JSON.parse(await readFile(path.join(migrations, 'meta/_journal.json'), 'utf8'));
      await writeFile(path.join(migrations, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.filter((entry: any) => entry.idx <= 18) }));
      let tree: any = await sitesRuntime(persist, migrations);
      try {
        const db = await tree.getD1Database('DB');
        await db.prepare("INSERT INTO projects (id, owner_id, title, revision, mutation_id, updated_at, is_benchmark) VALUES ('tree-assets', 'alice', 'Comparison reference assets', 0, 'tree', '2026-11-01', 1)").run();
        const usage = async () => (await db.prepare("SELECT d1_bytes FROM storage_usage WHERE scope = 'owner' AND id = 'alice'").first())?.d1_bytes ?? 0;
        treeBefore = await usage();
        await db.prepare("INSERT INTO comparison_batches (id, owner_id, creator_email, request_id, name, state, definition, assets_project_id, application, created_at) VALUES ('tree-batch', 'alice', 'alice@example.test', 'tree-request-0000000', 'Saved before 0019', 'draft', '{}', 'tree-assets', '{}', '2026-11-01')").run();
        assert.ok(await usage() > treeBefore, 'A 0018 batch is accounted.');
      } finally { await tree.dispose(); }
      tree = await sitesRuntime(persist, 'drizzle');
      try {
        const db = await tree.getD1Database('DB');
        assert.deepEqual({ ...await db.prepare("SELECT set_id, kind, parent_run_id, direction, spread FROM comparison_batches WHERE id = 'tree-batch'").first() }, { set_id: 'tree-batch', kind: 'scratch', parent_run_id: null, direction: null, spread: null }, 'Existing batches migrate as scratch rounds of their own set.');
        await db.prepare("DELETE FROM comparison_batches WHERE id = 'tree-batch'").run();
        assert.equal((await db.prepare("SELECT d1_bytes FROM storage_usage WHERE scope = 'owner' AND id = 'alice'").first())?.d1_bytes, treeBefore, '0019 accounting balances for batches saved before it.');
        assert.ok(await db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'owner_preferences'").first(), '0019 adds owner_preferences.');
      } finally { await tree.dispose(); }
    } finally { await rm(treeDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  }
  console.log('Sites migration checks passed: populated historical, 0008 and 0014 upgrades, C/W/R and compact transport preservation, protected benchmark defaults, unidentified cleanup preservation, idempotent restart, fresh bootstrap, runtime schema agreement and the 0019 take-tree backfill with balanced accounting.');
} finally {
  await close();
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(freshDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(intermediateDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(currentDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
