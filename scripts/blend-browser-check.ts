import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openBrowser } from '@remotion/renderer';
import { build } from 'esbuild';
import { mediaPreviewPlugin } from './media-preview-source';
import { blendFixtures } from './blend-fixtures';
import { BLEND_MODES } from '../src/editor/document';
// @ts-expect-error Disposable local Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const output = path.resolve(process.argv.find(a => a.startsWith('--output='))?.slice(9) ?? '.cache/blend-browser');
await mkdir(output, { recursive: true });
const temporary = await mkdtemp(path.join(os.tmpdir(), 'eddy-blend-browser-'));
const runtime = await sitesRuntime(temporary), browser = await openBrowser('chrome', { logLevel: 'error' });
const resourceBundle = await build({ stdin: { contents: `import React from 'react';import {DocumentRenderer} from './src/editor/DocumentRenderer';import {renderStillOnWeb} from '@remotion/web-renderer';
window.blendResources=async(doc,repeats=1)=>{const Native=window.OffscreenCanvas;let surfaces=[],draws=0;const original=OffscreenCanvasRenderingContext2D.prototype.drawImage;
window.OffscreenCanvas=new Proxy(Native,{construct(Target,args){const canvas=new Target(...args);surfaces.push({width:canvas.width,height:canvas.height});return canvas;}});
OffscreenCanvasRenderingContext2D.prototype.drawImage=function(...args){draws++;return original.apply(this,args);};
try{const counts=[];for(let frame=0;frame<repeats;frame++){const start=surfaces.length;await renderStillOnWeb({composition:{id:'resource',component:DocumentRenderer,width:doc.width,height:doc.height,fps:30,durationInFrames:12,defaultProps:{composition:doc}},inputProps:{composition:doc},frame:frame%12});counts.push(surfaces.length-start);}return {surfaces,draws,counts};}catch(e){return {error:String(e),surfaces,draws};}finally{window.OffscreenCanvas=Native;OffscreenCanvasRenderingContext2D.prototype.drawImage=original;}};
window.blendResourceControl=async(width,count)=>{const Control=()=> <div data-structured-effects style={{position:'absolute',width,height:width}}>{Array.from({length:count},(_,i)=><div key={i} style={{position:'absolute',width:100,height:100,background:'#b07040',mixBlendMode:'multiply'}} />)}</div>;try{await renderStillOnWeb({composition:{id:'control',component:Control,width,height:width,fps:30,durationInFrames:12,defaultProps:{}},frame:0});return null;}catch(e){return String(e);}};`, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, format: 'iife', plugins: [mediaPreviewPlugin] });
const proxy = http.createServer(async (req, res) => {
  try {
    if (req.url === '/blend-resource.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(resourceBundle.outputFiles[0].text); return; }
    const headers = new Headers(); for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
const checks: string[] = [];
try {
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve)); const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const api = async (route: string, data?: unknown, method = 'POST') => {
    const response = await fetch(origin + route, data === undefined ? undefined : { method, headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
  };
  const document = blendFixtures().find(f => f.id === 'ordinary-layering-control')!.document;
  const created = await api('/api/projects', { document }), projectId = created.document.id;
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
  const wait = async (expression: string) => { const deadline = Date.now() + 30000; while (!await page.evaluate(expression)) { assert.ok(Date.now() < deadline, expression); await new Promise(resolve => setTimeout(resolve, 60)); } };
  const persist = async (mode?: string) => { const deadline = Date.now() + 30000; while (true) { const value = await api(`/api/projects/${projectId}/workspace`); if (value.document.elements[1].blendMode === mode) { await wait("document.querySelector('.workspace-status b')?.textContent==='Saved'"); return value.document; } assert.ok(Date.now() < deadline, 'Blend edit not saved'); await new Promise(resolve => setTimeout(resolve, 80)); } };
  const go = async () => { await page.goto({ url: origin + '/?project=' + projectId, timeout: 30000 }); await wait("!!document.querySelector('.sites-editor')"); await page.evaluate("[...document.querySelectorAll('.timeline-layer-select')].find(b=>b.textContent.includes('foreground')).click()"); await wait("!!document.querySelector('button[aria-label=\"Blend / Composite\"]')"); };
  const choose = async (label: string) => { await page.evaluate("document.querySelector('button[aria-label=\"Blend / Composite\"]').click()"); await page.evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(label)}&&!b.disabled).click()`); };
  const undo = async (redo = false) => { await page.evaluate('document.activeElement?.blur()'); for (const type of ['rawKeyDown', 'keyUp'] as const) await page._client().send('Input.dispatchKeyEvent', { type, key: 'z', code: 'KeyZ', modifiers: redo ? 10 : 2, windowsVirtualKeyCode: 90 }); };
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 }); await go();
  assert.equal(await page.evaluate("document.querySelector('button[aria-label=\"Blend / Composite\"]').textContent.trim()"), 'Normal');
  for (const mode of BLEND_MODES.filter(m => m !== 'normal')) { await choose(mode[0].toUpperCase() + mode.slice(1)); const saved = await persist(mode); assert.deepEqual(saved.elements[1].base, document.elements[1].base); assert.deepEqual(saved.elements[1].tracks, []); assert.equal(await page.evaluate("getComputedStyle(document.querySelector('[data-composition-id=foreground]')).mixBlendMode"), mode); }
  checks.push('All seven modes in one contextual selector; default Normal; every non-normal mode autosaves and immediately affects native preview');
  await undo(); await persist('lighten'); await undo(true); await persist('difference');
  checks.push('One selection is one undo/redo action; base/tracks remain unchanged');
  await go(); await persist('difference'); checks.push('Reload preserves static mode and editable elements');
  for (const [width, height] of [[1440, 900], [1920, 1080]]) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    const button = await page.evaluate("(()=>{const r=document.querySelector('button[aria-label=\"Blend / Composite\"]').getBoundingClientRect();return {left:r.left,right:r.right,height:r.height};})()");
    assert.ok(button.left >= 0 && button.right <= width && button.height < 40);
    const shot = await page._client().send('Page.captureScreenshot', { format: 'png' }); await writeFile(path.join(output, `inspector-${width}.png`), Buffer.from(shot.value.data, 'base64'));
  }
  checks.push('Compact, accessible selector at 1440×900 and 1920×1080 alongside Effects/Mask');
  await choose('Normal'); const normal = await persist(); assert.ok(normal.elements.every((e: any) => e.blendMode === undefined)); await go(); await persist();
  checks.push('Selecting Normal removes the optional field; autosave/reload retains ordinary normal composition');
  await page.evaluate("new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='/blend-resource.js';s.onload=resolve;s.onerror=reject;document.head.appendChild(s);})");
  const flat = blendFixtures().find(f => f.id === 'multiply-flat')!.document;
  const repeated = await page.evaluate(`window.blendResources(${JSON.stringify(flat)},12)`); assert.ok(!repeated.error); assert.ok(repeated.counts.every((n: number) => n === repeated.counts[0]));
  const excessive = { ...flat, width: 4096, height: 4096, elements: Array.from({ length: 5 }, (_, i) => ({ ...flat.elements[1], id: 'load' + i })) };
  const rejection = await page.evaluate(`window.blendResources(${JSON.stringify(excessive)})`); assert.match(rejection.error, /256 MiB/);
  const dimension = await page.evaluate(`window.blendResources(${JSON.stringify({ ...flat, width: 5000 })})`); assert.match(dimension.error, /4096/);
  const actualDimensionRejection = await page.evaluate('window.blendResourceControl(5000,1)'); assert.match(actualDimensionRejection, /4096/);
  const actualAllocationRejection = await page.evaluate('window.blendResourceControl(4096,4)'); assert.match(actualAllocationRejection, /256 MiB/);
  checks.push('Repeated frames use a fixed number of transient surfaces; excessive dimensions/frame bytes fail explicitly');
  checks.push('Independent native DOM controls exercise the actual exporter allocation guards, separately from preview estimates');
  await writeFile(path.join(output, 'summary.json'), JSON.stringify({ pass: true, checks, repeated, resourceRejection: rejection, dimensionRejection: dimension, actualDimensionRejection, actualAllocationRejection }, null, 2));
  console.log('PASS Blend Inspector/persistence/undo/normal-control/resource bounds');
} finally {
  await browser.close({ silent: true }); await runtime.dispose(); await new Promise<void>(resolve => proxy.close(() => resolve()));
  assert.ok(path.resolve(temporary).startsWith(path.resolve(os.tmpdir()) + path.sep + 'eddy-blend-browser-'));
  await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
