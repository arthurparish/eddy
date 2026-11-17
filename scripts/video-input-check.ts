import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { openBrowser } from '@remotion/renderer';
import { sourceForDocument } from '../src/shared/compositionSession';
import { videoSourceTime } from '../src/editor/videoTime';
import { videoFixture, videoDocument } from './video-fixture';
// @ts-expect-error Local Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-video-'));
let runtime = await sitesRuntime(path.join(root, 'sites'));
const browser = await openBrowser('chrome', { logLevel: 'error' });
const proxy = http.createServer(async (req, res) => {
  try {
    const headers = new Headers(); for (const [name, value] of Object.entries(req.headers)) if (value) headers.set(name, String(value));
    headers.set('oai-authenticated-user-email', 'video-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
try {
  const mp4 = await readFile(await videoFixture(root));
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const api = async (route: string, data?: unknown) => { const response = await fetch(origin + route, data === undefined ? undefined : { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(data) }); const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value; };
  const session = await api('/api/composition/sessions', { title: 'Video check', request: 'Synthetic video check', benchmark: true });
  const upload = await fetch(origin + `/api/projects/${session.projectId}/assets`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'video/mp4', 'X-Filename': 'source.mp4' }, body: mp4 });
  assert.equal(upload.status, 201); const asset = await upload.json();
  const document = videoDocument(session.projectId, asset.url);
  assert.equal(videoSourceTime(document.elements[0], 25, 30), 35 / 30);
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.evaluateOnNewDocument("window.siteTools={};document.modelContext={registerTool:t=>window.siteTools[t.name]=t,unregisterTool:n=>delete window.siteTools[n]};");
  const wait = async (expression: string, timeout = 20000) => { const end = Date.now() + timeout; while (!await page.evaluate(expression)) { if (Date.now() > end) throw new Error('Timed out: ' + expression + ' ' + await page.evaluate('document.body.innerText')); await new Promise(resolve => setTimeout(resolve, 100)); } };
  await page.goto({ url: origin + '/?session=' + session.id, timeout: 20000 });
  // The activity panel can be collapsed, so its busy status is absent from innerText.
  const idle = "!document.querySelector('.sites-session-panel small[role=\"status\"]')";
  await wait("['write_source','build','preview_frame','preview_playback','complete'].every(name=>!!window.siteTools['eddy_'+name]) && " + idle);
  const call = async (name: string, input: unknown = {}) => {
    await wait(idle);
    const value = await page.evaluate('window.siteTools[' + JSON.stringify('eddy_' + name) + '].execute(' + JSON.stringify(input) + ')');
    await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    await wait(idle);
    return value;
  };
  await call('write_source', { files: sourceForDocument(document) }); await call('build');
  for (const frame of [5, 25, 10, 38, 20, 19, 40, 5]) {
    await call('preview_frame', { frame });
    const pixel = await page.evaluate("(()=>{const media=document.querySelector('[data-media-target]');const canvas=media?.querySelector('canvas');return canvas?{frame:Number(media.dataset.mediaFrame),rgb:Array.from(canvas.getContext('2d').getImageData(10,10,1,1).data).slice(0,3)}:null})()");
    if (frame >= 40) { assert.equal(pixel, null); continue; }
    assert.equal(pixel.frame, frame);
    const channel = frame >= 20 ? 1 : 0;
    assert.ok(pixel.rgb[channel] > 180 && pixel.rgb[(channel + 1) % 3] < 50, `Frame ${frame}: ${JSON.stringify(pixel)}`);
  }
  for (let repetition = 0; repetition < 3; repetition++) {
    const playback = await page.evaluate(`(async()=>{
      const samples=[];const operation=window.siteTools.eddy_preview_playback.execute({from:5,to:35});
      const poll=setInterval(()=>{const media=document.querySelector('[data-media-target]');if(media)samples.push({frame:Number(media.dataset.mediaFrame),target:Number(media.dataset.mediaTarget)});},40);
      try{await operation;}finally{clearInterval(poll);}return {nativeVideos:document.querySelectorAll('video').length,samples};
    })()`);
    assert.equal(playback.nativeVideos, 0, 'Playback must not use the native per-frame seek loop.');
    assert.ok(playback.samples.some((sample: { target: number }) => sample.target >= 35), 'Player must reach the end frame.');
    assert.ok(playback.samples.filter((sample: { frame: number; target: number }) => sample.target - sample.frame > 5).length < 3, 'Decoded video must track Player time.');
  }
  const beyondEnd = structuredClone(document); beyondEnd.elements[0].videoAppearance!.sourceStartFrame = 90;
  await call('write_source', { files: sourceForDocument(beyondEnd) }); await call('build'); await call('preview_frame', { frame: 25 });
  assert.ok(await page.evaluate("document.querySelector('[data-media-target] canvas').getContext('2d').getImageData(10,10,1,1).data[2]>180"), 'Overlong element holds the last source frame.');
  await call('write_source', { files: sourceForDocument(document) }); await call('build'); await call('complete');
  await page.goto({ url: 'about:blank', timeout: 20000 });
  await runtime.dispose(); runtime = await sitesRuntime(path.join(root, 'sites'));
  const saved = await api(`/api/projects/${session.projectId}/workspace`);
  assert.deepEqual(saved.document.elements, document.elements);
  assert.deepEqual(Buffer.from(await (await fetch(origin + asset.url)).arrayBuffer()), mp4);
  await page.evaluateOnNewDocument('localStorage.setItem(' + JSON.stringify(`eddy.preview.${session.projectId}.video-check`) + ',' + JSON.stringify(JSON.stringify({ composition: saved.document, frame: 25, playing: false, playbackRate: 1 })) + ')');
  await page.goto({ url: origin + '/?project=' + session.projectId + '&preview=1&session=video-check', timeout: 20000 });
  await wait("!!document.querySelector('.detached-preview-shell') && document.querySelector('[data-media-target]')?.dataset.mediaFrame==='25'");
  assert.ok(await page.evaluate("document.querySelector('[data-media-target] canvas').getContext('2d').getImageData(10,10,1,1).data[1]>180"), 'Detached preview keeps the source offset.');
  console.log('Video check passed: real MP4, three continuous playbacks, forward/reverse paused frames, source offset, held final frame, D1/R2 reload and detached preview.');
} finally { await browser.close({ silent: true }); if (proxy.listening) await new Promise<void>(resolve => proxy.close(() => resolve())); await runtime.dispose(); await rm(root, { recursive: true, force: true }); }
