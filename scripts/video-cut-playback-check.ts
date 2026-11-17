import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { blankDocument } from '../src/shared/compositionSession';
import { makeBase, type CompositionDocument } from '../src/editor/document';
import { mediaPreviewPlugin } from './media-preview-source';
import { videoFixture, exec, ffmpeg } from './video-fixture';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-video-cuts-'));
const fixture = await videoFixture(root);
const hd = process.argv.includes('--hd');
const hdFixture = path.join(root, 'source-hd.mp4');
if (hd) await exec(ffmpeg, ['-y', '-i', fixture, '-vf', 'scale=1920:1080', '-c:v', 'libx264', '-g', '90', '-bf', '0', '-pix_fmt', 'yuv420p', hdFixture], { windowsHide: true });
const mp4 = await readFile(hd ? hdFixture : fixture);
const single = process.argv.includes('--single');
const distinct = process.argv.includes('--distinct');
const nested = process.argv.includes('--nested');
const document: CompositionDocument = { ...blankDocument('cut-check', 'Video cut check'), width: 320, height: 180, fps: 30, duration: 60, background: '#0d0a3d', elements: Array.from({ length: single ? 1 : 2 }, (_, i) => ({
  id: `clip-${i}`, name: `Clip ${i}`, kind: 'video', parentId: null, visible: true, locked: false,
  inFrame: i * 30, outFrame: single ? 60 : (i + 1) * 30, tracks: [], base: makeBase({ width: 320, height: 180 }),
  videoAppearance: { src: distinct ? `/source-${i}.mp4` : '/source.mp4', sourceStartFrame: i === 1 ? 30 : 0, fit: 'contain', radius: 0 },
})) };
if (nested && !single) {
  document.elements[1].parentId = 'timed-parent';
  document.elements.push({id:'timed-parent',name:'Timed parent',kind:'group',parentId:null,visible:true,locked:false,inFrame:30,outFrame:60,base:makeBase({width:320,height:180}),tracks:[{property:'opacity',segments:[{id:'fade',start:30,end:36,from:0,to:1,curve:[0,0,1,1]}]}]});
}
const bundle = await build({ stdin: { contents: `
import React from 'react'; import {createRoot} from 'react-dom/client'; import {Player} from '@remotion/player';
import {DocumentRenderer} from './src/editor/DocumentRenderer'; import {waitForMedia} from './src/editor/Video';
const ref=React.createRef(); const doc=${JSON.stringify(document)};
createRoot(document.getElementById('app')).render(<Player ref={ref} component={DocumentRenderer} inputProps={{composition:doc}} durationInFrames={60} compositionWidth={320} compositionHeight={180} fps={30} style={{width:320,height:180}}/>);
window.run=async()=>{await waitForMedia(document.getElementById('app')); const samples=[]; let stop=false;
const sample=()=>{if(stop)return; const frame=ref.current.getCurrentFrame(),media=[...document.querySelectorAll('[data-media-target]')].find(m=>getComputedStyle(m).visibility!=='hidden'&&m.getClientRects().length),canvas=media?.querySelector('canvas');
samples.push({frame,target:media?.dataset.mediaTarget,painted:media?.dataset.mediaFrame,alpha:canvas?canvas.getContext('2d').getImageData(32,18,1,1).data[3]:0});requestAnimationFrame(sample);};
ref.current.play(); requestAnimationFrame(sample);await new Promise(resolve=>{const timer=setTimeout(()=>{clearInterval(poll);resolve();},10000);const poll=setInterval(()=>{if(ref.current.getCurrentFrame()>=58){clearInterval(poll);clearTimeout(timer);resolve();}},10);});stop=true;const endFrame=ref.current.getCurrentFrame();ref.current.pause();return {samples,endFrame};};
`, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', jsx: 'automatic', plugins: [mediaPreviewPlugin], define: { 'process.env.NODE_ENV': '"production"' } });
const server = http.createServer((req, res) => {
  if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bundle.outputFiles[0].text); }
  else if (req.url?.endsWith('.mp4')) { res.setHeader('Content-Type', 'video/mp4'); res.end(mp4); }
  else { res.setHeader('Content-Type', 'text/html'); res.end('<html><body style="margin:0"><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>'); }
});
const browser = await openBrowser('chrome', { logLevel: 'error' });
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.goto({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, timeout: 20000 });
  while (!await page.evaluate('!!window.run')) await new Promise(resolve => setTimeout(resolve, 25));
  const {samples,endFrame} = await page.evaluate('window.run()');
  await writeFile(path.join(root, 'samples.json'), JSON.stringify(samples, null, 2));
  const blank = samples.filter((s: { frame: number; alpha: number }) => s.frame > 0 && s.alpha === 0);
  console.log(JSON.stringify({ mode: single ? 'single' : distinct ? 'distinct' : 'same-source', hd, nested, samples: samples.length, blank: blank.length, examples: blank.slice(0, 8), evidence: root }));
  assert.ok(endFrame >= 58, 'Playback must finish');
  assert.equal(blank.length, 0, 'Active MP4 must never paint transparent during playback or cuts');
} finally { await browser.close({ silent: true }); await new Promise<void>(resolve => server.close(() => resolve())); }
