// Captures the Projects, editor and comparisons screens at the widths the UI consolidation targets, against disposable
// D1/R2 data seeded with a synthetic nine-run comparison. Usage: tsx scripts/ui-screenshots.ts <output directory>
// Screenshots stay outside source control.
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

const output = path.resolve(process.argv[2] ?? '.cache/ui-screenshots');
const sizes = [[1440, 820], [1920, 960], [420, 900]] as const;
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-ui-screenshots-'));
const runtime = await sitesRuntime(path.join(root, 'site'));
const browser = await openEddyBrowser({ logLevel: 'error' });
const server = http.createServer(async (incoming, outgoing) => {
  try {
    const headers = new Headers(); for (const [key, value] of Object.entries(incoming.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'screenshots@example.test');
    const chunks = []; for await (const chunk of incoming) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://' + incoming.headers.host + incoming.url, { method: incoming.method, headers, body: ['GET', 'HEAD'].includes(incoming.method!) ? undefined : Buffer.concat(chunks) });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch { outgoing.writeHead(503); outgoing.end('Disposable preview unavailable.'); }
});
let projectIds: string[] = [];
const adapter = syntheticAdapter({ sourceFor: (projectId: string) => {
  const document = syntheticDocument(projectId); document.name = 'Synthetic take';
  document.background = ['#193d40', '#352652', '#54311e'][Math.max(0, projectIds.indexOf(projectId)) % 3];
  return sourceForDocument(document);
} });
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
  await page.evaluateOnNewDocument('window.siteTools={};document.modelContext={registerTool:t=>window.siteTools[t.name]=t,unregisterTool:n=>delete window.siteTools[n]};');
  const wait = async (expression: string, timeout = 30_000) => { const until = Date.now() + timeout; while (!await page.evaluate(expression)) { if (Date.now() > until) throw new Error('Timed out: ' + expression); await new Promise(r => setTimeout(r, 100)); } };
  const click = (text: string) => page.evaluate(`Array.from(document.querySelectorAll('button')).find(e=>e.textContent===${JSON.stringify(text)})?.click()`);
  const field = (label: string, value: string) => page.evaluate(`(()=>{const label=Array.from(document.querySelectorAll('label')).find(e=>e.firstChild?.textContent===${JSON.stringify(label)});const input=label?.querySelector('input,textarea');const proto=input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await page.goto({ url: origin + '/?comparisons', timeout: 30_000 }); await wait('document.body.innerText.includes("One brief. Nine results.")');
  await field('Shared brief', 'Create a synthetic motion study.');
  await click('3 / 3 / 3'); await click('Prepare nine isolated runs');
  await wait('Array.from(document.querySelectorAll("button")).some(e=>e.textContent==="Copy batch handoff"&&!e.disabled)');
  const batchId = await page.evaluate('new URLSearchParams(location.search).get("comparisons")') as string;
  const ticket = await page.evaluate('window.siteTools.eddy_comparison_runner_ticket.execute({})');
  const detail = await (await fetch(`${origin}/api/comparisons/${batchId}`, { headers: { Origin: origin } })).json() as any;
  projectIds = detail.runs.map((run: any) => run.project_id);
  const outcome = await runComparison(ticket, { adapter, home: path.join(root, 'profile'), log: () => {} });
  assert.equal(outcome.failed, 0, JSON.stringify(outcome.runs.filter((run: any) => run.error)));
  await mkdir(output, { recursive: true });
  const screens: [string, string, string][] = [
    ['home', '/', 'document.body.innerText.length>0 && !document.body.innerText.includes("Loading")'],
    ['editor', '/?project=' + encodeURIComponent(projectIds[0]), '!!document.querySelector(".stage-viewport")'],
    ['selected', '/?project=' + encodeURIComponent(projectIds[0]) + '#select', '!!document.querySelector(".editor-workspace .stage-viewport") && (!!document.querySelector(".selection-summary") || (document.querySelector("[data-element-row] .timeline-layer-select")?.click(), false))'],
    ['comparisons', '/?comparisons=' + batchId, 'Array.from(document.querySelectorAll("button")).filter(e=>e.textContent==="Enlarge").length===9'],
  ];
  for (const [name, route, ready] of screens) for (const [width, height] of sizes) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto({ url: origin + route, timeout: 30_000 }); await wait(ready);
    await new Promise(r => setTimeout(r, 1500));
    const capture = await page._client().send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(output, `${name}-${width}x${height}.png`), Buffer.from(capture.value.data, 'base64'));
  }
  console.log(`Saved ${screens.length * sizes.length} screenshots to ${output}`);
} finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await browser.close({ silent: true }); await runtime.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
