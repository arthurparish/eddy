import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { promisify } from 'node:util';
import { syntheticDocument } from '../tests/synthetic';
import { inventoryRoots, storageInventory, type Release } from '../sites-worker/storageInventory';
// @ts-expect-error Shared preview runtime has no declaration file.
import { sitesRuntime } from './sites-runtime.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'eddy-inventory-'));
const runtime = await sitesRuntime(directory, 'drizzle', {}, { scriptPath: undefined, script: 'export default { fetch() { return new Response("inventory fixture") } }', assets: undefined });
const db = await runtime.getD1Database('DB'), bucket = await runtime.getR2Bucket('BUCKET');
const now = Date.parse('2026-09-29T00:00:00Z');
const doc = (id: string, asset?: string) => JSON.stringify({ ...syntheticDocument(id), elements: asset ? [{ kind: 'image', imageAppearance: { src: `/api/projects/${id}/assets/${asset}` } }] : [] });
const project = (id: string, owner: string, revision: number) => db.prepare('INSERT INTO projects (id, owner_id, title, revision, mutation_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, owner, id, revision, 'm', '2026-09-28');
const revision = (id: string, n: number, document: string) => db.prepare('INSERT INTO revisions (project_id, revision, document, source_files, label, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, n, document, '{}', 'Editor save', '2026-09-28');
const asset = (id: string, projectId: string, size: number) => db.prepare('INSERT INTO assets (id, project_id, filename, content_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, projectId, `${id}.png`, 'image/png', size, '2026-09-28');
try {
  await db.batch([
    project('history', 'alice', 2), revision('history', 1, doc('history', 'old')), revision('history', 2, doc('history', 'new')),
    asset('old', 'history', 3), asset('new', 'history', 4), asset('replaced', 'history', 5), asset('missing', 'history', 9),
    project('partial', 'alice', 1), revision('partial', 1, doc('partial')), asset('uploaded', 'partial', 6),
    project('benchmark', 'bob', 1), revision('benchmark', 1, doc('benchmark')),
    db.prepare("INSERT INTO composition_sessions (id, project_id, status, version, lease_until, data, updated_at) VALUES ('ordinary-run', 'history', 'completed', 1, 0, '{}', '2026-09-28')"),
    db.prepare("INSERT INTO composition_sessions (id, project_id, status, version, lease_until, data, updated_at) VALUES ('benchmark-run', 'benchmark', 'completed', 1, 0, '{}', '2026-09-28')"),
    db.prepare("INSERT INTO session_events (session_id, at, event, source_revision, details) VALUES ('ordinary-run', '2026-09-28', 'completed', 0, '{}')"),
    db.prepare("INSERT INTO session_events (session_id, at, event, source_revision, details) VALUES ('benchmark-run', '2026-09-28', 'complete', 0, '{\"projectRevision\":1}')"),
    db.prepare("INSERT INTO source_snapshots (session_id, revision, files, hash, created_at) VALUES ('ordinary-run', 0, '{}', 'h', '2026-09-28')"),
    db.prepare("INSERT INTO composition_builds (id, session_id, source_revision, source_hash, document, document_hash, created_at) VALUES ('build', 'ordinary-run', 0, 'h', '{}', 'd', '2026-09-28')"),
    db.prepare("INSERT INTO browser_operations (id, session_id, owner_id, kind, payload, status, expires_at) VALUES ('expired', 'ordinary-run', 'alice', 'inspect', '{}', 'done', 1)"),
    db.prepare("INSERT INTO benchmark_campaigns (id, owner_id, name, type, cases_json, repeats, created_at) VALUES ('campaign', 'bob', 'c', 'generation', '[]', 1, '2026-09-28')"),
    db.prepare("INSERT INTO benchmark_runs (id, campaign_id, blind_id, brief_id, repeat, project_id, session_id) VALUES ('bench', 'campaign', 'blind', 'brief', 1, 'benchmark', 'benchmark-run')"),
  ]);
  for (const [key, size] of [['history/old', 3], ['history/new', 4], ['history/replaced', 5], ['partial/uploaded', 6], ['partial/staging', 7], ['deleted/leftover', 8], ['stray/unmatched', 11], ['browser-operations/expired/0', 2]] as const)
    await bucket.put(key, new Uint8Array(size));
  const release: Release = { key: 'partial/staging', rule: 'Ticket 03: proven failed/never-acknowledged staging transfer released after reconciliation', ownerId: 'alice', projectId: 'partial', rootsChecked: inventoryRoots, proof: 'fixture: transfer failed before acknowledgement; producer stopped; all roots checked' };
  const deleted: Release = { key: 'deleted/leftover', rule: 'Ticket 03: explicit project Delete released this project scope', ownerId: 'alice', projectId: 'deleted', rootsChecked: inventoryRoots, proof: 'fixture: recorded Delete decision and producer fence; all roots checked' };
  const beforeRows = await db.prepare('SELECT count(*) AS n FROM assets').first<{ n: number }>();
  const beforeObjects = (await bucket.list()).objects.map(object => object.key).sort();
  const report = await storageInventory(db, bucket, { now, releases: [release, deleted] });
  assert.deepEqual(report, await storageInventory(db, bucket, { now, releases: [release, deleted] }), 'Fixed inputs produce identical reports.');
  assert.deepEqual(await db.prepare('SELECT count(*) AS n FROM assets').first(), beforeRows);
  assert.deepEqual((await bucket.list()).objects.map(object => object.key).sort(), beforeObjects);
  for (const file of ['sites-worker/storageInventory.ts', 'scripts/storage-inventory.ts']) {
    const source = await readFile(file, 'utf8');
    assert(!/\b(?:DELETE FROM|UPDATE \w+ SET|INSERT INTO|DROP TABLE|ALTER TABLE)\b|\.delete\s*\(|\.put\s*\(/i.test(source), `${file} has a mutation path`);
  }
  const item = (location: string, store?: string) => report.items.find(row => row.location === location && (!store || row.store === store))!;
  assert.equal(item('history/old', 'R2').disposition, 'keep');
  assert.equal(item('history/replaced', 'R2').disposition, 'keep');
  assert.equal(item('partial/staging', 'R2').disposition, 'reclaim', 'Only explicit reconciled release evidence can propose a candidate.');
  assert.equal(item('deleted/leftover', 'R2').disposition, 'reclaim');
  assert.equal(item('stray/unmatched', 'R2').disposition, 'uncertain');
  assert.equal(item('history/missing', 'R2').disposition, 'uncertain');
  assert.equal(item('browser_operations/expired', 'D1').disposition, 'uncertain');
  assert.equal(item('composition_builds/build', 'D1').disposition, 'keep');
  assert.equal(item('benchmark_runs/bench', 'D1').disposition, 'keep');
  assert.equal(item('revisions/history/1', 'D1').disposition, 'uncertain');
  assert.equal(item('revisions/benchmark/1', 'D1').dataClass, 'meaningful committed revision');
  for (const kind of ['historical media absent from current head', 'replaced/removed acknowledged asset', 'acknowledged asset absent from current head', 'possible partial/abandoned import', 'R2-only object / possible failed staging upload', 'D1-only asset metadata', 'expired browser operation', 'deleted project residue', 'ambiguous pre-contract revision history'])
    assert(report.findings.some(finding => finding.kind === kind), `Missing ${kind}`);
  const alice = report.owners.find(row => row.id === 'alice')!, history = report.projects.find(row => row.id === 'history')!;
  assert.equal(alice.r2Bytes, 35);
  assert.equal(history.r2Bytes, 14);
  assert.equal(report.items.filter(row => row.disposition === 'reclaim').length, 2);
  for (const state of ['pending', 'complete']) {
    await db.prepare("INSERT INTO benchmark_deletions (id, owner_id, campaign_id, project_id, session_id, keys_json, operations_json, state, created_at) VALUES (?, 'alice', 'removed-campaign', 'removed-project', 'removed-run', '[]', '[]', ?, '2026-10-01')").bind(`receipt-${state}`, state).run();
  }
  const receipts = (await storageInventory(db, bucket, { now })).items.filter(row => row.dataClass === 'benchmark deletion receipt');
  assert.equal(receipts.length, 2);
  assert.ok(receipts.every(row => row.disposition === 'keep' && row.ownerId === 'alice' && row.projectId === 'removed-project' && row.bytes! > 0), 'Deletion authority stays inventoried after its project/run rows are reclaimed.');
  await db.prepare("UPDATE browser_operations SET authority = 'authority', executor_id = 'executor', attempt = 'attempt' WHERE id = 'expired'").run();
  await db.prepare("UPDATE projects SET execution_revoked_at = 'revoked' WHERE id = 'history'").run();
  const executorKeys = ['executor-state/alice/ordinary-run', 'executor-signals/alice/ordinary-run/expired', 'executor-outcomes/alice/expired'];
  for (const key of [...executorKeys, 'executor-state/bob/ordinary-run', 'executor-state/alice/missing']) await bucket.put(key, 'hint');
  const integrated = await storageInventory(db, bucket, { now });
  assert.equal(integrated.items.find(row => row.location === 'browser_operations/expired')!.bytes! - item('browser_operations/expired').bytes!, 24, 'Executor authority and assignment bytes must be counted.');
  assert.equal(integrated.items.find(row => row.location === 'projects/history')!.bytes! - item('projects/history').bytes!, 7, 'Execution fence bytes must be counted.');
  for (const key of executorKeys) {
    const hint = integrated.items.find(row => row.location === key)!;
    assert.equal(hint.ownerId, 'alice');
    assert.equal(hint.projectId, 'history');
    assert.equal(hint.disposition, 'keep', 'Executor metadata remains protected with its D1 provenance.');
  }
  for (const key of ['executor-state/bob/ordinary-run', 'executor-state/alice/missing']) {
    const hint = integrated.items.find(row => row.location === key)!;
    assert.equal(hint.ownerId, null, 'A key prefix cannot establish ownership.');
    assert.equal(hint.disposition, 'uncertain');
  }
  await bucket.put('executor-cleanup/cursor', 'cursor');
  const cleanupCursor = (await storageInventory(db, bucket, { now })).items.find(row => row.location === 'executor-cleanup/cursor')!;
  assert.equal(cleanupCursor.dataClass, 'technical store metadata');
  assert.equal(cleanupCursor.disposition, 'keep');
  assert.equal(cleanupCursor.ownerId, null);
  await runtime.dispose();
  const { stdout } = await promisify(execFile)(process.execPath, [path.join('node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/storage-inventory.ts', `--persist=${directory}`, '--totals']);
  const command = JSON.parse(stdout) as { owners: typeof report.owners; projects: typeof report.projects };
  assert.equal(command.owners.find(row => row.id === 'alice')?.r2Bytes, 32, 'D1-linked executor hints are owned; orphaned objects have unknown owner.');
  assert.equal(command.projects.find(row => row.id === 'history')?.r2Bytes, 26);
  console.log(JSON.stringify({ classifications: { keep: report.items.filter(row => row.disposition === 'keep').length, reclaim: 2, uncertain: report.items.filter(row => row.disposition === 'uncertain').length }, owners: report.owners, projects: report.projects, findings: report.findings.map(row => row.kind) }, null, 2));
} finally { await runtime.dispose().catch(() => {}); await rm(directory, { recursive: true, force: true }); }
