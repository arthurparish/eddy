import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { mediaPreviewPlugin } from './media-preview-source';
import { blankDocument } from '../src/shared/compositionSession';
import { makeBase } from '../src/editor/document';
// @ts-expect-error Local Site runtime helper.
import { sitesRuntime } from './sites-runtime.mjs';

const option = (name: string) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const input = option('document');
const editor = process.argv.includes('--editor');
let snapshot = input ? JSON.parse(await readFile(input, 'utf8')) : {
  ...blankDocument('latency-check', 'Translucent bars'), width: 1920, height: 1080, duration: 3, background: '#000000',
  elements: Array.from({ length: 128 }, (_, index) => ({
    id: `bar-${index}`, name: `Bar ${index}`, kind: 'shape', parentId: null, visible: true, locked: false,
    inFrame: 0, outFrame: 3, base: makeBase({ x: 100 + index % 32 * 50, y: 100 + Math.floor(index / 32) * 50, width: 40, height: 3, opacity: 0.5 }),
    tracks: [],
    shapeAppearance: { fill: '#ffffff', borderColor: '#63e6d7', borderWidth: index % 2, radius: 0 },
  })),
};
if (typeof snapshot === 'string') snapshot = JSON.parse(snapshot);
const composition = snapshot.document ?? snapshot;
const workspaceDuration = composition.duration;
if (option('frames')) composition.duration = Number(option('frames'));
const maxPixelsPerFrame = Number(option('max-pixels-per-frame') ?? (input ? Infinity : 20_000_000));
const root = path.resolve(option('output') ?? '.cache/export-latency');
await mkdir(root, { recursive: true });
const runtime = editor ? await sitesRuntime(root) : null;
const bundle = editor ? null : await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {ExportButton} from './src/sites/ExportButton';
    const saved = await fetch('/fixture').then(response=>response.json());
    createRoot(document.getElementById('app')).render(<ExportButton projectId="latency-check" revision={1} document={saved.document}/>);
  ` },
  bundle: true, write: false, format: 'esm', jsx: 'automatic', plugins: [mediaPreviewPlugin],
  define: { 'process.env.NODE_ENV': '"production"' },
});
const server = http.createServer(async (req, res) => {
  if (runtime) {
    try {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
      headers.set('oai-authenticated-user-email', 'browser-check@example.test');
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
      const response = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
      const responseHeaders = Object.fromEntries(response.headers);
      if (option('frames') && /\/revisions\/\d+$/.test(req.url ?? '') && response.ok) {
        const saved = await response.json(); delete responseHeaders['content-length'];
        res.writeHead(response.status, responseHeaders); res.end(JSON.stringify({ ...saved, document: composition }));
      } else { res.writeHead(response.status, responseHeaders); res.end(Buffer.from(await response.arrayBuffer())); }
    } catch (error) { res.writeHead(500); res.end(String(error)); }
    return;
  }
  if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bundle!.outputFiles[0].text); }
  else if (req.url?.includes('/api/') || req.url === '/fixture') {
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ workspaceRevision: 1, document: composition }));
  } else { res.setHeader('Content-Type', 'text/html'); res.end('<style>*{box-sizing:border-box}body{margin:0}body > div:not(#app) div{background-color:#ff00ff!important}</style><div id="app"></div><script type="module" src="/bundle.js"></script>'); }
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
let url = origin;
if (editor) {
  const response = await fetch(origin + '/api/projects', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ document: { ...composition, duration: workspaceDuration } }) });
  const workspace = await response.json();
  assert.equal(response.status, 201, JSON.stringify(workspace));
  url += '/?project=' + workspace.document.id;
}
if (process.argv.includes('--serve')) {
  console.log(JSON.stringify({ url, purpose: 'Disposable export reproduction' }));
  await new Promise<void>(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
  await new Promise<void>(resolve => server.close(() => resolve())); await runtime?.dispose();
  process.exit(0);
}
const browser = await openBrowser('chrome', { logLevel: 'error' });
try {
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.evaluateOnNewDocument(`
    window.samples=[]; window.draws=0; window.pixels=0; window.errors=[];
    addEventListener('error',event=>window.errors.push(event.message));
    addEventListener('unhandledrejection',event=>window.errors.push(String(event.reason)));
    const encode=VideoEncoder.prototype.encode; VideoEncoder.prototype.encode=function(...args) {
      window.samples.push({ms:performance.now()-window.started,draws:window.draws,pixels:window.pixels});
      if (${!input && !editor} && window.samples.length === 1) {
        const canvas=new OffscreenCanvas(1,1),ctx=canvas.getContext('2d');
        ctx.drawImage(args[0],-120,-101); window.firstPixel=Array.from(ctx.getImageData(0,0,1,1).data);
      }
      return encode.apply(this,args);
    };
    for(const proto of [CanvasRenderingContext2D.prototype,OffscreenCanvasRenderingContext2D.prototype]) {
      const draw=proto.drawImage; proto.drawImage=function(source,...args){window.draws++;window.pixels+=(source.width||0)*(source.height||0);return draw.call(this,source,...args);};
    }
    HTMLAnchorElement.prototype.click=function(){};
  `);
  await page.goto({ url, timeout: 30000 });
  const deadline = Date.now() + 30000;
  while (!await page.evaluate("!!document.querySelector('.sites-export button')")) {
    assert.ok(Date.now() < deadline, 'Export UI must load.'); await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (option('profile')) { await page._client().send('Profiler.enable'); await page._client().send('Profiler.start'); }
  await page.evaluate("window.started=performance.now();document.querySelector('.sites-export button').click()");
  const started = Date.now();
  const budget = Number(option('budget-ms') ?? 30000);
  let result;
  let lastLog = 0;
  do {
    await new Promise(resolve => setTimeout(resolve, 1000));
    result = await page.evaluate("({samples:window.samples,errors:window.errors,draws:window.draws,pixels:window.pixels,firstPixel:window.firstPixel,text:document.querySelector('.sites-export').innerText,error:document.querySelector('.sites-export [role=alert]')?.textContent,ready:!!document.querySelector('.sites-export a')})");
    if (result.ready || Date.now() - lastLog > 5000) {
      console.log(JSON.stringify({ elapsedMs: Date.now() - started, frames: result.samples.length, lastFrame: result.samples.at(-1), draws: result.draws, text: result.text }));
      lastLog = Date.now();
    }
  } while (!result.ready && !result.error && !result.errors.length && Date.now() - started < budget);
  await writeFile(path.join(root, 'metrics.json'), JSON.stringify(result, null, 2));
  if (option('profile')) { const profile = await page._client().send('Profiler.stop'); await writeFile(path.join(root, 'profile.json'), JSON.stringify(profile.value)); }
  assert.ok(result.ready, `Export must finish within ${budget}ms; rendered ${result.samples.length}/${composition.duration} frames. ${result.error ?? result.errors.join('; ')}`);
  const bytes = await page.evaluate("fetch(document.querySelector('.sites-export a').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  await writeFile(path.join(root, 'export.mp4'), Uint8Array.from(bytes));
  assert.equal(result.samples.length, composition.duration, 'Encode every frame.');
  if (!input && !editor) assert.deepEqual(result.firstPixel, [128,128,128,255], 'Host styles must not change the exported composition.');
  assert.ok(result.pixels / composition.duration < maxPixelsPerFrame, 'Small translucent elements must not each composite a full-frame surface.');
  console.log(JSON.stringify({ outcome: 'passed', durationMs: Date.now() - started, frames: result.samples.length, output: root }));
} finally {
  await browser.close({ silent: true }); await new Promise<void>(resolve => server.close(() => resolve()));
  await runtime?.dispose();
}
