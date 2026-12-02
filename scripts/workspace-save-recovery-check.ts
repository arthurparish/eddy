import assert from 'node:assert/strict';
// @ts-ignore Shared editor-shell helpers.
import { menuItem, dialogOpen, closeDialog } from './editor-ui.mjs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { openEddyBrowser } from './eddy-browser.mjs';
import { blankDocument } from '../src/shared/compositionSession';
// @ts-expect-error Disposable local Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-save-recovery-'));
const runtime = await sitesRuntime(root), browser = await openEddyBrowser({ logLevel: 'error' });
let holdRoute = '', release: (() => void) | undefined, held = false, failHydration = false, injectHydration = true;
const handoffs: any[] = [], failures: string[] = [];
const server = http.createServer(async (req, res) => {
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (req.method === 'POST' && req.url === '/api/composition/sessions') {
      handoffs.push(JSON.parse(body.toString()));
      if (injectHydration) { failHydration = true; injectHydration = false; }
    }
    if (req.method === 'GET' && req.url?.endsWith('/workspace') && failHydration) {
      failHydration = false; res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Injected hydration failure' })); return;
    }
    const result = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : body });
    if (req.method === 'PUT' && req.url === holdRoute) { held = true; await new Promise<void>(resolve => { release = resolve; }); }
    res.writeHead(result.status, Object.fromEntries(result.headers)); res.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
