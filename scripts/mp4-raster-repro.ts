import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openBrowser } from '@remotion/renderer';
import { blankDocument } from '../src/shared/compositionSession';
import { makeBase, type CompositionDocument, type CompositionElement } from '../src/editor/document';
import { exec, ffmpeg } from './video-fixture';
// @ts-expect-error Local Site runtime helper.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-raster-'));
const runtime = await sitesRuntime(root);
const browser = await openBrowser('chrome', { logLevel: 'error' });
const proxy = http.createServer(async (req, res) => {
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const result = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    res.writeHead(result.status, Object.fromEntries(result.headers)); res.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});

const scale = Number(process.env.EDDY_REPRO_SCALE ?? '0.5555555556');
const filledBorder = process.env.EDDY_REPRO_OPAQUE === '1';
let document = { ...blankDocument('raster-repro', 'Raster repro'), width: 1000, height: 600, duration: 3, background: '#101019' } as CompositionDocument;
const element = (id: string, kind: CompositionElement['kind'], parentId: string | null, base: Partial<CompositionElement['base']>): CompositionElement =>
  ({ id, name: id, kind, parentId, visible: true, locked: false, inFrame: 0, outFrame: 3, base: makeBase(base), tracks: [] });
const group = element('root-scale', 'group', null, { x: 0, y: 0, width: 1800, height: 1080, scaleX: scale, scaleY: scale });
const title = { ...element('fine-text', 'text', group.id, { x: 220, y: 140, width: 1100, height: 80, fontSize: 18 }), text: 'Fine geometry and 18px text: 0123456789', textAppearance: { fontFamily: 'Arial', fontWeight: 400, lineHeight: 1.2, textAlign: 'left' as const, color: '#ffffff', italic: false } };
const filled = { ...element('filled', 'shape', group.id, { x: 220, y: 280, width: 400, height: 180 }), shapeAppearance: { fill: '#8670e8', borderColor: '#aa92ff', borderWidth: 2, radius: 36 } };
const ring = { ...element('ring', 'shape', group.id, { x: 760, y: 270, width: 220, height: 220 }), shapeAppearance: { fill: filledBorder ? '#28203e' : 'transparent', borderColor: '#a970ff', borderWidth: 2, radius: 110 } };
document.elements = [group, title, filled, ring];
if (process.env.EDDY_REPRO_DOCUMENT) document = { ...JSON.parse(await readFile(process.env.EDDY_REPRO_DOCUMENT, 'utf8')) as CompositionDocument, duration: 3 };

