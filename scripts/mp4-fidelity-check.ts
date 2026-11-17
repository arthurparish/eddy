import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { mediaPreviewPlugin } from './media-preview-source';
import { openBrowser } from '@remotion/renderer';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { blankDocument } from '../src/shared/compositionSession';
import { DocumentFrameRenderer } from '../src/editor/DocumentRenderer';
import { makeBase, makeTransition, type CompositionDocument, type CompositionElement } from '../src/editor/document';
import { exec, ffmpeg } from './video-fixture';

// Entirely local: real Player/DocumentRenderer/ExportButton, one immutable synthetic revision.
const scale = Number(process.env.EDDY_REPRO_SCALE ?? '0.5555555556');
const variant = process.env.EDDY_REPRO_BORDER ?? 'transparent';
const radius = Number(process.env.EDDY_REPRO_RADIUS ?? '999');
assert.ok(['transparent', 'opaque'].includes(variant), 'Use a transparent or opaque border fixture.');
assert.ok(Number.isFinite(scale) && scale > 0 && Number.isFinite(radius) && radius > 0);
const root = path.resolve('.cache/mp4-fidelity', `${scale}-${variant}-${radius}${process.env.EDDY_REPRO_NO_PARENT === '1' ? '-no-parent' : ''}`);
await mkdir(root, { recursive: true });
const element = (id: string, kind: CompositionElement['kind'], base: Partial<CompositionElement['base']>): CompositionElement =>
  ({ id, name: id, kind, parentId: 'root-scale', visible: true, locked: false, inFrame: 0, outFrame: 3, base: makeBase(base), tracks: [] });
