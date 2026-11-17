import assert from 'node:assert/strict';
import { lifecycleFixture } from './lifecycle-fixture';
import { syntheticDocument } from '../tests/synthetic';
import { sourceForDocument } from '../src/shared/compositionSession';
import { retentionPlan, compactProject } from '../sites-worker/historyRetention';
import { storageInventory } from '../sites-worker/storageInventory';

const f = await lifecycleFixture();
try {
  const { db, bucket, ProjectStore, CompositionSessionStore } = f;
  const projects = new ProjectStore(db, bucket, 'alice'), sessions = new CompositionSessionStore(db, bucket, 'alice');
  let w = await projects.create(syntheticDocument()); const id = w.document.id;
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1sAAAAASUVORK5CYII=', 'base64'));
  const old = await projects.putAsset(id, 'historical.png', 'image/png', png.buffer);
  const unused = await projects.putAsset(id, 'unused.png', 'image/png', png.buffer);
  const doc = { ...w.document, background: `url(${old.url})` };
  await projects.save(id, w.workspaceRevision, doc); w = await projects.commit(id, 2, 1);
  const retained = new Map<number, any>([[1, await projects.load(id, 1)], [w.committedRevision, w]]);
  for (let i = 0; i < 40; i++) { await projects.save(id, w.workspaceRevision, { ...w.document, name: 'Checkpoint ' + i, background: '#fff' }); w = await projects.load(id); }
  w = await projects.commit(id, w.workspaceRevision, w.committedRevision); retained.set(w.committedRevision, w);
  // Unclassified content remains protected even when byte-identical to generated source.
  await db.prepare("INSERT INTO revisions (project_id, revision, document, source_files, label, created_at) VALUES (?, 900, ?, ?, 'Editor save', 'legacy')").bind(id, JSON.stringify(w.document), JSON.stringify(sourceForDocument(w.document))).run();
  const legacy = await db.prepare('SELECT * FROM revisions WHERE project_id = ? AND revision = 900').bind(id).first();
  const drafts = new Map<string, any>();
  for (const outcome of ['completed', 'failed', 'cancelled', 'superseded']) {
    let run = await sessions.create({ projectId: id, expectedRevision: w.workspaceRevision, request: outcome + ' synthetic run', requestId: crypto.randomUUID() });
    const claim = await sessions.claim(run.id); run = claim.session;
    const initial = await sessions.source(await sessions.get(run.id));
    for (let i = 0; i < 8; i++) {
      run = await sessions.sync(await sessions.leased(run.id, claim.claimToken, run.version), { ...initial.files, 'project.ts': initial.files['project.ts'] + `\n// ${outcome} authored step ${i}` });
      if (i === 3 || i === 6) {
        const source = await sessions.source(await sessions.get(run.id));
        run = (await sessions.build(await sessions.leased(run.id, claim.claimToken, run.version), { sourceRevision: source.revision, sourceHash: source.hash, document: w.document })).session;
      }
    }
    if (outcome === 'completed') {
      const source = await sessions.source(await sessions.get(run.id));
      run = (await sessions.build(await sessions.leased(run.id, claim.claimToken, run.version), { sourceRevision: source.revision, sourceHash: source.hash, document: w.document })).session;
      await sessions.complete(await sessions.leased(run.id, claim.claimToken, run.version));
      w = await projects.load(id); retained.set(w.committedRevision, w);
    } else {
      if (outcome === 'failed') await sessions.event(await sessions.get(run.id), 'build-failure', { failure: 'synthetic' });
      await sessions.cancel(run.id, run.version);
    }
    for (let i = 0; i < 20; i++) await sessions.event(await sessions.get(run.id), 'source-read');
    drafts.set(run.id, await sessions.exportRun(await sessions.get(run.id)));
  }
  const benchmark = await sessions.create({ title: 'Protected benchmark', request: 'Synthetic evidence', benchmark: true });
  for (let i = 0; i < 10; i++) await sessions.event(await sessions.get(benchmark.id), 'retry');
  const benchBefore = await sessions.exportRun(await sessions.get(benchmark.id));
  const inventory = await storageInventory(db, bucket, { now: 0 });
  const before = inventory.projects.find(p => p.id === id)!;
  const plan = await retentionPlan(db, 'alice', id);
  assert.ok(plan.actions.length > 50); assert.ok(plan.actions.some(a => a.table === 'representation'));
  await assert.rejects(compactProject(db, 'alice', id, plan), /disabled/);
  await assert.rejects(retentionPlan(db, 'bob', id), /not found/);
  assert.deepEqual(inventory.compactionPlans.find(p => p.projectId === id), plan);
  assert.equal(before.reclaimBytes,plan.reclaimableBytes,'Inventory includes partial representation savings without releasing meaningful revision metadata.');
  await db.prepare('UPDATE store_maintenance SET retention_enabled = 1 WHERE id = 1').run();
  assert.deepEqual(await compactProject(db, 'alice', id, plan), plan, 'Dry run and execution agree exactly.');
  assert.equal((await compactProject(db, 'alice', id)).actions.length, 0, 'Repeated compaction is idempotent.');
  assert.deepEqual(await db.prepare('SELECT * FROM revisions WHERE project_id = ? AND revision = 900').bind(id).first(), legacy);
  for (const [revision, original] of retained) {
    const reopened = await projects.load(id, revision);
    assert.deepEqual(reopened.document, original.document); assert.deepEqual(reopened.sourceFiles, original.sourceFiles);
  }
  for (const [runId, original] of drafts) {
    const reopened = await sessions.exportRun(await sessions.get(runId));
    assert.deepEqual(reopened.finalSource, original.finalSource); assert.deepEqual(reopened.finalBuild, original.finalBuild);
    assert.equal(reopened.metrics.eventCount, original.metrics.eventCount);
  }
  const benchAfter = await sessions.exportRun(await sessions.get(benchmark.id));
  assert.deepEqual({ ...benchAfter, exportedAt: '' }, { ...benchBefore, exportedAt: '' });
  assert.ok(await bucket.head(id + '/' + old.id)); assert.ok(await bucket.head(id + '/' + unused.id));
  const after = (await storageInventory(db, bucket, { now: 0 })).projects.find(p => p.id === id)!;
  assert.ok(after.d1PayloadBytes < before.d1PayloadBytes / 2);
  assert.equal(before.d1PayloadBytes - after.d1PayloadBytes, plan.reclaimableBytes, 'Exact payload accounting agrees with execution.');
  // Automatic maintenance bounds fresh checkpoint and telemetry bursts under the local gate.
  for (let i = 0; i < 12; i++) { await projects.save(id, w.workspaceRevision, { ...w.document, name: 'Bounded ' + i }); w = await projects.load(id); }
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM revisions WHERE project_id = ? AND kind = 'checkpoint'").bind(id).first()).n, 1);
  const stale = await retentionPlan(db, 'alice', id); await projects.save(id, w.workspaceRevision, { ...w.document, name: 'Changed roots' });
  await assert.rejects(compactProject(db, 'alice', id, stale), /changed/);
  w = await projects.load(id);
  const continuation = await sessions.create({ projectId: id, expectedRevision: w.workspaceRevision, expectedCommittedRevision: w.committedRevision, workingState: 'commit', request: 'Continue manually changed content', requestId: crypto.randomUUID() });
  assert.deepEqual(JSON.parse((await sessions.source(await sessions.get(continuation.id))).files['baseline.json']), w.document);
  console.log(JSON.stringify({ stage: 'A1', before, after, plannedActions: plan.actions.length, reclaimablePayloadBytes: plan.reclaimableBytes }));
  console.log('History retention checks passed: semantic roots, manual/agent reconstruction, generated/source/build deduplication, failed/cancelled/superseded drafts, protected benchmark/legacy/media, exact dry run, stale-plan refusal and idempotence.');
} finally { await f.close(); }
