import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { blankDocument } from '../src/shared/compositionSession';
import { makeAudioAppearance, makeBase, type CompositionElement } from '../src/editor/document';
import { mediaPreviewPlugin } from './media-preview-source';

const output=path.resolve(process.argv.find(arg=>arg.startsWith('--output='))?.slice(9)??'.cache/audio-playback');
await mkdir(output,{recursive:true});
const wav=(frequency:number)=>{
  const rate=48_000,count=rate*4,bytes=Buffer.alloc(44+count*2);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(count*2,40);
  for(let index=0;index<count;index++)bytes.writeInt16LE(Math.round(Math.sin(index/rate*2*Math.PI*(index<rate/2?220:frequency))*8000),44+index*2);
  return bytes;
};
const tone=wav(440),other=wav(660);
await writeFile(path.join(output,'tone.wav'),tone);
execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','color=c=black:s=320x180:r=30:d=4','-i',path.join(output,'tone.wav'),'-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-b:a','128k','-shortest',path.join(output,'source.mp4')],{windowsHide:true});
const video=await readFile(path.join(output,'source.mp4'));
const src=(asset:string)=>`/api/projects/audio-check/assets/${asset}`;
const clip=(id:string,source:string,start:number,end:number,gain:number):CompositionElement=>({id,name:id,kind:'audio',parentId:null,visible:true,locked:false,inFrame:start,outFrame:end,base:makeBase(),tracks:[],audioAppearance:{...makeAudioAppearance(source),sourceStartFrame:15,gain}});
const base={...blankDocument('audio-check','Audio parity'),width:320,height:180,duration:90,background:'#222222',elements:[
  clip('tone',src('tone'),15,75,.8),clip('other',src('other'),30,60,.4),
  {id:'visual-marker',name:'Visual marker',kind:'shape' as const,parentId:null,visible:true,locked:false,inFrame:15,outFrame:75,base:makeBase({x:0,y:0,width:320,height:180}),tracks:[],shapeAppearance:{fill:'#ff0000',borderColor:'#ff0000',borderWidth:0,radius:0}},
]};
base.elements[0].audioAppearance!.fadeInFrames=6;base.elements[0].audioAppearance!.fadeOutFrames=6;
const attached={...base,elements:[{...base.elements[0],kind:'video' as const,audioAppearance:undefined,videoAppearance:{src:src('video'),fit:'contain' as const,radius:0,sourceStartFrame:15,audio:{muted:false,gain:.8,fadeInFrames:6,fadeOutFrames:6}}}]};
const silent={...attached,elements:[{...attached.elements[0],videoAppearance:{...attached.elements[0].videoAppearance!,audio:undefined}}]};
const documents={mix:base,attached,silent,old:{...base,audioEnabled:undefined},missing:{...base,elements:[clip('missing',src('missing'),15,75,1)]}};
let active:typeof base=base;
const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React,{useState,useRef,useEffect} from 'react';import{createRoot}from'react-dom/client';import{Player}from'@remotion/player';
  import{DocumentRenderer}from'./src/editor/DocumentRenderer';import{ExportButton}from'./src/sites/ExportButton';import{extractVideoAudio}from'./src/editor/audioMedia';
  const docs=${JSON.stringify(documents)},doc=docs[new URL(location.href).searchParams.get('mode')||'mix'];
  function Check(){const player=useRef(null),[rate,setRate]=useState(1),[audition,setAudition]=useState(null);
    useEffect(()=>{window.check={player,setRate,setAudition,extract:async()=>{const file=await extractVideoAudio('${src('video')}','source.mp4',new AbortController().signal);return Array.from(new Uint8Array(await file.arrayBuffer()));}};},[]);
    return <><Player ref={player} component={DocumentRenderer} inputProps={{composition:doc,auditionId:audition}} durationInFrames={doc.duration} fps={30} compositionWidth={320} compositionHeight={180} playbackRate={rate} preservePitch controls acknowledgeRemotionLicense style={{width:320}}/><ExportButton projectId="audio-check" revision={1} document={doc}/></>;
  }createRoot(document.getElementById('app')).render(<Check/>);
