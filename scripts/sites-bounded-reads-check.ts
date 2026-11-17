import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { ProjectStore, StoreError } from '../sites-worker/projectStore';
import { listSessionSummaries } from '../sites-worker/sessionSummary';
import { syntheticDocument } from '../tests/synthetic';
// @ts-expect-error Shared disposable Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'eddy-bounded-'));
const runtime = await sitesRuntime(directory);
const db = await runtime.getD1Database('DB');
const bucket = await runtime.getR2Bucket('BUCKET');
const observed: { sql: string; params: unknown[]; rowsRead: number }[] = [];
const trace = (statement: any, sql: string, params: unknown[] = []): any => ({
  bind: (...values: unknown[]) => trace(statement.bind(...values), sql, values),
  all: async () => { const result = await statement.all(); observed.push({ sql, params, rowsRead: result.meta.rows_read ?? 0 }); return result; },
  first: () => statement.first(), run: () => statement.run(),
});
const tracked = new Proxy(db, { get(target, property) { return property === 'prepare' ? (sql: string) => trace(target.prepare(sql), sql) : (target as any)[property]; } });
const projects = new ProjectStore(tracked as any, bucket as any, 'alice');
const request = async (route: string, owner = 'alice') => { const response = await runtime.dispatchFetch('https://eddy.test' + route, {headers:{'oai-authenticated-user-email':`${owner}@example.test`,Origin:'https://eddy.test'}}); assert.equal(response.status, 200, response.status === 200 ? '' : await response.text()); return response.json(); };
const sessionPageRead = async () => {
  observed.length = 0;
  const value = await listSessionSummaries(tracked as any, 'alice');
  assert.equal(observed.length, 1, 'Session listing must use one bulk query regardless of page size.');
  return { value, read: observed[0] };
};
const assignmentPageRead = async () => {
  const sql = `SELECT r.id, s.status, m.event_count FROM benchmark_runs r JOIN composition_sessions s ON s.id = r.session_id
    JOIN projects p ON p.id = r.project_id LEFT JOIN session_summaries m ON m.session_id = s.id
    WHERE r.campaign_id = ? AND p.owner_id = ? ORDER BY r.brief_id, r.repeat, r.id LIMIT ?`;
  const result = await db.prepare(sql).bind('campaign','alice',51).all();
  return {sql,params:['campaign','alice',51],rowsRead:result.meta.rows_read ?? 0};
};
const plan = async (query: typeof observed[number]) => (await db.prepare('EXPLAIN QUERY PLAN ' + query.sql).bind(...query.params).all<{detail:string}>()).results.map(row => row.detail).join(' | ');
const insert = async (statements: any[]) => { for (let i = 0; i < statements.length; i += 100) await db.batch(statements.slice(i, i + 100)); };
const project = (i: number, owner = 'alice') => db.prepare('INSERT INTO projects (id, owner_id, title, revision, mutation_id, context_json, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)')
  .bind(`${owner}-p${String(i).padStart(4, '0')}`, owner, `Project ${i}`, `mutation-${owner}-${i}`, JSON.stringify({ large: 'x'.repeat(5000) }), i < 50 ? '2026-09-29T00:00:00.000Z' : '2026-09-28T00:00:00.000Z');
const session = (i: number, owner = 'alice') => db.prepare('INSERT INTO composition_sessions (id, project_id, owner_id, started_at, status, version, lease_until, data, updated_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)')
  .bind(`${owner}-s${String(i).padStart(4, '0')}`, `${owner}-p0000`, owner, '2026-09-29T00:00:00.000Z', 'completed', JSON.stringify({ startedAt: '2026-09-29T00:00:00.000Z', request: 'R'.repeat(30000), benchmark: false }), '2026-09-29T00:00:00.000Z');
