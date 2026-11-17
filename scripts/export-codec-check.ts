import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { mediaPreviewPlugin } from './media-preview-source';
import { syntheticDocument } from '../tests/synthetic';
import { exec } from './video-fixture';

// Exercise the real export button with a browser-reclaimed encoder, without production data.
const composition = { ...syntheticDocument(), duration: 6 };
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-export-codec-'));
const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {ExportButton} from './src/sites/ExportButton';
    const composition = ${JSON.stringify(composition)};
    createRoot(document.getElementById('app')).render(<ExportButton projectId="codec-check" revision={1} document={composition}/>);
  ` },
  bundle: true, write: false, format: 'esm', jsx: 'automatic', plugins: [mediaPreviewPlugin],
  define: { 'process.env.NODE_ENV': '"production"' },
});
let revisionReads = 0;
const server = http.createServer((req, res) => {
  if (req.url === '/api/projects/codec-check/revisions/1') {
    revisionReads++;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ workspaceRevision: 1, document: composition }));
  } else if (req.url === '/bundle.js') {
    res.setHeader('Content-Type', 'text/javascript'); res.end(bundle.outputFiles[0].text);
  } else {
    res.setHeader('Content-Type', 'text/html');
    res.end('<style>body{font-stretch:100%;text-rendering:optimizeLegibility}</style><div id="app"></div><script type="module" src="/bundle.js"></script>');
  }
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await openBrowser('chrome', { logLevel: 'error' });
try {
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.evaluateOnNewDocument(`
    window.unhandled = []; window.downloads = []; window.encoded = 0; window.reclaimed = 0;
    window.encoders = []; window.configs = []; window.cancelled = false; window.canvasValues = [];
    const mode = location.search.slice(1);
    addEventListener('unhandledrejection', event => window.unhandled.push(String(event.reason)));
    for (const prototype of [CanvasRenderingContext2D.prototype, OffscreenCanvasRenderingContext2D.prototype]) {
      for (const name of ['fontStretch', 'textRendering']) {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
        Object.defineProperty(prototype, name, { ...descriptor, set(value) {
          window.canvasValues.push({name,value}); descriptor.set.call(this,value);
        } });
      }
    }
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function() { if (this.download.endsWith('.mp4')) window.downloads.push(this.download); else click.call(this); };
    const NativeEncoder = VideoEncoder;
    window.VideoEncoder = class extends NativeEncoder {
      constructor(options) { super(options); this.reportError = options.error; this.frames = 0; window.encoders.push(this); }
      configure(config) {
        window.configs.push(config.hardwareAcceleration);
        super.configure(config);
        if (mode === 'cancel' && config.hardwareAcceleration === 'prefer-software') {
          window.cancelled = true;
          [...document.querySelectorAll('button')].find(button => button.textContent === 'Cancel').click();
        }
      }
      flush() {
        if (mode === 'flush' && window.reclaimed === 0) {
          window.reclaimed++;
          const error = new DOMException('Codec reclaimed due to inactivity.', 'QuotaExceededError');
          this.close(); this.reportError(error); return Promise.reject(error);
        }
        return super.flush();
      }
      encode(frame, options) {
        window.encoded++;
        if (++this.frames === 2 && !['normal', 'flush'].includes(mode) && (mode === 'always' || window.reclaimed === 0)) {
          window.reclaimed++;
          const error = mode === 'encoding' ? new DOMException('Invalid encoding input.', 'EncodingError')
            : mode === 'storage' ? new DOMException('Storage quota exceeded.', 'QuotaExceededError')
            : new DOMException('Codec reclaimed due to inactivity.', 'QuotaExceededError');
          this.close(); this.reportError(error); throw error;
        }
        return super.encode(frame, options);
      }
    };
  `);
  const wait = async (expression: string) => {
    const deadline = Date.now() + 20000;
    while (!await page.evaluate(expression)) {
      assert.ok(Date.now() < deadline, 'Timed out: ' + expression);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  for (const mode of ['normal', 'once', 'flush', 'always', 'encoding', 'storage', 'cancel']) {
    const readsBefore = revisionReads;
    await page.goto({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}/?${mode}`, timeout: 20000 });
    await wait("!!document.querySelector('.sites-export button')");
    await page.evaluate("document.querySelector('.sites-export button').click()");
    await wait("!!document.querySelector('.sites-export a') || !!document.querySelector('.sites-export [role=alert]') || window.cancelled");
    await new Promise(resolve => setTimeout(resolve, 100));
    const result = await page.evaluate(`({
      error: document.querySelector('.sites-export [role=alert]')?.textContent,
      ready: !!document.querySelector('.sites-export a'),
      reclaimed: window.reclaimed, unhandled: window.unhandled, downloads: window.downloads,
      configs: window.configs, states: window.encoders.map(encoder => encoder.state), canvasValues: window.canvasValues,
      enabled: !document.querySelector('.sites-export button').disabled
    })`);
    assert.deepEqual(result.unhandled, [], 'Codec failure must not leak unhandled rejections.');
    assert.ok(result.states.every((state: string) => state === 'closed'), 'Failed, completed and cancelled encoders must close.');
    assert.equal(revisionReads - readsBefore, 1, 'Recovery keeps the original immutable revision.');
    const successful = ['normal', 'once', 'flush'].includes(mode);
    assert.equal(result.ready, successful, result.error);
    assert.equal(result.downloads.length, successful ? 1 : 0, 'Only successful exports save a file, exactly once.');
    assert.equal(result.configs.length, ['once', 'flush', 'always', 'cancel'].includes(mode) ? 2 : 1, 'Retry once, only for codec reclamation.');
    if (result.configs.length === 2) assert.equal(result.configs[1], 'prefer-software');
    assert.equal(result.reclaimed, mode === 'normal' ? 0 : mode === 'always' ? 2 : 1);
    if (mode === 'always') assert.match(result.error, /Keep this tab open and try Export MP4 again/);
    if (mode === 'encoding') assert.equal(result.error, 'Invalid encoding input.');
    if (mode === 'storage') assert.equal(result.error, 'Storage quota exceeded.');
    if (mode === 'cancel') assert.equal(result.enabled, true, 'Cancellation restores the export control.');
    const stretch = result.canvasValues.filter((entry: { name: string }) => entry.name === 'fontStretch');
    const rendering = result.canvasValues.filter((entry: { name: string }) => entry.name === 'textRendering');
    assert.ok(stretch.length > 0 && stretch.every((entry: { value: string }) => entry.value === 'normal'), JSON.stringify(stretch));
    assert.ok(rendering.some((entry: { value: string }) => entry.value === 'optimizeLegibility') && rendering.every((entry: { value: string }) => ['auto', 'optimizeLegibility'].includes(entry.value)), JSON.stringify(rendering));
    if (successful) {
      const bytes = await page.evaluate("fetch(document.querySelector('.sites-export a').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
      const file = path.join(root, mode + '.mp4'); await writeFile(file, Uint8Array.from(bytes));
      const probe = await exec('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,width,height,nb_read_frames:format=duration', '-of', 'json', file], { windowsHide: true });
      const media = JSON.parse(probe.stdout);
      assert.deepEqual(media.streams[0], { codec_name: 'h264', width: composition.width, height: composition.height, nb_read_frames: '6' });
      assert.ok(Math.abs(Number(media.format.duration) - 6 / composition.fps) < 1 / composition.fps, JSON.stringify(media));
    }
    console.log(`PASS ${mode}: pinned revision, bounded recovery, encoder release, no unhandled rejection, valid canvas text${successful ? ', complete H.264 MP4' : ''}.`);
  }
} finally {
  await browser.close({ silent: true });
  await new Promise<void>(resolve => server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
}
