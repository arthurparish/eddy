import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { syntheticDocument } from '../tests/synthetic';
// @ts-expect-error Disposable local runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'eddy-partial-failure-'));
let runtime: any;
try {
  runtime = await sitesRuntime(path.join(directory, 'data'));
  await build({ stdin: { contents: 'export { BenchmarkStore } from "./sites-worker/benchmarkStore"; export { CompositionSessionStore, hash } from "./sites-worker/sessionStore"; export { BrowserOperations } from "./sites-worker/browserOperations"; export { callMcpTool } from "./sites-worker/mcp";', resolveDir: process.cwd(), loader: 'ts' }, outfile: path.join(directory, 'stores.mjs'), bundle: true, platform: 'node', format: 'esm', loader: { '.png': 'base64' }, plugins: [{ name: 'resources', setup(p) {
    p.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'resources', namespace: 'test' }));
    p.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const contract="",documentTypes="",documentDeclarations=[];' }));
  } }] });
  const { BenchmarkStore, CompositionSessionStore, BrowserOperations, callMcpTool, hash } = await import('file:///' + path.join(directory, 'stores.mjs').replaceAll('\\', '/'));
  const db = await runtime.getD1Database('DB'), bucket = await runtime.getR2Bucket('BUCKET');
  const proxy = (target: any, methods: Record<string, (...args: any[]) => any>) => new Proxy(target, { get(object, key) {
    if (typeof key === 'string' && methods[key]) return methods[key];
    const value = Reflect.get(object, key); return typeof value === 'function' ? value.bind(object) : value;
  } });
  const benchmarks = new BenchmarkStore(db, bucket, 'alice');
  const sessions = new CompositionSessionStore(db, bucket, 'alice');
  const injected = () => { throw new Error('Injected fault'); };
  const faultDb = (fault: { batchAt?: number; beforeBatch?: boolean; afterBatch?: boolean; statement?: string; statementAt?: number; afterStatement?: boolean }) => {
    const raw = new WeakMap();
    let statementCalls = 0;
    const wrap = (statement: any, sql: string): any => {
      const result: any = { bind: (...args: any[]) => wrap(statement.bind(...args), sql) };
      for (const method of ['run', 'all', 'first']) result[method] = async (...args: any[]) => {
        const fail = fault.statement && sql.includes(fault.statement) && statementCalls++ === (fault.statementAt ?? 0);
        if (fail && !fault.afterStatement) injected();
        const value = await statement[method](...args);
        if (fail && fault.afterStatement) injected();
        return value;
      };
      raw.set(result, statement); return result;
    };
    return proxy(db, {
      prepare: (sql: string) => wrap(db.prepare(sql), sql),
      batch: async (statements: any[]) => {
        if (fault.beforeBatch) injected();
        const actual = statements.map(statement => raw.get(statement) ?? statement);
        // Force a real SQLite transaction failure at the selected statement boundary, including after the last mutation.
        if (fault.batchAt !== undefined) actual.splice(fault.batchAt, 0, db.prepare("SELECT json('Injected invalid JSON')"));
        const result = await db.batch(actual);
        if (fault.afterBatch) injected();
        return result;
      },
    });
  };
  const fixture = async (disposable = true) => {
    const campaign = await benchmarks.create({ name: 'Synthetic H01', type: 'generation', cases: ['archive-card'], repeats: 1, disposable });
    const run = campaign.runs[0];
    const asset = await db.prepare('SELECT id FROM assets WHERE project_id = ?').bind(run.project_id).first();
    const key = `${run.project_id}/${asset.id}`;
    const original = new Uint8Array(await (await bucket.get(key))!.arrayBuffer());
    const extra = crypto.randomUUID(), operation = crypto.randomUUID();
    await bucket.put(`${run.project_id}/${extra}`, original);
    await db.prepare('INSERT INTO assets (id, project_id, filename, content_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(extra, run.project_id, 'synthetic.png', 'image/png', original.length, new Date().toISOString()).run();
    const images = [`browser-operations/${operation}/accepted/0`, `browser-operations/${operation}/unaccepted/0`];
    await db.prepare("INSERT INTO browser_operations (id, session_id, owner_id, kind, payload, status, result, expires_at) VALUES (?, ?, 'alice', 'inspect', '{}', 'done', ?, ?)")
      .bind(operation, run.session_id, JSON.stringify({ images: [{ key: images[0] }] }), Date.now() + 60_000).run();
    const hints = [`executor-state/alice/${run.session_id}`, `executor-signals/alice/${run.session_id}/${operation}`, `executor-outcomes/alice/${operation}`];
    for (const object of [...images, ...hints]) await bucket.put(object, original);
    const keys = [key, `${run.project_id}/${extra}`, ...images, ...hints];
    return { campaign, run, operation, keys, original };
  };
  const receipt = (id: string) => db.prepare('SELECT * FROM benchmark_deletions WHERE id = ?').bind(id).first();
  const fingerprint = async (key: string) => { const object = await bucket.get(key); return object ? hash(Buffer.from(await object.arrayBuffer()).toString('base64')) : null; };
  const intact = async (f: any) => {
    assert.ok(await db.prepare('SELECT id FROM benchmark_runs WHERE id = ?').bind(f.run.id).first());
    assert.ok(await db.prepare('SELECT id FROM projects WHERE id = ?').bind(f.run.project_id).first());
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM assets WHERE project_id = ?').bind(f.run.project_id).first()).n, 2);
    const expected = await hash(Buffer.from(f.original).toString('base64'));
    for (const key of f.keys) assert.equal(await fingerprint(key), expected, 'Retained metadata must retain original media.');
  };
  const converge = async (f: any) => {
    for (let attempt = 0; attempt < 3; attempt++) assert.deepEqual(await benchmarks.deleteRun(f.run.id), { deleted: true });
    assert.equal((await receipt(f.run.id)).state, 'complete');
    assert.equal(await db.prepare('SELECT id FROM projects WHERE id = ?').bind(f.run.project_id).first(), null);
    for (const key of f.keys) assert.equal(await bucket.head(key), null);
    assert.equal(await db.prepare('SELECT session_id FROM session_summaries WHERE session_id = ?').bind(f.run.session_id).first(), null);
    await assert.rejects(new BenchmarkStore(db, bucket, 'bob').deleteRun(f.run.id), /not found/);
  };
  let cases = 0;
  const newSession = () => sessions.create({ title: 'H02', request: 'Synthetic authoring claim', requestId: crypto.randomUUID() });
  if (!process.argv.includes('--browser-only')) {
  // H01: all transactional boundaries roll back intent and metadata together; bytes have not been touched.
  for (const fault of [{ beforeBatch: true }, ...Array.from({ length: 12 }, (_, batchAt) => ({ batchAt }))]) {
    const f = await fixture();
    await assert.rejects(new BenchmarkStore(faultDb(fault), bucket, 'alice').deleteRun(f.run.id), /Injected|malformed JSON/);
    assert.equal(await receipt(f.run.id), null);
    await intact(f); await converge(f); cases++;
  }
  const committed = await fixture();
  await assert.rejects(new BenchmarkStore(faultDb({ afterBatch: true }), bucket, 'alice').deleteRun(committed.run.id), /Injected/);
  assert.equal((await receipt(committed.run.id)).state, 'pending');
  assert.equal(await db.prepare('SELECT id FROM projects WHERE id = ?').bind(committed.run.project_id).first(), null);
  assert.ok(await bucket.head(committed.keys[0]), 'Lost D1 acknowledgement must not start reclamation.');
  await converge(committed); cases++;
  for (const afterStatement of [false, true]) {
    const f = await fixture();
    await assert.rejects(new BenchmarkStore(faultDb({ statement: 'SELECT * FROM benchmark_deletions', statementAt: 1, afterStatement }), bucket, 'alice').deleteRun(f.run.id), /Injected/);
    assert.equal((await receipt(f.run.id)).state, 'pending');
    assert.ok(await bucket.head(f.keys[0]), 'An uncertain receipt read cannot authorize R2 deletion.');
    await converge(f); cases++;
  }
  console.log('H01 D1 transaction boundaries and lost acknowledgement passed.');
  // H01: failures before/after each R2 delete, including ambiguous successful deletes and partial media cleanup.
  for (const after of [false, true]) for (let boundary = 0; boundary < 6; boundary++) {
    const f = await fixture(); let calls = 0;
    const failed = proxy(bucket, { delete: async (...args: any[]) => {
      const fail = calls++ === boundary;
      if (fail && !after) injected();
      const result = await bucket.delete(...args);
      if (fail && after) injected();
      return result;
    } });
    await assert.rejects(new BenchmarkStore(db, failed, 'alice').deleteRun(f.run.id), /Injected/);
    assert.equal((await receipt(f.run.id)).state, 'pending');
    assert.equal(await db.prepare('SELECT id FROM projects WHERE id = ?').bind(f.run.project_id).first(), null);
    await assert.rejects(new BenchmarkStore(db, failed, 'bob').deleteRun(f.run.id), /not found/);
    await converge(f); cases++;
  }
  for (const after of [false, true]) {
    const f = await fixture();
    const failed = proxy(bucket, { list: async (...args: any[]) => { if (!after) injected(); const result = await bucket.list(...args); injected(); return result; } });
    await assert.rejects(new BenchmarkStore(db, failed, 'alice').deleteRun(f.run.id), /Injected/);
    assert.equal((await receipt(f.run.id)).state, 'pending'); await converge(f); cases++;
  }
  for (const afterStatement of [false, true]) {
    const f = await fixture();
    await assert.rejects(new BenchmarkStore(faultDb({ statement: 'UPDATE benchmark_deletions', afterStatement }), bucket, 'alice').deleteRun(f.run.id), /Injected/);
    assert.equal((await receipt(f.run.id)).state, afterStatement ? 'complete' : 'pending');
    for (const key of f.keys) assert.equal(await bucket.head(key), null);
    await converge(f); cases++;
  }
  // Campaign retry must find removed runs with pending receipts, then retain its own idempotent completion receipt.
  const campaignRetry = await fixture();
  await assert.rejects(new BenchmarkStore(db, proxy(bucket, { delete: injected }), 'alice').deleteCampaign(campaignRetry.campaign.id), /Injected/);
  assert.equal((await receipt(campaignRetry.run.id)).state, 'pending');
  for (let i = 0; i < 3; i++) assert.deepEqual(await benchmarks.deleteCampaign(campaignRetry.campaign.id), { deleted: true });
  await converge(campaignRetry); cases++;
  const campaignAck = await fixture(); await converge(campaignAck);
  await assert.rejects(new BenchmarkStore(faultDb({ afterBatch: true }), bucket, 'alice').deleteCampaign(campaignAck.campaign.id), /Injected/);
  assert.deepEqual(await benchmarks.deleteCampaign(campaignAck.campaign.id), { deleted: true }); cases++;
  for (let batchAt = 0; batchAt <= 2; batchAt++) {
    const f = await fixture(); await converge(f);
    await assert.rejects(new BenchmarkStore(faultDb({ batchAt }), bucket, 'alice').deleteCampaign(f.campaign.id), /malformed JSON/);
    assert.equal(await receipt(f.campaign.id), null);
    assert.deepEqual(await benchmarks.deleteCampaign(f.campaign.id), { deleted: true }); cases++;
  }
  console.log('H01 R2 failures, completion and campaign retries passed.');

  // Existing/unclassified benchmark evidence stays protected in every outcome, including evaluation and media.
  for (const status of ['pending', 'completed', 'cancelled']) {
    const f = await fixture(false);
    await db.prepare('UPDATE composition_sessions SET status = ? WHERE id = ?').bind(status, f.run.session_id).run();
    await db.prepare('UPDATE benchmark_runs SET evaluation_json = ? WHERE id = ?').bind('{"notes":"retained evidence"}', f.run.id).run();
    await assert.rejects(benchmarks.deleteRun(f.run.id), /evidence is protected/);
    await assert.rejects(benchmarks.deleteCampaign(f.campaign.id), /evidence is protected/);
    await intact(f); cases++;
  }
  const ordinary = await sessions.create({ title: 'Ordinary retained project', request: 'Keep this project' });
  await assert.rejects(benchmarks.deleteRun(ordinary.projectId), /not found/);
  const ordinaryLink = await fixture();
  const linkedRun = crypto.randomUUID();
  await db.prepare('INSERT INTO benchmark_runs (id, campaign_id, blind_id, brief_id, repeat, project_id, session_id) VALUES (?, ?, ?, ?, 2, ?, ?)').bind(linkedRun, ordinaryLink.campaign.id, 'ordinary-link', 'archive-card', ordinary.projectId, ordinary.id).run();
  await assert.rejects(benchmarks.deleteRun(linkedRun), /scope changed/);
  assert.ok(await sessions.get(ordinary.id), 'A benchmark association cannot authorize ordinary project deletion.'); cases++;
  for (const guard of ['owner', 'sibling-run', 'sibling-session', 'upload', 'assignment']) {
    const f = await fixture();
    if (guard === 'owner') await db.prepare("UPDATE projects SET owner_id = 'bob' WHERE id = ?").bind(f.run.project_id).run();
    if (guard === 'sibling-run') await db.prepare('INSERT INTO benchmark_runs (id, campaign_id, blind_id, brief_id, repeat, project_id, session_id) VALUES (?, ?, ?, ?, 2, ?, ?)').bind(crypto.randomUUID(), f.campaign.id, 'sibling', 'archive-card', f.run.project_id, f.run.session_id).run();
    if (guard === 'sibling-session') await db.prepare("INSERT INTO composition_sessions (id, project_id, status, version, lease_until, data, updated_at) VALUES (?, ?, 'cancelled', 1, 0, '{}', ?)").bind(crypto.randomUUID(), f.run.project_id, new Date().toISOString()).run();
    if (guard === 'upload') await db.prepare('UPDATE browser_operations SET active_uploads = 1 WHERE id = ?').bind(f.operation).run();
    if (guard === 'assignment') await db.prepare("UPDATE browser_operations SET status = 'claimed', lease_until = ? WHERE id = ?").bind(Date.now() + 60_000, f.operation).run();
    await assert.rejects(benchmarks.deleteRun(f.run.id), /scope changed|active producer/);
    await assert.rejects(new BenchmarkStore(db, bucket, 'bob').deleteRun(f.run.id), /not found/);
    await intact(f); assert.equal(await receipt(f.run.id), null); cases++;
  }
  assert.ok(await sessions.get(ordinary.id));
  const race = await fixture();
  await Promise.all([benchmarks.deleteRun(race.run.id), benchmarks.deleteRun(race.run.id)]); await converge(race); cases++;
  console.log('H01 evidence protection, ownership, producer and concurrent retry checks passed.');

  const requestId = () => crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  const notificationFailure = proxy(bucket, { put: async (...args: any[]) => { if (args[0].startsWith('executor-state/')) injected(); return bucket.put(...args); } });
  const faultySessions = new CompositionSessionStore(db, notificationFailure, 'alice');
  const recover = async (s: any, secret: string) => {
    const first = await sessions.claim(s.id, undefined, secret);
    for (let i = 0; i < 3; i++) {
      const retry = await sessions.claim(s.id, undefined, secret);
      assert.equal(retry.claimToken, first.claimToken); assert.equal(retry.session.version, first.session.version);
      assert.equal(retry.session.leaseUntil, first.session.leaseUntil, 'Reconciliation cannot extend a lease.');
    }
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM session_events WHERE session_id = ? AND event = 'claim'").bind(s.id).first()).n, 1);
    await assert.rejects(sessions.claim(s.id), /Another agent/);
    await assert.rejects(sessions.claim(s.id, undefined, requestId()), /Another agent/);
    await assert.rejects(new CompositionSessionStore(db, bucket, 'bob').claim(s.id, undefined, secret), /not found/);
    return first;
  };
  const wake = await newSession(), wakeSecret = requestId();
  const acknowledged = await faultySessions.claim(wake.id, undefined, wakeSecret);
  assert.ok(acknowledged.claimToken, 'Wake failure cannot hide an accepted claim.');
  assert.equal((await recover(wake, wakeSecret)).claimToken, acknowledged.claimToken); cases++;
  const lost = await newSession(), lostSecret = requestId();
  await sessions.claim(lost.id, undefined, lostSecret); // Discard the successful response, then retry without its token.
  await recover(lost, lostSecret); cases++;
  for (const fault of [{ beforeBatch: true }, { batchAt: 0 }, { batchAt: 1 }, { batchAt: 2 }, { afterBatch: true }]) {
    const s = await newSession(), secret = requestId();
    await assert.rejects(new CompositionSessionStore(faultDb(fault), bucket, 'alice').claim(s.id, undefined, secret), /Injected|malformed JSON/);
    assert.equal((await sessions.get(s.id)).status, fault.afterBatch ? 'active' : 'pending');
    await recover(s, secret); cases++;
  }
  const same = await newSession(), sameSecret = requestId();
  const simultaneous = await Promise.all([sessions.claim(same.id, undefined, sameSecret), sessions.claim(same.id, undefined, sameSecret)]);
  assert.equal(simultaneous[0].claimToken, simultaneous[1].claimToken); await recover(same, sameSecret); cases++;
  const competitors = await newSession();
  const results = await Promise.allSettled([sessions.claim(competitors.id, undefined, requestId()), sessions.claim(competitors.id, undefined, requestId())]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1); cases++;
  const expired = await newSession(), expirySecret = requestId();
  const beforeExpiry = await sessions.claim(expired.id, undefined, expirySecret);
  await db.prepare('UPDATE composition_sessions SET lease_until = 0 WHERE id = ?').bind(expired.id).run();
  await assert.rejects(sessions.leased(expired.id, beforeExpiry.claimToken, beforeExpiry.session.version), /current session claim/);
  await assert.rejects(sessions.claim(expired.id, undefined, expirySecret), /request expired/);
  const replacement = await sessions.claim(expired.id, undefined, requestId());
  assert.notEqual(replacement.claimToken, beforeExpiry.claimToken);
  await assert.rejects(sessions.claim(expired.id, undefined, expirySecret), /Another agent/); cases++;
  for (const change of ['cancel', 'revocation', 'delete', 'owner', 'supersede', 'revision']) {
    const s = await newSession(), secret = requestId();
    await assert.rejects(new CompositionSessionStore(faultDb({ afterBatch: true }), bucket, 'alice').claim(s.id, undefined, secret), /Injected/);
    if (change === 'cancel') await faultySessions.cancel(s.id, (await sessions.get(s.id)).version);
    if (change === 'revocation') await db.prepare('UPDATE projects SET execution_revoked_at = ? WHERE id = ?').bind(new Date().toISOString(), s.projectId).run();
    if (change === 'owner') await db.prepare("UPDATE projects SET owner_id = 'bob' WHERE id = ?").bind(s.projectId).run();
    if (change === 'supersede') await db.prepare("UPDATE projects SET active_session_id = 'different-run' WHERE id = ?").bind(s.projectId).run();
    if (change === 'revision') await db.prepare('UPDATE projects SET revision = revision + 1 WHERE id = ?').bind(s.projectId).run();
    if (change === 'delete') await db.batch([
      db.prepare('DELETE FROM session_events WHERE session_id = ?').bind(s.id), db.prepare('DELETE FROM source_snapshots WHERE session_id = ?').bind(s.id),
      db.prepare('DELETE FROM session_summaries WHERE session_id = ?').bind(s.id), db.prepare('DELETE FROM composition_sessions WHERE id = ?').bind(s.id), db.prepare('DELETE FROM projects WHERE id = ?').bind(s.projectId),
    ]); // Test-only authoritative Delete simulation, not a product Delete implementation.
    await assert.rejects(sessions.claim(s.id, undefined, secret), /ended|not found|authority changed/); cases++;
  }
  // Revocation between read and claim CAS cannot open a new writer.
  const fenced = await newSession();
  const revokedDb = proxy(db, { batch: async (statements: any[]) => {
    await db.prepare('UPDATE projects SET execution_revoked_at = ? WHERE id = ?').bind(new Date().toISOString(), fenced.projectId).run();
    return db.batch(statements);
  } });
  await assert.rejects(new CompositionSessionStore(revokedDb, bucket, 'alice').claim(fenced.id, undefined, requestId()), /not found|arrived first/);
  assert.equal((await db.prepare('SELECT status FROM composition_sessions WHERE id = ?').bind(fenced.id).first()).status, 'pending'); cases++;
  for (const invalid of ['', 'readable-request', 123, ['a'.repeat(64)]]) await assert.rejects(sessions.claim((await newSession()).id, undefined, invalid), /random 32-byte/);
  console.log('H02 claim wake failure, ambiguous response, races, expiry and authority fences passed.');

  // The shared commit-then-notify seam also affects source, build, complete and cancel acknowledgements.
  const mutations = await newSession(), writer = await faultySessions.claim(mutations.id, undefined, requestId());
  const initialSource = await sessions.source(await sessions.get(mutations.id));
  const synced = await faultySessions.sync(await sessions.leased(mutations.id, writer.claimToken, writer.session.version), { ...initialSource.files, 'note.ts': '// Synthetic saved source' });
  const source = await sessions.source(await sessions.get(mutations.id));
  const built = await faultySessions.build(await sessions.leased(mutations.id, writer.claimToken, synced.version), { sourceRevision: source.revision, sourceHash: source.hash, document: syntheticDocument(mutations.projectId) });
  const completed = await faultySessions.completeRequest(mutations.id, writer.claimToken, built.session.version);
  assert.equal(completed.status, 'completed');
  assert.equal((await faultySessions.completeRequest(mutations.id, writer.claimToken, built.session.version)).version, completed.version);
  const cancelled = await newSession(), cancelWriter = await faultySessions.claim(cancelled.id, undefined, requestId());
  assert.equal((await faultySessions.cancel(cancelled.id, cancelWriter.session.version)).status, 'cancelled'); cases++;

  // Browser-operation hints are equally ancillary: create, renew, accept and duplicate acknowledgement survive failures.
  const operationSession = await newSession(), operationWriter = await sessions.claim(operationSession.id);
  const operationSource = await sessions.source(await sessions.get(operationSession.id));
  const hintFailure = proxy(bucket, {
    put: async (...args: any[]) => { if (args[0].startsWith('executor-')) injected(); return bucket.put(...args); },
    delete: async (...args: any[]) => { if (String(args[0]).startsWith('executor-')) injected(); return bucket.delete(...args); },
  });
  const ops = new BrowserOperations(db, hintFailure, 'alice', Date.now, async () => {});
  const payload = { files: operationSource.files, sdk: '' }, op = await ops.create(operationSession.id, 'build', payload);
  assert.equal(await ops.create(operationSession.id, 'build', payload), op);
  const executor = { executorId: 'a'.repeat(32), capabilities: ['build'], available: true };
  const assignment = await ops.claim(operationSession.id, op, executor);
  assert.equal((await ops.renew(operationSession.id, op, executor.executorId, assignment.attempt)).status, 'working');
  const submission = { executorId: executor.executorId, attempt: assignment.attempt, document: syntheticDocument(operationSession.projectId) };
  assert.equal((await ops.submit(operationSession.id, op, submission)).status, 'done');
  assert.equal((await ops.submit(operationSession.id, op, submission)).status, 'done');
  assert.deepEqual((await ops.wait(op, operationSession.id)).document, submission.document);
  assert.ok(await sessions.leased(operationSession.id, operationWriter.claimToken, operationWriter.session.version)); cases++;
  const interrupted = await newSession(), interruptedWriter = await sessions.claim(interrupted.id);
  const interruptedSource = await sessions.source(await sessions.get(interrupted.id));
  const interruptedOp = await ops.create(interrupted.id, 'build', { files: interruptedSource.files, sdk: '' });
  await faultySessions.cancel(interrupted.id, interruptedWriter.session.version);
  assert.equal((await ops.reconcile(interrupted.id, interruptedOp)).status, 'interrupted', 'Advisory signal deletion cannot hide authoritative cancellation.'); cases++;

  // Exercise both public claim adapters with token-free recovery, without any external login or provider.
  const apiSession = await newSession(), apiSecret = requestId();
  const api = (owner: string, secret: string) => runtime.dispatchFetch(`https://local.test/api/composition/sessions/${apiSession.id}/claim`, { method: 'POST', headers: { Origin: 'https://local.test', 'Content-Type': 'application/json', 'oai-authenticated-user-email': `${owner}@example.test` }, body: JSON.stringify({ claimRequestId: secret }) });
  const httpClaim = await (await api('alice', apiSecret)).json(), httpRetry = await (await api('alice', apiSecret)).json();
  assert.ok(httpClaim.claimToken); assert.equal(httpRetry.claimToken, httpClaim.claimToken); assert.equal(httpRetry.session.version, httpClaim.session.version);
  assert.equal((await api('bob', apiSecret)).status, 404); assert.equal((await api('alice', requestId())).status, 409);
  const mcpSession = await newSession(), mcpSecret = requestId(), env = { DB: db, BUCKET: notificationFailure };
  const mcpClaim = JSON.parse((await callMcpTool(env, 'alice', 'eddy_claim_session', { sessionId: mcpSession.id, claimRequestId: mcpSecret })).content[0].text);
  const mcpRetry = JSON.parse((await callMcpTool(env, 'alice', 'eddy_claim_session', { sessionId: mcpSession.id, claimRequestId: mcpSecret })).content[0].text);
  assert.equal(mcpRetry.claimToken, mcpClaim.claimToken); assert.equal(mcpRetry.session.version, mcpClaim.session.version); cases++;
  }
  // Real browser: lose the first HTTP response AFTER D1 acceptance, reload, then recover with the saved request secret.
  const browserSession = await newSession(); let dropped = false, dropClaims = true;
  const server = http.createServer(async (request, response) => {
    try {
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) if (value) headers.set(key, String(value));
      headers.set('oai-authenticated-user-email', 'alice@example.test');
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
      const result = await runtime.dispatchFetch(`http://${request.headers.host}${request.url}`, { method: request.method, headers, body: ['GET', 'HEAD'].includes(request.method!) ? undefined : Buffer.concat(chunks) });
      if (dropClaims && request.url === `/api/composition/sessions/${browserSession.id}/claim` && result.ok) {
        dropped = true; response.destroy(); return;
      }
      response.writeHead(result.status, Object.fromEntries(result.headers)); response.end(Buffer.from(await result.arrayBuffer()));
    } catch (error) { response.writeHead(500); response.end(String(error)); }
  });
  let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await openBrowser('chrome', { logLevel: 'error' });
    const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    await page.evaluateOnNewDocument('window.siteTools={};document.modelContext={registerTool:t=>window.siteTools[t.name]=t,unregisterTool:n=>delete window.siteTools[n]};');
    await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/?session=${browserSession.id}`;
    const wait = async (expression: string) => {
      const deadline = Date.now() + 20_000;
      while (!await page.evaluate(expression)) {
        if (Date.now() >= deadline) assert.fail('Browser condition timed out: ' + expression + ' ' + await page.evaluate('document.body.textContent'));
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    };
    const clickClaim = async () => {
      await wait("!!window.siteTools.eddy_write_source && [...document.querySelectorAll('.sites-composition button')].some(button=>button.textContent==='Refresh'&&!button.disabled)");
      const currentSource = await page.evaluate("window.siteTools.eddy_read_source.execute({})");
      await page.evaluate(`window.siteTools.eddy_write_source.execute(${JSON.stringify({files:currentSource.files})})`).catch(()=>{});
    };
    await page.goto({ url, timeout: 20_000 }); await clickClaim();
    await wait("document.body.textContent.includes('Failed to fetch')");
    dropClaims = false;
    assert.ok(dropped);
    const accepted = await sessions.get(browserSession.id); assert.equal(accepted.status, 'active');
    assert.equal(await page.evaluate((id: string) => sessionStorage.getItem(`eddy.claim.${id}`), browserSession.id), null);
    const savedRequest = await page.evaluate((id: string) => sessionStorage.getItem(`eddy.claimRequest.${id}`), browserSession.id);
    assert.match(savedRequest!, /^[a-f0-9]{64}$/);
    await page.goto({ url, timeout: 20_000 }); await clickClaim();
    await wait(`!!sessionStorage.getItem(${JSON.stringify(`eddy.claim.${browserSession.id}`)})`);
    assert.equal((await sessions.get(browserSession.id)).version, accepted.version);
    const savedToken = await page.evaluate((id: string) => sessionStorage.getItem(`eddy.claim.${id}`), browserSession.id);
    assert.equal(await hash(savedToken!), accepted.lease_hash);
    cases++;
  } finally {
    await browser?.close({ silent: true });
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  console.log(`H01/H02 partial-failure checks passed: ${cases} fault/isolation groups; disposable local D1/R2 only.`);
} finally {
  await runtime?.dispose();
  const resolved = path.resolve(directory);
  assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep + 'eddy-partial-failure-'));
  await rm(resolved, { recursive: true, force: true });
}
