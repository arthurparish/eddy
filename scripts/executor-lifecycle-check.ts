import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { build } from 'esbuild';
// @ts-expect-error Local disposable runtime.
import { sitesRuntime } from './sites-runtime.mjs';
import { syntheticDocument } from '../tests/synthetic';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-executors-'));
const runtime = await sitesRuntime(path.join(root, 'data'), undefined, {}, { unsafeTriggerHandlers: true, assets: undefined });
try {
  const sdkText = await readFile('src/editor/document.ts', 'utf8');
  await build({ stdin: { contents: 'export * from "./sites-worker/browserOperations"; export { callMcpTool } from "./sites-worker/mcp";', resolveDir: process.cwd(), loader: 'ts' }, outfile: path.join(root, 'operations.mjs'), bundle: true, platform: 'node', format: 'esm', plugins: [{ name: 'resources', setup(p) { p.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'resources', namespace: 'test' })); p.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `export const contract="",documentTypes=${JSON.stringify(sdkText)},documentDeclarations=[];` })); } }] });
  const { BrowserOperations, executorTiming, callMcpTool } = await import('file:///' + path.join(root, 'operations.mjs').replaceAll('\\', '/'));
  const db = await runtime.getD1Database('DB'), bucket = await runtime.getR2Bucket('BUCKET');
  const metrics = { sql: 0, rowsRead: 0, rowsWritten: 0, sqlBytes: 0, r2: 0, payloadBytes: 0 };
  const reset = () => Object.keys(metrics).forEach(key => { metrics[key as keyof typeof metrics] = 0; });
  const measured = { async batch(statements: any[]) { metrics.sql += statements.length; const results = await db.batch(statements.map(s => s.raw)); for (const result of results) { metrics.rowsRead += result.meta.rows_read; metrics.rowsWritten += result.meta.rows_written; metrics.payloadBytes += Buffer.byteLength(JSON.stringify(result.results)); } return results; }, prepare(sql: string) {
    const wrap = (statement: any): any => ({ raw: statement, bind: (...args: any[]) => wrap(statement.bind(...args)), async all() { metrics.sql++; metrics.sqlBytes += Buffer.byteLength(sql); const result = await statement.all(); metrics.rowsRead += result.meta.rows_read; metrics.rowsWritten += result.meta.rows_written; metrics.payloadBytes += Buffer.byteLength(JSON.stringify(result.results)); return result; }, async first() { return (await this.all()).results[0] ?? null; }, async run() { return this.all(); } });
    return wrap(db.prepare(sql));
  } };
  const measuredBucket = new Proxy(bucket, { get(target, key) {
    const value = Reflect.get(target, key); if (typeof value !== 'function') return value;
    const measureUpload = (upload: any) => new Proxy(upload, { get(u, method) { const fn = Reflect.get(u, method); return typeof fn === 'function' ? (...args: any[]) => { metrics.r2++; return fn.apply(u, args); } : fn; } });
    if (key === 'resumeMultipartUpload') return (...args: any[]) => measureUpload(value.apply(target, args)); // Local handle, no remote request.
    return (...args: any[]) => { metrics.r2++; const result = value.apply(target, args); return key === 'createMultipartUpload' ? result.then(measureUpload) : result; };
  } });
  let time = Date.now();
  const ops = new BrowserOperations(measured, measuredBucket, 'alice', () => time, async (ms: number) => { time += ms; });
  const api = async (route: string, body?: unknown, token?: string, owner = 'alice') => runtime.dispatchFetch('https://local.test/api/composition/' + route, { method: body === undefined ? 'GET' : 'POST', headers: { 'oai-authenticated-user-email': owner + '@example.test', Origin: 'https://local.test', 'Content-Type': 'application/json', ...(token ? { 'x-composition-claim': token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const ok = async (response: any) => { const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value; };
  const fixture = async (create = true) => {
    time = Date.now();
    const s = await ok(await api('sessions', { title: 'Executor test', request: 'Synthetic executor lifecycle', requestId:crypto.randomUUID() }));
    const claim = await ok(await api(`sessions/${s.id}/claim`, {}));
    const source = await ok(await api(`sessions/${s.id}/source?observer=1`));
    const payload = { files: source.files, sdk: sdkText };
    const id = create ? await ops.create(s.id, 'build', payload) : '';
    return { s: claim.session, token: claim.claimToken, source, id, payload, document: syntheticDocument(s.projectId) };
  };
  const executor = (id: string) => ({ executorId: id.repeat(20), capabilities: ['build', 'inspect'], available: true });
  const first = executor('a'), second = executor('b');
  const submit = (f: any, assignment: any, who = first) => ops.submit(f.s.id, f.id, { executorId: who.executorId, attempt: assignment.attempt, document: f.document });
  const reject = (task: Promise<unknown>) => assert.rejects(task, /authority|expired|Stale|not found|current|changed/);
  const png = async () => Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const inspect = async (session: string, id: string, assignment: any, who: any) => ops.submit(session, id, { executorId: who.executorId, attempt: assignment.attempt, images: [await ops.upload(session, id, 0, who.executorId, assignment.attempt, png)] });

  const normal = await fixture(false);
  reset();
  normal.id = await ops.create(normal.s.id, 'build', normal.payload);
  const normalAssignment = await ops.claim(normal.s.id, normal.id, first);
  await ops.renew(normal.s.id, normal.id, first.executorId, normalAssignment.attempt);
  await submit(normal, normalAssignment);
  await ops.wait(normal.id, normal.s.id);
  console.log('full active store lifecycle / create + claim + renew + submit + wait', JSON.stringify(metrics));

  // A compiled document the server rejects is a failed build the author can fix, never a submit error that
  // executors retry until their lease lapses (which hid the reason and stalled real comparison runs).
  for (const [label, mutate, reason] of [
    ['invalid document', (d: any) => { d.elements[0].textAnimation = { enabled: true, mode: 'stagger', unit: 'character', start: 0, duration: 12, stagger: 1.5, fromX: 0, fromY: 0, fromScale: 1, fromRotation: 0, fromOpacity: 0, curve: [0, 0, 1, 1], counter: { from: 0, to: 100, decimals: 0, prefix: '', suffix: '' } }; }, /Built document is invalid: .*stagger requires bounded whole frames/],
    ['foreign document id', (d: any) => { d.id = 'another-project'; }, /must be the project id/],
  ] as const) {
    const bad = await fixture(); mutate(bad.document);
    const assignment = await ops.claim(bad.s.id, bad.id, first);
    assert.deepEqual(await submit(bad, assignment), { recorded: true, status: 'failed' }, label);
    assert.equal((await db.prepare('SELECT status FROM browser_operations WHERE id = ?').bind(bad.id).first()).status, 'failed', label);
    await assert.rejects(ops.wait(bad.id, bad.s.id), reason);
  }
  console.log('rejected build documents become failed builds with their reason');

  const http = await fixture();
  const traffic = { requests: 0, requestBytes: 0, responseBytes: 0, elapsedMs: 0 };
  const httpCall = async (data: unknown) => {
    const start = performance.now(); traffic.requests++; traffic.requestBytes += Buffer.byteLength(JSON.stringify(data));
    const response = await api(`sessions/${http.s.id}/operation/${http.id}`, data);
    const bytes = await response.arrayBuffer(); traffic.responseBytes += bytes.byteLength; traffic.elapsedMs += performance.now() - start;
    assert.ok(response.ok, new TextDecoder().decode(bytes)); return JSON.parse(new TextDecoder().decode(bytes));
  };
  const httpAssignment = await httpCall({ ...first, action: 'claim' });
  await httpCall({ action: 'renew', executorId: first.executorId, attempt: httpAssignment.attempt });
  await httpCall({ executorId: first.executorId, attempt: httpAssignment.attempt, document: http.document });
  console.log('active executor HTTP traffic / claim + renew + submit', JSON.stringify(traffic));

  const race = await fixture();
  reset();
  const contenders = await Promise.all([ops.claim(race.s.id, race.id, first), ops.claim(race.s.id, race.id, second)]);
  assert.equal(contenders.filter((x: any) => x.payload).length, 1, 'Only one executor gets assignment authority.');
  const winner = contenders[0].payload ? first : second, accepted = contenders.find((x: any) => x.payload);
  await submit(race, accepted, winner);
  await submit(race, accepted, winner); // Lost acknowledgement and duplicate completion.
  assert.deepEqual((await ops.result(race.s.id, race.id)).document, race.document);
  assert.equal((await ops.reconcile(race.s.id, race.id, winner.executorId, accepted.attempt)).status, 'done');
  console.log('race + duplicate active control', JSON.stringify(metrics));

  const duplicate = await fixture(), duplicateAssignment = await ops.claim(duplicate.s.id, duplicate.id, first);
  const duplicateReceipts = await Promise.all([submit(duplicate, duplicateAssignment), ops.submit(duplicate.s.id, duplicate.id, { executorId: first.executorId, attempt: duplicateAssignment.attempt, error: 'Competing failure' })]);
  const acceptedStatus = (await db.prepare('SELECT status FROM browser_operations WHERE id = ?').bind(duplicate.id).first()).status;
  assert.ok(duplicateReceipts.every(receipt => receipt.status === acceptedStatus), 'Duplicate submissions return the authoritative accepted outcome.');

  const independent = await Promise.all([fixture(), fixture()]);
  await Promise.all(independent.map(async (f, index) => { const who = index ? second : first; const assignment = await ops.claim(f.s.id, f.id, who); assert.ok(assignment.payload); await submit(f, assignment, who); }));

  const reconnect = await fixture(), assigned = await ops.claim(reconnect.s.id, reconnect.id, first);
  time += 20_000;
  assert.equal((await ops.reconcile(reconnect.s.id, reconnect.id, first.executorId, assigned.attempt)).attempt, assigned.attempt);
  await ops.renew(reconnect.s.id, reconnect.id, first.executorId, assigned.attempt);
  time += 31_000;
  assert.equal((await ops.reconcile(reconnect.s.id, reconnect.id, first.executorId, assigned.attempt)).status, 'connection lost');
  await reject(submit(reconnect, assigned));
  const reassigned = await ops.claim(reconnect.s.id, reconnect.id, second);
  assert.ok(reassigned.payload); assert.notEqual(reassigned.attempt, assigned.attempt);
  await reject(submit(reconnect, assigned));
  await submit(reconnect, reassigned, second);
  await reject(submit(reconnect, assigned));

  for (const change of ['cancel', 'revision', 'run', 'source', 'owner', 'delete', 'writer']) {
    const f = await fixture(), assignment = await ops.claim(f.s.id, f.id, first);
    if (change === 'cancel') await ok(await api(`sessions/${f.s.id}/cancel`, { expectedVersion: f.s.version }));
    if (change === 'revision') await db.prepare('UPDATE projects SET revision = revision + 1 WHERE id = ?').bind(f.s.projectId).run();
    if (change === 'run') await db.prepare("UPDATE projects SET active_session_id = 'new-run' WHERE id = ?").bind(f.s.projectId).run();
    if (change === 'source') await db.prepare("UPDATE source_snapshots SET hash = 'changed' WHERE session_id = ?").bind(f.s.id).run();
    if (change === 'owner') await db.prepare("UPDATE projects SET owner_id = 'bob' WHERE id = ?").bind(f.s.projectId).run();
    if (change === 'delete') await db.prepare("UPDATE projects SET execution_revoked_at = 'deleted' WHERE id = ?").bind(f.s.projectId).run();
    if (change === 'writer') await db.prepare("UPDATE composition_sessions SET lease_hash = 'different' WHERE id = ?").bind(f.s.id).run();
    await reject(submit(f, assignment));
    assert.notEqual((await db.prepare('SELECT status FROM browser_operations WHERE id = ?').bind(f.id).first()).status, 'done', change);
    assert.ok(await db.prepare('SELECT id FROM composition_sessions WHERE id = ?').bind(f.s.id).first(), 'Protected run survives fencing.');
  }

  const auth = await fixture(), authAssignment = await ops.claim(auth.s.id, auth.id, first);
  const route = `sessions/${auth.s.id}/operation/${auth.id}`;
  assert.equal((await api(route, { executorId: first.executorId, attempt: authAssignment.attempt, document: auth.document }, undefined, 'bob')).status, 404);
  assert.equal((await runtime.dispatchFetch('https://local.test/api/composition/' + route, { method: 'POST' })).status, 401);

  const revokedCaller = await fixture(), callerAssignment = await ops.claim(revokedCaller.s.id, revokedCaller.id, first);
  await submit(revokedCaller, callerAssignment);
  await assert.rejects(callMcpTool({ DB: db, BUCKET: bucket }, 'alice', 'eddy_build', { sessionId: revokedCaller.s.id, claimToken: revokedCaller.token, expectedVersion: revokedCaller.s.version }, () => { throw new Error('Caller authorization revoked'); }), /authorization revoked/);
  assert.equal(JSON.parse((await db.prepare('SELECT data FROM composition_sessions WHERE id = ?').bind(revokedCaller.s.id).first()).data).buildId, null, 'Caller authentication is revalidated before accepting a draft build. Executor output is stored once but is not promoted to the draft.');
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM session_events WHERE session_id = ? AND event = 'build-success'").bind(revokedCaller.s.id).first()).count, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM session_events WHERE session_id = ? AND event = 'build-failure'").bind(revokedCaller.s.id).first()).count, 0, 'Revoked requests cannot append failure events.');

  const completed = await fixture();
  const built = await ok(await api(`sessions/${completed.s.id}/build`, { expectedVersion: completed.s.version, sourceHash: completed.source.hash, sourceRevision: completed.source.revision, document: completed.document }, completed.token));
  const outcomes = await Promise.all([1,2].map(() => api(`sessions/${completed.s.id}/complete`, { expectedVersion: built.session.version }, completed.token).then(ok)));
  const outcome = outcomes[0]; assert.equal(outcomes[0].version, outcomes[1].version);
  const retry = await ok(await api(`sessions/${completed.s.id}/complete`, { expectedVersion: built.session.version }, completed.token));
  assert.equal(outcome.version, retry.version); assert.equal((await db.prepare('SELECT revision FROM projects WHERE id = ?').bind(completed.s.projectId).first()).revision, 1);
  const payload = { document: built.build.document, frames: [0], buildId: built.build.id, sourceHash: built.build.sourceHash, documentHash: built.build.documentHash };
  const inspection = await ops.create(completed.s.id, 'inspect', payload, true);
  const inspectAssignment = await ops.claim(completed.s.id, inspection, second);
  assert.ok(inspectAssignment.payload, 'Terminal inspection has no writer claim.');
  await inspect(completed.s.id, inspection, inspectAssignment, second);
  assert.equal((await db.prepare('SELECT version, lease_until FROM composition_sessions WHERE id = ?').bind(completed.s.id).first()).lease_until, 0);

  const cancelled = await fixture();
  const cancelledBuild = await ok(await api(`sessions/${cancelled.s.id}/build`, { expectedVersion: cancelled.s.version, sourceHash: cancelled.source.hash, sourceRevision: cancelled.source.revision, document: cancelled.document }, cancelled.token));
  const savedDraft = await ok(await api(`sessions/${cancelled.s.id}/source`, { expectedVersion: cancelledBuild.session.version, files: { ...cancelled.source.files, 'project.ts': cancelled.source.files['project.ts'] + '\n// unbuilt saved draft' } }, cancelled.token));
  await ok(await api(`sessions/${cancelled.s.id}/cancel`, { expectedVersion: savedDraft.version }));
  const cancelledPayload = { document: cancelledBuild.build.document, frames: [0], buildId: cancelledBuild.build.id, sourceHash: cancelledBuild.build.sourceHash, documentHash: cancelledBuild.build.documentHash };
  const cancelledInspection = await ops.create(cancelled.s.id, 'inspect', cancelledPayload, true);
  const cancelledAssignment = await ops.claim(cancelled.s.id, cancelledInspection, first); assert.ok(cancelledAssignment.payload);
  await inspect(cancelled.s.id, cancelledInspection, cancelledAssignment, first);
  const inspected = await ok(await api(`sessions/${cancelled.s.id}/preview`, { buildId: cancelledBuild.build.id, frame: 0 }));
  assert.equal(inspected.leaseUntil, 0);
  assert.equal((await db.prepare("SELECT source_revision FROM session_events WHERE session_id = ? AND event = 'preview-frame'").bind(cancelled.s.id).first()).source_revision, 0, 'Terminal receipt retains the inspected build source, not the newer unbuilt draft.');

  // The current run may change while an explicitly historical terminal inspection stays read-only.
  await db.prepare('UPDATE projects SET revision = revision + 1, active_session_id = NULL WHERE id = ?').bind(completed.s.projectId).run();
  const historical = await ops.create(completed.s.id, 'inspect', { ...payload, frames: [1] }, true);
  const historicalAssignment = await ops.claim(completed.s.id, historical, second);
  assert.ok(historicalAssignment.payload);
  await inspect(completed.s.id, historical, historicalAssignment, second);
  assert.equal((await db.prepare('SELECT revision FROM projects WHERE id = ?').bind(completed.s.projectId).first()).revision, 2);

  const live = await fixture(), liveAssignment = await ops.claim(live.s.id, live.id, first);
  for (let i = 0; i < 8; i++) { time += 20_000; await ops.renew(live.s.id, live.id, first.executorId, liveAssignment.attempt); }
  await submit(live, liveAssignment);
  const exhausted = await fixture();
  for (let i = 0; i < executorTiming.attempts; i++) { assert.ok((await ops.claim(exhausted.s.id, exhausted.id, first)).payload); time += executorTiming.leaseMs + 1; }
  assert.equal((await ops.claim(exhausted.s.id, exhausted.id, second)).status, 'interrupted');
  assert.equal((await ops.observe(exhausted.s.id)).operations.length, 0);
  const again = await ops.create(exhausted.s.id, 'build', exhausted.payload);
  assert.notEqual(again, exhausted.id, 'Asking again after exhaustion starts a fresh operation.');
  assert.equal(await ops.create(exhausted.s.id, 'build', exhausted.payload), again, 'A live retry is reused.');
  const retried = await ops.claim(exhausted.s.id, again, second); assert.ok(retried.payload); await submit({ ...exhausted, id: again }, retried, second);

  const readiness = await fixture();
  await assert.rejects(ops.claim(readiness.s.id, readiness.id, { ...first, available: false }), /responsive/);
  assert.equal((await ops.claim(readiness.s.id, readiness.id, { ...first, capabilities: ['inspect'] })).status, 'waiting for browser');
  const readyAssignment = await ops.claim(readiness.s.id, readiness.id, first);
  assert.equal((await ops.observe(readiness.s.id)).operations.length, 0, 'Busy work does not cause other observers to query D1.');
  await submit(readiness, readyAssignment);

  const uploadId = await ops.create(completed.s.id, 'inspect', { ...payload, frames: [2] }, true);
  const uploader = await ops.claim(completed.s.id, uploadId, second);
  // Revoke project authority during the asynchronous upload, after its initial authorization read.
  const duringCompletion = (after: (upload: any) => Promise<void>) => new Proxy(bucket, { get(target, key) {
    if (key === 'createMultipartUpload') return async (...args: any[]) => new Proxy(await (target.createMultipartUpload as any)(...args), { get(upload, method) {
      if (method === 'complete') return async (...parts: any[]) => { const result = await upload.complete(...parts); await after(upload); return result; };
      const value = Reflect.get(upload, method); return typeof value === 'function' ? value.bind(upload) : value;
    } });
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  const revokingBucket = duringCompletion(async () => { await db.prepare("UPDATE projects SET execution_revoked_at = 'deleted during upload' WHERE id = ?").bind(completed.s.projectId).run(); });
  await reject(new BrowserOperations(db, revokingBucket, 'alice', () => time).upload(completed.s.id, uploadId, 0, second.executorId, uploader.attempt, png));
  // Only this disposable test clears its simulated fence so later assertions can inspect retained bytes.
  await db.prepare('UPDATE projects SET execution_revoked_at = NULL WHERE id = ?').bind(completed.s.projectId).run();

  const producingId = await ops.create(completed.s.id, 'inspect', { ...payload, frames: [3] }, true);
  const producing = await ops.claim(completed.s.id, producingId, first);
  assert.ok(producing.payload);
  const slowBucket = duringCompletion(async upload => { time += 90_000_000; await BrowserOperations.cleanup(db, bucket, time); assert.ok(await bucket.head(upload.key), 'Independent cleanup protects a live producer'); });
  await reject(new BrowserOperations(db, slowBucket, 'alice', () => time).upload(completed.s.id, producingId, 0, first.executorId, producing.attempt, png));
  await BrowserOperations.cleanup(db, bucket, time);
  assert.equal((await bucket.list({ prefix: `browser-operations/${producingId}/` })).objects.length, 0, 'Quiescent unaccepted residue can now be reclaimed.');

  const idle = await fixture();
  reset();
  for (let i = 0; i < 6; i++) { const response = await ops.observe(idle.s.id); metrics.payloadBytes += Buffer.byteLength(JSON.stringify(response)); }
  assert.equal(metrics.sql, 0); console.log('idle minute / 6 requests', JSON.stringify(metrics));
  reset();
  await assert.rejects(ops.wait(idle.id, idle.s.id), /is queued and no browser executor has picked it up yet.*Call the same tool again/);
  assert.equal(metrics.sql, 2, 'One bounded reconciliation, no database polling while waiting.');
  assert.equal(metrics.r2, executorTiming.waitObservations);
  assert.equal((await db.prepare('SELECT status FROM browser_operations WHERE id = ?').bind(idle.id).first()).status, 'pending');
  console.log('60 second wait', JSON.stringify(metrics));

  assert.equal(await ops.create(idle.s.id, 'build', idle.payload), idle.id, 'Retry preserves the original request identity.');

  const expiry = await fixture(), expiring = await ops.claim(expiry.s.id, expiry.id, first);
  time += executorTiming.deadlineMs + 1;
  await reject(submit(expiry, expiring));
  await bucket.put(`browser-operations/${expiry.id}/unaccepted/0`, 'residue');
  const before = await db.prepare('SELECT COUNT(*) count FROM source_snapshots').first();
  reset();
  await BrowserOperations.cleanup(measured, measuredBucket, time + 86_400_001);
  console.log('independent expired cleanup batch', JSON.stringify(metrics));
  await BrowserOperations.cleanup(db, bucket, time + 86_400_001);
  assert.equal((await db.prepare('SELECT status FROM browser_operations WHERE id = ?').bind(expiry.id).first()).status, 'interrupted');
  assert.equal(await bucket.head(`browser-operations/${expiry.id}/unaccepted/0`), null);
  // The idle request expired without any executor claiming it: report that, not executor losses (seen 1 Dec 2026).
  assert.equal((await db.prepare('SELECT status, attempts FROM browser_operations WHERE id = ?').bind(idle.id).first()).status, 'interrupted');
  await assert.rejects(ops.wait(idle.id, idle.s.id), /expired before any browser executor picked it up/);
  await assert.rejects(ops.wait(expiry.id, expiry.s.id), /repeated executor losses|expired before/);
  assert.deepEqual(await db.prepare('SELECT COUNT(*) count FROM source_snapshots').first(), before);
  await assert.rejects(ops.result(completed.s.id, inspection), /expired/, 'New transient pixels expire while receipts survive.');
  assert.ok(await db.prepare('SELECT result FROM browser_operations WHERE id = ?').bind(inspection).first());
  const scheduled = await runtime.dispatchFetch('https://local.test/cdn-cgi/handler/scheduled');
  assert.equal(scheduled.status, 200, await scheduled.text());
  console.log('Executor checks passed: races, bounded liveness/reconnect/reassignment, stale/duplicate results, cancellation, supersession, revocation/Delete fence, terminal inspection, independent idempotent cleanup and idle D1 bounds.');
} finally { await runtime.dispose(); await rm(root, { recursive: true, force: true }); }
