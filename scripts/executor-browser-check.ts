import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { openBrowser } from '@remotion/renderer';
import { sourceForDocument } from '../src/shared/compositionSession';
import { syntheticDocument } from '../tests/synthetic';
// @ts-expect-error Local disposable Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const baseline = process.argv.includes('--baseline');
const output = process.argv.find(arg => arg.startsWith('--output='))?.slice(9);
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-executor-browser-'));
const runtime = await sitesRuntime(path.join(root, 'data'));
const browser = await openBrowser('chrome', { logLevel: 'error' });
// The library and editor shell are split into several chunks; identify the web
// renderer by its contents instead of counting initial scripts.
const assets = path.resolve(process.env.EDDY_TEST_DIST ?? 'dist', 'client/assets');
const rendererChunks = new Set<string>();
for (const name of (await readdir(assets)).filter(name => name.endsWith('.js'))) {
  const text = await readFile(path.join(assets, name), 'utf8');
  if (text.includes('eddyCapturePerspectiveLocalLayer') && text.includes('renderStillOnWeb')) rendererChunks.add(name);
}
assert.ok(rendererChunks.size > 0, 'Build includes an identifiable web renderer chunk.');
const traffic: { path: string; at: number; raw: number; gzip: number; action?: string }[] = [];
let holdCompiler = false, dependencyFailures = 0, failedDependency = '', loseAcknowledgement = false;
const compilerWaiters: (() => void)[] = [];
let observations = 0, idleSql = 0, idleR2 = 0;
let ops: any;
const proxy = http.createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const data = body.length && req.headers['content-type'] === 'application/json' ? JSON.parse(body.toString()) : null;
    const entry = { path: req.url!, at: Date.now(), raw: 0, gzip: 0, action: data?.action };
    traffic.push(entry);
    if (req.url === failedDependency && dependencyFailures) { dependencyFailures--; res.writeHead(503); res.end('Transient fixture failure'); return; }
    if (req.url === '/source-compiler.js') {
      if (holdCompiler) await new Promise<void>(resolve => { compilerWaiters.push(resolve); });
    }
    const origin = 'http://' + req.headers.host;
    const headers = new Headers(); for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const executor = /^\/api\/composition\/sessions\/([a-zA-Z0-9-]+)\/executor$/.exec(req.url!);
    // Measure the real compact observer against disposable D1/R2. Other routes use the built Worker.
    const response = executor ? (observations++, Response.json(await ops.observe(executor[1]))) : await runtime.dispatchFetch(origin + req.url, {
      method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : body,
    });
    const bytes = Buffer.from(await response.arrayBuffer()), compressed = gzipSync(bytes);
    entry.raw = bytes.length; entry.gzip = compressed.length;
    if (loseAcknowledgement && req.method === 'POST' && /\/operation\//.test(req.url!) && !data?.action && response.ok) {
      loseAcknowledgement = false;
      res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Fixture lost accepted acknowledgement' })); return;
    }
    const outgoing = new Headers(response.headers);
    outgoing.delete('transfer-encoding'); outgoing.set('content-encoding', 'gzip');
    outgoing.set('content-length', String(compressed.length)); outgoing.set('cache-control', 'no-store');
    res.writeHead(response.status, Object.fromEntries(outgoing));
    res.end(compressed);
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
try {
  const sdk = await readFile('src/editor/document.ts', 'utf8');
  await build({ entryPoints: ['sites-worker/browserOperations.ts'], outfile: path.join(root, 'operations.mjs'), bundle: true, platform: 'node', format: 'esm', plugins: [{ name: 'resources', setup(p) {
    p.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'resources', namespace: 'test' }));
    p.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `export const contract="",documentTypes=${JSON.stringify(sdk)},documentDeclarations=[];` }));
  } }] });
  const { BrowserOperations } = await import(pathToFileURL(path.join(root, 'operations.mjs')).href);
  const db = await runtime.getD1Database('DB'), bucket = await runtime.getR2Bucket('BUCKET');
  const measuredDb = { prepare(sql: string) { idleSql++; return db.prepare(sql); }, batch(statements: any[]) { idleSql += statements.length; return db.batch(statements); } };
  const measuredBucket = new Proxy(bucket, { get(target, key) { const value = Reflect.get(target, key); return typeof value === 'function' ? (...args: any[]) => { idleR2++; return value.apply(target, args); } : value; } });
  ops = new BrowserOperations(measuredDb, measuredBucket, 'browser-check');
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const api = async (route: string, data?: unknown, token?: string) => {
    const response = await fetch(origin + '/api/composition/' + route, data === undefined ? undefined : {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { 'X-Composition-Claim': token } : {}) }, body: JSON.stringify(data),
    });
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
  };
  const fixture = async () => {
    const session = await api('sessions', { title: 'Executor dependency fixture', request: 'Synthetic dependency loading check', requestId: crypto.randomUUID() });
    const claim = await api(`sessions/${session.id}/claim`, {});
    await api(`sessions/${session.id}/source`, { expectedVersion: claim.session.version, files: sourceForDocument(syntheticDocument(session.projectId)) }, claim.claimToken);
    const source = await api(`sessions/${session.id}/source?observer=1`);
    return { session, payload: { files: source.files, sdk } };
  };
  const newPage = async (projectId: string) => {
    const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    await page._client().send('Network.enable');
    await page._client().send('Network.setCacheDisabled', { cacheDisabled: true });
    await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
    await page.evaluateOnNewDocument(`window.executorEvents=[];let previous='';new MutationObserver(()=>{const value=document.querySelector('[aria-label="Executor state"]')?.textContent;if(value&&value!==previous){previous=value;window.executorEvents.push({value,at:performance.timeOrigin+performance.now()})}}).observe(document,{subtree:true,childList:true,characterData:true});`);
    await page.goto({ url: origin + '/?project=' + projectId, timeout: 30_000 });
    await wait(async () => await page.evaluate("[...document.querySelectorAll('.sites-composition button')].some(b=>b.textContent==='Refresh'&&!b.disabled)"));
    return page;
  };
  const wait = async (test: () => Promise<boolean>, timeout = 30_000) => {
    const until = Date.now() + timeout;
    while (!await test()) { assert.ok(Date.now() < until, 'Timed out waiting for executor fixture'); await new Promise(resolve => setTimeout(resolve, 50)); }
  };
  const snapshot = (entries: typeof traffic) => ({ raw: entries.reduce((n, r) => n + r.raw, 0), gzip: entries.reduce((n, r) => n + r.gzip, 0) });
  const first = await fixture();
  traffic.length = 0; observations = idleSql = idleR2 = 0;
  const page = await newPage(first.session.projectId);
  const idleStart = Date.now();
  await new Promise(resolve => setTimeout(resolve, 12_000));
  if (baseline) await wait(async () => (await page.evaluate('window.executorEvents')).some((e: any) => e.value.startsWith('Ready')));
  const idle = traffic.slice(), initialEvents = await page.evaluate('window.executorEvents');
  const compilerLoaded = idle.some(r => r.path === '/source-compiler.js');
  // The only initially requested JS assets are bootstrap and authenticatedMain; the third is web rendering.
  const idleScripts = idle.filter(r => r.path.startsWith('/assets/') && r.path.endsWith('.js'));
  const rendererLoaded = idleScripts.some(r => rendererChunks.has(path.basename(r.path)));
  const report: any = { baseline, browser: await page.evaluate('navigator.userAgent'), idle: { windowMs: Date.now() - idleStart, compilerLoaded, rendererLoaded, assets: snapshot(idle.filter(r => !r.path.startsWith('/api/'))), requests: idle.filter(r => r.at >= idleStart && r.path.startsWith('/api/')).map(r => r.path), observations, observerSql: idleSql, observerR2: idleR2 } };
  if (!baseline) {
    assert.equal(compilerLoaded, false); assert.equal(rendererLoaded, false);
    assert.ok(!initialEvents.some((e: any) => e.value.startsWith('Ready')), 'Idle browser has not proved dependency readiness.');
  }
  // Six production-interval observations use the same real lightweight store method.
  idleSql = idleR2 = 0;
  for (let i = 0; i < 6; i++) await ops.observe(first.session.id);
  report.idleMinuteObserver = { observations: 6, sql: idleSql, r2: idleR2 };
  assert.equal(idleSql, 0); assert.equal(idleR2, 12);
  const id = await ops.create(first.session.id, 'build', first.payload), queuedAt = Date.now();
  await wait(async () => (await ops.reconcile(first.session.id, id)).status === 'done');
  const events = await page.evaluate('window.executorEvents');
  const started = events.find((e: any) => e.value.startsWith('Agent working'));
  assert.ok(started, 'Browser executed the queued build');
  const detected = traffic.find(r => r.at >= queuedAt && r.path.endsWith('/executor'));
  report.work = { queuedToStartMs: started.at - queuedAt, queueDetectionMs: detected!.at - queuedAt, detectedToStartMs: started.at - detected!.at };
  const submissions = traffic.filter(r => r.path.endsWith('/operation/' + id) && !r.action).length;
  assert.equal(submissions, 1);
  const renderer = traffic.find(r => r.path.startsWith('/assets/') && rendererChunks.has(path.basename(r.path)));
  if (!baseline) {
    assert.ok(traffic.some(r => r.path === '/source-compiler.js'), 'Queued work loads the compiler.');
    assert.ok(renderer, 'Queued work loads the renderer.');
  }
  await page.close();
  if (!baseline) {
    const delayed = await fixture();
    holdCompiler = true; compilerWaiters.length = 0;
    const operation = await ops.create(delayed.session.id, 'build', delayed.payload);
    const a = await newPage(delayed.session.projectId);
    await wait(async () => compilerWaiters.length === 1);
    const b = await newPage(delayed.session.projectId);
    await wait(async () => compilerWaiters.length === 2);
    assert.equal((await ops.reconcile(delayed.session.id, operation)).status, 'waiting for browser', 'Work stays pending while dependencies load.');
    assert.ok(!(await a.evaluate('window.executorEvents')).some((e: any) => e.value.startsWith('Ready')));
    holdCompiler = false; compilerWaiters.splice(0).forEach(resolve => resolve());
    await wait(async () => (await ops.reconcile(delayed.session.id, operation)).status === 'done');
    assert.equal(traffic.filter(r => r.path.endsWith('/operation/' + operation) && !r.action).length, 1, 'Two tabs cannot both execute the job.');
    assert.equal([...(await a.evaluate('window.executorEvents')), ...(await b.evaluate('window.executorEvents'))].filter((e: any) => e.value.startsWith('Agent working')).length, 1);
    await a.close(); await b.close();
  }
  const retry = await fixture(); failedDependency = '/source-compiler.js'; dependencyFailures = baseline ? 0 : 1; loseAcknowledgement = true;
  const retried = await ops.create(retry.session.id, 'build', retry.payload);
  const reconnected = await newPage(retry.session.projectId);
  if (!baseline) {
    await wait(async () => (await reconnected.evaluate('window.executorEvents')).some((e: any) => e.value.startsWith('Build or render failed')));
    assert.equal((await ops.reconcile(retry.session.id, retried)).status, 'waiting for browser');
  }
  await wait(async () => (await ops.reconcile(retry.session.id, retried)).status === 'done');
  await wait(async () => (await reconnected.evaluate('window.executorEvents')).some((e: any) => e.value.startsWith('Connection lost')));
  const beforeReload = traffic.length;
  await reconnected.goto({ url: origin + '/?project=' + retry.session.projectId, timeout: 30_000 });
  await wait(async () => traffic.slice(beforeReload).some(r => r.path.endsWith('/operation/' + retried) && r.action === 'resume'));
  await new Promise(resolve => setTimeout(resolve, 12_000));
  assert.equal(traffic.filter(r => r.path.endsWith('/operation/' + retried) && !r.action).length, 1, 'Reconnect must not duplicate an accepted result.');
  const reconnectCompilerLoaded = traffic.slice(beforeReload).some(r => r.path === '/source-compiler.js');
  if (!baseline) assert.equal(reconnectCompilerLoaded, false, 'Accepted reconnect needs no compiler.');
  report.recovery = { transientCompilerFailure: baseline ? 'not applicable' : 'recovered on existing interval', acceptedReconnect: { submissions: 1, outcomeFirst: true, compilerLoaded: reconnectCompilerLoaded } };
  await reconnected.close();
  if (!baseline) {
    const renderRetry = await fixture(); failedDependency = renderer!.path; dependencyFailures = 1;
    const renderOperation = await ops.create(renderRetry.session.id, 'build', renderRetry.payload);
    const renderPage = await newPage(renderRetry.session.projectId);
    await wait(async () => (await renderPage.evaluate('window.executorEvents')).some((e: any) => e.value.startsWith('Build or render failed')));
    assert.equal((await ops.reconcile(renderRetry.session.id, renderOperation)).status, 'waiting for browser');
    assert.ok(!(await renderPage.evaluate('window.executorEvents')).some((e: any) => e.value.startsWith('Ready')));
    await renderPage.goto({ url: origin + '/?project=' + renderRetry.session.projectId, timeout: 30_000 });
    await wait(async () => (await ops.reconcile(renderRetry.session.id, renderOperation)).status === 'done');
    assert.equal(traffic.filter(r => r.path.endsWith('/operation/' + renderOperation) && !r.action).length, 1);
    report.recovery.rendererFailure = 'unclaimed after failure; reload recovered with one execution/submission';
    await renderPage.close();
  }
  console.log(JSON.stringify(report, null, 2));
  if (output) await writeFile(path.resolve(output), JSON.stringify(report, null, 2) + '\n');
  console.log('Executor browser checks passed using local fixtures only.');
} finally {
  holdCompiler = false; compilerWaiters.splice(0).forEach(resolve => resolve());
  await browser.close({ silent: true }); await new Promise<void>(resolve => proxy.close(() => resolve()));
  await runtime.dispose(); await rm(root, { recursive: true, force: true });
}
