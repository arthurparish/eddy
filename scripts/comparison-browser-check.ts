import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
import { sourceForDocument } from '../src/shared/compositionSession';
import { syntheticDocument } from '../tests/synthetic';
// @ts-expect-error Shared disposable runtime.
import { sitesRuntime } from './sites-runtime.mjs';
// @ts-expect-error Standalone runner modules.
import { runComparison } from './comparison-runner.mjs';
// @ts-expect-error Standalone runner modules.
import { syntheticAdapter } from './comparison-synthetic-adapter.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-comparison-browser-'));
const runtime = await sitesRuntime(path.join(root, 'site'));
const browser = await openEddyBrowser({ logLevel: 'error' });
const server = http.createServer(async (incoming, outgoing) => {
  try {
    const headers = new Headers(); for (const [key, value] of Object.entries(incoming.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks = []; for await (const chunk of incoming) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://' + incoming.headers.host + incoming.url, { method: incoming.method, headers, body: ['GET', 'HEAD'].includes(incoming.method!) ? undefined : Buffer.concat(chunks) });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch { outgoing.writeHead(503); outgoing.end('Disposable comparison preview unavailable.'); }
});
let failure: unknown, projectIds: string[] = [];
const adapter = syntheticAdapter({ sourceFor: (projectId: string) => {
  const document = syntheticDocument(projectId); document.name = 'Independent synthetic output';
  document.background = ['#193d40', '#352652', '#54311e'][Math.max(0, projectIds.indexOf(projectId)) % 3];
  return sourceForDocument(document);
} });
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const api = async (route: string, data?: unknown, token?: string) => {
    const response = await fetch(origin + route, { method: data === undefined ? 'GET' : 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: data === undefined ? undefined : JSON.stringify(data) });
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
  };
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
  await page.evaluateOnNewDocument('window.siteTools={};document.modelContext={registerTool:t=>window.siteTools[t.name]=t,unregisterTool:n=>delete window.siteTools[n]};');
  const wait = async (expression: string, timeout = 30_000) => { const until = Date.now() + timeout; while (!await page.evaluate(expression)) { if (Date.now() > until) throw new Error('Timed out: ' + expression + '\n' + await page.evaluate('document.body.innerText')); await new Promise(resolve => setTimeout(resolve, 100)); } };
  const click = (text: string) => page.evaluate(`Array.from(document.querySelectorAll('button')).find(e=>e.textContent===${JSON.stringify(text)})?.click()`);
  const field = (label: string, value: string) => page.evaluate(`(()=>{const label=Array.from(document.querySelectorAll('label')).find(e=>e.firstChild?.textContent===${JSON.stringify(label)});const input=label?.querySelector('input,textarea,select');if(!input)throw Error('Missing field');const proto=input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:input instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event(input instanceof HTMLSelectElement?'change':'input',{bubbles:true}));})()`);
  await page.goto({ url: origin + '/?comparisons', timeout: 30_000 }); await wait('document.body.innerText.includes("One brief. Nine results.")');
  await field('Shared brief', 'Create a synthetic motion study.');
  await field('Shared context', 'Shared synthetic context');
  await click('4 / 5'); assert.ok((await page.evaluate('document.body.innerText')).includes('A × 4'));
  await page.evaluate('document.querySelectorAll(".comparison-group")[1].open=true');
  await page.evaluate('(()=>{const el=document.querySelectorAll(".comparison-group")[1].querySelectorAll("select")[0];Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(el,"append");el.dispatchEvent(new Event("change",{bubbles:true}));})()');
  await field('Instructions appended to the brief', 'Group B synthetic variation');
  await click('9'); assert.equal(await page.evaluate('document.querySelectorAll(".comparison-group").length'), 1);
  await click('3 / 3 / 3'); assert.equal(await page.evaluate('document.querySelectorAll(".comparison-group").length'), 3);
  assert.equal(await page.evaluate('document.querySelectorAll(".comparison-group")[1].querySelector("textarea").value'), 'Group B synthetic variation');
  await field('Group sizes', '1 / 8'); assert.ok((await page.evaluate('document.body.innerText')).includes('B × 8'));
  await click('3 / 3 / 3'); await click('Prepare nine isolated runs'); await wait('Array.from(document.querySelectorAll("button")).some(e=>e.textContent==="Copy batch handoff"&&!e.disabled)');
  assert.ok(!await page.evaluate('document.querySelector(\'label input[maxlength="200"]\')'));
  const batchId = await page.evaluate('new URLSearchParams(location.search).get("comparisons")');
  const ticket = await page.evaluate('window.siteTools.eddy_comparison_runner_ticket.execute({})');
  const manifest = await api(`/api/comparison-runner/${batchId}/manifest`, undefined, ticket.token);
  const detail = await api(`/api/comparisons/${batchId}`); projectIds = detail.runs.map((run: any) => run.project_id);
  const outcome = await runComparison(ticket, { adapter, home: path.join(root, 'profile'), log: () => {} });
  assert.equal(outcome.failed, 0, JSON.stringify(outcome.runs.filter((run: any) => run.error)));
  assert.equal(adapter.stats.runs, 9); assert.equal(adapter.stats.inspected, 9); assert.equal(adapter.stats.projects.size, 9);
  await wait('document.querySelectorAll(".comparison-stage video,.comparison-stage canvas,.comparison-stage [data-remotion-player]").length>0 || document.body.innerText.includes("9 / 9 complete")');
  await wait('document.body.innerText.includes("9 / 9 complete")');
  await wait('Array.from(document.querySelectorAll("button")).filter(e=>e.textContent==="Enlarge").length===9');
  await click('Play all'); await wait('document.body.innerText.includes("Pause all")'); await click('Pause all');
  await click('Pick'); await wait('document.body.innerText.includes("Picked")'); await click('Enlarge'); await wait('!!document.querySelector("[role=dialog]")'); await click('Close enlarged view');
  // A saved comparison link opens the picked run's project as its Takes view.
  const playersReady = 'document.querySelectorAll(".take-tile .take-stage:has(> div)").length===9';
  await page.goto({ url: origin + '/?comparisons=' + batchId, timeout: 30_000 }); await wait('!!document.querySelector(".takes-view")'); await wait(playersReady);
  assert.equal(await page.evaluate('document.querySelectorAll(".take-star.is-on").length'), 1, 'The picked run is the starred take.');
  const picked = detail.runs.find((run: any) => run.slot === 0)!;
  assert.ok((await page.evaluate('location.search') as string).includes(picked.project_id), 'Takes opens the starred (picked) run\'s project.');
  await page.evaluate('document.querySelector(".takes-play").click()'); await wait('document.querySelector(".takes-play").textContent==="Pause"');
  await wait('Number(document.querySelector("[aria-label=\\"Shared playhead\\"]").value)>0'); await page.evaluate('document.querySelector(".takes-play").click()');
  await page.evaluate('[...document.querySelectorAll(".take-star")][1].click()'); await wait('document.querySelectorAll(".take-star.is-on").length===2');
  await page.evaluate('[...document.querySelectorAll(".take-star")][1].click()'); await wait('document.querySelectorAll(".take-star.is-on").length===1');
  await page.evaluate('document.querySelectorAll(".take-tile")[4].dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))'); await wait('!!document.querySelector(".takes-focus-stage") && document.querySelector(".takes-focus-tag").textContent==="Take 5"');
  const take5 = detail.runs.find((run: any) => run.slot === 4)!.project_id;
  await page.evaluate('[...document.querySelectorAll(".takes-actions button")].find(b=>b.textContent==="Tweak this take").click()');
  await wait(`new URLSearchParams(location.search).get("project")===${JSON.stringify(take5)} && !!document.querySelector(".editor-workspace .stage-viewport") && !document.querySelector(".takes-view")`);
  for (const width of [1440, 1920, 390]) { await page.setViewport({ width, height: 900, deviceScaleFactor: 1 }); assert.ok(await page.evaluate('document.documentElement.scrollWidth<=innerWidth'), `Horizontal overflow at ${width}`); }
  const output = process.env.EDDY_COMPARISON_OUTPUT;
  if (output) { await mkdir(output, { recursive: true }); await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 }); const capture = await page._client().send('Page.captureScreenshot', { format: 'png' }); await writeFile(path.join(output, 'comparison-nine-results.png'), Buffer.from(capture.value.data, 'base64')); }
  console.log('PASS: actual comparison UI presets and preserved inputs; nine concurrent isolated agents through per-run MCP bridges through context/write/build/PNG/complete; no sibling context; read-only grid, playback, picks and enlargement; the saved link opens Takes (nine players, starred pick, shared playback, starring, Focus, Tweak into the take’s project) and responsive layout. No inference performed.');
} finally { server.closeAllConnections(); await Promise.all([new Promise(resolve => server.close(resolve))]); await browser.close({ silent: true }); await runtime.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
