// Selection stability: selecting each element kind in turn leaves the timeline, every field of the selection panel's
// fixed sections and the panel's height at the same pixel positions, at 1440 × 820 and 1920 × 960.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
import { syntheticDocument } from '../tests/synthetic';
// @ts-expect-error Existing local disposable Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-selection-stability-')), runtime = await sitesRuntime(root), browser = await openEddyBrowser({ logLevel: 'error' });
const proxy = http.createServer(async (req, res) => {
  try {
    const headers = new Headers(); for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value)); headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
try {
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const response = await fetch(origin + '/api/projects', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ document: syntheticDocument('stability') }) });
  const created = await response.json(); assert.ok(response.ok, JSON.stringify(created));
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.setViewport({ width: 1440, height: 820, deviceScaleFactor: 1 });
  const wait = async (expression: string) => { const end = Date.now() + 30_000; while (!await page.evaluate(expression)) { if (Date.now() > end) throw new Error('Timed out: ' + expression); await new Promise(resolve => setTimeout(resolve, 50)); } };
  const paint = () => page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  const rows = () => page.evaluate('document.querySelectorAll("[data-element-row]").length') as Promise<number>;
  await page.goto({ url: origin + '/?project=' + created.document.id, timeout: 60_000 }); await wait('!!document.querySelector(".editor-workspace .stage-viewport")');
  // One layer of each kind the Insert menu makes without a file: text (seeded), shape, polygon and filled path.
  for (const kind of ['Shape', 'Polygon', 'Filled path']) {
    const before = await rows();
    await page.evaluate(`[...document.querySelectorAll('.timeline-head button')].find(b=>b.textContent.trim().startsWith('Insert')).click()`);
    await wait(`!!document.querySelector('.action-menu[aria-label=Insert]')`);
    await page.evaluate(`[...document.querySelectorAll('.action-menu[aria-label=Insert] button')].find(b=>b.textContent===${JSON.stringify(kind)}).click()`);
    await wait(`document.querySelectorAll("[data-element-row]").length===${before + 1}`);
    await page.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"); await paint();
  }
  const kinds = await page.evaluate('[...document.querySelectorAll("[data-element-row]")].map(r=>r.dataset.elementId)') as string[];
  assert.ok(kinds.length >= 4, `expected four layers, found ${kinds.length}`);
  // Positions of everything that must not move: the timeline, the panel, each fixed section and each of its fields.
  const measure = () => page.evaluate(`(()=>{
    const box = e => { const r = e.getBoundingClientRect(); return [Math.round(r.left*2)/2, Math.round(r.top*2)/2, Math.round(r.width*2)/2, Math.round(r.height*2)/2].join(','); };
    const panel = document.querySelector('.editor-workspace > .inspector-panel'), summary = document.querySelector('.selection-summary');
    return { kind: summary?.dataset.kind, timeline: box(document.querySelector('.editor-workspace > .timeline-panel')), panel: box(panel),
      sections: [...summary.querySelectorAll('.summary-section')].map(e => e.dataset.section + ':' + box(e)),
      fields: [...summary.querySelectorAll('.summary-section input, .summary-section textarea, .summary-section button')].map(box),
      more: box(document.querySelector('.inspector-more > summary')) };
  })()`) as Promise<{ kind: string; timeline: string; panel: string; sections: string[]; fields: string[]; more: string }>;
  for (const [width, height] of [[1440, 820], [1920, 960]]) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 }); await paint();
    let reference: Awaited<ReturnType<typeof measure>> | null = null;
    for (const id of kinds) {
      await page.evaluate(`document.querySelector('[data-element-row][data-element-id="${id}"] .timeline-layer-select').click()`);
      await wait(`document.querySelector('[data-element-row][data-element-id="${id}"]').classList.contains('is-expanded') && !!document.querySelector('.selection-summary')`); await paint();
      const sample = await measure();
      if (!reference) { reference = sample; continue; }
      const { kind, ...rest } = sample, { kind: firstKind, ...first } = reference;
      assert.deepEqual(rest, first, `Selecting ${kind} after ${firstKind} moved the panel or timeline at ${width}×${height}`);
    }
    // Collapsed property lanes of the selected row are the only timeline change; the panel above stays put.
    console.log(`PASS ${width}×${height}: ${kinds.length} layers (${(await page.evaluate('[...document.querySelectorAll("[data-element-row] .timeline-layer-select i")].map(i=>i.textContent).join(" ")'))}) keep every panel field, the panel height and the timeline in place`);
  }
} finally { proxy.closeAllConnections(); await new Promise(resolve => proxy.close(resolve)); await browser.close({ silent: true }); await runtime.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
