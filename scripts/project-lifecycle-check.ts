import assert from 'node:assert/strict';
import { lifecycleFixture, proxy } from './lifecycle-fixture';
import { syntheticDocument } from '../tests/synthetic';
import { reclaimProject, reclaimStaging } from '../sites-worker/projectLifecycle';
import { storageInventory } from '../sites-worker/storageInventory';
import http from 'node:http';
import { openBrowser } from '@remotion/renderer';

const f = await lifecycleFixture();
try {
  const { db, bucket, ProjectStore, CompositionSessionStore, BrowserOperations, faultDb } = f;
  const projects = new ProjectStore(db, bucket, 'alice'), other = new ProjectStore(db, bucket, 'bob');
  const sessions = new CompositionSessionStore(db, bucket, 'alice');
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1sAAAAASUVORK5CYII=', 'base64'));
  const make = async (owner = projects) => {
    const w = await owner.create(syntheticDocument());
    const a = await owner.putAsset(w.document.id, 'fixture.png', 'image/png', png.buffer);
    return { id: w.document.id, w, a, key: w.document.id + '/' + a.id };
  };
  const bob = await make(other), archived = await make();
  await projects.archive(archived.id, true);
  assert.ok(!(await projects.list()).items.some((p: any) => p.id === archived.id));
  assert.ok((await projects.list(null, true)).items.some((p: any) => p.id === archived.id));
  assert.deepEqual((await projects.load(archived.id, 1)).document, archived.w.document);
  assert.ok(await bucket.head(archived.key)); await projects.archive(archived.id, false);
  assert.ok((await projects.list()).items.some((p: any) => p.id === archived.id));
  await assert.rejects(other.archive(archived.id, true), /not found/);
  await assert.rejects(other.delete(archived.id, archived.id), /not found/);
  await assert.rejects(projects.delete(archived.id, false), /Confirm/);
  // A real trigger failure rolls back the receipt AND fence, before any R2 removal.
  await db.prepare("CREATE TRIGGER injected_delete_failure BEFORE UPDATE ON projects WHEN NEW.deleted_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'Injected Delete transaction failure'); END").run();
  await assert.rejects(projects.delete(archived.id, archived.id), /Injected/);
  assert.ok(await projects.project(archived.id)); assert.ok(await bucket.head(archived.key));
  assert.equal(await db.prepare('SELECT * FROM project_deletions WHERE project_id = ?').bind(archived.id).first(), null);
  await db.prepare('DROP TRIGGER injected_delete_failure').run();
  await db.prepare('UPDATE store_maintenance SET reclamation_enabled = 1 WHERE id = 1').run();
  const history = await make();
  await projects.save(history.id, 1, { ...history.w.document, background: `url(${history.a.url})` });
  let h = await projects.commit(history.id, 2, 1);
  const historical = await projects.load(history.id, 3);
  const replacement = await projects.putAsset(history.id, 'replacement.png', 'image/png', png.buffer);
  await projects.putAsset(history.id, 'unused.png', 'image/png', png.buffer);
  await projects.save(history.id, h.workspaceRevision, { ...h.document, background: `url(${replacement.url})` });
  h = await projects.commit(history.id, 4, 3);
  let historicalRun = await sessions.create({ projectId: history.id, expectedRevision: h.workspaceRevision, request: 'Historical authored source', requestId: crypto.randomUUID() });
  const historicalClaim = await sessions.claim(historicalRun.id); historicalRun = historicalClaim.session;
  const historicalSource = await sessions.source(await sessions.get(historicalRun.id));
  historicalRun = (await sessions.build(await sessions.leased(historicalRun.id, historicalClaim.claimToken, historicalRun.version), { sourceRevision: historicalSource.revision, sourceHash: historicalSource.hash, document: h.document })).session;
  await sessions.complete(await sessions.leased(historicalRun.id, historicalClaim.claimToken, historicalRun.version));
  await projects.archive(history.id, true); assert.deepEqual((await projects.load(history.id, 3)).document, historical.document); assert.ok(await bucket.head(history.key));
  await projects.archive(history.id, false); await projects.delete(history.id, history.id);
  for (const table of ['revisions','assets']) assert.equal((await db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE project_id = ?`).bind(history.id).first()).n, 0);
  for (const table of ['source_snapshots','composition_builds','session_events']) assert.equal((await db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE session_id = ?`).bind(historicalRun.id).first()).n, 0);
  assert.equal((await bucket.list({ prefix: history.id + '/' })).objects.length, 0);
  for (const fault of ['lost-receipt', 'before-r2', 'after-r2', 'before-cleanup', 'after-cleanup']) {
    const p = await make();
    let injected = false;
    const failingBucket = proxy(bucket, { delete: async (...args: any[]) => {
      if (!injected && ['before-r2','after-r2'].includes(fault)) { injected = true; if (fault === 'after-r2') await bucket.delete(...args); throw new Error('Injected R2 removal failure'); }
      return bucket.delete(...args);
    } });
    const faulty = faultDb({ lostStatement: fault === 'lost-receipt' ? 'INSERT OR IGNORE INTO project_deletions' : undefined, lostBatch: fault === 'after-cleanup', beforeBatch: fault === 'before-cleanup' ? async () => { throw new Error('Injected cleanup transaction failure'); } : undefined });
    assert.deepEqual(await new ProjectStore(faulty, failingBucket, 'alice').delete(p.id, p.id), { deleted: true });
    await assert.rejects(projects.project(p.id), /not found/);
    for (let i = 0; i < 3; i++) assert.deepEqual(await projects.delete(p.id, p.id), { deleted: true });
    assert.equal((await db.prepare('SELECT state FROM project_deletions WHERE project_id = ?').bind(p.id).first()).state, 'complete');
    assert.equal(await bucket.head(p.key), null);
    assert.equal(await db.prepare('SELECT id FROM projects WHERE id = ?').bind(p.id).first(), null);
    await assert.rejects(db.prepare('INSERT INTO projects (id, owner_id, title, revision, mutation_id, updated_at) VALUES (?, ?, ?, 0, ?, ?)').bind(p.id, 'alice', 'Resurrect', 'x', 'now').run(), /irreversibly deleted/);
  }
  const active = await make();
  const run = await sessions.create({ projectId: active.id, expectedRevision: 1, request: 'Active at Delete', requestId: crypto.randomUUID() });
  const claim = await sessions.claim(run.id), stale = await sessions.leased(run.id, claim.claimToken, claim.session.version);
  const source = await sessions.source(stale), ops = new BrowserOperations(db, bucket, 'alice');
  const operation = await ops.create(run.id, 'build', { files: source.files, sdk: '' });
  const executor = { executorId: crypto.randomUUID(), available: true, capabilities: ['build','inspect'] };
  const assignment = await ops.claim(run.id, operation, executor);
  await projects.delete(active.id, active.id);
  await assert.rejects(sessions.sync(stale, { ...source.files, 'project.ts': source.files['project.ts'] + '\n// stale' }), /changed|deleted|not found/);
  await assert.rejects(sessions.claim(run.id), /not found/); await assert.rejects(sessions.cancel(run.id, claim.session.version), /not found/);
  await assert.rejects(ops.submit(run.id, operation, { ...executor, attempt: assignment.attempt, document: active.w.document }), /not found|changed/);
  // An upload registered before Delete may produce late bytes, but cannot acknowledge an asset afterward.
  const late = await make(); let producedKey = '';
  const racing = new ProjectStore(db, proxy(bucket, { put: async (key: string, ...args: any[]) => {
    producedKey = key; await projects.delete(late.id, late.id);
    assert.equal((await reclaimProject(db, bucket, 'alice', late.id)).state, 'pending');
    return bucket.put(key, ...args);
  } }), 'alice');
  await assert.rejects(racing.putAsset(late.id, 'late.png', 'image/png', png.buffer), /deleted|not found/);
  assert.ok(await bucket.head(producedKey)); await projects.delete(late.id, late.id);
  assert.equal(await bucket.head(producedKey), null);
  // A failed input pump does not release its producer while R2 acknowledgement is still pending.
  const streamed=await make();let streamKey='',endedEarly=false,settled=false;
  let failedPump!:()=>void, finishPut!:()=>void;
  const pumpFailed=new Promise<void>(r=>{failedPump=r;}),putBarrier=new Promise<void>(r=>{finishPut=r;});
  const nativeFixedLength=(globalThis as any).FixedLengthStream;
  (globalThis as any).FixedLengthStream=class extends TransformStream {constructor(_length:number){super();}};
  try {
    const streamDb=faultDb({beforeStatement:async sql=>{if(sql.includes("UPDATE asset_transfers SET state = CASE"))endedEarly=!settled;}});
    const streamBucket=proxy(bucket,{put:async(key:string,body:ReadableStream<Uint8Array>)=>{
      streamKey=key;
      try {await new Response(body).arrayBuffer();}catch {failedPump();}
      await putBarrier;await bucket.put(key,png);settled=true;throw new Error('Late failed R2 acknowledgement');
    }});
    const inputStream=new ReadableStream<Uint8Array>({start(c){c.enqueue(png);},pull(c){c.error(new Error('Interrupted input'));}});
    const upload=new ProjectStore(streamDb,streamBucket,'alice').putAssetStream(streamed.id,'late-stream.png','image/png',inputStream,String(png.length));
    const rejected=assert.rejects(upload,/Asset transfer failed/);
    await pumpFailed;await new Promise<void>(r=>setImmediate(r));
    assert.equal(endedEarly,false,'R2 producer remains registered until both stream tasks settle.');
    await projects.delete(streamed.id,streamed.id);
    assert.equal((await reclaimProject(db,bucket,'alice',streamed.id)).state,'pending');
    finishPut();await rejected;
    assert.ok(await bucket.head(streamKey));await projects.delete(streamed.id,streamed.id);assert.equal(await bucket.head(streamKey),null);
  } finally {finishPut?.();(globalThis as any).FixedLengthStream=nativeFixedLength;}
  const halves = await make(); await db.prepare('DELETE FROM assets WHERE id = ?').bind(halves.a.id).run();
  await projects.delete(halves.id, halves.id); assert.equal(await bucket.head(halves.key), null, 'Transfer provenance proves the missing metadata half belongs to Delete.');
  const absent = await make(); await bucket.delete(absent.key); await projects.delete(absent.id, absent.id);
  const uncertain = await make(); await bucket.put(uncertain.id + '/unknown', png);
  await projects.delete(uncertain.id, uncertain.id);
  assert.equal((await reclaimProject(db, bucket, 'alice', uncertain.id)).state, 'uncertain'); assert.ok(await bucket.head(uncertain.id + '/unknown'));
  const staging = await make();
  await assert.rejects(new ProjectStore(db, proxy(bucket, { put: async (key: string, ...args: any[]) => { await bucket.put(key, ...args); throw new Error('Injected failed staging upload'); } }), 'alice').putAsset(staging.id, 'failed.png', 'image/png', png.buffer), /Injected/);
  const failed = await db.prepare("SELECT key FROM asset_transfers WHERE project_id = ? AND state = 'failed'").bind(staging.id).first();
  await reclaimStaging(db, bucket); assert.equal(await bucket.head(failed.key), null); assert.ok(await bucket.head(staging.key));
  const benchmark = await sessions.create({ title: 'Protected evidence', request: 'Synthetic benchmark', benchmark: true });
  await assert.rejects(projects.delete(benchmark.projectId, benchmark.projectId), /protected benchmark/);
  assert.ok(await other.project(bob.id)); assert.ok(await bucket.head(bob.key));
  const saveRace = await make();
  const racingSave = new ProjectStore(faultDb({ beforeBatch: async () => { await projects.delete(saveRace.id, saveRace.id); } }), bucket, 'alice');
  await assert.rejects(racingSave.save(saveRace.id, 1, { ...saveRace.w.document, name: 'Stale tab' }), /deleted|not found|arrived/);
  assert.equal(await db.prepare('SELECT id FROM projects WHERE id = ?').bind(saveRace.id).first(), null);
  const report = await storageInventory(db, bucket, { now: 0 });
  assert.equal(report.items.find(i => i.location === 'project_deletions/' + active.id)?.classification, 'keep');
  assert.ok(report.items.some(i=>i.dataClass==='deleted session request'));
  assert.ok(report.items.filter(i=>i.dataClass==='deleted session request').every(i=>i.classification==='keep'));
  assert.equal(report.items.find(i => i.location === uncertain.id + '/unknown')?.classification, 'uncertain');
  const ui = await projects.create({ ...syntheticDocument(), name: 'Lifecycle UI fixture' });
  const server = http.createServer(async (request, response) => {
    try {
      const headers = new Headers(); for (const [k, v] of Object.entries(request.headers)) if (v) headers.set(k, String(v));
      headers.set('oai-authenticated-user-email', 'alice@example.test');
      const chunks: Buffer[] = []; for await (const c of request) chunks.push(c);
      const result = await f.runtime.dispatchFetch(`http://${request.headers.host}${request.url}`, { method: request.method, headers, body: ['GET','HEAD'].includes(request.method!) ? undefined : Buffer.concat(chunks) });
      response.writeHead(result.status, Object.fromEntries(result.headers)); response.end(Buffer.from(await result.arrayBuffer()));
    } catch { response.writeHead(500); response.end('Local fixture request failed'); }
  });
  let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await openBrowser('chrome', { logLevel: 'error' });
    const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
    await page.goto({ url: `http://127.0.0.1:${(server.address() as any).port}/`, timeout: 20_000 });
    const click = async (text: string) => {
      const deadline = Date.now() + 20_000;
      while (!await page.evaluate((t: string) => [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === t && !b.disabled), text)) {
        if (Date.now() > deadline) assert.fail('Missing UI control: ' + text); await new Promise(resolve => setTimeout(resolve, 50));
      }
      await page.evaluate((t: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === t)!.click(), text);
    };
    await click('Actions for Lifecycle UI fixture'); await click('Archive project');
    await click('More'); await click('Archived projects');
    await click('Actions for Lifecycle UI fixture'); await click('Restore project');
    await click('More'); await click('Active projects'); await click('Actions for Lifecycle UI fixture');
    await page.evaluate(() => { window.confirm = message => { (window as any).deleteConfirmation = message; return true; }; });
    await click('Delete project permanently…');
    const deadline = Date.now() + 20_000;
    while (await db.prepare('SELECT id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(ui.document.id).first()) {
      if (Date.now() > deadline) assert.fail('Delete UI did not commit'); await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.match(await page.evaluate('window.deleteConfirmation'), /irreversible.*administrator/i);
  } finally { await browser?.close({ silent: true }); await new Promise<void>(resolve => server.close(() => resolve())); }
  console.log('Project lifecycle checks passed: Archive/restore identity, explicit irreversible Delete, cross-owner/benchmark protection, D1 rollback/lost acknowledgement, R2 partial/lost removal, cleanup retry, stale writer/executor, late upload, missing halves and uncertain objects.');
} finally { await f.close(); }