`},bundle:true,write:false,format:'esm',jsx:'automatic',plugins:[mediaPreviewPlugin],define:{'process.env.NODE_ENV':'"production"'}});
const server=http.createServer((request,response)=>{
  if(request.url?.startsWith('/api/projects/audio-check/revisions/1')){response.setHeader('Content-Type','application/json');response.end(JSON.stringify({workspaceRevision:1,document:active}));return;}
  const asset=request.url?.split('/').pop();const bytes=asset==='tone'?tone:asset==='other'?other:asset==='video'?video:undefined;
  if(bytes){response.setHeader('Content-Type',asset==='video'?'video/mp4':'audio/wav');response.setHeader('Content-Length',bytes.length);response.end(bytes);return;}
  if(asset==='missing'){response.writeHead(404);response.end();return;}
  if(request.url==='/bundle.js'){response.setHeader('Content-Type','text/javascript');response.end(bundle.outputFiles[0].text);return;}
  response.setHeader('Content-Type','text/html');response.end('<div id="app"></div><script type="module" src="/bundle.js"></script>');
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await openBrowser('chrome',{logLevel:'error'}),receipts:any[]=[];
const decode=(filename:string)=>{const bytes=execFileSync('ffmpeg',['-v','error','-i',filename,'-vn','-ac','1','-ar','48000','-f','f32le','pipe:1'],{windowsHide:true,maxBuffer:20_000_000});return new Float32Array(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length));};
const level=(samples:Float32Array,start:number,end:number)=>{const part=samples.subarray(Math.floor(start*48000),Math.floor(end*48000));return Math.sqrt(part.reduce((sum,value)=>sum+value*value,0)/Math.max(1,part.length));};
const amplitude=(samples:Float32Array,frequency:number,start:number,end:number)=>{let re=0,im=0;const a=Math.floor(start*48000),b=Math.min(samples.length,Math.floor(end*48000));for(let i=a;i<b;i++){re+=samples[i]*Math.cos(2*Math.PI*frequency*i/48000);im+=samples[i]*Math.sin(2*Math.PI*frequency*i/48000);}return Math.hypot(re,im)*2/Math.max(1,b-a);};
const pitch=(samples:Float32Array,start:number,end:number)=>{let best=0,frequency=0;for(let hz=400;hz<=480;hz+=2){const value=amplitude(samples,hz,start,end);if(value>best){best=value;frequency=hz;}}return{frequency,amplitude:best};};
try{
  const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page.evaluateOnNewDocument(`window.errors=[];window.downloads=[];addEventListener('unhandledrejection',event=>window.errors.push(String(event.reason)));HTMLAnchorElement.prototype.click=function(){if(this.download)window.downloads.push(this.href)};
    window.captures=[];window.recording=false;
    const connect=AudioNode.prototype.connect;
    const record=capture=>{capture.parts=[];capture.recorder=new MediaRecorder(capture.destination.stream);capture.recorder.ondataavailable=event=>capture.parts.push(event.data);capture.recorder.start();};
    AudioNode.prototype.connect=function(target,...args){const result=connect.call(this,target,...args);if(target instanceof AudioDestinationNode){let capture=window.captures.find(item=>item.context===this.context);if(!capture){capture={context:this.context,destination:this.context.createMediaStreamDestination(),nodes:new WeakSet()};window.captures.push(capture);if(window.recording)record(capture);}if(!capture.nodes.has(this)){capture.nodes.add(this);connect.call(this,capture.destination);}}return result;};
    window.startRecording=()=>{window.recording=true;window.captures.forEach(record);};
    window.stopRecording=async()=>{window.recording=false;return Promise.all(window.captures.filter(item=>item.recorder).map(capture=>new Promise(resolve=>{capture.recorder.onstop=async()=>resolve(Array.from(new Uint8Array(await new Blob(capture.parts,{type:capture.recorder.mimeType}).arrayBuffer())));capture.recorder.stop();})));};
  `);
  const wait=async(expression:string,timeout=60_000)=>{const deadline=Date.now()+timeout;while(!await page.evaluate(expression)){assert.ok(Date.now()<deadline,'Timed out: '+expression+'\n'+await page.evaluate('document.body.innerText'));await new Promise(resolve=>setTimeout(resolve,60));}};
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const exportCase=async(mode:keyof typeof documents,rate:number)=>{
    active=documents[mode] as typeof base;await page.goto({url:origin+'/?mode='+mode,timeout:30000});await wait('!!window.check&&!!document.querySelector(".sites-export button")');
    await page.evaluate(`(()=>{const input=document.querySelector('[aria-label="Export timescale"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'${rate}');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await page.evaluate('document.querySelector(".sites-export button").click()');
    await wait('window.downloads.length>0||!!document.querySelector(".sites-export [role=alert]")');
    const error=await page.evaluate('document.querySelector(".sites-export [role=alert]")?.textContent');
    if(mode==='missing'){assert.ok(error,'Missing sound must fail export.');assert.equal(await page.evaluate('window.downloads.length'),0);return;}
    assert.equal(error,undefined,error);
    const bytes=await page.evaluate('fetch(window.downloads[0]).then(response=>response.arrayBuffer()).then(bytes=>Array.from(new Uint8Array(bytes)))');
    const filename=path.join(output,`${mode}-${rate}.mp4`);await writeFile(filename,Buffer.from(bytes));
    const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',filename],{windowsHide:true,encoding:'utf8'}));
    const audio=probe.streams.filter((stream:any)=>stream.codec_type==='audio');
    assert.ok(Math.abs(Number(probe.format.duration)-3/rate)<.08);
    if(mode==='silent'||mode==='old'){assert.equal(audio.length,0);receipts.push({mode,rate,audioStreams:0});return;}
    assert.equal(audio.length,1);assert.equal(audio[0].codec_name,'aac');
    const samples=decode(filename),middle=[1.1/rate,1.6/rate] as const,measured=pitch(samples,...middle);
    assert.ok(Math.abs(measured.frequency-440)<=4,`Pitch changed at ${rate}x: ${JSON.stringify(measured)}`);assert.ok(measured.amplitude>.08,'Main clip is audible.');
    assert.ok(level(samples,.08/rate,.35/rate)<.008,'Audio must not start before the visual marker.');
    assert.ok(level(samples,2.7/rate,2.9/rate)<.008,'Audio must stop at its clip boundary.');
    assert.ok(amplitude(samples,440,.78/rate,.95/rate)>.04&&amplitude(samples,220,.78/rate,.95/rate)<.02,'The 0.5-second source offset must skip the 220 Hz source leader.');
    if(mode==='mix')assert.ok(amplitude(samples,660,...middle)>.045,'Both overlapping clips must be mixed.');
    assert.deepEqual(await page.evaluate('window.errors'),[],'No unhandled render/cleanup errors.');
    receipts.push({mode,rate,duration:probe.format.duration,pitch:measured,codec:audio[0].codec_name});
  };
  for(const rate of [.5,1,1.5,2])await exportCase('mix',rate);
  await exportCase('attached',1.5);await exportCase('silent',1);await exportCase('old',1);await exportCase('missing',1);
  active=base;await page.goto({url:origin+'/?mode=mix',timeout:30000});await wait('!!window.check');
  const extracted=await page.evaluate('window.check.extract()');const extractedPath=path.join(output,'detached.m4a');await writeFile(extractedPath,Buffer.from(extracted));
  const extraction=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',extractedPath],{windowsHide:true,encoding:'utf8'}));
  assert.equal(extraction.streams.length,1);assert.equal(extraction.streams[0].codec_type,'audio');assert.ok(Number(extraction.format.duration)>3.95,'Detach retains the full source, not the selected trim.');
  receipts.push({extraction:'full-source audio-only M4A',duration:extraction.format.duration});
  for(const rate of [.5,1,1.5,2]){
    await page.goto({url:origin+'/?mode=mix',timeout:30000});await wait('!!window.check');
    await page.evaluate('window.check.player.current.play()');await new Promise(resolve=>setTimeout(resolve,300));await page.evaluate('window.check.player.current.pause()');
    await page.evaluate(`window.check.setRate(${rate});window.check.player.current.seekTo(33);`);
    await new Promise(resolve=>setTimeout(resolve,300));
    const recordings=await page.evaluate(`(async()=>{window.startRecording();const player=window.check.player.current;await new Promise(resolve=>{player.addEventListener('ended',resolve,{once:true});player.play();});return window.stopRecording();})()`);
    assert.equal(recordings.length,1,'The preview uses one captured audio context.');
    const filename=path.join(output,`preview-${rate}.webm`);await writeFile(filename,Buffer.from(recordings[0]));
    const samples=decode(filename),measured=pitch(samples,.12/rate,.42/rate);
    assert.ok(Math.abs(measured.frequency-440)<=4,`Preview changed pitch at ${rate}x: ${JSON.stringify(measured)}`);
    assert.ok(measured.amplitude>.05,'Seek/restart preview is audible.');
    assert.ok(amplitude(samples,660,.12/rate,.42/rate)>.025,'Preview mixes overlapping clips.');
    receipts.push({previewRate:rate,pitch:measured,seekFrame:33});
  }
  await page.evaluate("window.check.setRate(1);window.check.setAudition('tone');window.check.player.current.seekTo(33)");await new Promise(resolve=>setTimeout(resolve,300));
  const audition=await page.evaluate(`(async()=>{window.startRecording();const player=window.check.player.current;await new Promise(resolve=>{player.addEventListener('ended',resolve,{once:true});player.play();});return window.stopRecording();})()`);
  const auditionPath=path.join(output,'audition.webm');await writeFile(auditionPath,Buffer.from(audition[0]));const auditionSamples=decode(auditionPath);
  assert.ok(amplitude(auditionSamples,440,.15,.45)>.05);assert.ok(amplitude(auditionSamples,660,.15,.45)<.01,'Listen to this clip suppresses the other clip in preview.');
  await page.evaluate('document.querySelector(".sites-export button").click()');await wait('window.downloads.length>0');
  const fullMix=await page.evaluate('fetch(window.downloads[0]).then(response=>response.arrayBuffer()).then(bytes=>Array.from(new Uint8Array(bytes)))');const mixPath=path.join(output,'audition-export.mp4');await writeFile(mixPath,Buffer.from(fullMix));assert.ok(amplitude(decode(mixPath),660,1.1,1.6)>.045,'Audition state never changes the exported mix.');
  receipts.push({audition:'One preview clip; full exported mix'});
  await writeFile(path.join(output,'verification.json'),JSON.stringify({status:'PASS',receipts},null,2));
  console.log('PASS real AAC mix/export at 0.5/1/1.5/2x with original pitch, source trim/lifecycle, attached video audio, legacy silence, missing-media failure and full-source extraction');
}finally{await browser.close({silent:true});server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
