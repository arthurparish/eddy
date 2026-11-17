import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { blankDocument } from '../src/shared/compositionSession';
import { exec, ffmpeg } from './video-fixture';
import { fenceMediaPreviewSeeks, mediaPreviewPlugin } from './media-preview-source';
import { webRendererPlugin } from './web-renderer-source';

// Local, reproducible qualification, separate from the correctness-only parity check.
// Exit 2 means correct frames but a failed product budget; --record keeps all evidence.
const arg = (name: string, fallback: string) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const playbackSeekCycles = Number(arg('playback-seek-cycles', '0'));
assert.ok(Number.isSafeInteger(playbackSeekCycles) && playbackSeekCycles >= 0, 'Playback seek cycles must be a nonnegative integer');
const output = path.resolve(arg('output', '../output/ticket22-qualification-2026-10-01.json'));
const fixtures = path.resolve(arg('fixtures', '../output/ticket22-local-fixtures'));
await mkdir(fixtures, { recursive: true });
await mkdir(path.dirname(output), { recursive: true });
const clip = path.join(fixtures, 'entropy-marked-62s.mp4');
try { await stat(clip); } catch {
  console.log('Generating deterministic 1080p30 H.264, 62 seconds, GOP 60, B frames, seed 22');
  const barcode = Array.from({ length: 11 }, (_, bit) => `drawbox=x=${48 + bit * 48}:y=16:w=32:h=32:color=white:t=fill:enable='mod(floor(n/${2 ** bit}),2)'`);
  await exec(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30', '-t', '62', '-vf',
    ['noise=alls=5:allf=t+u:all_seed=22', 'drawbox=x=0:y=0:w=624:h=64:color=black:t=fill', ...barcode].join(','),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-bf', '2', '-threads', '2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', clip], { windowsHide: true, maxBuffer: 4_000_000 });
}
const stills = [[1920, 1080], [3000, 2000], [2500, 1800], [1600, 1600]];
for (const [i, [width, height]] of stills.entries()) {
  const file = path.join(fixtures, `still-${i}.png`);
  try { await stat(file); } catch { await exec(ffmpeg, ['-y', '-f', 'lavfi', '-i', `testsrc2=s=${width}x${height}`, '-frames:v', '1', file], { windowsHide: true }); }
}
const probe = JSON.parse((await exec('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,profile,width,height,r_frame_rate,bit_rate,duration,has_b_frames:format=size', '-of', 'json', clip], { windowsHide: true })).stdout);
assert.equal(probe.streams[0].codec_name,'h264');assert.equal(probe.streams[0].width,1920);assert.equal(probe.streams[0].height,1080);assert.equal(probe.streams[0].r_frame_rate,'30/1');assert.ok(Number(probe.streams[0].duration)>=62);
const base = { ...blankDocument('qualification', 'Local media qualification'), width: 1920, height: 1080, fps: 30, duration: 900 };
const interruptedSeek = process.argv.includes('--interrupted-seek');
const bundle = await build({ stdin: { contents: `
import React from 'react';import {createRoot} from 'react-dom/client';import {Player} from '@remotion/player';
import {Sequence,useCurrentFrame} from 'remotion';import {Video as MediaVideo} from '@remotion/media';
import {DocumentRenderer,previewErrorFallback} from './src/editor/DocumentRenderer';import {waitForMedia} from './src/editor/Video';import {makeBase} from './src/editor/document';
import {renderMediaOnWeb} from '@remotion/web-renderer';
const base=${JSON.stringify(base)};
const paint=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
const root=createRoot(document.getElementById('app'));const player=React.createRef();let config,doc;
window.probe={decoders:0,closed:0,inputs:0,outputs:0,draws:0,drawMs:0,commits:0,longTasks:[],configs:[],events:[],frames:0,framesClosed:0,blobCreated:0,blobRevoked:0,errors:[]};
window.addEventListener('error',e=>window.probe.errors.push({message:e.message,stack:e.error?.stack}));window.addEventListener('unhandledrejection',e=>window.probe.errors.push({message:String(e.reason),stack:e.reason?.stack}));
new PerformanceObserver(list=>window.probe.longTasks.push(...list.getEntries().map(e=>({at:e.startTime,ms:e.duration})))).observe({type:'longtask',buffered:true});
// Instrument only platform boundaries. No video buffers are retained by the probe.
const VD=window.VideoDecoder;window.VideoDecoder=class extends VD{constructor(init){super({...init,output:frame=>{window.probe.outputs++;window.probe.frames++;window.probe.events.push({type:'output',at:performance.now(),timestamp:frame.timestamp});if(!window.__deferDecoderOutput?.(frame,()=>init.output(frame)))init.output(frame);}});window.probe.decoders++;}
 configure(c){window.probe.configs.push({...c,description:undefined});return super.configure(c);}decode(c){window.probe.inputs++;return super.decode(c);}close(){if(this.state!=='closed')window.probe.closed++;return super.close();}};
const close=VideoFrame.prototype.close;const closedFrames=new WeakSet();VideoFrame.prototype.close=function(){if(!closedFrames.has(this)){closedFrames.add(this);window.probe.framesClosed++;}return close.call(this);};
const canvasTimestamps=new WeakMap();
for(const proto of [CanvasRenderingContext2D.prototype,OffscreenCanvasRenderingContext2D.prototype]){const draw=proto.drawImage;proto.drawImage=function(...args){const t=performance.now();const result=draw.apply(this,args);const timestamp=args[0] instanceof VideoFrame?args[0].timestamp:canvasTimestamps.get(args[0]);if(timestamp===undefined)canvasTimestamps.delete(this.canvas);else canvasTimestamps.set(this.canvas,timestamp);window.probe.draws++;window.probe.drawMs+=performance.now()-t;const dom=this.canvas instanceof HTMLCanvasElement,node=dom?this.canvas.closest('[data-media-target]'):null;window.probe.events.push({type:'draw',at:performance.now(),ms:performance.now()-t,dom,timestamp,layer:node?[...document.querySelectorAll('[data-media-target]')].indexOf(node):null,target:node?Number(node.dataset.mediaTarget):null});return result;};}
const create=URL.createObjectURL,revoke=URL.revokeObjectURL;URL.createObjectURL=function(b){window.probe.blobCreated++;return create.call(this,b);};URL.revokeObjectURL=function(u){window.probe.blobRevoked++;return revoke.call(this,u);};
function Bare(){const frame=useCurrentFrame();React.useLayoutEffect(()=>{window.probe.commits++;window.probe.events.push({type:'commit',at:performance.now(),frame});});return <>{Array.from({length:config.layers},(_,i)=><div key={i} data-media-target={frame} style={{position:'absolute',left:(i%2)*960,top:Math.floor(i/2)*540,width:960,height:540}}><Sequence from={-i*3} layout="none"><MediaVideo src={doc.elements[i].videoAppearance.src} muted style={{width:'100%',height:'100%'}} onVideoFrame={()=>{document.querySelectorAll('[data-media-target]')[i].dataset.mediaFrame=String(frame);window.probe.events.push({type:'visible',at:performance.now(),frame,layer:i});}}/></Sequence></div>)}</>}
function Composition(props){const frame=useCurrentFrame();React.useLayoutEffect(()=>{window.probe.commits++;window.probe.events.push({type:'commit',at:performance.now(),frame});});return <DocumentRenderer {...props}/>}
window.closeCase=async()=>{root.render(null);await paint();await new Promise(r=>setTimeout(r,250));};
window.openCase=async c=>{await window.closeCase();config=c;doc={...base,duration:c.seconds*30,elements:Array.from({length:c.layers},(_,i)=>({id:'v'+i,name:'Video '+i,kind:'video',parentId:null,visible:true,locked:false,inFrame:0,outFrame:c.seconds*30,tracks:[],base:makeBase({x:(i%2)*960,y:Math.floor(i/2)*540,width:960,height:540}),videoAppearance:{src:'/clip-'+i+'.mp4?range='+c.range,sourceStartFrame:i*3,fit:'contain',radius:0}}))};
 if(c.images)doc.elements.push(...Array.from({length:4},(_,i)=>({id:'i'+i,name:'Still '+i,kind:'image',parentId:null,visible:true,locked:false,inFrame:0,outFrame:c.seconds*30,tracks:[],base:makeBase({x:1500,y:i*180+80,width:300,height:170}),imageAppearance:{src:'/still-'+i+'.png',fit:'contain',radius:0}})));
 const t=performance.now();if(c.mode==='native'){root.render(<>{doc.elements.filter(e=>e.kind==='video').map((e,i)=><video key={i} src={e.videoAppearance.src} muted preload="auto" style={{width:960,height:540}}/>)}</>);await paint();await Promise.all([...document.querySelectorAll('video')].map(v=>v.readyState>=2?null:new Promise((r,j)=>{v.addEventListener('loadeddata',r,{once:true});v.addEventListener('error',j,{once:true});})));await paint();}
 else {root.render(<Player ref={player} errorFallback={previewErrorFallback} component={c.mode==='bare'?Bare:Composition} inputProps={{composition:doc}} durationInFrames={doc.duration} compositionWidth={1920} compositionHeight={1080} fps={30} style={{width:1920,height:1080}}/>);await waitForMedia(document.getElementById('app'));}return performance.now()-t;};
// Read a scratch surface so validation cannot force the live video canvas into
// Chromium's CPU-backed frequent-read path and change the workload being timed.
const scratch=document.createElement('canvas');scratch.width=624;scratch.height=64;const read=scratch.getContext('2d',{willReadFrequently:true});
function marker(source){read.drawImage(source,0,0,624,64,0,0,624,64);const pixels=read.getImageData(0,0,624,64).data;let n=0;for(let bit=0;bit<11;bit++)if(pixels[(32*624+64+bit*48)*4]>128)n+=2**bit;return n;}
window.sampleSeek=async frame=>{const p=window.probe;p.events.length=0;const before={...p},start=performance.now(),eventStart=0;let commitMs=null,readyMs;
 if(config.mode==='native'){await Promise.all([...document.querySelectorAll('video')].map((v,i)=>new Promise((r,j)=>{const target=(frame+i*3+.001)/30;if(Math.abs(v.currentTime-target)<.00001){r();return;}v.addEventListener('seeked',r,{once:true});v.addEventListener('error',j,{once:true});v.currentTime=target;})));readyMs=performance.now()-start;await paint();}
 else {player.current.seekTo(frame);await waitForMedia(document.getElementById('app'));readyMs=performance.now()-start;}
 const ms=performance.now()-start;const events=p.events.slice(eventStart);const pixels=[...document.querySelectorAll(config.mode==='native'?'video':'[data-media-target] canvas')].map((source,i)=>({expected:frame+i*3,actual:marker(source)}));
 const commit=events.find(e=>e.type==='commit'&&e.frame===frame);commitMs=commit?commit.at-start:null;
 const visible=events.filter(e=>e.type==='visible'||e.type==='draw'&&e.dom);return {frame,start,end:start+ms,ms,readyMs,commitMs,lastVisibleMs:visible.length?visible.at(-1).at-start:null,firstOutputMs:events.find(e=>e.type==='output')?.at-start,inputs:p.inputs-before.inputs,outputs:p.outputs-before.outputs,draws:events.filter(e=>e.type==='draw').length,drawMs:events.filter(e=>e.type==='draw').reduce((n,e)=>n+e.ms,0),decoderStarts:p.decoders-before.decoders,commits:p.commits-before.commits,pixels};};
// Hold real media callbacks between painting and acknowledgement, then change the
// target. This makes the late-playback-callback race deterministic without fakes.
window.interruptedSeek=async forward=>{await window.sampleSeek(0);let release,painted,count=0,deferredOutputs=0;const gate=new Promise(r=>release=r),allPainted=new Promise(r=>painted=r),pending=[];let timer,outputTimer;
 window.__deferMediaFrame=async canvas=>{if(canvas.closest('[data-media-target]')?.dataset.mediaTarget!=='206')return;if(++count===config.layers)painted();await gate;};
 const releaseOutputs=()=>{delete window.__deferDecoderOutput;for(const resume of pending.splice(0))resume();};
 try{
  // One layer isolates the iterator's wait for its next frame before buffering.
  if(forward)window.__deferDecoderOutput=(frame,resume)=>{if(Math.round(frame.timestamp*30/1e6)<=206)return false;pending.push(resume);deferredOutputs++;return true;};
  player.current.seekTo(206);await Promise.race([allPainted,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Interrupted seek did not paint every layer')),15000);})]);const target=forward?207:0;player.current.seekTo(target);await paint();
  if(forward){if(!pending.length)throw new Error('Forward seek must still have deferred decoder output');outputTimer=setTimeout(releaseOutputs,1000);}
  release();delete window.__deferMediaFrame;const sample=await window.sampleSeek(target);return{...sample,deferredOutputs};
 }finally{clearTimeout(timer);clearTimeout(outputTimer);release();delete window.__deferMediaFrame;releaseOutputs();}};
window.rapidSeeks=async frames=>{for(const frame of frames){player.current.seekTo(frame);await new Promise(r=>requestAnimationFrame(r));}return window.sampleSeek(frames.at(-1));};
window.playback=async()=>{const t=performance.now(),p=window.probe;p.events.length=0;const before={...p};let raf=[],last=performance.now();function tick(now){raf.push(now-last);last=now;if(performance.now()-t<3000)requestAnimationFrame(tick);}requestAnimationFrame(tick);
 if(config.mode==='native')await Promise.all([...document.querySelectorAll('video')].map(v=>v.play()));else player.current.play();await new Promise(r=>setTimeout(r,3000));if(config.mode==='native')document.querySelectorAll('video').forEach(v=>v.pause());else player.current.pause();await paint();
 const presented=p.events.filter(e=>e.type==='draw'&&e.layer!==null&&e.timestamp!==undefined);const layers=Array.from({length:config.layers},(_,i)=>{const frames=presented.filter(e=>e.layer===i).map(e=>Math.round(e.timestamp*30/1e6));const distinct=frames.filter((f,j)=>j===0||f!==frames[j-1]);return{layer:i,first:distinct[0],last:distinct.at(-1),presented:distinct.length,skippedSourceFrames:distinct.reduce((n,f,j)=>n+(j?Math.max(0,f-distinct[j-1]-1):0),0)};});
 return {ms:performance.now()-t,playerFrame:player.current?.getCurrentFrame(),raf,outputs:p.outputs-before.outputs,draws:p.draws-before.draws,drawMs:p.drawMs-before.drawMs,presentation:layers,nativeQuality:[...document.querySelectorAll('video')].map(v=>({droppedVideoFrames:v.getVideoPlaybackQuality().droppedVideoFrames,totalVideoFrames:v.getVideoPlaybackQuality().totalVideoFrames}))};};
window.exportCase=async seconds=>{const start=performance.now();window.exportProgress=0;const composition={...doc,duration:seconds*30,elements:doc.elements.map(e=>({...e,outFrame:seconds*30}))};const rendered=await renderMediaOnWeb({composition:{id:'qualification-export',component:DocumentRenderer,width:1920,height:1080,fps:30,durationInFrames:seconds*30,defaultProps:{composition}},inputProps:{composition},container:'mp4',videoCodec:'h264',muted:true,onProgress:v=>{window.exportProgress=v.progress;window.probe.events.length=0;}});const blob=await rendered.getBlob();window.exportBlob=blob;return {seconds,ms:performance.now()-start,bytes:blob.size};};
window.readExport=async()=>Array.from(new Uint8Array(await window.exportBlob.arrayBuffer()));
window.state=()=>({...window.probe,events:undefined,longTasks:window.probe.longTasks,canvases:document.querySelectorAll('canvas').length,images:document.querySelectorAll('img').length});
`, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  plugins: interruptedSeek ? [webRendererPlugin, { name:'defer-media-acknowledgement', setup(b) {
    b.onLoad({filter:/@remotion[\\/]media[\\/]dist[\\/]esm[\\/]index\.mjs$/},async({path:file})=>{
      const contents=fenceMediaPreviewSeeks(await readFile(file,'utf8')),seam='await paintFrame(frame);';
      assert.ok(contents.includes(seam),'Pinned media callback seam must exist');
      return{contents:contents.replace(seam,seam+'await window.__deferMediaFrame?.(canvas);'),loader:'js'};
    });
  }}] : [mediaPreviewPlugin] });
const requests: { url: string; range?: string; status: number; bytes: number; ms: number }[] = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://local');
  if (url.pathname === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bundle.outputFiles[0].text); return; }
  const file = /^\/clip-[0-3]\.mp4$/.test(url.pathname) ? clip : /^\/still-[0-3]\.png$/.test(url.pathname) ? path.join(fixtures, url.pathname.slice(1)) : null;
  if (!file) { res.setHeader('Content-Type', 'text/html'); res.end('<html><body style="margin:0"><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>'); return; }
  const size = (await stat(file)).size, started = performance.now();
  const range = url.searchParams.get('range') === 'true' && req.headers.range ? /bytes=(\d+)-(\d*)/.exec(req.headers.range) : null;
  const start = range ? Number(range[1]) : 0, end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
  const entry = { url: req.url!, range: req.headers.range, status: range ? 206 : 200, bytes: 0, ms: 0 }; requests.push(entry);
  res.writeHead(entry.status, { 'Content-Type': file === clip ? 'video/mp4' : 'image/png', 'Content-Length': end - start + 1, 'Cache-Control': 'private, no-store', ...(range ? { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) });
  const stream = createReadStream(file, { start, end });stream.on('data', chunk => entry.bytes += chunk.length);res.on('close', () => { entry.ms = performance.now() - started; stream.destroy(); });stream.pipe(res);
});
// Control for Remotion's launch flags (notably SwiftShader and --video-threads=2).
// Use its existing CDP driver with an ordinary fresh-profile Chrome launch.
const standard = process.argv.includes('--standard-launch');
const browserProfile = standard ? await mkdtemp(path.join(os.tmpdir(),'eddy-media-chrome-')) : null;
const browser = standard
  ? await (await import(pathToFileURL(path.resolve('node_modules/@remotion/renderer/dist/browser/Browser.js')).href)).HeadlessBrowser.create({
    defaultViewport:{width:1920,height:1080,deviceScaleFactor:1},timeout:60_000,userDataDir:browserProfile,args:['--headless=new','--remote-debugging-port=0','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--no-sandbox',`--user-data-dir=${browserProfile}`,'about:blank'],
    executablePath:arg('browser','C:/Program Files/Google/Chrome/Application/chrome.exe'),logLevel:'error',indent:false })
  : await openBrowser('chrome', { logLevel: 'error', chromiumOptions: { gl: arg('gl', 'swangle') as 'angle' | 'swangle' }, ...(arg('browser', '') ? { browserExecutable: arg('browser', '') } : {}) });
