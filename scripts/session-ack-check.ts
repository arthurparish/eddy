import assert from 'node:assert/strict';
import { lifecycleFixture, proxy } from './lifecycle-fixture';

const f = await lifecycleFixture();
try {
  const { CompositionSessionStore, db, bucket, faultDb } = f;
  const sessions = new CompositionSessionStore(db, bucket, 'alice');
  const telemetry = new CompositionSessionStore(faultDb({ event: true }), bucket, 'alice');
  const input = { title: 'Acknowledgement fixture', request: 'Synthetic run', requestId: crypto.randomUUID() };
  const created = await telemetry.create(input);
  assert.equal((await sessions.get(created.id)).status, 'pending');
  assert.equal((await sessions.create(input)).id, created.id);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM composition_sessions WHERE request_key = ?').bind(input.requestId).first()).n, 1);
  await assert.rejects(sessions.create({ ...input, request: 'Different request' }), /already used/);
  await assert.rejects(sessions.create({ projectId: created.projectId, expectedRevision: 0, request: 'Another writer', requestId: crypto.randomUUID() }), /already has/);
  await assert.rejects(new CompositionSessionStore(db, bucket, 'bob').get(created.id), /not found/);
  const lostInput = { ...input, requestId: crypto.randomUUID() };
  const lost = await new CompositionSessionStore(faultDb({ lostBatch: true }), bucket, 'alice').create(lostInput);
  assert.equal((await sessions.create(lostInput)).id, lost.id);
  const implicitInput = { title: 'Implicit retry identity', request: 'Retry without a supplied requestId' };
  const implicit = await new CompositionSessionStore(faultDb({ lostBatch: true }), bucket, 'alice').create(implicitInput);
  assert.equal((await sessions.create(implicitInput)).id, implicit.id);
  const parallel = await Promise.all([sessions.create(implicitInput), telemetry.create(implicitInput)]);
  assert.ok(parallel.every(run => run.id === implicit.id));
  assert.notEqual((await sessions.create({ ...implicitInput, requestId: crypto.randomUUID() })).id, implicit.id);
  // Discard the HTTP response after acceptance, then resend the same request.
  const origin = 'https://eddy.test';
  const apiInput = { ...input, requestId: crypto.randomUUID() };
  const response = () => f.runtime.dispatchFetch(origin + '/api/composition/sessions', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'oai-authenticated-user-email': 'alice@example.test' }, body: JSON.stringify(apiInput) });
  const dropped = await response(); assert.equal(dropped.status, 201); await dropped.arrayBuffer();
  const repeated = await response(); assert.equal(repeated.status, 201);
  assert.equal((await repeated.json()).id, (await db.prepare('SELECT id FROM composition_sessions WHERE request_key = ?').bind(apiInput.requestId).first()).id);
  const cancelled = await telemetry.cancel(created.id, created.version);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal((await db.prepare('SELECT active_session_id FROM projects WHERE id = ?').bind(created.projectId).first()).active_session_id, null);
  assert.equal((await sessions.cancel(created.id, created.version)).version, cancelled.version);
  await assert.rejects(sessions.claim(created.id), /ended/);
  const wakeFailure = new CompositionSessionStore(db, proxy(bucket, { delete: async () => { throw new Error('Injected wake failure'); } }), 'alice');
  assert.equal((await wakeFailure.cancel(lost.id, lost.version)).status, 'cancelled');
  const lostCancel = await sessions.create({ ...input, requestId: crypto.randomUUID() });
  assert.equal((await new CompositionSessionStore(faultDb({ lostBatch: true }), bucket, 'alice').cancel(lostCancel.id, lostCancel.version)).status, 'cancelled');
  assert.equal((await sessions.cancel(lostCancel.id, lostCancel.version)).status, 'cancelled');
  const race = await sessions.create({ ...input, requestId: crypto.randomUUID() });
  const raced = new CompositionSessionStore(faultDb({ beforeBatch: async () => {
    await db.prepare('UPDATE projects SET execution_revoked_at = ? WHERE id = ?').bind(new Date().toISOString(), race.projectId).run();
  } }), bucket, 'alice');
  await assert.rejects(raced.cancel(race.id, race.version), /not found|authority|changed/);
  assert.equal((await db.prepare('SELECT status FROM composition_sessions WHERE id = ?').bind(race.id).first()).status, 'pending');
  await assert.rejects(sessions.create({ ...input, projectId: race.projectId, expectedRevision: 0, requestId: crypto.randomUUID() }), /not found|revoked|session/);
  const removed = await sessions.create({ ...input, requestId: crypto.randomUUID() });
  await assert.rejects(new CompositionSessionStore(faultDb({ beforeBatch: async () => {
    await db.batch([
      ...['source_snapshots', 'session_events', 'session_summaries'].map(table => db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).bind(removed.id)),
      db.prepare('DELETE FROM composition_sessions WHERE id = ?').bind(removed.id),
      db.prepare('DELETE FROM projects WHERE id = ?').bind(removed.projectId),
    ]);
  } }), bucket, 'alice').cancel(removed.id, removed.version), /not found/);
  assert.equal(await db.prepare('SELECT id FROM composition_sessions WHERE id = ?').bind(removed.id).first(), null);
  await db.prepare('UPDATE store_maintenance SET reclamation_enabled = 1 WHERE id = 1').run();
  const deletedInput = { title: 'Deleted accepted request', request: 'Stale create retry', requestId: crypto.randomUUID() };
  const deleted = await sessions.create(deletedInput);
  await new f.ProjectStore(db, bucket, 'alice').delete(deleted.projectId, deleted.projectId);
  assert.equal(await db.prepare('SELECT id FROM composition_sessions WHERE id = ?').bind(deleted.id).first(), null);
  await assert.rejects(sessions.create(deletedInput), (error:any) => error.status === 410);
  assert.equal((await db.prepare('SELECT project_id FROM deleted_session_requests WHERE owner_id = ? AND request_key = ?').bind('alice',deletedInput.requestId).first()).project_id, deleted.projectId);
  console.log('A0 acknowledgement checks passed: event/wake faults, lost responses, exact retries, distinct requests, isolation and revocation fencing.');
} finally { await f.close(); }
