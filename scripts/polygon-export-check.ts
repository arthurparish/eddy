import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { polygonFixture } from '../tests/polygon-fixtures';
import { validateDocument } from '../src/shared/documentValidation';
import { polygonPointsError } from '../src/editor/polygonGeometry';
import { exec, ffmpeg } from './video-fixture';
import { webRendererPlugin } from './web-renderer-source';

await exec(process.execPath, ['--import', 'tsx', 'scripts/compositor-parity.ts', '--cases=polygon',
  '--output=.cache/polygon-paint-check', '--no-mp4'], { windowsHide: true });

const composition=structuredClone(polygonFixture);composition.duration=3;
composition.elements.forEach(e=>e.outFrame=3);
composition.elements[1].points=[{x:25,y:0},{x:60,y:0},{x:100,y:0},{x:100,y:80},{x:0,y:80}];
assert.equal(polygonPointsError(composition.elements[1].points!),null);validateDocument(composition);
const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {Player} from '@remotion/player';
  import {DocumentRenderer} from './src/editor/DocumentRenderer';import {ExportButton} from './src/sites/ExportButton';
  const composition=${JSON.stringify(composition)};const ref=React.createRef();createRoot(document.getElementById('app')).render(<><Player component={DocumentRenderer} inputProps={{composition}} compositionWidth={320} compositionHeight={180} durationInFrames={3} fps={30} style={{width:320,height:180}}/><ExportButton ref={ref} projectId="geometry" revision={1} document={composition}/><button id="export" onClick={()=>ref.current.start()}>Export</button></>);`,loader:'tsx',resolveDir:process.cwd()},bundle:true,write:false,format:'esm',jsx:'automatic',plugins:[webRendererPlugin],define:{'process.env.NODE_ENV':'"production"'}});
const requests:string[]=[];
const server=http.createServer((req,res)=>{
  if(req.url==='/bundle.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].text);}
  else if(req.url?.startsWith('/api/')){requests.push(req.method+' '+req.url);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({workspaceRevision:1,document:composition}));}
  else{res.setHeader('Content-Type','text/html');res.end('<body style="margin:0"><div id="app"></div><script type="module" src="/bundle.js"></script></body>');}
});
const browser=await openBrowser('chrome',{logLevel:'error'});
try{
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page.setViewport({width:400,height:240,deviceScaleFactor:1});
  await page.goto({url:`http://127.0.0.1:${(server.address() as {port:number}).port}`,timeout:20000});
  const wait=async(expression:string)=>{const end=Date.now()+60000;while(!await page.evaluate(expression)){if(Date.now()>end)throw new Error('Timed out '+expression);await new Promise(r=>setTimeout(r,50));}};
  await wait('!!document.querySelector("polygon")');
  const positions=await page.evaluate(`(()=>{const m=document.querySelector('polygon').ownerSVGElement.getScreenCTM();return [[50,40],[5,10]].map(([x,y])=>{const p=new DOMPoint(x,y).matrixTransform(m);return{x:Math.round(p.x),y:Math.round(p.y)}})})()`);
  const root=path.resolve('.cache/editor-geometry');await mkdir(root,{recursive:true});
  const screenshot=await page._client().send('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:320,height:180,scale:1}});
  await writeFile(path.join(root,'polygon-export-preview.png'),Buffer.from(screenshot.value.data,'base64'));
  await page.evaluate('document.getElementById("export").click()');
  await wait('!!document.querySelector(".sites-export a") || !!document.querySelector(".sites-export [role=alert]")');
  const output=await page.evaluate('({link:document.querySelector(".sites-export a")?.href,error:document.querySelector(".sites-export [role=alert]")?.textContent})');assert.ok(output.link,output.error);
  const bytes=await page.evaluate('fetch(document.querySelector(".sites-export a").href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))');
  const mp4=path.join(root,'polygon-export.mp4');await writeFile(mp4,Uint8Array.from(bytes));
  const exported=path.join(root,'polygon-export.png');await exec(ffmpeg,['-y','-v','error','-i',mp4,'-frames:v','1',exported],{windowsHide:true});
  const pixels=async(file:string)=>(await exec(ffmpeg,['-v','error','-i',file,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer',maxBuffer:1_000_000,windowsHide:true})).stdout as Buffer;
  for(const file of [path.join(root,'polygon-export-preview.png'),exported]){
    const rgb=await pixels(file);
    const samples=positions.map((p:{x:number;y:number})=>[...rgb.subarray((p.y*320+p.x)*3,(p.y*320+p.x)*3+3)]);
    assert.ok(samples[0][0]>220&&samples[0][1]<20&&samples[0][2]<20,'Edited polygon interior survives MP4. '+JSON.stringify(samples));
    assert.ok(samples[1].every((v:number)=>v<20),'Removed corner stays outside silhouette. '+JSON.stringify(samples));
  }
  assert.deepEqual(requests,['GET /api/projects/geometry/revisions/1']);
  assert.equal(await page.evaluate('document.querySelectorAll("[data-polygon-editor]").length'),0);
  console.log('PASS edited polygon preview/MP4 pixels, parent transform, immutable export and absent editing handles');
}finally{await browser.close({silent:true});await new Promise<void>(r=>server.close(()=>r()));}