const composition: CompositionDocument = {
  ...blankDocument('raster-repro', 'Raster repro'), width: 1000, height: 600, duration: 3, background: '#101019',
  elements: [
    { ...element('root-scale', 'group', { width: 1920, height: 1080, scaleX: scale, scaleY: scale }), parentId: null },
    { ...element('fine-text', 'text', { x: 100, y: 120, width: 750, height: 70, fontSize: 18 }), text: 'Fine geometry and 18px text: 0123456789', textAppearance: { fontFamily: 'Arial', fontWeight: 400, lineHeight: 1.2, textAlign: 'left' as const, color: '#ffffff', italic: false } },
    { ...element('filled', 'shape', { x: 100, y: 260, width: 350, height: 150 }), shapeAppearance: { fill: '#8C52F7', borderColor: '#8C52F7', borderWidth: 2, radius: 36 } },
    { ...element('ring', 'shape', { x: 600, y: 250, width: 220, height: 220 }), shapeAppearance: { fill: variant === 'opaque' ? '#28203e' : 'transparent', borderColor: '#8C52F7', borderWidth: 2, radius } },
  ],
};
if (process.env.EDDY_REPRO_NO_PARENT === '1') composition.elements = composition.elements.slice(1).map(item => ({ ...item, parentId: null }));
// A 3D child must keep perspective on its scaled ancestors as well. Check an
// animated property so the optimization cannot depend only on base values.
const checkPerspective = () => {
  for (const property of ['rotationX', 'rotationY'] as const) {
    const tilted = { ...composition, elements: composition.elements.map(item => item.id === 'fine-text'
      ? { ...item, tracks: [{ property, segments: [makeTransition('tilt', 1, 3, 0, 30, [0, 0, 1, 1])] }] } : item) };
    const markup = (frame: number) => renderToStaticMarkup(createElement(DocumentFrameRenderer, { composition: tilted, frame }));
    assert.ok(!markup(0).includes('perspective('), 'Flat frame stays on the 2D raster path.');
    const tiltedMarkup = markup(2);
    assert.match(tiltedMarkup, /perspective\(1400px\).*rotate[XY]\(1[45]\.[\d]+deg\)/, 'Animated 3D rotation retains perspective.');
    if (process.env.EDDY_REPRO_NO_PARENT !== '1' && scale !== 1) assert.match(tiltedMarkup, /data-composition-id="root-scale"[^>]*perspective\(1400px\)/, 'Scaled ancestors retain perspective for their 3D children.');
  }
};
const bundle = await build({
  stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import {Player} from '@remotion/player';
    import {DocumentRenderer} from './src/editor/DocumentRenderer';
    import {ExportButton} from './src/sites/ExportButton';
    const composition = ${JSON.stringify(composition)};
    const exportRef = React.createRef();
    createRoot(document.getElementById('app')).render(<><div id="preview"><Player component={DocumentRenderer}
      inputProps={{composition, interactive:true}} compositionWidth={1000} compositionHeight={600}
      durationInFrames={3} fps={30} style={{width:1000,height:600}} /></div><ExportButton ref={exportRef} projectId="raster-repro" revision={1} document={composition}/><button id="export" onClick={()=>exportRef.current?.start()}>Export fixture</button></>);`, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true, write: false, format: 'esm', jsx: 'automatic', plugins: [mediaPreviewPlugin], define: { 'process.env.NODE_ENV': '"production"' },
});
const requests: string[] = [];
const server = http.createServer((req, res) => {
  if (req.url?.startsWith('/api/')) {
    requests.push(`${req.method} ${req.url}`);
    res.setHeader('Content-Type', 'application/json');
    if (req.method !== 'GET' || req.url !== '/api/projects/raster-repro/revisions/1') { res.writeHead(404); res.end('{}'); return; }
    res.end(JSON.stringify({ workspaceRevision: 1, document: composition }));
  }
  else if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bundle.outputFiles[0].text); }
  else { res.setHeader('Content-Type', 'text/html'); res.end('<html><head><style>body{margin:0}*{box-sizing:border-box}</style></head><body><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>'); }
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await openBrowser('chrome', { logLevel: 'error' });
try {
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page._client().send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await page.goto({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, timeout: 20000 });
  const wait = async (expression: string) => { const end = Date.now() + 60000; while (!await page.evaluate(expression)) { if (Date.now() > end) throw new Error('Timed out: ' + expression + ' ' + await page.evaluate('document.body.innerText')); await new Promise(resolve => setTimeout(resolve, 50)); } };
  await wait("!!document.querySelector('[data-composition-id=ring]')");
  await page.evaluate('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))');
  const preview = await page.evaluate(`(() => {
    const rect = id => { const el = document.querySelector('[data-composition-id='+id+']'); const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return {x:r.x,y:r.y,width:r.width,height:r.height,fontSize:s.fontSize,transform:s.transform}; };
    window.raster = {draws:[],text:[],frames:[],dom:[]};
    for (const proto of [CanvasRenderingContext2D.prototype,OffscreenCanvasRenderingContext2D.prototype]) {
      const draw = proto.drawImage;
      proto.drawImage = function(source,...args) { window.raster.draws.push({source:[source.width,source.height],canvas:[this.canvas.width,this.canvas.height],args}); return draw.call(this,source,...args); };
      const fill = proto.fillText;
      proto.fillText = function(...args) { window.raster.text.push({font:this.font,canvas:[this.canvas.width,this.canvas.height],matrix:this.getTransform().toString()}); return fill.apply(this,args); };
    }
    const Frame = window.VideoFrame; window.VideoFrame = class extends Frame { constructor(...args) { super(...args); window.raster.frames.push([this.codedWidth,this.codedHeight]);
      if (!window.rawFrame && args[0] instanceof OffscreenCanvas) window.rawFrame = args[0].convertToBlob().then(b=>b.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)));
      window.raster.dom.push([...document.querySelectorAll('[data-composition-id=root-scale]')].map(el=>({matrix:getComputedStyle(el).transform,width:el.style.width,height:el.style.height,fonts:document.fonts.status})));
    } };
    return {text:rect('fine-text'),ring:rect('ring'),fill:rect('filled'),dpr:devicePixelRatio,fonts:document.fonts.status};
  })()`);
  const screenshot = await page._client().send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1000, height: 600, scale: 1 } });
  const stillPath = path.join(root, 'preview.png'); await writeFile(stillPath, Buffer.from(screenshot.value.data, 'base64'));
  await page.evaluate("(document.querySelector('.sites-export button') ?? document.getElementById('export')).click()");
  await wait("!!document.querySelector('.sites-export a') || !!document.querySelector('.sites-export [role=alert]')");
  const output = await page.evaluate("({link:document.querySelector('.sites-export a')?.href,error:document.querySelector('.sites-export [role=alert]')?.textContent})");
  assert.ok(output.link, output.error);
  const bytes = await page.evaluate("fetch(document.querySelector('.sites-export a').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  const mp4Path = path.join(root, 'export.mp4'); await writeFile(mp4Path, Uint8Array.from(bytes));
  const framePath = path.join(root, 'export.png');
  await exec(ffmpeg, ['-y', '-v', 'error', '-i', mp4Path, '-frames:v', '1', framePath], { windowsHide: true });
  const probe = await exec('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name', '-of', 'json', mp4Path], { windowsHide: true });
  const stream = JSON.parse(probe.stdout).streams[0];
  assert.deepEqual(stream, {codec_name:'h264',width:1000,height:600});
  const raster = await page.evaluate('window.raster');
  const raw = await page.evaluate('window.rawFrame');
  assert.ok(raw?.length, 'Capture the current encoder input; never reuse an old artifact.');
  const rawPath = path.join(root, 'raster.png'); await writeFile(rawPath, Uint8Array.from(raw));
  await writeFile(path.join(root, 'raster.json'), JSON.stringify({ preview, stream, raster }, null, 2));
  const pixels = async (file: string) => (await exec(ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 2_000_000, windowsHide: true })).stdout as Buffer;
  const images = [await pixels(stillPath), await pixels(framePath), await pixels(rawPath)];
  const count = (rgb: Buffer, rect: {x:number;y:number;width:number;height:number}, match: (r:number,g:number,b:number)=>boolean) => {
    let count = 0;
    for (let y = Math.max(0, Math.floor(rect.y)); y < Math.min(600, Math.ceil(rect.y + rect.height)); y++) for (let x = Math.max(0, Math.floor(rect.x)); x < Math.min(1000, Math.ceil(rect.x + rect.width)); x++) { const i = (y * 1000 + x) * 3; if (match(rgb[i], rgb[i+1], rgb[i+2])) count++; }
    return count;
  };
  const purple = (r:number,g:number,b:number) => r > 60 && b > r * 1.3 && b > g * 1.5;
  const textPixels = images.map(rgb => count(rgb, preview.text, (r,g,b) => r > 175 && g > 175 && b > 175));
  const fillPixels = images.map(rgb => count(rgb, preview.fill, purple));
  const ringPixels = images.map(rgb => count(rgb, preview.ring, purple));
  const quadrants = [0,1,2,3].map(n => images.map(rgb => count(rgb, {x:preview.ring.x+(n%2)*preview.ring.width/2,y:preview.ring.y+Math.floor(n/2)*preview.ring.height/2,width:preview.ring.width/2,height:preview.ring.height/2},purple)));
  const textError = images.slice(1).map(rgb => {
    let error = 0, ink = 0;
    count(images[0], preview.text, (r,g,b) => { ink += Math.max(0,r-16); return false; });
    for (let y = Math.floor(preview.text.y); y < Math.ceil(preview.text.y+preview.text.height); y++) for (let x = Math.floor(preview.text.x); x < Math.ceil(preview.text.x+preview.text.width); x++) { const i=(y*1000+x)*3; error += Math.abs(rgb[i]-images[0][i]); }
    return error/ink;
  });
  const metrics = { scale, variant, radius, stream, textPixels, textError, fillPixels, ringPixels, quadrants, artifacts: root };
  console.log(JSON.stringify(metrics, null, 2));
  await writeFile(path.join(root, 'metrics.json'), JSON.stringify(metrics, null, 2));
  const failures: string[] = [];
  if (stream.width !== 1000 || stream.height !== 600 || stream.codec_name !== 'h264') failures.push('Expected exactly 1000x600 H.264');
  // Compare the actual encoder input too: chroma subsampling softens a 1px purple
  // stroke even with correct geometry. Ink-normalized text error catches lost
  // subpixel detail that counting bright pixels alone misses.
  if (textPixels[0] === 0 || textError.some(value => !Number.isFinite(value)) || textError[0] > 0.35 || textError[1] > 0.1) failures.push('MP4 text must retain preview raster detail');
  if (quadrants.some(([before, after, raw]) => before === 0 || after / before < 0.6 || after / before > 1.4 || raw / before < 0.85 || raw / before > 1.15)) failures.push('MP4 border must retain all four arcs without deformation');
  if (fillPixels[0] === 0 || fillPixels[1] / fillPixels[0] < 0.95) failures.push('MP4 fill must retain preview area');
  assert.deepEqual(failures, []);
  assert.deepEqual(requests, ['GET /api/projects/raster-repro/revisions/1'], 'Export only reads the immutable revision.');
  checkPerspective();
} finally {
  await browser.close({ silent: true }); await new Promise<void>(resolve => server.close(() => resolve()));
}
