import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { build } from 'esbuild';
import { mediaPreviewPlugin } from './media-preview-source';
import { openBrowser } from '@remotion/renderer';
import { blankDocument } from '../src/shared/compositionSession';
import { makeBase, makeTransition, type CompositionElement } from '../src/editor/document';
// @ts-expect-error Disposable local Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

// Run after media-qualification has generated fixtures, and after sites:build.
const arg = (name: string, fallback: string) => process.argv.find(a=>a.startsWith(`--${name}=`))?.slice(name.length+3) ?? fallback;
const output=path.resolve(arg('output','../output/ticket22-editor-media-2026-10-01.json'));
const fixtures=path.resolve(arg('fixtures','../output/ticket22-local-fixtures'));
const root=await mkdtemp(path.join(os.tmpdir(),'eddy-editor-media-'));
const runtime=await sitesRuntime(root);
const bundle=await build({stdin:{contents:`import {waitForMedia} from './src/editor/Video';window.waitForMedia=waitForMedia;`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',plugins:[mediaPreviewPlugin],define:{'process.env.NODE_ENV':'"production"'}});
const requests: {url:string;status:number;range?:string;bytes:number}[]=[];
const server=http.createServer(async(req,res)=>{
  try{
    if(req.url==='/probe.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].text);return;}
    const headers=new Headers();for(const [key,value] of Object.entries(req.headers))if(value)headers.set(key,String(value));headers.set('oai-authenticated-user-email','browser-check@example.test');
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);
    const response=await runtime.dispatchFetch('http://'+req.headers.host+req.url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method!)?undefined:Buffer.concat(chunks)});
    const entry={url:req.url!,status:response.status,range:req.headers.range,bytes:0};requests.push(entry);
    res.writeHead(response.status,Object.fromEntries(response.headers));
    if(response.body){const body=Readable.fromWeb(response.body as any);body.on('data',chunk=>entry.bytes+=chunk.length);res.on('close',()=>body.destroy());body.pipe(res);}else res.end();
  }catch(error){res.writeHead(500);res.end(String(error));}
});
const browser=await openBrowser('chrome',{logLevel:'error',browserExecutable:arg('browser','C:/Program Files/Google/Chrome/Application/chrome.exe'),chromiumOptions:{gl:'angle'}});
const evidence:any={cases:[],targetMs:100};
const summary=(values:number[])=>{const a=[...values].sort((a,b)=>a-b);return{n:a.length,p50:a[Math.ceil(a.length*.5)-1],p95:a[Math.ceil(a.length*.95)-1],max:a.at(-1)};};
try{
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const api=async(route:string,method='GET',body?:unknown,type='application/json')=>{
    const response=await fetch(origin+route,{method,headers:{Origin:origin,'Content-Type':type,'X-Filename':type==='video/mp4'?'clip.mp4':'still.png'},body:body===undefined?undefined:type==='application/json'?JSON.stringify(body):body as Buffer});
    const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;
  };
  const created=await api('/api/projects','POST',{document:{...blankDocument('editor-media','Editor media profile'),width:1920,height:1080,fps:30,duration:900}});
  const id=created.document.id,assets=[];const clip=await readFile(path.join(fixtures,'entropy-marked-62s.mp4'));
  for(let i=0;i<4;i++)assets.push(await api(`/api/projects/${id}/assets`,'POST',clip,'video/mp4'));
  for(let i=0;i<4;i++)assets.push(await api(`/api/projects/${id}/assets`,'POST',await readFile(path.join(fixtures,`still-${i}.png`)),'image/png'));
  const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page._client().send('Network.enable');await page._client().send('Network.setBlockedURLs',{urls:['https://*']});
  await page.setViewport({width:1440,height:1000,deviceScaleFactor:1});
  await page.evaluateOnNewDocument(`window.longTasks=[];new PerformanceObserver(list=>window.longTasks.push(...list.getEntries().map(e=>({at:e.startTime,ms:e.duration})))).observe({type:'longtask',buffered:true});`);
  evidence.browser=(await browser.connection.send('Browser.getVersion')).value;
  for(const layers of [1,2,4]){
    const document={...created.document,elements:[] as CompositionElement[]};
    const element=(id:string,kind:CompositionElement['kind'],x:number,y:number,width:number,height:number):CompositionElement=>({id,name:id,kind,parentId:null,visible:true,locked:false,inFrame:0,outFrame:900,base:makeBase({x,y,width,height}),tracks:[]});
    for(let i=0;i<layers;i++)document.elements.push({...element('video-'+i,'video',(i%2)*960,Math.floor(i/2)*540,960,540),videoAppearance:{src:assets[i].url,sourceStartFrame:i*3,fit:'contain',radius:0}});
    for(let i=0;i<4;i++)document.elements.push({...element('image-'+i,'image',1500,i*180+80,300,170),imageAppearance:{src:assets[i+4].url,fit:'contain',radius:0}});
    for(let i=0;i<36;i++)document.elements.push({...element('shape-'+i,'shape',1600+i%6*45,850+Math.floor(i/6)*30,30,20),shapeAppearance:{fill:'#ffffff',borderColor:'transparent',borderWidth:0,radius:0},tracks:[{property:'opacity',segments:[makeTransition('fade-'+i,0,899,.3,1,[0,0,1,1])]}]});
    const workspace=await api(`/api/projects/${id}/workspace`);await api(`/api/projects/${id}/workspace`,'PUT',{expectedRevision:workspace.workspaceRevision,document});
    const requestStart=requests.length,start=performance.now();await page.goto({url:origin+'/?project='+id+'&diagnostics',timeout:60_000});
    const end=Date.now()+60_000;while(!await page.evaluate("!!document.querySelector('.sites-editor') && !!document.querySelector('[aria-label=\"Current frame\"]')")){if(Date.now()>end)throw new Error('Editor load timed out');await new Promise(r=>setTimeout(r,25));}
    const usableMs=performance.now()-start;await page.evaluate("import('/probe.js')");await page.evaluate("window.waitForMedia(document.querySelector('.stage-viewport'))");const correctMediaMs=performance.now()-start;
    await page.evaluate(`window.editorSeek=async frame=>{const root=document.querySelector('.stage-viewport'),input=document.querySelector('[aria-label="Current frame"]');let commitMs=null;const start=performance.now(),before={...window.__glenndDiagnostics.counters};const observer=new MutationObserver(()=>{if(commitMs===null&&root.querySelector('[data-media-target]')?.dataset.mediaTarget===String(frame))commitMs=performance.now()-start;});observer.observe(root,{attributes:true,subtree:true,attributeFilter:['data-media-target']});input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,String(frame));input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();await window.waitForMedia(root);observer.disconnect();const ms=performance.now()-start;const scratch=document.createElement('canvas');scratch.width=624;scratch.height=64;const context=scratch.getContext('2d',{willReadFrequently:true});const pixels=[...root.querySelectorAll('[data-media-target] canvas')].map((source,i)=>{context.drawImage(source,0,0,624,64,0,0,624,64);const rgb=context.getImageData(0,0,624,64).data;let actual=0;for(let bit=0;bit<11;bit++)if(rgb[(32*624+64+bit*48)*4]>128)actual+=2**bit;return{actual,expected:frame+i*3};});return{frame,ms,commitMs,pixels,appRenders:window.__glenndDiagnostics.counters.appRenders-before.appRenders};};`);
    await page._client().send('Profiler.enable');await page._client().send('Profiler.start');
    const samples=[];let seed=22;const random=Array.from({length:20},()=>{seed=(1664525*seed+1013904223)>>>0;return 1+seed%898;});
    for(const [order,frames] of Object.entries({sequential:Array.from({length:20},(_,i)=>30+i),reverse:Array.from({length:20},(_,i)=>50-i),random}))for(const frame of frames){const sample=await page.evaluate(`window.editorSeek(${frame})`);assert.equal(sample.pixels.length,layers);for(const pixel of sample.pixels)assert.equal(pixel.actual,pixel.expected,JSON.stringify(pixel));samples.push({order,...sample});}
    const profile=(await page._client().send('Profiler.stop')).value.profile;await writeFile(output.replace(/\.json$/,`-${layers}.cpuprofile`),JSON.stringify(profile));
    const result={layers,usableMs,correctMediaMs,readiness:summary(samples.map(s=>s.ms)),commit:summary(samples.map(s=>s.commitMs).filter(v=>v!==null)),samples,longTasks:await page.evaluate('window.longTasks'),heap:(await page._client().send('Runtime.getHeapUsage')).value,requests:requests.slice(requestStart)};
    evidence.cases.push(result);await writeFile(output,JSON.stringify(evidence,null,2));console.log(JSON.stringify({...result,samples:undefined,requests:undefined,longTasks:result.longTasks.length}));
  }
  evidence.performancePass=evidence.cases.every((c:any)=>c.readiness.p95<=100);await writeFile(output,JSON.stringify(evidence,null,2));
  if(!evidence.performancePass&&!process.argv.includes('--record'))process.exitCode=2;
}finally{await browser.close({silent:true});await new Promise<void>(resolve=>server.close(()=>resolve()));await runtime.dispose();assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('eddy-editor-media-'));await rm(root,{recursive:true,force:true});}
