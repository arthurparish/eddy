import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { build } from 'esbuild';
import { syntheticDocument } from '../tests/synthetic';
// @ts-expect-error Disposable local runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'eddy-activity-'));
let runtime: any;
try {
  runtime = await sitesRuntime(path.join(directory, 'data'));
  await build({ stdin: { contents: 'export { BrowserOperations } from "./sites-worker/browserOperations"; export { BrowserActivity, activityTiming } from "./sites-worker/browserActivity"; export { default as worker } from "./sites-worker/index";', resolveDir: process.cwd(), loader: 'ts' }, outfile: path.join(directory, 'operations.mjs'), bundle: true, platform: 'node', format: 'esm', loader: { '.png': 'dataurl' }, plugins: [{ name: 'resources', setup(p) {
    p.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'resources', namespace: 'test' }));
    p.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const contract="",documentTypes="",documentDeclarations=[];' }));
  } }] });
  const { BrowserOperations, BrowserActivity, activityTiming, worker } = await import('file:///' + path.join(directory, 'operations.mjs').replaceAll('\\', '/'));
  const db = await runtime.getD1Database('DB'), bucket = await runtime.getR2Bucket('BUCKET');
  const ops = new BrowserOperations(db, bucket, 'alice');
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const executor = { executorId: 'a'.repeat(32), capabilities: ['inspect'], available: true };
  const api = async (route: string, data?: unknown, token?: string) => {
    const response = await runtime.dispatchFetch('https://local.test/api/composition/' + route, { method: data === undefined ? 'GET' : 'POST', headers: { Origin: 'https://local.test', 'Content-Type': 'application/json', 'oai-authenticated-user-email': 'alice@example.test', ...(token ? { 'x-composition-claim': token } : {}) }, body: data === undefined ? undefined : JSON.stringify(data) });
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
  };
  const fixture = async () => {
    const session = await api('sessions', { title: 'Activity recovery', request: 'Synthetic transport', requestId: crypto.randomUUID() });
    const claimed = await api(`sessions/${session.id}/claim`, {});
    const source = await api(`sessions/${session.id}/source?observer=1`);
    const built = await api(`sessions/${session.id}/build`, { expectedVersion: claimed.session.version, sourceRevision: source.revision, sourceHash: source.hash, document: syntheticDocument(session.projectId) }, claimed.claimToken);
    const id = await ops.create(session.id, 'inspect', { document: built.build.document, frames: [0], buildId: built.build.id, sourceHash: built.build.sourceHash, documentHash: built.build.documentHash });
    const assignment = await ops.claim(session.id, id, executor);
    return { session, id, assignment };
  };
  const counter = async (id: string) => (await db.prepare('SELECT active_uploads FROM browser_operations WHERE id = ?').bind(id).first()).active_uploads;
  const faultDb = (match: string, after: boolean, failures = 1) => new Proxy(db, { get(target, key) {
    if (key === 'prepare') return (sql: string) => {
      const wrap = (statement: any): any => new Proxy(statement, { get(s, method) {
        if (method === 'bind') return (...values: any[]) => wrap(s.bind(...values));
        if (method === 'run') return async () => {
          const fail = sql.includes(match) && failures-- > 0;
          if (fail && !after) throw new Error('Injected activity fault');
          const result = await s.run();
          if (fail && after) throw new Error('Injected activity fault');
          return result;
        };
        const value = Reflect.get(s, method); return typeof value === 'function' ? value.bind(s) : value;
      } });
      return wrap(target.prepare(sql));
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  const upload = (f: any, store = ops, read = async () => png) => store.upload(f.session.id, f.id, 0, executor.executorId, f.assignment.attempt, read);
  const submit = (f: any, image: any) => ops.submit(f.session.id, f.id, { executorId: executor.executorId, attempt: f.assignment.attempt, images: [image] });
  const finished = async () => { const f = await fixture(), image = await upload(f); await submit(f, image); return { ...f, image }; };
  const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };
  const multipartBucket = (override: (upload: any) => any) => new Proxy(bucket, { get(target, key) {
    if (key === 'createMultipartUpload') return async (...args: any[]) => override(await target.createMultipartUpload(...args));
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  const checkedCounter = async (id: string, expected: number) => {
    const row = await db.prepare("SELECT active_uploads, (SELECT COUNT(*) FROM json_each(payload, '$.activities')) holders FROM browser_operations WHERE id = ?").bind(id).first();
    assert.equal(row.active_uploads, expected); assert.equal(row.holders, expected);
  };

  const lostAcquire = await fixture();
  const image = await upload(lostAcquire, new BrowserOperations(faultDb('active_uploads = active_uploads + 1', true), bucket, 'alice'), async () => { await checkedCounter(lostAcquire.id, 1); return png; });
  assert.ok(await bucket.head(image.key));
  assert.equal(await counter(lostAcquire.id), 0, 'A lost acquisition acknowledgement must reconcile and release its exact activity.');
  await upload(lostAcquire);
  console.log('PASS accepted increment / lost acknowledgement: exact recovery, zero leaked counter, later upload succeeds');

  for (const after of [false, true]) {
    const f = await fixture();
    await upload(f, new BrowserOperations(faultDb('active_uploads = active_uploads - 1', after), bucket, 'alice'));
    await checkedCounter(f.id, 0); await upload(f);
    console.log(`PASS release ${after ? 'committed with lost acknowledgement' : 'failed before commit'}: idempotent retry and later upload`);
  }

  for (const legacy of [false, true]) {
    const leaked = await fixture();
    if (legacy) await db.prepare("UPDATE browser_operations SET payload = json_remove(payload, '$.transportVersion') WHERE id = ?").bind(leaked.id).run();
    const retainedImage = await upload(leaked, new BrowserOperations(faultDb('active_uploads = active_uploads - 1', false, 2), bucket, 'alice'));
    await checkedCounter(leaked.id, 1); assert.ok(await bucket.head(retainedImage.key), 'Release failure must not turn a completed upload into failure.');
    await BrowserActivity.recover(db, bucket, Date.now() + activityTiming.leaseMs + 1, leaked.id);
    await checkedCounter(leaked.id, 0); await upload(leaked);
  }
  console.log('PASS sustained release failure in compact / legacy payloads: expiry recovery preserves completed bytes and unblocks later uploads');

  const cancelled = await fixture(); let sent = false;
  const request = new Request(`https://local.test/api/composition/sessions/${cancelled.session.id}/operation/${cancelled.id}/frames/0`, {
    method: 'PUT', headers: { Origin: 'https://local.test', 'Content-Type': 'image/png', 'oai-authenticated-user-email': 'alice@example.test', 'x-executor-id': executor.executorId, 'x-executor-attempt': cancelled.assignment.attempt },
    body: new ReadableStream({ pull(controller) { if (sent) controller.error(new Error('Cancelled HTTP body')); else { sent = true; controller.enqueue(png); } } }), duplex: 'half',
  } as RequestInit);
  const cancelledResult = await worker.fetch(request, { DB: db, BUCKET: bucket, SITE_USER_MAP: '{"alice@example.test":"alice"}' });
  assert.equal(cancelledResult.status, 503);
  await checkedCounter(cancelled.id, 0); await upload(cancelled);
  console.log('PASS cancelled HTTP upload body: durable release and later upload');

  const consuming = await finished();
  const response = await ops.inspectionResponse(consuming.session.id, consuming.id, 1, {});
  const reader = response.body!.getReader(); await reader.read(); await reader.read();
  await checkedCounter(consuming.id, 1);
  await BrowserOperations.cleanup(db, bucket, Date.now() + 90_000_000);
  await checkedCounter(consuming.id, 1); assert.ok(await bucket.head(consuming.image.key), 'Live consumer pixels must remain protected.');
  await reader.cancel(); await checkedCounter(consuming.id, 0);
  console.log('PASS live response consumer protected from cleanup, cancellation releases it');

  for (const after of [false, true]) {
    const f = await finished();
    const response = await new BrowserOperations(faultDb('active_uploads = active_uploads - 1', after, after ? 1 : 2), bucket, 'alice').inspectionResponse(f.session.id, f.id, 1, {});
    assert.equal((await response.json()).result.content.at(-1).data, Buffer.from(png).toString('base64'));
    await checkedCounter(f.id, after ? 0 : 1);
    await BrowserActivity.recover(db, bucket, Date.now() + activityTiming.leaseMs + 1, f.id);
    await checkedCounter(f.id, 0);
    await (await ops.inspectionResponse(f.session.id, f.id, 2, {})).body!.cancel();
    await checkedCounter(f.id, 0);
  }
  console.log('PASS consumer release failure / lost acknowledgement: valid JSON preserved, expiry recovery and later consumers');

  const abandonedConsumer = await finished(); let consumerClock = Date.now();
  const abandonedResponse = await new BrowserOperations(db, bucket, 'alice', undefined, undefined, () => consumerClock).inspectionResponse(abandonedConsumer.session.id, abandonedConsumer.id, 1, {});
  const abandonedReader = abandonedResponse.body!.getReader(); await abandonedReader.read();
  consumerClock += activityTiming.leaseMs + 1;
  await BrowserOperations.cleanup(db, bucket, Date.now() + 90_000_000, consumerClock);
  await checkedCounter(abandonedConsumer.id, 0); assert.equal(await bucket.head(abandonedConsumer.image.key), null);
  await assert.rejects(async () => { while (!(await abandonedReader.read()).done) { /* Drain already queued chunks to reach the expiry fence. */ } }, /expired/);
  await checkedCounter(abandonedConsumer.id, 0);
  console.log('PASS abandoned consumer: expiry fences further output and cleanup converges without double release');

  const duplicate = await finished(); let clock = Date.now();
  const acquire = (database = db) => BrowserActivity.acquire(database, bucket, duplicate.id, 'alice', "status = 'done' AND cleaned = 0", [], () => clock);
  const a = await acquire(), b = await acquire(); await checkedCounter(duplicate.id, 2);
  await Promise.all([a.release(), a.release()]); await checkedCounter(duplicate.id, 1);
  clock += activityTiming.leaseMs - 1;
  const renewal = await BrowserActivity.acquire(faultDb('SET payload = json_set(payload, ?, ?)', false), bucket, duplicate.id, 'alice', "status = 'done' AND cleaned = 0", [], () => clock);
  await b.renew(); clock += 2;
  await BrowserActivity.recover(db, bucket, clock, duplicate.id); await checkedCounter(duplicate.id, 2);
  clock += 1000; await renewal.renew(); // A failed renewal must confirm the new deadline, not accept the old one.
  const stored = await db.prepare('SELECT json_extract(payload, ?) until FROM browser_operations WHERE id = ?').bind(`$.activities."${renewal.id}".until`, duplicate.id).first();
  assert.equal(stored.until, clock + activityTiming.leaseMs);
  await renewal.release(); await b.release(); await a.release(); await checkedCounter(duplicate.id, 0);
  console.log('PASS duplicate release leaves other holders intact, renewal protects beyond original expiry and retries a failed deadline update');

  const heartbeatHolder = await BrowserActivity.acquire(faultDb('SET payload = json_set(payload, ?, ?)', false, 2), bucket, duplicate.id, 'alice', "status = 'done' AND cleaned = 0", [], () => clock);
  clock += 1000; await heartbeatHolder.heartbeat();
  assert.equal(heartbeatHolder.signal.aborted, false, 'Transient renewal failures must preserve an acknowledged live lease.');
  heartbeatHolder.check(); await checkedCounter(duplicate.id, 1);
  await heartbeatHolder.heartbeat(); await heartbeatHolder.release(); await checkedCounter(duplicate.id, 0);

  let renewing = deferred(), resumeRenewal = deferred(), waiting = false;
  const stalledDb = new Proxy(db, { get(target, key) {
    if (key === 'prepare') return (sql: string) => {
      const wrap = (statement: any): any => new Proxy(statement, { get(s, method) {
        if (method === 'bind') return (...values: any[]) => wrap(s.bind(...values));
        if (method === 'run' && sql.includes('SET payload = json_set(payload, ?, ?)')) return async () => {
          if (!waiting) { waiting = true; renewing.resolve(); await resumeRenewal.promise; } return s.run();
        };
        const value = Reflect.get(s, method); return typeof value === 'function' ? value.bind(s) : value;
      } });
      return wrap(target.prepare(sql));
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  const stalledHolder = await acquire(stalledDb); clock += 1000;
  const pendingRenewal = stalledHolder.heartbeat(); await renewing.promise;
  clock += activityTiming.leaseMs + 1; await stalledHolder.heartbeat();
  assert.equal(stalledHolder.signal.aborted, true, 'A pending renewal must not stop expiry from cancelling transport.');
  await BrowserActivity.recover(db, bucket, clock, duplicate.id); await checkedCounter(duplicate.id, 0);
  resumeRenewal.resolve(); await pendingRenewal; await stalledHolder.release(); await checkedCounter(duplicate.id, 0);
  console.log('PASS transient heartbeat failure preserves live lease; stalled renewal cannot prevent expiry or resurrect a recovered holder');

  waiting = false; renewing = deferred(); resumeRenewal = deferred();
  const orderedHolder = await acquire(stalledDb);
  const olderRenewal = orderedHolder.renew(); await renewing.promise;
  clock += 1000; await orderedHolder.renew();
  resumeRenewal.resolve(); await olderRenewal;
  const deadline = await db.prepare('SELECT json_extract(payload, ?) until FROM browser_operations WHERE id = ?').bind(`$.activities."${orderedHolder.id}".until`, duplicate.id).first();
  assert.equal(deadline.until, clock + activityTiming.leaseMs, 'A delayed older renewal must not shorten a newer acknowledged lease.');
  clock += activityTiming.leaseMs - 1;
  await BrowserActivity.recover(db, bucket, clock, duplicate.id); await checkedCounter(duplicate.id, 1);
  orderedHolder.check(); await orderedHolder.release(); await checkedCounter(duplicate.id, 0);
  console.log('PASS out-of-order renewal cannot shorten a live lease or cause premature recovery');

  const live = await fixture(), written = deferred(), unblock = deferred(); let liveKey = '';
  const slow = multipartBucket(u => new Proxy(u, { get(target, key) {
    if (key === 'complete') return async (...args: any[]) => { const result = await target.complete(...args); liveKey = target.key; written.resolve(); await unblock.promise; return result; };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } }));
  const pending = assert.rejects(upload(live, new BrowserOperations(db, slow, 'alice')), /authority/);
  await written.promise; await BrowserOperations.cleanup(db, bucket, Date.now() + 90_000_000);
  await checkedCounter(live.id, 1); assert.ok(await bucket.head(liveKey), 'Independent cleanup must not delete a real in-flight upload.');
  unblock.resolve(); await pending; await checkedCounter(live.id, 0);
  await BrowserOperations.cleanup(db, bucket, Date.now() + 90_000_000); assert.equal(await bucket.head(liveKey), null);
  console.log('PASS real in-flight R2 completion acknowledgement protected, quiescent residue reclaimed');

  const abandoned = await fixture(), completing = deferred(), delayed = deferred(); clock = Date.now(); let lateKey = '';
  const delayedBucket = multipartBucket(u => new Proxy(u, { get(target, key) {
    if (key === 'complete') return async (...args: any[]) => { lateKey = target.key; completing.resolve(); await delayed.promise; return target.complete(...args); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } }));
  const late = assert.rejects(upload(abandoned, new BrowserOperations(db, delayedBucket, 'alice', undefined, undefined, () => clock)), /upload|expired/i);
  await completing.promise; await checkedCounter(abandoned.id, 1);
  await BrowserOperations.cleanup(db, bucket, Date.now() + 90_000_000, clock); await checkedCounter(abandoned.id, 1);
  clock += activityTiming.leaseMs + 1;
  const abortFailure = new Proxy(bucket, { get(target, key) {
    if (key === 'resumeMultipartUpload') return () => ({ abort: async () => { throw new Error('Abort unavailable'); } });
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  await BrowserOperations.cleanup(db, abortFailure, Date.now() + 90_000_000, clock); await checkedCounter(abandoned.id, 1);
  assert.equal((await db.prepare('SELECT active FROM asset_transfers WHERE operation_id=?').bind(abandoned.id).first()).active, 1, 'Uncertain remote abort must keep its storage transfer active.');
  await BrowserOperations.cleanup(db, bucket, Date.now() + 90_000_000, clock); await checkedCounter(abandoned.id, 0);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM asset_transfers WHERE operation_id=?').bind(abandoned.id).first()).n, 0, 'Recovered activity must also release its abandoned transfer and quota reservation.');
  delayed.resolve(); await late; assert.equal(await bucket.head(lateKey), null, 'A delayed remote completion must not recreate content after cleanup.');
  await checkedCounter(abandoned.id, 0);
  console.log('PASS abandoned upload: abort failure holds counter, retry fences remote completion before cleanup and no late object appears');

  const lostAbort = await fixture();
  const uncertainAbort = multipartBucket(u => new Proxy(u, { get(target, key) {
    if (key === 'uploadPart') return async () => { throw new Error('Injected part failure'); };
    if (key === 'abort') return async () => { await target.abort(); throw new Error('Lost abort acknowledgement'); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } }));
  await assert.rejects(upload(lostAbort, new BrowserOperations(db, uncertainAbort, 'alice')), /Injected part failure/);
  await checkedCounter(lostAbort.id, 1);
  await BrowserActivity.recover(db, bucket, Date.now() + activityTiming.leaseMs + 1, lostAbort.id);
  await checkedCounter(lostAbort.id, 0); await upload(lostAbort);
  console.log('PASS accepted remote abort / lost acknowledgement: conservative hold and idempotent recovery unblock later uploads');

  const staleReceipt = await fixture(); let receiptClock = Date.now();
  const lateReceiptDb = new Proxy(db, { get(target, key) {
    if (key === 'prepare') return (sql: string) => {
      const wrap = (statement: any): any => new Proxy(statement, { get(s, method) {
        if (method === 'bind') return (...values: any[]) => wrap(s.bind(...values));
        if (method === 'first' && sql.startsWith("SELECT id FROM browser_operations WHERE id = ? AND status = 'claimed'")) return async () => {
          const accepted = await s.first(); receiptClock += activityTiming.leaseMs + 1;
          await BrowserActivity.recover(db, bucket, receiptClock, staleReceipt.id); return accepted;
        };
        const value = Reflect.get(s, method); return typeof value === 'function' ? value.bind(s) : value;
      } });
      return wrap(target.prepare(sql));
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  await assert.rejects(upload(staleReceipt, new BrowserOperations(lateReceiptDb, bucket, 'alice', undefined, undefined, () => receiptClock)), /expired/);
  await checkedCounter(staleReceipt.id, 0); await upload(staleReceipt);
  console.log('PASS delayed final D1 reply cannot return a reference from an expired activity; later upload works');

  const atCapacity = await fixture();
  await db.prepare("INSERT INTO storage_limits(scope,id,retained_bytes,evidence) VALUES('project',?,0,'Disposable integration boundary')").bind(atCapacity.session.projectId).run();
  await assert.rejects(upload(atCapacity), (error: any) => error.status === 429, 'Activity admission must retain the native quota error.');
  await checkedCounter(atCapacity.id, 0);
  await db.prepare('DELETE FROM storage_limits WHERE id=?').bind(atCapacity.session.projectId).run();
  const deleting = await fixture(); clock = Date.now();
  const held = await BrowserActivity.acquire(db, bucket, deleting.id, 'alice', "status='claimed'", [], () => clock);
  await db.prepare('UPDATE store_maintenance SET reclamation_enabled=1 WHERE id=1').run();
  const deletion = await worker.fetch(new Request(`https://local.test/api/projects/${deleting.session.projectId}/delete`, {
    method: 'POST', headers: { Origin: 'https://local.test', 'Content-Type': 'application/json', 'oai-authenticated-user-email': 'alice@example.test' }, body: JSON.stringify({ confirmation: deleting.session.projectId }),
  }), { DB: db, BUCKET: bucket, SITE_USER_MAP: '{"alice@example.test":"alice"}' });
  assert.equal(deletion.status, 200);
  assert.ok(await db.prepare('SELECT id FROM projects WHERE id=?').bind(deleting.session.projectId).first(), 'Delete must wait for a genuinely active holder.');
  clock += activityTiming.leaseMs + 1;
  await BrowserOperations.cleanup(db, bucket, Date.now(), clock);
  await worker.scheduled({}, { DB: db, BUCKET: bucket });
  assert.equal(await db.prepare('SELECT id FROM projects WHERE id=?').bind(deleting.session.projectId).first(), null, 'Abandoned holder must not permanently block Delete.');
  assert.equal((await db.prepare('SELECT state FROM project_deletions WHERE project_id=?').bind(deleting.session.projectId).first()).state, 'complete');
  await assert.rejects(upload(deleting), /not found/); await held.release();
  console.log('PASS integrated quota rejection, active Delete protection, abandoned holder reclamation and late-write fence');

  const unknown = await fixture(); await db.prepare('UPDATE browser_operations SET active_uploads = 1 WHERE id = ?').bind(unknown.id).run();
  await BrowserOperations.cleanup(db, bucket, Date.now() + 90_000_000, clock + activityTiming.leaseMs);
  assert.equal(await counter(unknown.id), 1, 'Unknown pre-upgrade activity must never be guessed inactive.');
  const invalid = await db.prepare("SELECT id FROM browser_operations WHERE active_uploads < 0 OR (json_extract(payload, '$.activityVersion') = 1 AND active_uploads != (SELECT COUNT(*) FROM json_each(payload, '$.activities')))").all();
  assert.equal(invalid.results.length, 0);
  console.log('PASS unknown legacy holder retained; all identified counters nonnegative and exactly match durable holder counts');
} finally {
  await runtime?.dispose();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep + 'eddy-activity-'));
  await rm(resolved, { recursive: true, force: true });
}
