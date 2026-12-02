import assert from 'node:assert/strict';
// @ts-ignore Shared editor-shell helpers.
import { menuItem, dialogOpen, closeDialog } from './editor-ui.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
import { syntheticDocument } from '../tests/synthetic';
// @ts-expect-error Disposable local Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-create-retry-'));
const runtime = await sitesRuntime(root);
const browser = await openEddyBrowser({ logLevel: 'error' });
const requestId = 'integration-hydration-retry';
const handoffs: any[] = [];
let failHydration = false, injected = false;
const server = http.createServer(async (req, res) => {
  try {
    const headers = new Headers(); for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (req.method === 'POST' && req.url === '/api/composition/sessions') {
      const input = JSON.parse(body.toString()); handoffs.push(input);
      if (input.requestId === requestId && !injected) { failHydration = true; injected = true; }
    }
    if (req.method === 'GET' && req.url?.endsWith('/workspace') && failHydration) {
      failHydration = false; res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Injected hydration failure' })); return;
    }
    const response = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : body });
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const request = (route: string, method = 'GET', data?: unknown) => fetch(origin + route, { method, headers: { Origin: origin, 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  const api = async (route: string, method = 'GET', data?: unknown) => { const response = await request(route, method, data); const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value; };
  const created = await api('/api/projects', 'POST', { document: syntheticDocument() });
  const id = created.document.id, route = `/api/projects/${id}/workspace`;
  await api(route, 'PUT', { expectedRevision: created.workspaceRevision, document: { ...created.document, name: 'Dirty saved working state' } });
  const before = await api(route), db = await runtime.getD1Database('DB');
  const manuals = async () => (await db.prepare("SELECT COUNT(*) n FROM revisions WHERE project_id=? AND kind='manual'").bind(id).first()).n;
  const initialManuals = await manuals();
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
  await page.evaluateOnNewDocument('window.siteTools={};document.modelContext={registerTool:t=>window.siteTools[t.name]=t,unregisterTool:n=>delete window.siteTools[n]};');
  await page.goto({ url: `${origin}/?project=${id}`, timeout: 30_000 });
  const deadline = Date.now() + 20_000;
  while (!await page.evaluate("!!window.siteTools.eddy_create_session && !!document.querySelector('.sites-editor')")) {
    if (Date.now() > deadline) throw new Error('Workspace did not load');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const input = { projectId: id, request: 'Promote once and recover hydration', requestId, workingState: 'commit' };
  const call = (value: unknown) => page.evaluate(`window.siteTools.eddy_create_session.execute(${JSON.stringify(value)}).then(value=>({value}),error=>({error:error.message}))`);
  assert.match((await call(input)).error, /Injected hydration failure/);
  const accepted = await api(route); assert.equal(accepted.workspaceRevision, before.workspaceRevision + 1);
  assert.equal(await manuals(), initialManuals + 1);
  const rejected = await call({ ...input, requestId: 'integration-rejected-between-retries', request: 'Distinct request while accepted work is active' });
  assert.match(rejected.error, /already has a composition session/);
  assert.equal(handoffs.at(-1).expectedRevision, accepted.workspaceRevision, 'A new identity resolves current state even when its writer request is rejected.');
  const retry = await call(input);
  assert.equal(retry.error, undefined, 'Identical retry must recover the accepted session after hydration fails.');
  assert.equal(retry.value.session.id, accepted.currentRunId); assert.deepEqual(handoffs.at(-1), handoffs[0]);
  assert.equal((await call(input)).value.session.id, accepted.currentRunId);
  assert.match((await call({ ...input, request: 'Different handoff under the same ID' })).error, /different handoff/);
  assert.equal((await request('/api/composition/sessions', 'POST', { ...handoffs[0], request: 'Server identity must stay strict' })).status, 409);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM composition_sessions WHERE project_id=?').bind(id).first()).n, 1);
  const session = await api(`/api/composition/sessions/${accepted.currentRunId}`);
  await api(`/api/composition/sessions/${session.id}/cancel`, 'POST', { expectedVersion: session.version });
  const cancelled = await call(input); assert.equal(cancelled.value.session.status, 'cancelled');
  assert.equal((await api(route)).currentRunId, null);
  const current = await api(route);
  const fresh = await call({ ...input, requestId: 'integration-fresh-request' });
  assert.equal(fresh.error, undefined); assert.notEqual(fresh.value.session.id, session.id);
  assert.equal(handoffs.at(-1).expectedRevision, current.workspaceRevision, 'A fresh request resolves current state.');
  const superseded = await call(input);
  assert.ok(superseded.error || superseded.value.session.status === 'cancelled');
  assert.equal((await api(route)).currentRunId, fresh.value.session.id);
  assert.equal(await manuals(), initialManuals + 1);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM composition_sessions WHERE project_id=?').bind(id).first()).n, 2);
  console.log('Create-session retry checks passed: real browser hydration failure, canonical retry, one promotion/run, strict identity, fresh baseline and cancellation/supersession fences.');
  const race = await api('/api/projects', 'POST', { document: { ...syntheticDocument(), name: 'Baseline A' } });
  const raceRoute = `/api/projects/${race.document.id}/workspace`, raceUrl = `${origin}/?project=${race.document.id}`;
  // Hold status observations so this tests the stale handoff, independently of the polling clock.
  await page.evaluateOnNewDocument("window.holdStatus=true;const originalFetch=window.fetch;window.fetch=(input,init)=>window.holdStatus&&String(input).endsWith('/status')?Promise.reject(new Error('Status observation paused for stale handoff check')):originalFetch(input,init);");
  const waitFor = async (target: typeof page, expression: string) => {
    const deadline = Date.now() + 20_000;
    while (!await target.evaluate(expression)) {
      if (Date.now() > deadline) throw new Error('Timed out: ' + expression);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  const startRevision = async () => {
    await page.evaluate("const input=document.querySelector('[aria-label=\"Changes for agent\"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Revise the displayed baseline');input.dispatchEvent(new Event('input',{bubbles:true}));");
    await page.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent==='Copy request for agent').click()");
  };
  await page.goto({ url: raceUrl, timeout: 30_000 });
  await waitFor(page, "document.querySelector('.workspace-status b')?.textContent==='Saved'");
  const secondTab = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 1, onBrowserLog: null, onLog: () => {} });
  await secondTab._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
  await secondTab.goto({ url: raceUrl, timeout: 30_000 });
  await waitFor(secondTab, "document.querySelector('.workspace-status b')?.textContent==='Saved'");
  await secondTab.evaluate("const input=document.querySelector('[aria-label=\"Project name\"]');input.focus();input.value='Baseline B';input.blur();");
  await waitFor(secondTab, `document.querySelector('.workspace-status b')?.textContent==='Saved'&&fetch('${raceRoute}').then(r=>r.json()).then(s=>s.document.name==='Baseline B')`);
  const changed = await api(raceRoute);
  assert.equal(await page.evaluate("document.querySelector('[aria-label=\"Project name\"]').value"), 'Baseline A');
  await startRevision();
  await waitFor(page, `!!document.querySelector('[role=alert]')||fetch('${raceRoute}').then(r=>r.json()).then(s=>!!s.currentRunId)`);
  assert.equal(handoffs.at(-1).expectedRevision, race.workspaceRevision, 'The human handoff uses the displayed baseline, not a fresh token around unseen edits.');
  assert.equal((await api(raceRoute)).currentRunId, null, 'A stale handoff cannot create or promote a run.');
  assert.equal((await api(raceRoute)).workspaceRevision, changed.workspaceRevision);
  assert.match(await page.evaluate("document.querySelector('[role=alert]').textContent"), /changed|reconcile/i);
  await page.evaluate("window.holdStatus=false;window.dispatchEvent(new Event('focus'));");
  await waitFor(page, "!!document.querySelector('.project-view-status')");
  assert.equal(await page.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent==='Copy request for agent').disabled"), true, 'Observing new version tokens does not authorize unseen work.');
  assert.equal(await page.evaluate("document.querySelector('[aria-label=\"Project name\"]').value"), 'Baseline A');
  await page.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent==='Load latest composition').click()");
  await waitFor(page, "document.querySelector('.workspace-status b')?.textContent==='Saved'");
  await waitFor(page, "document.querySelector('[aria-label=\"Project name\"]').value==='Baseline B'");
  assert.equal(await page.evaluate("document.querySelector('[aria-label=\"Project name\"]').value"), 'Baseline B');
  await page.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent==='Copy request for agent').click()");
  await waitFor(page, `fetch('${raceRoute}').then(r=>r.json()).then(s=>!!s.currentRunId)`);
  assert.equal(handoffs.at(-1).expectedRevision, changed.workspaceRevision, 'Explicitly reloading the latest baseline allows the next handoff.');
  console.log('PASS two-tab stale revision rejection, unchanged saved draft, and explicit baseline reconciliation before start.');
} finally {
  await browser.close({ silent: true }); await new Promise<void>(resolve => server.close(() => resolve())); await runtime.dispose();
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); assert.ok(path.basename(root).startsWith('eddy-create-retry-'));
  await rm(root, { recursive: true, force: true });
}
