import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openBrowser } from '@remotion/renderer';
import { syntheticDocument } from '../tests/synthetic';
import { sourceForDocument } from '../src/shared/compositionSession';
// @ts-expect-error Local Site runtime helper.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-consolidation-'));
const runtime = await sitesRuntime(root);
const browser = await openBrowser('chrome', { logLevel: 'error' });
let failSaves = false;
const proxy = http.createServer(async (req, res) => {
  try {
    if (failSaves && req.method === 'PUT' && req.url?.endsWith('/workspace')) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Synthetic offline save' })); return; }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const result = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    res.writeHead(result.status, Object.fromEntries(result.headers)); res.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
try {
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const api = async (route: string, data?: unknown) => {
    const response = await fetch(origin + route, { method: data ? 'POST' : 'GET', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
  };
  const initial = await api('/api/projects', { document: syntheticDocument() });
  const id = initial.document.id, route = `/api/projects/${id}/workspace`;
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  page._client().on('Page.javascriptDialogOpening', () => { void page._client().send('Page.handleJavaScriptDialog', { accept: true }); });
  await page.evaluateOnNewDocument('window.siteTools={};document.modelContext={registerTool:t=>window.siteTools[t.name]=t,unregisterTool:n=>delete window.siteTools[n]};');
  const wait = async (expression: string, timeout = 20000) => {
    const end = Date.now() + timeout;
    while (!await page.evaluate(expression)) { if (Date.now() > end) throw new Error('Timed out: ' + expression + ' ' + await page.evaluate('document.body.innerText')); await new Promise(resolve => setTimeout(resolve, 50)); }
  };
  const open = async () => { await page.goto({ url: origin + '/?project=' + id, timeout: 20000 }); };
  const click = (label: string) => page.evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent===${JSON.stringify(label)}).click()`);
  const rename = (name: string) => page.evaluate(`(()=>{const input=document.querySelector('[aria-label="Project name"]');input.focus();input.value=${JSON.stringify(name)};input.blur();})()`);
  await open(); await wait("!!document.querySelector('.sites-editor')");
  failSaves = true;
  await click('Insert'); await click('Shape'); await wait("document.querySelectorAll('[data-element-row]').length===2");
  await click('Object actions'); await click('Duplicate object'); await wait("document.querySelectorAll('[data-element-row]').length===3");
  await click('Undo'); await wait("document.querySelectorAll('[data-element-row]').length===2");
  await click('Undo'); await wait("document.querySelectorAll('[data-element-row]').length===1");
  await click('Redo'); await wait("document.querySelectorAll('[data-element-row]').length===2");
  await click('Undo'); await wait("document.querySelectorAll('[data-element-row]').length===1");
  console.log('PASS insert, duplicate, undo and redo through the current editor');
  await rename('Recover this unsaved name');
  await wait("document.body.innerText.includes('Save failed')");
  assert.equal((await api(route)).workspaceRevision, 1);
  await open(); await wait("document.body.innerText.includes('Unsaved changes found')");
  assert.equal(await page.evaluate("!!document.querySelector('.sites-editor')"), false, 'Unresolved recovery must gate editor mounting.');
  assert.equal((await api(route)).document.name, initial.document.name);
  failSaves = false; await click('Restore unsaved changes'); await wait("!!document.querySelector('.sites-editor')");
  assert.equal((await api(route)).document.name, 'Recover this unsaved name');
  assert.equal((await api(route)).workspaceRevision, 2);
  console.log('PASS F17 failed save → direct URL reload → original draft restored once');

  failSaves = true; await rename('Explicitly declined draft'); await wait("document.body.innerText.includes('Save failed')");
  await open(); await wait("document.body.innerText.includes('Unsaved changes found')");
  failSaves = false; await click('Open saved version'); await wait("!!document.querySelector('.sites-editor')");
  await open(); await wait("!!document.querySelector('.sites-editor')");
  assert.equal((await api(route)).workspaceRevision, 2);
  console.log('PASS F17 explicit saved-version choice resolves recovery without publishing');

  const oversized = (await api(route)).document;
  oversized.elements = Array.from({length:20}, (_,i) => ({...structuredClone(oversized.elements[0]),id:`large-${i}`,text:'x'.repeat(50_000)}));
  const owner = (await api('/api/me')).id;
  await page.evaluate(`localStorage.setItem(${JSON.stringify(`eddy.recovery.${owner}.${id}.v1`)},${JSON.stringify(JSON.stringify({unsentDocument:oversized,baseServerRevision:2,resolved:false}))})`);
  await open(); await wait("document.body.innerText.includes('Unsaved changes found')");
  await page.evaluate("(()=>{const create=URL.createObjectURL;URL.createObjectURL=blob=>{window.recoveryDownload=blob.text();return create(blob)}})()");
  await click('Download unsaved JSON');
  assert.deepEqual(JSON.parse(await page.evaluate('window.recoveryDownload')).document, oversized);
  await click('Restore unsaved changes'); await wait("document.body.innerText.includes('900 KB')");
  assert.equal((await api(route)).workspaceRevision, 2);
  await click('Open saved version'); await wait("!!document.querySelector('.sites-editor')");
  console.log('PASS over-limit current draft remains downloadable and dismissible; restore rejects without publishing');

  failSaves = true;
  await page.evaluate("(()=>{const set=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k.startsWith('eddy.recovery.'))throw new DOMException('Synthetic quota','QuotaExceededError');return set.call(this,k,v)}})()");
  await rename('Quota failure stays in memory'); await wait("document.body.innerText.includes('Browser recovery storage is unavailable')");
  await wait("document.body.innerText.includes('Save failed')");
  assert.equal((await api(route)).workspaceRevision, 2);
  console.log('PASS quota failure is visible and never described as safely recovered');
  failSaves = false;

  const session = await api('/api/composition/sessions', { title: 'Dirty completion check', request: 'Synthetic completion check', benchmark: true });
  await page.goto({ url: origin + '/?session=' + session.id, timeout: 20000 });
  await wait("!!window.siteTools.eddy_complete && !!window.siteTools.eddy_get_project && [...document.querySelectorAll('.sites-composition button')].some(button=>button.textContent==='Refresh'&&!button.disabled)");
  const call = (name: string, data: unknown = {}) => page.evaluate('window.siteTools[' + JSON.stringify('eddy_' + name) + '].execute(' + JSON.stringify(data) + ')');
  const files = sourceForDocument(syntheticDocument(session.projectId));
  await call('write_source', { files }); await call('build');
  const dirty = files['project.ts'].replace('structuredClone(baseline)', '({...structuredClone(baseline), name: "Latest saved agent source"})');
  await call('write_source',{files:{...files,'project.ts':dirty}});
  await call('complete'); await wait("document.querySelector('.sites-composition')?.textContent.includes('Revision complete.')",40000);
  const completed = await api('/api/projects/' + session.projectId + '/workspace');
  assert.equal(completed.document.name, 'Latest saved agent source');
  assert.equal(completed.sourceFiles['project.ts'], dirty);
  assert.equal(completed.workspaceRevision, 1);
  console.log('PASS F07 Complete builds the latest saved agent source with exact provenance');
} finally {
  await browser.close({ silent: true }); if (proxy.listening) await new Promise<void>(resolve => proxy.close(() => resolve())); await runtime.dispose(); await rm(root, { recursive: true, force: true });
}