try {
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const created = await fetch(origin + '/api/projects', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ document }) });
  if (created.status !== 201) throw new Error(`Fixture create failed (${created.status}): ${await created.text()}`);
  const workspace = await created.json();
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page._client().send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 950, deviceScaleFactor: 1, mobile: false });
  await page.goto({ url: origin + '/?project=' + workspace.document.id, timeout: 20000 });
  const wait = async (expression: string, timeout = 15000) => { const end = Date.now() + timeout; while (!await page.evaluate(expression)) { if (Date.now() > end) throw new Error('Timed out: ' + expression + ' ' + await page.evaluate('document.body.innerText')); await new Promise(resolve => setTimeout(resolve, 100)); } };
  await wait("!!document.querySelector('.preview-aspect')");
  const preview = await page.evaluate(`(() => {
    const style = document.createElement('style'); style.textContent = '.stage-viewport{position:fixed!important;left:0!important;top:0!important;z-index:99999!important;background:#101019!important}.stage-viewport,.preview-fit,.preview-aspect{width:1000px!important;height:600px!important;max-width:none!important;max-height:none!important}.preview-aspect{border:0!important;box-shadow:none!important}'; document.head.append(style);
    const root = document.querySelector('[data-composition-id=root-scale]');
    const preview = document.querySelector('.preview-aspect');
    const rect = preview.getBoundingClientRect();
    return {rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},devicePixelRatio,composition:{width:1000,height:600},transform:getComputedStyle(root).transform,matrix:new DOMMatrix(getComputedStyle(root).transform).toString()};
  })()`);
  await new Promise(resolve => setTimeout(resolve, 200));
  const rect = await page.evaluate("(()=>{const r=document.querySelector('.preview-aspect').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()");
  assert.equal(rect.width, 1000); assert.equal(rect.height, 600);
  const { value: still } = await page._client().send('Page.captureScreenshot', { format: 'png', clip: { x: rect.x, y: rect.y, width: 1000, height: 600, scale: 1 }, captureBeyondViewport: true });
  const stillPath = path.join(root, 'preview.png'); await writeFile(stillPath, Buffer.from(still.data, 'base64'));
  await page.evaluate("[...document.querySelectorAll('.action-menu-trigger')].find(button=>button.textContent.includes('File')).click()");
  await wait("!!document.querySelector('.action-menu[aria-label=File]')");
  await page.evaluate("[...document.querySelectorAll('.action-menu[aria-label=File] [role=menuitem]')].find(button=>button.textContent==='Export MP4').click()");
  await wait("!!document.querySelector('.sites-export a') || !!document.querySelector('.sites-export [role=alert]')", 120000);
  const output = await page.evaluate("({link:document.querySelector('.sites-export a')?.href,error:document.querySelector('.sites-export [role=alert]')?.textContent})");
  assert.ok(output.link, output.error);
  const bytes = await page.evaluate("fetch(document.querySelector('.sites-export a').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  const mp4Path = path.join(root, 'export.mp4'); await writeFile(mp4Path, Uint8Array.from(bytes));
  const framePath = path.join(root, 'export.png');
  await exec(ffmpeg, ['-y', '-v', 'error', '-i', mp4Path, '-frames:v', '1', framePath], { windowsHide: true });
  const probe = await exec('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', mp4Path], { windowsHide: true });
  const stream = JSON.parse(probe.stdout).streams[0];
  console.log(JSON.stringify({ preview, export: { composition: { width: document.width, height: document.height }, raster: { width: stream.width, height: stream.height }, scale: 1, allowHtmlInCanvas: false, transform: preview.transform }, artifacts: { stillPath, framePath, mp4Path } }, null, 2));
  assert.equal(stream.width, 1000); assert.equal(stream.height, 600);
  if (process.env.EDDY_REPRO_DOCUMENT) console.log('Real document MP4 exported for visual inspection.');
  const pixels = async (file: string) => (await exec(ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 2_000_000, windowsHide: true })).stdout as Buffer;
  const ringBounds = scale === 1 ? [750, 260, 990, 500] : [810, 380, 955, 525];
  const countPurple = (rgb: Buffer, bounds = ringBounds) => {
    let count = 0;
    for (let y = bounds[1]; y < bounds[3]; y++) for (let x = bounds[0]; x < bounds[2]; x++) {
      const i = (y * 1000 + x) * 3;
      if (rgb[i] > 75 && rgb[i + 2] > rgb[i] * 1.2 && rgb[i + 2] > rgb[i + 1] * 1.4) count++;
    }
    return count;
  };
  const previewRgb = await pixels(stillPath);
  const exportRgb = await pixels(framePath);
  const previewRing = countPurple(previewRgb);
  const exportRing = countPurple(exportRgb);
  const midX = Math.floor((ringBounds[0] + ringBounds[2]) / 2), midY = Math.floor((ringBounds[1] + ringBounds[3]) / 2);
  const quadrants = [
    [ringBounds[0], ringBounds[1], midX, midY], [midX, ringBounds[1], ringBounds[2], midY],
    [ringBounds[0], midY, midX, ringBounds[3]], [midX, midY, ringBounds[2], ringBounds[3]],
  ].map(bounds => countPurple(exportRgb, bounds));
  const countPixels = (rgb: Buffer, bounds: number[], match: (r: number, g: number, b: number) => boolean) => {
    let count = 0;
    for (let y = bounds[1]; y < bounds[3]; y++) for (let x = bounds[0]; x < bounds[2]; x++) {
      const i = (y * 1000 + x) * 3;
      if (match(rgb[i], rgb[i + 1], rgb[i + 2])) count++;
    }
    return count;
  };
  const textBounds = scale === 1 ? [210, 130, 720, 175] : [510, 325, 800, 355];
  const fillBounds = scale === 1 ? [250, 310, 590, 430] : [535, 405, 730, 480];
  const textPixels = [previewRgb, exportRgb].map(rgb => countPixels(rgb, textBounds, (r, g, b) => r > 175 && g > 175 && b > 175));
  const fillPixels = [previewRgb, exportRgb].map(rgb => countPixels(rgb, fillBounds, (r, g, b) => r > 90 && g > 70 && b > 150));
  console.log(JSON.stringify({ previewRing, exportRing, ringRetention: exportRing / previewRing, quadrants, textPixels, fillPixels }));
  if (!process.env.EDDY_REPRO_DOCUMENT) {
    assert.ok(exportRing / previewRing > 0.5, 'MP4 ring must retain its visible stroke.');
    assert.ok(quadrants.every(count => count > 35), 'MP4 ring must retain all four arcs.');
    assert.ok(textPixels[1] / textPixels[0] > 0.65, 'MP4 text must retain preview detail.');
    assert.ok(fillPixels[1] / fillPixels[0] > 0.9, 'MP4 fill must retain preview area.');
  }
} finally {
  await browser.close({ silent: true }); await new Promise<void>(resolve => proxy.close(() => resolve())); await runtime.dispose();
  if (process.env.EDDY_REPRO_KEEP !== '1') await rm(root, { recursive: true, force: true });
}
