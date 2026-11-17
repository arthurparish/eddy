import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { openBrowser } from '@remotion/renderer';
import { sourceForDocument } from '../src/shared/compositionSession';
import { syntheticDocument } from '../tests/synthetic';
// @ts-expect-error Shared disposable Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-agent-handoff-'));
const runtime = await sitesRuntime(root), browser = await openBrowser('chrome', { logLevel: 'error' });
const workspaceWrites: string[] = [];
let heldProjectStatus: { revision: number; active_session_id: null } | null = null;
const server = http.createServer(async (req, res) => {
  try {
    if (heldProjectStatus && req.url?.endsWith('/status')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(heldProjectStatus)); return;
    }
    if (req.method === 'PUT' && req.url?.endsWith('/workspace')) workspaceWrites.push(req.url);
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://' + req.headers.host + req.url, {
      method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks),
    });
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
const failures: string[] = [];
const check = (name: string, value: boolean) => { console.log(`${value ? 'PASS' : 'FAIL'} ${name}`); if (!value) failures.push(name); };
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const api = async (route: string, data?: unknown, token?: string) => {
    const response = await fetch(origin + route, { method: data === undefined ? 'GET' : 'POST', headers: {
      Origin: origin, 'Content-Type': 'application/json', ...(token ? { 'x-composition-claim': token } : {}),
    }, body: data === undefined ? undefined : JSON.stringify(data) });
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
  };
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  let unloadDialogs = 0;
  page._client().on('Page.javascriptDialogOpening', () => { unloadDialogs++; void page._client().send('Page.handleJavaScriptDialog', { accept: true }); });
  await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
  await page.evaluateOnNewDocument("Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{if(window.failCopy)throw new Error('Clipboard blocked');window.copiedHandoff=text;}}});");
  await page.evaluateOnNewDocument('window.siteTools={};document.modelContext={registerTool:t=>window.siteTools[t.name]=t,unregisterTool:n=>delete window.siteTools[n]};');
  const wait = async (expression: string, timeout = 20_000) => {
    const end = Date.now() + timeout;
    while (!await page.evaluate(expression)) { assert.ok(Date.now() < end, 'Timed out: ' + expression + '\n' + await page.evaluate('document.body.innerText')); await new Promise(resolve => setTimeout(resolve, 40)); }
  };
  const click = (label: string) => page.evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.disabled).click()`);
  const capture = async (name: string) => {
    const directory = process.env.EDDY_AGENT_PANEL_OUTPUT ?? '.cache/checks';
    await mkdir(directory, { recursive: true });
    const screenshot = await page._client().send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(directory, name + '.png'), Buffer.from(screenshot.value.data, 'base64'));
  };
  const input = (selector: string, value: string) => page.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.goto({ url: origin, timeout: 30_000 });
  await page._client().send('Page.bringToFront');
  await wait("[...document.querySelectorAll('button')].some(b=>b.textContent.includes('New project')&&!b.disabled)");
  await page.evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('New project')).click()");
  await input('.sites-dialog input', 'New handoff'); await input('.sites-dialog textarea', 'Make a simple editable animation.');
  await click('Start with agent');
  await wait("!!document.querySelector('.sites-editor')&&!!window.siteTools.eddy_session_status");
  await wait("[...document.querySelectorAll('.sites-composition button')].some(b=>b.textContent==='Refresh'&&!b.disabled)");
  await page.evaluate("window.handoffShell=document.querySelector('.studio-shell')");
  const stableUrl = await page.evaluate('location.href');
  check('new agent project opens the handoff controls', await page.evaluate("document.querySelector('[aria-label=\"Agent controls\"]').getAttribute('aria-expanded')==='true'&&document.querySelector('.sites-composition').checkVisibility()"));
  await wait("!!window.copiedHandoff&&document.querySelector('.sites-composition').textContent.includes('Request copied.')");
  check('new project creates and copies the request in one action', await page.evaluate("document.querySelector('.agent-handoff button.agent-panel-secondary').textContent==='Copy again'&&!document.querySelector('.sites-revision-form')&&!!document.querySelector('.agent-run-controls .agent-panel-danger')"));
  check('handoff copy includes the current project and run', await page.evaluate("window.copiedHandoff.includes(new URL(location.href).searchParams.get('project'))&&window.copiedHandoff.includes('eddy_read_context')"));
  await page.evaluate("document.querySelector('.agent-handoff .action-menu-trigger').click()");
  await wait("[...document.querySelectorAll('[role=option]')].some(option=>option.textContent==='ChatGPT')");
  await page.evaluate("[...document.querySelectorAll('[role=option]')].find(option=>option.textContent==='ChatGPT').click()");
  await wait("document.querySelector('.agent-handoff .agent-panel-hint').textContent.includes('ChatGPT with @Eddy selected')");
  check('changing agent app clears the old copy confirmation', await page.evaluate("document.querySelector('.agent-handoff button.agent-panel-primary')?.textContent==='Copy request'"));
  await click('Copy request');
  await wait("window.copiedHandoff.startsWith('@Eddy')");
  check('ChatGPT handoff uses the selected destination', true);
  await capture('agent-panel-pending');
  let session = await page.evaluate('window.siteTools.eddy_session_status.execute({})');
  const projectId = session.projectId, route = '/api/composition/sessions/' + session.id;
  const claim = await api(route + '/claim', { claimRequestId: 'c'.repeat(64) }); session = claim.session;
  const document = { ...syntheticDocument(projectId), name: 'Agent live build', background: '#123456' };
  session = await api(route + '/source', { expectedVersion: session.version, files: sourceForDocument(document) }, claim.claimToken);
  const source = await api(route + '/source?observer=1');
  const built = await api(route + '/build', { expectedVersion: session.version, sourceRevision: source.revision, sourceHash: source.hash, document }, claim.claimToken);
  session = built.session;
  await page.evaluate("window.dispatchEvent(new Event('online'))");
  await wait("!![...document.querySelectorAll('.sites-composition button')].find(b=>b.textContent==='Show agent changes')").catch(() => {});
  check('accepted build replaces the initial white canvas without an inspection command', await page.evaluate("document.querySelector('[aria-label=\"Project name\"]').value==='Agent live build'&&document.querySelectorAll('.timeline-panel [aria-label^=\"Flash \"]').length>0"));
  check('active run keeps repeat handoff collapsed and previews secondary', await page.evaluate("document.querySelector('.agent-handoff-recovery')?.open===false&&!document.querySelector('.agent-handoff-content').checkVisibility()&&document.querySelector('.agent-panel-secondary').textContent==='Show agent changes'"));
  await capture('agent-panel-active');
  await api(route + '/complete', { expectedVersion: session.version }, claim.claimToken);
  await page.evaluate("window.dispatchEvent(new Event('online'))");
  await wait("document.querySelector('.sites-composition').textContent.includes('Revision complete.')&&!document.querySelector('[aria-label=\"Agent changes\"]')");
  check('completion shows the published composition and unlocks editing without refresh', await page.evaluate("document.querySelector('[aria-label=\"Project name\"]').value==='Agent live build'&&!document.querySelector('.sites-editor').classList.contains('is-read-only')"));
  await wait("document.querySelector('.workspace-status b').textContent==='Saved'");
  await new Promise(resolve => setTimeout(resolve, 2200));
  check('preview and completion do not autosave an untouched composition', workspaceWrites.length === 0);
  check('handoff keeps the same project URL and mounted editor', await page.evaluate('location.href') === stableUrl && await page.evaluate("document.querySelector('.studio-shell')===window.handoffShell"));
  check('completion leaves the composition and one clear request form', await page.evaluate("!document.querySelector('.sites-composition').checkVisibility()&&document.querySelector('.sites-revision-form h2').textContent==='Ask your agent'&&document.querySelector('.sites-revision-form button.agent-panel-primary').textContent==='Copy request for agent'&&document.querySelector('.sites-revision-form button.agent-panel-primary').disabled"));
  await capture('agent-handoff-completed');
  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  await capture('agent-panel-completed-laptop');
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.goto({ url: stableUrl, timeout: 30_000 });
  await wait("document.querySelector('[aria-label=\"Project name\"]')?.value==='Agent live build'");
  check('reload control resolves the already-published composition', await page.evaluate("!document.querySelector('.sites-editor').classList.contains('is-read-only')"));
  check('a completed handoff has no false unsaved-work warning', unloadDialogs === 0);

  const baseline = await api(`/api/projects/${projectId}/workspace`);
  heldProjectStatus = { revision: baseline.workspaceRevision, active_session_id: null };
  let external = await api('/api/composition/sessions', { projectId, expectedRevision: baseline.workspaceRevision, request: 'Update from another conversation', requestId: 'external-completed-handoff' });
  const externalRoute = '/api/composition/sessions/' + external.id;
  const externalClaim = await api(externalRoute + '/claim', { claimRequestId: 'd'.repeat(64) });
  const externalDocument = { ...document, name: 'External completed handoff', background: '#345678' };
  external = await api(externalRoute + '/source', { expectedVersion: externalClaim.session.version, files: sourceForDocument(externalDocument) }, externalClaim.claimToken);
  const externalSource = await api(externalRoute + '/source?observer=1');
  const externalBuild = await api(externalRoute + '/build', { expectedVersion: external.version, sourceRevision: externalSource.revision, sourceHash: externalSource.hash, document: externalDocument }, externalClaim.claimToken);
  await api(externalRoute + '/complete', { expectedVersion: externalBuild.session.version }, externalClaim.claimToken);
  heldProjectStatus = null;
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  const refreshed = await wait("document.querySelector('[aria-label=\"Project name\"]')?.value==='External completed handoff'&&!document.querySelector('.sites-editor').classList.contains('is-read-only')").then(() => true, () => false);
  check('a handoff completed between observations hot reloads the editable canvas', refreshed);

  await page.evaluate("document.querySelector('[aria-label=\"Back to Projects\"]').click()");
  await wait("!document.querySelector('.sites-editor')&&!!window.siteTools.eddy_create_session");
  const created = await page.evaluate("window.siteTools.eddy_create_session.execute({title:'Tool-created project',request:'A new editable animation',requestId:'tool-created-handoff'})");
  await wait("!!window.siteTools.eddy_session_status&&!!document.querySelector('.sites-editor')");
  check('tool-created new projects open the same handoff controls', await page.evaluate("document.querySelector('[aria-label=\"Agent controls\"]').getAttribute('aria-expanded')==='true'"));
  const nextDocument = { ...syntheticDocument(created.session.projectId), name: 'Tool-created live build', background: '#234567' };
  const tool = async (name: string, data: unknown = {}) => {
    await wait("[...document.querySelectorAll('.sites-composition button')].some(b=>b.textContent==='Refresh'&&!b.disabled)");
    return page.evaluate(`window.siteTools[${JSON.stringify('eddy_' + name)}].execute(${JSON.stringify(data)})`);
  };
  await tool('write_source', { files: sourceForDocument(nextDocument) }); await tool('build');
  await wait("document.querySelector('[aria-label=\"Project name\"]').value==='Tool-created live build'");
  check('Site-agent builds automatically share the live canvas', true);
  await tool('complete');
  await wait("!document.querySelector('.sites-editor').classList.contains('is-read-only')");
  check('tool-created project completion reaches editing without navigation', await page.evaluate('location.search') === '?project=' + created.session.projectId);

  await input('[aria-label="Changes for agent"]', 'Revise the saved composition');
  await click('Copy request for agent');
  await wait("!!document.querySelector('[aria-label=\"Agent changes\"]')&&document.querySelector('.sites-composition').textContent.includes('Request copied.')");
  const humanRequest = await page.evaluate('window.siteTools.eddy_session_status.execute({})');
  check('one human action saves the requested changes and copies the same request', humanRequest.request === 'Revise the saved composition' && await page.evaluate(`window.copiedHandoff.includes(${JSON.stringify(humanRequest.id)})`));
  await wait("!!document.querySelector('[aria-label=\"Agent changes\"]')");
  await tool('write_source', { files: sourceForDocument({ ...nextDocument, name: 'First revision preview' }) }); await tool('build');
  await wait("document.querySelector('[aria-label=\"Project name\"]').value==='First revision preview'");
  await click('View saved composition');
  await wait("document.querySelector('[aria-label=\"Project name\"]').value==='Tool-created live build'");
  await tool('write_source', { files: sourceForDocument({ ...nextDocument, name: 'Latest revision preview' }) }); await tool('build');
  check('selecting saved work pins it while newer agent builds arrive', await page.evaluate("document.querySelector('[aria-label=\"Project name\"]').value==='Tool-created live build'"));
  await tool('complete');
  await wait("document.querySelector('.project-view-status button')?.textContent==='Load latest composition'");
  check('completion preserves the deliberately selected saved view', await page.evaluate("document.querySelector('[aria-label=\"Project name\"]').value==='Tool-created live build'"));
  await click('Load latest composition');
  await wait("document.querySelector('[aria-label=\"Project name\"]').value==='Latest revision preview'&&!document.querySelector('.sites-editor').classList.contains('is-read-only')");
  check('loading the latest composition displays the published revision', true);
  await page.evaluate("document.querySelector('[aria-label=\"Back to Projects\"]').click()");
  await wait("!document.querySelector('.sites-editor')");
  const cancelled = await page.evaluate("window.siteTools.eddy_create_session.execute({title:'Cancel initial handoff',request:'Cancel before the first build',requestId:'cancel-initial-handoff'})");
  await wait("!!window.siteTools.eddy_session_status&&!!document.querySelector('.sites-editor')");
  const pending = await page.evaluate('window.siteTools.eddy_session_status.execute({})');
  await api('/api/composition/sessions/' + cancelled.session.id + '/cancel', { expectedVersion: pending.version });
  await page.evaluate('window.siteTools.eddy_session_status.execute({})');
  await wait("document.querySelector('.sites-composition').textContent.includes('Revision cancelled.')&&!document.querySelector('[aria-label=\"Agent changes\"]')");
  check('cancelling before the first build restores an editable Saved workspace', await page.evaluate("!document.querySelector('.sites-editor').classList.contains('is-read-only')&&document.querySelector('.workspace-status b').textContent==='Saved'"));
  await capture('agent-panel-cancelled');
  await page.evaluate('window.failCopy=true');
  await input('[aria-label="Changes for agent"]', 'Check blocked clipboard recovery');
  await click('Copy request for agent');
  await wait("document.querySelector('.sites-session-notice')?.textContent.includes('Automatic copy was blocked')");
  const blocked = await page.evaluate('window.siteTools.eddy_session_status.execute({})');
  check('blocked clipboard leaves one saved request ready to copy', blocked.request === 'Check blocked clipboard recovery' && await page.evaluate("!!document.querySelector('.agent-handoff .agent-panel-primary:not(:disabled)')"));
  await page.evaluate('window.failCopy=false'); await click('Copy request');
  await wait("document.querySelector('.sites-composition').textContent.includes('Request copied.')");
  check('copy retry reuses the saved request', (await page.evaluate('window.siteTools.eddy_session_status.execute({})')).id === blocked.id);
  assert.deepEqual(failures, [], 'Agent handoff regressions: ' + failures.join('; '));
} finally {
  await browser.close({ silent: true }); await new Promise<void>(resolve => server.close(() => resolve())); await runtime.dispose();
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); assert.ok(path.basename(root).startsWith('eddy-agent-handoff-'));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