const check = (name: string, assertion: () => void) => {
  try { assertion(); console.log('PASS ' + name); } catch (error) { failures.push(name + ': ' + String(error)); console.error('FAIL ' + name + ': ' + String(error)); }
};
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const api = async (route: string, data?: unknown) => {
    const response = await fetch(origin + route, { method: data ? 'POST' : 'GET', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
    const value = await response.json(); assert(response.ok, JSON.stringify(value)); return value;
  };
  const a = await api('/api/projects', { document: blankDocument('a', 'Project A') });
  const b = await api('/api/projects', { document: blankDocument('b', 'Project B') });
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
  page._client().on('Page.javascriptDialogOpening', () => { void page._client().send('Page.handleJavaScriptDialog', { accept: true }); });
  const wait = async (expression: string) => {
    const end = Date.now() + 20000;
    while (!await page.evaluate(expression)) { assert(Date.now() < end, 'Timed out: ' + expression); await new Promise(resolve => setTimeout(resolve, 40)); }
  };
  const click = (label: string) => page.evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}||b.textContent.trim()===${JSON.stringify(label)});if(!b)throw Error('Missing '+${JSON.stringify(label)});b.click();})()`);
  const rename = (name: string) => page.evaluate(`(()=>{const i=document.querySelector('[aria-label="Project name"]');i.focus();i.value=${JSON.stringify(name)};i.blur();})()`);
  await page.goto({ url: origin + '/?project=' + a.document.id, timeout: 30000 });
  await wait("!!document.querySelector('.sites-editor')");
  await page.evaluate("window.originalFetch=window.fetch;window.saveCalls=0;window.saveResponses=0;window.failSaves=true;window.fetch=(url,options)=>{if(options?.method==='PUT'&&String(url).endsWith('/workspace')){window.saveCalls++;if(window.failSaves)return Promise.reject(new TypeError('Synthetic network outage'));return window.originalFetch(url,options).then(response=>{window.saveResponses++;return response;});}return window.originalFetch(url,options);}");
  await rename('Offline edit');
  await wait("document.querySelector('.workspace-status b')?.textContent==='Network unavailable'");
  await page.evaluate("window.failSaves=false;window.dispatchEvent(new Event('online'))");
  await new Promise(resolve => setTimeout(resolve, 3500));
  const online = await page.evaluate("({label:document.querySelector('.workspace-status b')?.textContent,calls:window.saveCalls})");
  const saved = await api(`/api/projects/${a.document.id}/workspace`);
  check('reconnect durably retries the pending edit', () => { assert.equal(online.label, 'Saved'); assert.equal(online.calls, 2); assert.equal(saved.document.name, 'Offline edit'); });
  await rename('Project A ready'); await wait("document.querySelector('.workspace-status b')?.textContent==='Saved'");
  await page.evaluate("window.dispatchEvent(new Event('offline'));window.dispatchEvent(new Event('online'))");
  await new Promise(resolve => setTimeout(resolve, 100));
  const cleanLabel = await page.evaluate("document.querySelector('.workspace-status b')?.textContent");
  check('reconnect without pending edits returns to Saved', () => assert.equal(cleanLabel, 'Saved'));
  holdRoute = `/api/projects/${a.document.id}/workspace`;
  await rename('Project A delayed');
  const deadline = Date.now() + 20000;
  while (!held) { assert(Date.now() < deadline, 'Delayed save started'); await new Promise(resolve => setTimeout(resolve, 40)); }
  const responses = await page.evaluate('window.saveResponses');
  await click('Back to Projects'); await wait("!!document.querySelector('.sites-library')");
  await click('Open Project B'); await wait("document.querySelector('[aria-label=\"Project name\"]')?.value==='Project B'");
  holdRoute = ''; release!(); release = undefined;
  await wait(`window.saveResponses>${responses}`);
  await new Promise(resolve => setTimeout(resolve, 100));
  const after = await page.evaluate("({project:new URLSearchParams(location.search).get('project'),title:document.querySelector('[aria-label=\"Project name\"]')?.value})");
  check('late save acknowledgement cannot replace another open project', () => { assert.equal(after.project, b.document.id); assert.equal(after.title, 'Project B'); });
  await page.goto({ url: origin + '/?project=' + b.document.id, timeout: 30000 }); await wait("!!document.querySelector('.sites-editor')");
    await page.evaluate("window.holdStatus=true;window.actualFetch=window.fetch;window.fetch=(url,options)=>window.holdStatus&&String(url).endsWith('/status')?Promise.reject(new Error('Hold observations during hydration retry')):window.actualFetch(url,options)");
  const enterBrief = () => page.evaluate("(()=>{const input=document.querySelector('[aria-label=\"Changes for agent\"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Try the same brief again');input.dispatchEvent(new Event('input',{bubbles:true}));})()");
  await enterBrief(); await click('Copy request for agent');
  await wait("document.querySelector('[role=alert]')?.textContent.includes('Injected hydration failure')");
  await click('Copy request for agent'); await wait("document.body.innerText.includes('Agent changes')");
  check('uncertain start retries the same identity and exact baseline', () => { assert.equal(handoffs.length, 2); assert.deepEqual(handoffs[0], handoffs[1]); });
  const firstRun = (await api(`/api/projects/${b.document.id}/workspace`)).currentRunId;
  const session = await api(`/api/composition/sessions/${firstRun}`);
  await api(`/api/composition/sessions/${firstRun}/cancel`, { expectedVersion: session.version });
  await page.evaluate("window.holdStatus=false;window.dispatchEvent(new Event('focus'))");
  await wait("!!document.querySelector('[aria-label=\"Changes for agent\"]')");
  await enterBrief(); await click('Copy request for agent');
  const startDeadline = Date.now() + 20000;
  while (handoffs.length < 3) { assert(Date.now() < startDeadline, 'Repeated start dispatched'); await new Promise(resolve => setTimeout(resolve, 40)); }
  await new Promise(resolve => setTimeout(resolve, 800));
  const currentRunId = (await api(`/api/projects/${b.document.id}/workspace`)).currentRunId;
  check('same brief after cancellation starts a fresh run in the same tab', () => { assert.notEqual(handoffs[2].requestId, handoffs[1].requestId); assert(currentRunId); assert.notEqual(currentRunId, firstRun); });
  assert.equal(failures.length, 0, failures.join('\n'));
} finally {
  release?.(); await browser.close({ silent: true }); await new Promise<void>(resolve => server.close(() => resolve())); await runtime.dispose();
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); assert(path.basename(root).startsWith('eddy-save-recovery-'));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
