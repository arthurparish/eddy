import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { mediaPreviewPlugin } from './media-preview-source';
import { openBrowser } from '@remotion/renderer';
import { blankDocument } from '../src/shared/compositionSession';
import { assertWebRenderSupported } from '../src/shared/webRenderSupport';
import { makeBase, makeTransition, type CompositionElement, type CompositionDocument } from '../src/editor/document';
import { exec, ffmpeg, videoFixture, videoDocument } from './video-fixture';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-media-parity-'));
const imageFile = path.join(root, 'red.png');
await exec(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=24x24', '-frames:v', '1', imageFile], { windowsHide: true });
const png = await readFile(imageFile), mp4 = await readFile(await videoFixture(root));
await exec(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=3000x3000', '-frames:v', '1', path.join(root, 'large.png')], { windowsHide: true });
const largePng = await readFile(path.join(root, 'large.png'));
const stressSizes = [[1920, 1080], [1254, 1254], [1254, 1254], [690, 690]];
const stressImages = new Map<string, Buffer>();
for (const [index, [width, height]] of stressSizes.entries()) {
  const file = path.join(root, `stress-${index}.png`);
  await exec(ffmpeg, ['-y', '-f', 'lavfi', '-i', `testsrc2=s=${width}x${height}`, '-frames:v', '1', file], { windowsHide: true });
  stressImages.set(`/stress-${index}.png`, await readFile(file));
}
await exec(ffmpeg, ['-y', '-i', path.join(root, 'source.mp4'), '-vf', 'scale=1920:1080', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(root, 'stress.mp4')], { windowsHide: true });
const stressVideo = await readFile(path.join(root, 'stress.mp4'));
const base = (id: string, kind: CompositionElement['kind'], parentId: string | null = null): CompositionElement => ({
  id, name: id, kind, parentId, visible: true, locked: false, inFrame: 0, outFrame: 45,
  base: makeBase({ width: 160, height: 90 }), tracks: [],
});
const composition: CompositionDocument = { ...blankDocument('media-parity', 'Media parity'), width: 160, height: 90, duration: 45, background: '#000000', elements: [
  { ...base('group', 'group'), base: makeBase({ width: 160, height: 90 }), inFrame: 5, outFrame: 40 },
  { ...base('pod', 'shape', 'group'), shapeAppearance: { fill: 'url("/image.png") center / 100% 100% no-repeat', borderColor: 'transparent', borderWidth: 0, radius: 0 }, tracks: [{ property: 'opacity' as const, segments: [makeTransition('fade-in', 10, 15, 0, 1, [0,0,1,1]), makeTransition('fade-out', 30, 35, 1, 0, [0,0,1,1])] }] },
  { ...base('overlay', 'shape', 'group'), base: makeBase({ x: 60, y: 25, width: 40, height: 40 }), shapeAppearance: { fill: '#00ff00', borderColor: 'transparent', borderWidth: 0, radius: 0 } },
] };
const video = videoDocument('static-video', '/source.mp4');
composition.elements[1].zIndex = -1;
composition.elements[2].zIndex = 10;
assert.doesNotThrow(() => assertWebRenderSupported(composition));
const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
  import {Player} from '@remotion/player'; import {DocumentRenderer,DocumentFrameRenderer,previewErrorFallback} from './src/editor/DocumentRenderer';
  import {waitForMedia} from './src/editor/Video'; import {renderStillOnWeb} from '@remotion/web-renderer';
  const composition=${JSON.stringify(composition)}, video=${JSON.stringify(video)};
  window.imageDecodes=0;const decode=HTMLImageElement.prototype.decode;HTMLImageElement.prototype.decode=function(){window.imageDecodes++;return decode.call(this);};
  const player=React.createRef(); let setFrame;
  function App(){const [frame,set]=React.useState(25);setFrame=set;const [doc,setDoc]=React.useState(composition);window.setDocument=setDoc;window.breakImage=(src="/missing.png")=>setDoc({...composition,elements:composition.elements.map(e=>e.id==='pod'?{...e,shapeAppearance:{...e.shapeAppearance,fill:'url("'+src+'") center / 100% 100% no-repeat'}}:e)});return <><div id="preview" style={{width:160,height:90}}><Player ref={player} component={DocumentRenderer} errorFallback={previewErrorFallback} inputProps={{composition:doc}} durationInFrames={45} compositionWidth={160} compositionHeight={90} fps={30} style={{width:160,height:90}} /></div><div id="static" style={{position:'relative',width:320,height:180}}><DocumentFrameRenderer composition={video} frame={frame} loadAwareImages={false}/></div></>}
  window.restoreImage=()=>window.breakImage('/image.png');
  window.manyImages=()=>window.setDocument({...composition,elements:Array.from({length:9},(_,i)=>({...composition.elements[1],id:'image-'+i,parentId:null,tracks:[],shapeAppearance:{...composition.elements[1].shapeAppearance,fill:'url("/image-'+i+'.png") center / 100% 100% no-repeat'}}))});
  window.stressMedia=(layers=1)=>window.setDocument({...composition,elements:[composition.elements[0],...Array.from({length:4},(_,i)=>({...composition.elements[1],id:'stress-'+i,base:{...composition.elements[1].base,x:(i%2)*80,y:Math.floor(i/2)*45,width:80,height:45},shapeAppearance:{...composition.elements[1].shapeAppearance,fill:'url("/stress-'+i+'.png") center / 100% 100% no-repeat'}})),...Array.from({length:layers},(_,i)=>({...video.elements[0],id:'stress-video-'+i,parentId:'group',base:{...video.elements[0].base,x:i*40,y:25,width:40,height:40},videoAppearance:{...video.elements[0].videoAppearance,src:'/stress-'+i+'.mp4'}}))]});
  window.seek=async frame=>{player.current.seekTo(frame);await waitForMedia(document.getElementById('preview'));};
  window.timedSeek=async frame=>{const root=document.getElementById('preview'),paint=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const start=performance.now();player.current.seekTo(frame);const dispatched=performance.now();await paint();const firstPaint=performance.now();let polls=0;
    while(true){polls++;const media=[...root.querySelectorAll('[data-media-target]')],images=[...root.querySelectorAll('img')];
      if(root.querySelector('[data-media-error]'))throw new Error('Media error');
      if(!root.querySelector('[data-media-loading],[data-media-seeking]')&&images.every(i=>i.complete&&i.naturalWidth>0)&&media.every(n=>n.dataset.mediaFrame===n.dataset.mediaTarget))break;
      if(performance.now()-start>15000)throw new Error('Media timeout');await paint();}
    const ready=performance.now();await paint();return {ms:performance.now()-start,dispatchMs:dispatched-start,firstPaintMs:firstPaint-dispatched,readyWaitMs:ready-firstPaint,finalPaintMs:performance.now()-ready,polls};};
  window.videoSeek=async frame=>{setFrame(frame);await waitForMedia(document.getElementById('static'));};
  window.still=async (frame,broken=false)=>{const doc=broken?{...composition,elements:composition.elements.map(e=>e.id==='pod'?{...e,shapeAppearance:{...e.shapeAppearance,fill:'url("/missing.png") center / 100% 100% no-repeat'}}:e)}:composition;const result=await renderStillOnWeb({composition:{id:'parity',component:DocumentRenderer,width:160,height:90,fps:30,durationInFrames:45,defaultProps:{composition:doc}},inputProps:{composition:doc},frame});return Array.from(new Uint8Array(await(await result.blob({format:'png'})).arrayBuffer()));};
  createRoot(document.getElementById('app')).render(<App/>);`, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', jsx: 'automatic', plugins: [mediaPreviewPlugin], define: { 'process.env.NODE_ENV': '"production"' } });
let imageRequests = 0, transientRequests = 0, missingUnavailable = true;
let stressRequests = 0;
const server = http.createServer((req, res) => {
  if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bundle.outputFiles[0].text); }
  else if (req.url === '/image.png') { imageRequests++; res.setHeader('Content-Type', 'image/png'); res.setHeader('Cache-Control', 'private, no-store'); setTimeout(() => res.end(png), 200); }
  else if (req.url === '/source.mp4') { res.setHeader('Content-Type', 'video/mp4'); res.end(mp4); }
  else if (/^\/stress-[0-3]\.mp4$/.test(req.url ?? '')) { res.setHeader('Content-Type', 'video/mp4'); res.end(stressVideo); }
  else if (stressImages.has(req.url ?? '')) { stressRequests++; res.setHeader('Content-Type', 'image/png'); res.setHeader('Cache-Control', 'private, no-store'); setTimeout(() => res.end(stressImages.get(req.url!)), 150); }
  else if (req.url === '/stalled.png') { res.writeHead(200, {'Content-Type':'image/png'}); res.flushHeaders(); }
  else if (req.url === '/missing.png' && missingUnavailable) { res.writeHead(404); res.end(); }
  else if (req.url === '/transient.png' && ++transientRequests <= 2) { res.writeHead(503); res.end(); }
  else if (req.url?.endsWith('.png')) { res.setHeader('Content-Type', 'image/png'); res.setHeader('Cache-Control', 'private, no-store'); res.end(req.url === '/large.png' ? largePng : req.url === '/oversized.png' ? Buffer.concat([png, Buffer.alloc(10_000_001)]) : png); }
  else { res.setHeader('Content-Type', 'text/html'); res.end('<html><body style="margin:0"><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>'); }
});
const browser = await openBrowser('chrome', { logLevel: 'error' });
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.evaluateOnNewDocument(`window.mediaLongTasks=[];new PerformanceObserver(list=>window.mediaLongTasks.push(...list.getEntries().map(e=>({at:e.startTime,ms:e.duration})))).observe({type:'longtask',buffered:true});`);
  await page._client().send('Emulation.setDeviceMetricsOverride', { width: 640, height: 480, deviceScaleFactor: 1, mobile: false });
  await page.goto({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, timeout: 20000 });
  const wait = async (expression: string, timeout = 20000) => { const end = Date.now() + timeout; while (!await page.evaluate(expression)) { if (Date.now() > end) throw new Error('Timed out: ' + expression + ' ' + await page.evaluate('document.body.innerText')); await new Promise(resolve => setTimeout(resolve, 50)); } };
  await wait("!!window.seek && !!document.querySelector('#preview [data-media-loading]')");
  await wait("!document.querySelector('#preview [data-media-loading]')");
  if (!process.argv.includes('--stress-only')) {
  await page.evaluate('window.seek(20)');
  assert.equal(await page.evaluate("document.querySelector('#preview img').src.startsWith('blob:')"), true);
  const retainedUrl = await page.evaluate("document.querySelector('#preview img').src");
  const warmRequests = imageRequests, timings: number[] = [];
  for (const frame of [0, 20, 35, 20, 44, 15, 10, 25, 0, 20]) {
    const time = await page.evaluate(`(async()=>{const start=performance.now();await window.seek(${frame});return performance.now()-start})()`); timings.push(time);
    const visible = frame >= 15 && frame <= 30;
    assert.equal(await page.evaluate("!!document.querySelector('#preview img')"), visible, `Image presence at ${frame}`);
  }
  assert.equal(imageRequests, warmRequests, 'Warm opacity/in-out seeks must not re-fetch retained images.');
  console.log('PASS F03 image loading → ready; retained image survives opacity/group in-out seeks', JSON.stringify({ imageRequests, warmSeekMaxMs: Math.max(...timings), retainedBytes: png.length, decodedPixelBytes: 24 * 24 * 4 }));
  const decodes = await page.evaluate('window.imageDecodes');
  for (const frame of [21,22,23,24,25]) await page.evaluate(`window.seek(${frame})`);
  assert.equal(await page.evaluate('window.imageDecodes'),decodes,'Ordinary frame updates must not restart image decoding.');
  for (const frame of [25, 5, 30, 10, 25]) {
    await page.evaluate(`window.videoSeek(${frame})`);
    const rgb = await page.evaluate("Array.from(document.querySelector('#static [data-media-target] canvas').getContext('2d').getImageData(10,10,1,1).data).slice(0,3)");
    const channel = frame >= 20 ? 1 : 0;
    assert.ok(rgb[channel] > 180 && rgb[(channel + 1) % 3] < 50, `${frame}: ${rgb}`);
  }
  console.log('PASS F05 standalone video preview decodes forward and reverse frames in a valid Player context');
  const pixels = async (file: string) => (await exec(ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 1_000_000, windowsHide: true })).stdout as Buffer;
  for (const frame of [0, 20, 35]) {
    await page.evaluate(`window.seek(${frame})`);
    const screenshot = await page._client().send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 160, height: 90, scale: 1 } });
    const preview = path.join(root, `preview-${frame}.png`), still = path.join(root, `still-${frame}.png`);
    await writeFile(preview, Buffer.from(screenshot.value.data, 'base64'));
    await writeFile(still, Uint8Array.from(await page.evaluate(`window.still(${frame})`)));
    const a = await pixels(preview), b = await pixels(still);
    for (const [x, y] of [[20, 20], [80, 45]]) {
      const offset = (y * 160 + x) * 3;
      assert.ok([...a.subarray(offset, offset + 3)].every((v, channel) => Math.abs(v - b[offset + channel]) <= 3), `Preview/still mismatch at frame ${frame}, ${x}/${y}`);
    }
  }
  console.log('PASS F09 selected browser pixels agree for nested image fills, overlay layering and visibility boundaries');
  await page.evaluate('window.seek(20)');
  await page.evaluate('window.breakImage()');
  await wait("!!document.querySelector('#preview [role=alert]')");
  assert.match(await page.evaluate("document.querySelector('#preview [role=alert]').textContent"), /Image could not load/);
  assert.equal(await page.evaluate(`fetch(${JSON.stringify(retainedUrl)}).then(()=>false,()=>true)`), true, 'Replacing the asset set revokes the prior preview blob.');
  console.log('PASS failed image is visible; replacing the asset set releases retained blobs');
  assert.equal(await page.evaluate("!!document.querySelector('#preview [style*=\"rgb(0, 255, 0)\"]')"), true, 'A failed image must not hide other layers.');
  missingUnavailable = false;
  await page.evaluate("document.querySelector('#preview [role=alert] button').click()");
  await wait("!document.querySelector('#preview [role=alert]') && !!document.querySelector('#preview img')");
  await page.evaluate('window.seek(20)');
  console.log('PASS explicit retry restores a failed image without reloading the Player');
  missingUnavailable = true;
  await page.evaluate('window.restoreImage()');
  await wait("!!document.querySelector('#preview img') && document.querySelector('#preview img').src.startsWith('blob:')");
  await page.evaluate('window.breakImage()');
  await wait("!!document.querySelector('#preview [role=alert]')");
  await page.evaluate('window.restoreImage()');
  await wait("!document.querySelector('#preview [role=alert]') && !!document.querySelector('#preview img')");
  await page.evaluate('window.seek(20)');
  console.log('PASS replacing a failed image restores the existing Player without a page reload');
  await page.evaluate('window.breakImage("/transient.png")');
  await wait("!!document.querySelector('#preview img') && document.querySelector('#preview img').src.endsWith('/transient.png') && document.querySelector('#preview img').complete && document.querySelector('#preview img').naturalWidth > 0");
  assert.ok(transientRequests >= 3, 'The normal image path retries a transient failure after failed prefetch.');
  for (const src of ['/large.png', '/oversized.png']) {
    await page.evaluate(`window.breakImage(${JSON.stringify(src)})`);
    await wait(`!!document.querySelector('#preview img') && document.querySelector('#preview img').src.endsWith(${JSON.stringify(src)}) && document.querySelector('#preview img').complete && document.querySelector('#preview img').naturalWidth > 0`);
    assert.equal(await page.evaluate("document.querySelector('#preview img').src.startsWith('blob:')"), false, 'Over-budget images use the normal load-aware path.');
    await page.evaluate('window.seek(0)'); await page.evaluate('window.seek(20)');
  }
  console.log('PASS transient retries and over-budget compressed/decoded image fallback survive seeks');
  await page.evaluate('window.manyImages()');
  await wait("document.querySelectorAll('#preview img').length===9 && [...document.querySelectorAll('#preview img')].every(i=>i.complete && i.naturalWidth>0)");
  assert.equal(await page.evaluate("[...document.querySelectorAll('#preview img')].filter(i=>i.src.startsWith('blob:')).length"),8,'The ninth asset renders without expanding the retained-image budget.');
  await page.evaluate('window.seek(0)'); await page.evaluate('window.breakImage()');
  await wait("!document.querySelector('#preview [data-media-loading]') && document.querySelectorAll('#preview img').length===0");
  assert.equal(await page.evaluate("!!document.querySelector('#preview [role=alert]')"),false,'An offscreen image failure must not fail the current frame.');
  assert.equal(await page.evaluate('window.still(20,true).then(()=>false,()=>true)'),true,'Exports must reject missing media rather than rendering a retry placeholder.');
  await page.evaluate('window.restoreImage()'); await page.evaluate('window.seek(20)');
  await page.evaluate('window.breakImage("/stalled.png")');
  await wait("!!document.querySelector('#preview [role=alert] button')",35000);
  await page.evaluate('window.restoreImage()');
  await wait("!document.querySelector('#preview [role=alert]') && !!document.querySelector('#preview img') && document.querySelector('#preview img').src.startsWith('blob:')");
  await page.evaluate('window.seek(20)');
  console.log('PASS ninth/offscreen images, fatal still-export failures and bounded stalled-response recovery');
  }

  await page.evaluate('window.seek(20)');
  const stressColdStart = performance.now();
  const videoLayers = Number(process.argv.find(argument => argument.startsWith('--video-layers='))?.split('=')[1] ?? 1);
  await page.evaluate(`window.stressMedia(${videoLayers})`);
  await wait("document.querySelectorAll('#preview img').length===4 && [...document.querySelectorAll('#preview img')].every(i=>i.complete&&i.naturalWidth>0)");
  await page.evaluate('window.seek(20)');
  const stressColdMs = performance.now() - stressColdStart;
  const heapBefore = (await page._client().send('Runtime.getHeapUsage')).value;
  if (process.argv.includes('--profile')) { await page._client().send('Profiler.enable'); await page._client().send('Profiler.start'); }
  const stressTimes: {frame:number;ms:number;dispatchMs:number;firstPaintMs:number;readyWaitMs:number;finalPaintMs:number;polls:number}[] = [];
  for (let repetition = 0; repetition < 10; repetition++) {
    for (const frame of [0, 20, 35, 25, 44, 15, 10, 30, 5, 20]) {
      const result = await page.evaluate(`(async()=>{const timing=await window.timedSeek(${frame});const images=[...document.querySelectorAll('#preview img')],canvases=[...document.querySelectorAll('#preview [data-media-target] canvas')];return {...timing,images:images.length,loaded:images.every(i=>i.complete&&i.naturalWidth>0),rgb:canvases.map(canvas=>Array.from(canvas.getContext('2d').getImageData(5,5,1,1).data).slice(0,3))};})()`);
      stressTimes.push({ frame, ms: result.ms, dispatchMs: result.dispatchMs, firstPaintMs: result.firstPaintMs, readyWaitMs: result.readyWaitMs, finalPaintMs: result.finalPaintMs, polls: result.polls });
      assert.equal(result.images, frame >= 5 && frame < 10 || frame >= 15 && frame <= 30 ? 4 : 0, `Large-image visibility at ${frame}`);
      assert.equal(result.loaded, true);
      if (frame >= 5 && frame < 40) {
        const channel = frame >= 20 ? 1 : 0;
        assert.equal(result.rgb.length, videoLayers, `Video layers at ${frame}`);
        for (const rgb of result.rgb) assert.ok(rgb[channel] > 180 && rgb[(channel + 1) % 3] < 50, `HD video at ${frame}: ${rgb}`);
      } else assert.equal(result.rgb.length, 0);
    }
  }
  assert.equal(stressRequests, 4, 'Repeated large-image scrubs must not refetch retained assets');
  const heapAfter = (await page._client().send('Runtime.getHeapUsage')).value;
  const longTasks = await page.evaluate('window.mediaLongTasks');
  if (process.argv.includes('--profile')) {
    const cpu = await page._client().send('Profiler.stop');
    const profileOutput = process.argv.find(argument => argument.startsWith('--output='))?.slice(9);
    if (profileOutput) await writeFile(profileOutput.replace(/\.json$/, '.cpuprofile'), JSON.stringify(cpu.value.profile));
  }
  const sortedStress = stressTimes.map(sample => sample.ms).sort((a, b) => a - b);
  const stressResult = { videoLayers, coldMs: stressColdMs, warmMedianMs: sortedStress[49], warmP95Ms: sortedStress[94], warmMaxMs: sortedStress[99], imageRequests: stressRequests, samples: stressTimes, longTasks,
    compressedImageBytes: [...stressImages.values()].reduce((bytes, image) => bytes + image.length, 0), decodedImageRgbaBytes: stressSizes.reduce((bytes, [width,height]) => bytes + width * height * 4, 0), heapBefore, heapAfter };
  console.log('PASS 100 mixed HD-video/large-image lifecycle scrubs', JSON.stringify({ ...stressResult, samples: undefined, longTasks: longTasks.length, worstLongTaskMs: Math.max(0, ...longTasks.map((task: { ms: number }) => task.ms)) }));
  const output = process.argv.find(argument => argument.startsWith('--output='))?.slice(9);
  if (output) await writeFile(output, JSON.stringify(stressResult, null, 2));
} finally { await browser.close({ silent: true }); if (server.listening) await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
