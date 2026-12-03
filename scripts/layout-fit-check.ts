// Layout fit: at full-window sizes the Projects, Tweak and Takes screens fill the viewport exactly (the document never scrolls
// and no element in the app overflows), and at sidebar width (420 px) the editor keeps its canvas and transport in view
// with Selection and Layers as tabs under them. Disposable D1/R2 data seeded with a synthetic sixteen-take round.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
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

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-ui-screenshots-'));
const runtime = await sitesRuntime(path.join(root, 'site'));
const browser = await openEddyBrowser({ logLevel: 'error' });
const server = http.createServer(async (incoming, outgoing) => {
  try {
    const headers = new Headers(); for (const [key, value] of Object.entries(incoming.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'layout-fit@example.test');
    const chunks = []; for await (const chunk of incoming) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://' + incoming.headers.host + incoming.url, { method: incoming.method, headers, body: ['GET', 'HEAD'].includes(incoming.method!) ? undefined : Buffer.concat(chunks) });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch { outgoing.writeHead(503); outgoing.end('Disposable preview unavailable.'); }
});
let projectIds: string[] = [];
const adapter = syntheticAdapter({ sourceFor: (projectId: string) => {
  const document = syntheticDocument(projectId); document.name = 'Synthetic take';
  const index = Math.max(0, projectIds.indexOf(projectId));
  document.background = ['#193d40', '#352652', '#54311e'][index % 3];
  // Takes 2 and 3 are square and portrait, so the canvas-size check covers every common shape.
  if (index === 1) { document.width = 900; document.height = 900; } else if (index === 2) { document.width = 1080; document.height = 1920; }
  // Take 4 has 120 layers, more rows than the layer panel can show, which must scroll inside it and leave the canvas alone.
  else if (index === 3) { document.width = 900; document.height = 900; document.elements = Array.from({ length: 120 }, (_, n) => ({ ...document.elements[0], id: `layer-${n}`, name: `Layer ${n + 1}` })); }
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
  // Sixteen takes: the most one round can have.
  await field('Group sizes', '16'); await click('Prepare nine isolated runs');
  await wait('Array.from(document.querySelectorAll("button")).some(e=>e.textContent==="Copy batch handoff"&&!e.disabled)');
  const batchId = await page.evaluate('new URLSearchParams(location.search).get("comparisons")') as string;
  const ticket = await page.evaluate('window.siteTools.eddy_comparison_runner_ticket.execute({})');
  const detail = await (await fetch(`${origin}/api/comparisons/${batchId}`, { headers: { Origin: origin } })).json() as any;
  projectIds = detail.runs.map((run: any) => run.project_id);
  const outcome = await runComparison(ticket, { adapter, home: path.join(root, 'profile'), log: () => {} });
  assert.equal(outcome.failed, 0, JSON.stringify(outcome.runs.filter((run: any) => run.error)));
  // Elements whose content is taller or wider than their box (scrolling or clipped), ignoring invisible ones and
  // single-line text inputs, whose scroll size tracks the caret rather than the layout, and 1×1 text kept for assistive tech.
  const overflowing = () => page.evaluate(`Array.from(document.querySelectorAll('body *')).filter(e=>{
    const r=e.getBoundingClientRect(); if(!r.width||!r.height||r.width<=1&&r.height<=1) return false;
    if(e.matches('input:not([type=range]),select,option,svg *,canvas,video,img')) return false;
    if(getComputedStyle(e).display==='contents') return false;
    return e.scrollHeight>e.clientHeight+1&&getComputedStyle(e).overflowY!=='visible' || e.scrollWidth>e.clientWidth+1&&getComputedStyle(e).overflowX!=='visible';
  }).slice(0,8).map(e=>e.tagName.toLowerCase()+(e.id?'#'+e.id:'')+'.'+[...e.classList].join('.')+' '+e.scrollWidth+'x'+e.scrollHeight+' in '+e.clientWidth+'x'+e.clientHeight)`) as Promise<string[]>;
  const documentFits = () => page.evaluate('document.documentElement.scrollHeight<=innerHeight&&document.documentElement.scrollWidth<=innerWidth') as Promise<boolean>;
  const screens: [string, string, string][] = [
    ['Projects', '/', 'document.body.innerText.length>0 && !document.body.innerText.includes("Loading")'],
    ['Tweak', '/?project=' + encodeURIComponent(projectIds[0]), '!!document.querySelector(".editor-workspace .stage-viewport")'],
    ['Takes', '/?project=' + encodeURIComponent(projectIds[0]) + '&view=takes', 'document.querySelectorAll(".take-tile .take-stage:has(> div)").length===16'],
  ];
  const failures: string[] = [];
  for (const [name, route, ready] of screens) for (const [width, height] of [[1440, 820], [1920, 960], [1280, 720]]) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto({ url: origin + route, timeout: 30_000 }); await wait(ready); await new Promise(r => setTimeout(r, 800));
    if (!await documentFits()) failures.push(`${name} ${width}×${height}: the document scrolls`);
    const over = await overflowing(); if (over.length) failures.push(`${name} ${width}×${height}: ${over.join('; ')}`);
    // The canvas is as large as its stage allows: the composition fills at least 90% of the stage's limiting dimension,
    // and the stage takes at least 55% of the workspace height (layer rows and transport take the rest).
    if (name === 'Tweak') for (const [shape, id] of [['16:9', projectIds[0]], ['1:1', projectIds[1]], ['9:16', projectIds[2]], ['1:1 with 120 layers', projectIds[3]]] as const) {
      if (shape !== '16:9') { await page.goto({ url: origin + '/?project=' + encodeURIComponent(id), timeout: 30_000 }); await wait(ready); await new Promise(r => setTimeout(r, 800)); }
      const fit = await page.evaluate(`(()=>{const v=document.querySelector('.editor-workspace .stage-viewport').getBoundingClientRect(),a=document.querySelector('.editor-workspace .stage-viewport .preview-aspect').getBoundingClientRect(),w=document.querySelector('.editor-workspace').getBoundingClientRect();return {fill:Math.max(a.width/v.width,a.height/v.height),share:v.height/w.height,canvas:Math.round(a.width)+'×'+Math.round(a.height)}})()`) as { fill: number; share: number; canvas: string };
      if (fit.fill < 0.9) failures.push(`Tweak ${width}×${height} ${shape}: the canvas (${fit.canvas}) fills only ${Math.round(fit.fill * 100)}% of its stage`);
      if (fit.share < 0.55) failures.push(`Tweak ${width}×${height} ${shape}: the stage is only ${Math.round(fit.share * 100)}% of the workspace height`);
    }
    // Every take of a sixteen-take round is fully visible at once.
    if (name === 'Takes') { const hidden = await page.evaluate(`[...document.querySelectorAll('.take-card')].filter(e=>{const r=e.getBoundingClientRect(),a=document.querySelector('.takes-grid-area').getBoundingClientRect();return r.top<a.top||r.bottom>a.bottom+0.5||r.left<a.left||r.right>a.right+0.5}).length`) as number; if (hidden) failures.push(`Takes ${width}×${height}: ${hidden} of 16 takes are cut off`); }
  }
  // Sidebar width: canvas and transport stay in view; Selection and Layers are tabs under them.
  await page.setViewport({ width: 420, height: 900, deviceScaleFactor: 1 });
  await page.goto({ url: origin + screens[1][1], timeout: 30_000 }); await wait(screens[1][2]); await new Promise(r => setTimeout(r, 800));
  if (!await documentFits()) failures.push('Tweak 420×900: the document scrolls');
  const inView = (selector: string) => page.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();return !!r&&r.width>0&&r.top>=0&&r.left>=0&&r.bottom<=innerHeight&&r.right<=innerWidth})()`) as Promise<boolean>;
  for (const selector of ['.editor-workspace .stage-viewport', '.editor-workspace .transport', '#selection-tab', '#layers-tab']) if (!await inView(selector)) failures.push(`Tweak 420×900: ${selector} is not fully in view`);
  const shown = (selector: string) => page.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&e.getBoundingClientRect().height>0})()`) as Promise<boolean>;
  if (!await shown('.editor-workspace > .inspector-panel') || await shown('.editor-workspace > .timeline-panel')) failures.push('Tweak 420×900: the Selection tab does not show only the selection panel');
  await page.evaluate('document.querySelector("#layers-tab").click()'); await new Promise(r => setTimeout(r, 200));
  if (await shown('.editor-workspace > .inspector-panel') || !await shown('.editor-workspace > .timeline-panel')) failures.push('Tweak 420×900: the Layers tab does not show only the layer rows');
  if (!await inView('.editor-workspace .stage-viewport')) failures.push('Tweak 420×900: the canvas leaves the view on the Layers tab');
  assert.deepEqual(failures, [], failures.join('\n'));
  console.log('PASS: the Tweak canvas fills its stage (16:9, 1:1, 9:16 and 120 layers) and the stage takes most of the workspace; Projects, Tweak and Takes (sixteen takes all in view) fill 1440×820, 1920×960 and 1280×720 with no document scroll and no overflowing element; at 420 px the canvas and transport stay in view and Selection/Layers switch as tabs.');
} finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await browser.close({ silent: true }); await runtime.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