try {
  await build({ stdin: { contents: 'export { BenchmarkStore } from "./sites-worker/benchmarkStore";', resolveDir: process.cwd(), loader: 'ts' }, outfile: path.join(directory, 'benchmark-store.mjs'), bundle: true, platform: 'node', format: 'esm', loader: { '.png': 'base64' }, plugins: [{ name: 'resources', setup(p) {
    p.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'resources', namespace: 'test' }));
    p.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const contract="",documentTypes="",documentDeclarations=[];' }));
  } }] });
  const { BenchmarkStore } = await import(pathToFileURL(path.join(directory, 'benchmark-store.mjs')).href);
  await insert(Array.from({length:60}, (_, i) => project(i)));
  await db.prepare('INSERT INTO benchmark_campaigns (id, owner_id, name, type, cases_json, repeats, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind('campaign', 'alice', 'Campaign', 'generation', '["case"]', 1, '', '2026-09-29T00:00:00.000Z').run();
  await insert([session(0), ...Array.from({length:59}, (_, i) => session(i + 1))]);
  await db.prepare('INSERT INTO source_snapshots (session_id, revision, files, hash, created_at) VALUES (?, 0, ?, ?, ?)')
    .bind('alice-s0059', JSON.stringify({ source: 'S'.repeat(500000) }), 'hash', '2026-09-29T00:00:00.000Z').run();
  await db.prepare('INSERT INTO composition_builds (id, session_id, source_revision, source_hash, document, document_hash, created_at) VALUES (?, ?, 0, ?, ?, ?, ?)')
    .bind('alice-build', 'alice-s0059', 'hash', 'D'.repeat(500000), 'document-hash', '2026-09-29T00:00:00.000Z').run();
  await insert(Array.from({length:1000}, (_, i) => db.prepare('INSERT INTO session_events (session_id, at, event, source_revision, details) VALUES (?, ?, ?, 0, ?)')
    .bind('alice-s0059', `2026-09-29T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`, 'retry', JSON.stringify({ payload: 'E'.repeat(10000) }))));
  await insert(['session-start','source-write','build-success','preview-frame','source-write','build-success'].map((event, i) => db.prepare('INSERT INTO session_events (session_id, at, event, source_revision, details) VALUES (?, ?, ?, 0, ?)')
    .bind('alice-s0058', `2026-09-29T00:00:0${i}.000Z`, event, '{}')));
  const seedRuns = async (from: number, count: number) => {
    const statements: any[] = [];
    for (let i = from; i < from + count; i++) {
      const projectId = `alice-b${String(i).padStart(4, '0')}`, sessionId = `alice-bs${String(i).padStart(4, '0')}`;
      statements.push(db.prepare('INSERT INTO projects (id, owner_id, title, revision, mutation_id, updated_at) VALUES (?, ?, ?, 0, ?, ?)')
        .bind(projectId, 'alice', `Benchmark ${i}`, `benchmark-${i}`, '2026-09-30T00:00:00.000Z'));
      statements.push(db.prepare('INSERT INTO composition_sessions (id, project_id, owner_id, started_at, status, version, lease_until, data, updated_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)')
        .bind(sessionId, projectId, 'alice', '2026-09-28T00:00:00.000Z', 'completed', JSON.stringify({ startedAt: '2026-09-28T00:00:00.000Z', request: 'Benchmark', benchmark: true }), '2026-09-28T00:00:00.000Z'));
      statements.push(db.prepare('INSERT INTO benchmark_runs (id, campaign_id, blind_id, brief_id, repeat, project_id, session_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(`run-${String(i).padStart(4, '0')}`, 'campaign', `blind-${i}`, 'case', i + 1, projectId, sessionId));
    }
    await insert(statements);
  };
  await seedRuns(0, 100);
  await insert(Array.from({length:60}, (_, i) => db.prepare('UPDATE benchmark_runs SET evaluation_json = ? WHERE id = ?')
    .bind(JSON.stringify({ scores: { briefFit: 3 }, notes: 'N'.repeat(5000), conceptualChoices: 'C'.repeat(5000) }), `run-${String(i).padStart(4, '0')}`)));
  await db.prepare('INSERT INTO source_snapshots (session_id, revision, files, hash, created_at) VALUES (?, 0, ?, ?, ?)')
    .bind('alice-bs0000', JSON.stringify({ source: 'retained-evidence-' + 'X'.repeat(500000) }), 'fixture-hash', '2026-09-29T00:00:00.000Z').run();

  observed.length = 0;
  const firstProjects = await projects.list();
  assert.equal(firstProjects.items.length, 50); assert.ok(firstProjects.nextCursor);
  assert.ok(JSON.stringify(firstProjects).length < 100_000);
  const projectRead50 = observed.at(-1)!;
  assert.match(await plan(projectRead50), /idx_projects_(owner|active)_page/);
  assert.doesNotMatch(projectRead50.sql, /benchmark_runs/, 'The browse index skips benchmark projects directly.');
  const firstSessions = await request('/api/composition/sessions');
  assert.equal(firstSessions.items.length, 50); assert.ok(firstSessions.nextCursor);
  assert.ok(JSON.stringify(firstSessions).length < 100_000);
  assert.equal(firstSessions.items[0].metrics.retries, 1000);
  assert.equal(firstSessions.items[0].metrics.finalSourceBytes, Buffer.byteLength(JSON.stringify({ source: 'S'.repeat(500000) })));
  const metricSummary = firstSessions.items.find((item: any) => item.id === 'alice-s0058').metrics;
  const fullMetric = (await request('/api/composition/sessions/alice-s0058/export')).metrics;
  for (const key of ['eventCount','editBuildInspectLoops','selfRevisionPasses','sourceWrites','successfulBuilds','inspections','elapsedMs']) assert.equal(metricSummary[key], fullMetric[key], key);
  await db.prepare("DELETE FROM session_summaries WHERE session_id = 'alice-s0058'").run();
  await db.prepare("INSERT INTO session_summary_feed SELECT session_id, at, event, details FROM session_events WHERE session_id = 'alice-s0058' ORDER BY id").run();
  assert.equal((await request('/api/composition/sessions')).items.find((item: any) => item.id === 'alice-s0058').metrics.selfRevisionPasses, fullMetric.selfRevisionPasses, 'Migration replay restores exact summary semantics.');
  const { value: directSessions, read: sessionRead50 } = await sessionPageRead();
  assert.deepEqual(directSessions, firstSessions);
  assert.doesNotMatch(sessionRead50.sql, /source_snapshots|session_events|composition_builds|\.files|\.document/);
  assert.match(await plan(sessionRead50), /idx_sessions_owner_started/);
  observed.length = 0;
  await listSessionSummaries(tracked as any, 'alice', 'alice-p0000');
  assert.equal(observed.length, 1);
  assert.match(await plan(observed[0]), /idx_sessions_project_started/);
  const firstAssignments = await request('/api/benchmarks/campaigns/campaign');
  assert.equal(firstAssignments.runs.length, 50); assert.ok(firstAssignments.nextCursor);
  assert.ok(JSON.stringify(firstAssignments).length < 100_000);
  const assignmentRead = await assignmentPageRead();
  assert.match(await plan(assignmentRead), /idx_benchmark_runs_campaign_order/);
  assert.doesNotMatch(assignmentRead.sql, /source_snapshots|session_events|composition_builds|document|files/);
  const secondAssignments = await request(`/api/benchmarks/campaigns/campaign?cursor=${encodeURIComponent(firstAssignments.nextCursor)}`);
  assert.equal(secondAssignments.runs.length, 50); assert.equal(secondAssignments.nextCursor, null);
  assert.equal(new Set([...firstAssignments.runs, ...secondAssignments.runs].map(run => run.id)).size, 100);
  const firstManifest = await request('/api/benchmarks/campaigns/campaign/export');
  observed.length = 0;
  await new BenchmarkStore(tracked, bucket, 'alice').exportPage('campaign');
  assert.equal(observed.length, 1, 'Campaign evidence retrieval uses one bounded run query.');
  assert.doesNotMatch(observed[0].sql, /source_snapshots|composition_builds|session_events/);
  assert.equal(observed[0].params.at(-1), 51);
  assert.equal(firstManifest.runs.length, 50); assert.ok(firstManifest.nextCursor);
  assert.ok(!JSON.stringify(firstManifest).includes('retained-evidence-'), 'Campaign export must not load retained bundles.');
  assert.ok(JSON.stringify(await request(firstManifest.runs[0].evidenceUrl)).includes('retained-evidence-'), 'Complete per-run evidence remains retrievable.');

  await insert([...Array.from({length:440}, (_, i) => project(i + 60)), ...Array.from({length:500}, (_, i) => project(i, 'bob'))]);
  await insert(Array.from({length:500}, (_, i) => session(i, 'bob')));
  await insert(Array.from({length:9000}, (_, i) => db.prepare('INSERT INTO session_events (session_id, at, event, source_revision, details) VALUES (?, ?, ?, 0, ?)')
    .bind('bob-s0000', `2026-09-29T01:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`, 'retry', '{}')));
  await insert(Array.from({length:500}, (_, i) => db.prepare('INSERT INTO composition_builds (id, session_id, source_revision, source_hash, document, document_hash, created_at) VALUES (?, ?, 0, ?, ?, ?, ?)')
    .bind(`bob-build-${i}`, 'bob-s0000', 'hash', '{}', 'document-hash', '2026-09-29T00:00:00.000Z')));
  await seedRuns(100, 900);
  observed.length = 0;
  const afterProjects = await projects.list(); const projectRead500 = observed.at(-1)!;
  assert.deepEqual(afterProjects, firstProjects, 'Unrelated and older history must not change the first page.');
  assert.ok(projectRead500.rowsRead < projectRead50.rowsRead * 2 + 20, `Project rows read grew: ${projectRead50.rowsRead} -> ${projectRead500.rowsRead}`);
  const secondProjects = await projects.list(afterProjects.nextCursor);
  assert.equal(secondProjects.items.length, 50);
  assert.ok(secondProjects.items.every(row => !firstProjects.items.some(first => first.id === row.id)));
  const afterSessions = await request('/api/composition/sessions'); const {value: directAfterSessions, read: sessionRead500} = await sessionPageRead();
  assert.deepEqual(directAfterSessions, afterSessions);
  assert.deepEqual(afterSessions, firstSessions);
  assert.ok(sessionRead500.rowsRead < sessionRead50.rowsRead * 2 + 20, `Session rows read grew: ${sessionRead50.rowsRead} -> ${sessionRead500.rowsRead}`);
  const eventPlan = (await db.prepare('EXPLAIN QUERY PLAN SELECT id, at, event, details FROM session_events WHERE session_id = ? ORDER BY id').bind('alice-s0059').all<{detail:string}>()).results.map(row => row.detail).join(' | ');
  const buildPlan = (await db.prepare('EXPLAIN QUERY PLAN SELECT * FROM composition_builds WHERE session_id = ? ORDER BY created_at, id').bind('alice-s0059').all<{detail:string}>()).results.map(row => row.detail).join(' | ');
  const failurePlan = (await db.prepare("EXPLAIN QUERY PLAN SELECT id FROM session_events WHERE session_id = ? AND build_id = ? AND event = 'render-failure' LIMIT 1").bind('alice-s0059','alice-build').all<{detail:string}>()).results.map(row => row.detail).join(' | ');
  assert.match(eventPlan, /idx_events_session_order/);
  assert.match(buildPlan, /idx_builds_session_order/); assert.doesNotMatch(buildPlan, /TEMP B-TREE/);
  assert.match(failurePlan, /idx_events_build_failure/);
  const secondSessions = await request(`/api/composition/sessions?cursor=${encodeURIComponent(firstSessions.nextCursor)}`);
  assert.equal(secondSessions.items.length, 50);
  assert.ok(secondSessions.items.every((row: any) => !firstSessions.items.some((first: any) => first.id === row.id)));
  const projectSessions = await request('/api/composition/sessions?projectId=alice-p0000');
  const olderProjectSessions = await request(`/api/composition/sessions?projectId=alice-p0000&cursor=${encodeURIComponent(projectSessions.nextCursor)}`);
  assert.equal(olderProjectSessions.items.length, 10); assert.equal(olderProjectSessions.nextCursor, null);
  assert.equal((await new ProjectStore(db as any, bucket as any, 'bob').list()).items.length, 50);
  assert.equal((await request('/api/composition/sessions', 'bob')).items.length, 50);
  assert.equal((await request('/api/benchmarks/campaigns', 'bob')).items.length, 0);
  observed.length = 0;
  const afterAssignments = await request('/api/benchmarks/campaigns/campaign');
  assert.deepEqual(afterAssignments, firstAssignments);
  const assignmentRead500 = await assignmentPageRead();
  assert.ok(assignmentRead500.rowsRead < assignmentRead.rowsRead * 2 + 20);
  const results = await request('/api/benchmarks/campaigns/campaign/results');
  assert.equal(results.runCount, 1000);
  assert.equal(results.dimensions.briefFit.mean, 3);
  assert.ok(!('runs' in results) && JSON.stringify(results).length < 10_000, 'Aggregate response must not contain every run.');
  let evidenceCursor: string | null = null;
  const evidenceIds = new Set<string>(); let evidencePages = 0;
  do {
    const manifest = await request(`/api/benchmarks/campaigns/campaign/export${evidenceCursor ? `?cursor=${encodeURIComponent(evidenceCursor)}` : ''}`);
    assert.ok(manifest.runs.length <= 50); assert.ok(!JSON.stringify(manifest).includes('retained-evidence-'));
    for (const run of manifest.runs) { assert.ok(!evidenceIds.has(run.runId)); evidenceIds.add(run.runId); }
    if (!evidencePages) assert.deepEqual(manifest.runs, firstManifest.runs, 'First export page remains bounded as campaign grows 10x.');
    evidenceCursor = manifest.nextCursor; evidencePages++;
  } while (evidenceCursor);
  assert.equal(evidenceIds.size, 1000); assert.equal(evidencePages, 20);
  const campaignRows = (owner: string, count: number) => Array.from({length:count}, (_, i) => db.prepare('INSERT INTO benchmark_campaigns (id, owner_id, name, type, cases_json, repeats, notes, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .bind(`${owner}-campaign-${String(i).padStart(4, '0')}`, owner, `Campaign ${i}`, 'generation', '["case"]', 'N'.repeat(5000), '2026-09-28T00:00:00.000Z'));
  await insert([...campaignRows('alice', 60), ...campaignRows('bob', 500)]);
  const campaignPage = await request('/api/benchmarks/campaigns');
  assert.equal(campaignPage.items.length, 50); assert.ok(campaignPage.nextCursor);
  assert.ok(JSON.stringify(campaignPage).length < 100_000);
  const nextCampaignPage = await request(`/api/benchmarks/campaigns?cursor=${encodeURIComponent(campaignPage.nextCursor)}`);
  assert.equal(nextCampaignPage.items.length, 11); assert.equal(nextCampaignPage.nextCursor, null);
  assert.equal((await request('/api/benchmarks/campaigns', 'bob')).items.length, 50);
  const campaignPlan = (await db.prepare('EXPLAIN QUERY PLAN SELECT id, name, type, host_model, created_at FROM benchmark_campaigns WHERE owner_id = ? ORDER BY created_at DESC, id DESC LIMIT ?').bind('alice',51).all<{detail:string}>()).results.map(row => row.detail).join(' | ');
  assert.match(campaignPlan, /idx_campaigns_owner_page/);

  const assetStatements = Array.from({length:150}, (_, i) => db.prepare('INSERT INTO assets (id, project_id, filename, content_type, size, created_at) VALUES (?, ?, ?, ?, 1, ?)')
    .bind(`asset-${i}`, 'alice-p0000', `asset-${i}.png`, 'image/png', '2026-09-29T00:00:00.000Z'));
  await insert(assetStatements);
  const document = syntheticDocument('alice-p0000');
  document.elements = Array.from({length:150}, (_, i) => ({ ...structuredClone(document.elements[0]), id: `image-${i}`, kind: 'image' as const,
    imageAppearance: { src: `/api/projects/alice-p0000/assets/asset-${i}`, fit: 'contain' as const, radius: 0 } }));
  observed.length = 0;
  await projects.verifyAssetReferences(document);
  assert.equal(observed.filter(item => item.sql.includes('FROM assets')).length, 2, '150 distinct assets use two bounded lookups.');
  document.elements[0].imageAppearance!.src = '/api/projects/alice-p0000/assets/missing';
  await assert.rejects(() => projects.verifyAssetReferences(document), (error: unknown) => error instanceof StoreError && error.status === 400);
  document.elements[0].imageAppearance!.src = '/api/projects/bob-p0000/assets/asset-0';
  await assert.rejects(() => projects.verifyAssetReferences(document), (error: unknown) => error instanceof StoreError && error.status === 400);
  const benchmarkLookup = (await db.prepare('EXPLAIN QUERY PLAN SELECT 1 FROM benchmark_runs WHERE project_id = ? LIMIT 1').bind('alice-b0999').all<{detail:string}>()).results.map(row => row.detail).join(' | ');
  assert.match(benchmarkLookup, /idx_benchmark_runs_project/);
  await db.prepare("DELETE FROM benchmark_runs WHERE id = 'run-0999'").run();
  assert.equal((await projects.list()).items[0].id, 'alice-b0999', 'Deleting the final benchmark assignment restores the old library classification.');
  await db.prepare('INSERT INTO benchmark_runs (id, campaign_id, blind_id, brief_id, repeat, project_id, session_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind('run-0999', 'campaign', 'blind-999', 'case', 1000, 'alice-b0999', 'alice-bs0999').run();
  assert.deepEqual(await projects.list(), firstProjects);
  await db.prepare('DROP INDEX idx_projects_owner_page').run();
  await db.prepare('DROP INDEX idx_projects_active_page').run();
  assert.match(await plan(projectRead500), /SCAN projects/, 'The browse index removes the owner-history scan.');
  observed.length = 0;
  await projects.list();
  assert.ok(observed.at(-1)!.rowsRead > projectRead500.rowsRead * 10, 'Without the browse index, fixed-page work grows with retained benchmark projects.');
  console.log(JSON.stringify({ projectRowsRead: [projectRead50.rowsRead, projectRead500.rowsRead], sessionRowsRead: [sessionRead50.rowsRead, sessionRead500.rowsRead], assignmentRowsRead: [assignmentRead.rowsRead, assignmentRead500.rowsRead], pageBytes: [JSON.stringify(firstProjects).length, JSON.stringify(firstSessions).length, JSON.stringify(firstAssignments).length] }));
  console.log('Bounded reads passed: cursor pages, owner isolation, compact summaries, bulk asset validation, query plans and 10x unrelated history.');
} finally { await runtime.dispose(); await rm(directory, { recursive: true, force: true }); }