const summary = (values: number[]) => { const a = [...values].sort((a,b)=>a-b); return { n: a.length, p50: a[Math.ceil(a.length*.5)-1], p95: a[Math.ceil(a.length*.95)-1], max: a.at(-1) }; };
const evidence: any = { measuredAt:new Date().toISOString(), targetMs: 100, probe, host: { platform: os.platform(), release: os.release(), cpus: os.cpus()[0]?.model, logicalCpus: os.cpus().length, ramBytes: os.totalmem() }, cases: [], cycles: [], exports: [] };
const save = () => writeFile(output, JSON.stringify(evidence, null, 2));
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  page.setDefaultTimeout(600_000);
  await page._client().send('Network.enable');await page._client().send('Network.setBlockedURLs',{urls:['https://*']});
  const mediaProperties:any[]=[];
  page._client().on('Media.playerPropertiesChanged',(event:any)=>{const properties=event.properties.filter((p:any)=>/VideoDecoder|Resolution|VideoTracks/.test(p.name));if(properties.length)mediaProperties.push({playerId:event.playerId,properties});});
  await page._client().send('Media.enable' as any);
  await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
  evidence.browser = (await browser.connection.send('Browser.getVersion')).value;
  try { evidence.system = (await browser.connection.send('SystemInfo.getInfo' as any)).value; } catch (error) { evidence.system = String(error); }
  const memory = async () => {
    const heap = (await page._client().send('Runtime.getHeapUsage')).value;
    try {
      const info = (await browser.connection.send('SystemInfo.getProcessInfo' as any)).value as any;
      const ids = info.processInfo.map((p: any) => p.id).join(',');
      const processes = JSON.parse((await exec('powershell.exe', ['-NoProfile', '-Command', `Get-Process -Id ${ids} -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,WorkingSet64,PrivateMemorySize64 | ConvertTo-Json -Compress`], { windowsHide: true })).stdout);
      return { heap, processes, workingSetBytes: [processes].flat().reduce((n,p)=>n+p.WorkingSet64,0), privateBytes: [processes].flat().reduce((n,p)=>n+p.PrivateMemorySize64,0) };
    } catch (error) { return { heap, processMemoryUnavailable: String(error) }; }
  };
  const cases = arg('cases', 'document:1:true:true:30,document:2:true:true:30,document:4:true:true:30,bare:4:false:true:30,document:4:false:true:30,document:4:true:false:30,native:1:false:true:30,native:4:false:true:30,document:4:true:true:60').split(',');
  for (const spec of cases) {
    const [mode, layers, images, range, seconds] = spec.split(':');
    const config = { mode, layers: Number(layers), images: images==='true', range: range==='true', seconds: Number(seconds) };
    assert.ok(['document','bare','native'].includes(mode)&&[1,2,4].includes(config.layers)&&[15,30,60].includes(config.seconds),'Invalid qualification case');
    console.log('CASE', spec);
    await page.goto({ url: origin, timeout: 30_000 });
    while (!await page.evaluate('!!window.openCase')) await new Promise(resolve => setTimeout(resolve, 25));
    const requestStart = requests.length;
    const coldMs = await page.evaluate(`window.openCase(${JSON.stringify(config)})`);
    const before = await memory();
    await page._client().send('Profiler.enable');await page._client().send('Profiler.start');
    const count = Number(arg('samples', '20')), sequences: Record<string, number[]> = {
      sequential: Array.from({length:count},(_,i)=>30+i), reverse: Array.from({length:count},(_,i)=>30+count-i), random: [] };
    let seed=22;for(let i=0;i<count;i++){seed=(1664525*seed+1013904223)>>>0;sequences.random.push(1+seed%(config.seconds*30-2));}
    if(arg('seek-frames','')){for(const key of Object.keys(sequences))delete sequences[key];sequences.focused=arg('seek-frames','').split(',').map(Number);}
    assert.ok(Object.values(sequences).flat().every(frame=>Number.isInteger(frame)&&frame>=0&&frame<config.seconds*30),'Seek frames must be integers within the composition; quote CSV arguments in PowerShell');
    const samples = [];
    for (const [order, frames] of Object.entries(sequences)) for (const frame of frames) {
      const sample = await page.evaluate(`window.sampleSeek(${frame})`);
      samples.push({ order, ...sample });
      evidence.pendingCase={config,samples};await save();
    }
    const cpu = (await page._client().send('Profiler.stop')).value.profile;
    await writeFile(output.replace(/\.json$/, `-${evidence.cases.length}.cpuprofile`), JSON.stringify(cpu));
    const hits = cpu.nodes.reduce((n: number, node: any) => n+(node.hitCount??0),0);
    const topCpu = cpu.nodes.filter((n: any)=>n.hitCount).sort((a: any,b: any)=>b.hitCount-a.hitCount).slice(0,12).map((n: any)=>({ name:n.callFrame.functionName,hits:n.hitCount,percent:n.hitCount/hits*100 }));
    let visibleFrameCheck;
    if(config.mode==='document'){
      const frame=206;await page.evaluate(`window.sampleSeek(${frame})`);
      const capture=(await page._client().send('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:1920,height:1080,scale:1}})).value;
      const file=output.replace(/\.json$/,`-visible-${evidence.cases.length}.png`);await writeFile(file,Buffer.from(capture.data,'base64'));
      const raw=(await exec(ffmpeg,['-v','error','-i',file,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer',maxBuffer:7_000_000,windowsHide:true})).stdout as Buffer;
      const pixels=Array.from({length:config.layers},(_,layer)=>{let actual=0;for(let bit=0;bit<11;bit++){const x=(layer%2)*960+32+bit*24,y=Math.floor(layer/2)*540+16;if(raw[(y*1920+x)*3]>128)actual+=2**bit;}assert.equal(actual,frame+layer*3,'Composited screenshot must match the requested frame');return{layer,actual,expected:frame+layer*3};});
      visibleFrameCheck={frame,file,pixels};
    }
    if(interruptedSeek && config.mode==='document') for(const forward of config.layers===1?[false,true]:[false]){
      const sample=await page.evaluate(`window.interruptedSeek(${forward})`);
      evidence.pendingInterruptedSeek={config,forward,sample};await save();
      assert.equal(sample.pixels.length,config.layers);
      if(forward)assert.ok(sample.deferredOutputs>0,'Forward seek must exercise pending decoder output');
      for(const pixel of sample.pixels)assert.equal(pixel.actual,pixel.expected,'Late callback must not acknowledge an undecoded seek');
      evidence.interruptedSeeks??=[];evidence.interruptedSeeks.push({config,forward,sample});delete evidence.pendingInterruptedSeek;
    }
    if (process.argv.includes('--rapid-seeks') && config.mode === 'document') {
      for (const frames of [Array.from({length:16},(_,i)=>30+i), Array.from({length:16},(_,i)=>250-i), [31,799,32,205,800,203,33], [206,206,205,206,205,206]]) {
        const sample = await page.evaluate(`window.rapidSeeks(${JSON.stringify(frames)})`);
        assert.equal(sample.pixels.length, config.layers);
        for (const pixel of sample.pixels) assert.equal(pixel.actual, pixel.expected, 'Obsolete rapid seeks must not overwrite the latest frame');
        evidence.rapidSeeks ??= []; evidence.rapidSeeks.push({config,frames,sample}); await save();
      }
    }
    await page.evaluate('window.sampleSeek(0)');
    const playback = await page.evaluate('window.playback()');
    const playbackSeeks = [];
    let pausedFrame = playback.playerFrame;
    // Check pausing at the current target as well as a changed seek target.
    for (let cycle=0;cycle<playbackSeekCycles;cycle++) {
      const frame = cycle % 2 === 0 && config.mode !== 'native' ? pausedFrame : 0;
      const sample=await page.evaluate(`window.sampleSeek(${frame})`);
      playbackSeeks.push(sample);evidence.pendingPlaybackSeek={config,cycle,sample};await save();
      assert.equal(sample.pixels.length,config.layers);
      for(const pixel of sample.pixels)assert.equal(pixel.actual,pixel.expected,'Paused readiness after playback must identify the decoded frame');
      pausedFrame = (await page.evaluate('window.playback()')).playerFrame;
    }
    delete evidence.pendingPlaybackSeek;
    const after = await memory(), state = await page.evaluate('window.state()');
    const wrongFrames=samples.reduce((n,s)=>n+Math.abs(s.pixels.length-config.layers)+s.pixels.filter((p:any)=>p.actual!==p.expected).length,0);
    const result = { config, coldMs, readiness: summary(samples.map(s=>s.ms)), orders: Object.fromEntries(Object.keys(sequences).map(order=>[order,summary(samples.filter(s=>s.order===order).map(s=>s.ms))])), wrongFrames, samples, playbackSeeks, visibleFrameCheck, playback:{...playback,raf:summary(playback.raf)}, state, interactionLongTasks:state.longTasks.filter((t:any)=>samples.some(s=>t.at<s.end&&t.at+t.ms>s.start)), topCpu, before, after, requests:requests.slice(requestStart), mediaProperties:mediaProperties.splice(0) };
    evidence.cases.push(result);delete evidence.pendingCase;await save();console.log(JSON.stringify({config,coldMs,readiness:result.readiness,orders:result.orders,wrongFrames,topCpu:topCpu.slice(0,3)}));
  }
  if (!process.argv.includes('--skip-cycles')) {
    console.log('Open/close cycles');
    for (let cycle=0;cycle<6;cycle++) {
      await page.evaluate(`window.openCase({mode:'document',layers:4,images:true,range:true,seconds:30})`);await page.evaluate('window.sampleSeek(247)');
      const open=await memory();await page.evaluate('window.closeCase()');await page._client().send('HeapProfiler.collectGarbage');
      const state=await page.evaluate('window.state()');
      assert.equal(state.decoders-state.closed,0,'Unmount must close every decoder');assert.equal(state.blobCreated-state.blobRevoked,0,'Unmount must revoke preview blobs');assert.equal(state.canvases+state.images,0,'Unmount must remove media surfaces');
      evidence.cycles.push({cycle,open,closed:await memory(),state});await save();
    }
  }
  for (const seconds of arg('exports', '15,30').split(',').filter(Boolean).map(Number)) {
    console.log('EXPORT', seconds);
    await page.evaluate(`window.openCase({mode:'document',layers:4,images:true,range:true,seconds:${seconds}})`);
    // Preview is closed while the ordinary exporter owns its independent renderer.
    await page.evaluate('window.closeCase()');
    let finished=false;const peaks: any[]=[];
    const rendering=page.evaluate(`window.exportCase(${seconds})`).finally(()=>finished=true);
    while(!finished){peaks.push(await memory());console.log('Export progress',await page.evaluate('window.exportProgress'));await new Promise(resolve=>setTimeout(resolve,2000));}
    const result=await rendering;
    const file=output.replace(/\.json$/, `-export-${seconds}s.mp4`);await writeFile(file,Uint8Array.from(await page.evaluate('window.readExport()')));
    const exported=JSON.parse((await exec('ffprobe',['-v','error','-show_entries','stream=codec_name,width,height,r_frame_rate,nb_frames,duration','-of','json',file],{windowsHide:true})).stdout);
    const stream=exported.streams[0];assert.equal(stream.codec_name,'h264');assert.equal(stream.r_frame_rate,'30/1');assert.equal(stream.width,1920);assert.equal(stream.height,1080);assert.equal(Number(stream.nb_frames),seconds*30);
    // Check first, middle and last encoded frames for all four independent offsets.
    for(const frame of [0,Math.floor(seconds*15),seconds*30-1]){
      const raw=(await exec(ffmpeg,['-v','error','-i',file,'-vf',`select=eq(n\\,${frame})`,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer',maxBuffer:7_000_000,windowsHide:true})).stdout as Buffer;
      for(let layer=0;layer<4;layer++){let actual=0;for(let bit=0;bit<11;bit++){const x=(layer%2)*960+32+bit*24,y=Math.floor(layer/2)*540+16;if(raw[(y*1920+x)*3]>128)actual+=2**bit;}assert.equal(actual,frame+layer*3,`Export ${seconds}s, frame ${frame}, layer ${layer}`);}
    }
    evidence.exports.push({...result,file,exported,peaks,state:await page.evaluate('window.state()')});await page.evaluate('window.exportBlob=null');await save();
  }
  evidence.performancePass=evidence.cases.filter((c:any)=>c.config.mode==='document').every((c:any)=>c.readiness.p95<=100);
  evidence.correctnessPass=evidence.cases.every((c:any)=>c.wrongFrames===0);
  console.log(evidence.performancePass?'PASS warm readiness budget':'FAIL warm readiness budget');
  console.log(evidence.correctnessPass?'PASS correct frames':'FAIL correct frames');
  await save();if(!evidence.performancePass&&!process.argv.includes('--record'))process.exitCode=2;
  if(!evidence.correctnessPass)process.exitCode=1;
} catch(error) { evidence.error=String(error);await save();throw error; }
finally { await browser.close({silent:true});await new Promise<void>(resolve=>server.close(()=>resolve()));if(browserProfile){assert.equal(path.dirname(path.resolve(browserProfile)),path.resolve(os.tmpdir()));assert.ok(path.basename(browserProfile).startsWith('eddy-media-chrome-'));await rm(browserProfile,{recursive:true,force:true});} }
