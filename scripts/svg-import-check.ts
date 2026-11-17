import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { DocumentFrameRenderer } from '../src/editor/DocumentRenderer';
import { validateDocument } from '../src/shared/documentValidation';
import { canReplaceMedia, mediaUsage, replaceElementMedia } from '../src/editor/mediaActions';
import { exec, ffmpeg } from './video-fixture';
import { webRendererPlugin } from './web-renderer-source';

const empty={version:1,id:'svg-check',name:'SVG check',presetName:'',width:320,height:180,fps:30,duration:3,frameOriginX:0,frameOriginY:0,background:'#000000',elements:[]};
let scene:any=empty;
const bundle=await build({stdin:{contents:
  "import React from 'react';import {createRoot} from 'react-dom/client';import {Player} from '@remotion/player';import {DocumentRenderer} from './src/editor/DocumentRenderer';import {ExportButton} from './src/sites/ExportButton';import {parseSvgGeometry,elementFromSvg,replacePolygonFromSvg} from './src/editor/svgGeometry';"+
  "window.svgTest={parseSvgGeometry,elementFromSvg,replacePolygonFromSvg};function Harness(){const [document,setDocument]=React.useState("+JSON.stringify(empty)+");window.loadSvg=setDocument;return <><div id='preview'><Player component={DocumentRenderer} inputProps={{composition:document}} compositionWidth={320} compositionHeight={180} durationInFrames={3} fps={30} style={{width:320,height:180}}/></div><ExportButton projectId='svg-check' revision={1} document={document}/></>};createRoot(window.document.getElementById('app')).render(<Harness/>);",
  loader:'tsx',resolveDir:process.cwd()},bundle:true,write:false,format:'esm',jsx:'automatic',plugins:[webRendererPlugin],define:{'process.env.NODE_ENV':'"production"'}});
const server=http.createServer((req,res)=>{
  if(req.url==='/bundle.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].text);}
  else if(req.url?.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({workspaceRevision:1,document:scene}));}
  else{res.setHeader('Content-Type','text/html');res.end('<html><body style="margin:0"><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>');}
});
const browser=await openBrowser('chrome',{logLevel:'error'});
try{
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page.setViewport({width:400,height:300,deviceScaleFactor:1});
  await page._client().send('Network.setBlockedURLs',{urls:['https://*']});
  await page.goto({url:'http://127.0.0.1:'+(server.address() as {port:number}).port,timeout:30_000});
  const wait=async(expression:string)=>{const end=Date.now()+60_000;while(!await page.evaluate(expression)){if(Date.now()>end)throw Error('Timed out '+expression);await new Promise(r=>setTimeout(r,50));}};
  await wait('!!window.svgTest&&!!window.loadSvg');
  const svg=(content:string)=>'<svg xmlns="http://www.w3.org/2000/svg" viewBox="10 20 100 100">'+content+'</svg>';
  const parse=(markup:string)=>page.evaluate('window.svgTest.parseSvgGeometry('+JSON.stringify(markup)+')');
  const polygon=await parse(svg('<polygon points="10,20 110,20 110,120 10,120" fill="#ff0000"/>'));
  assert.deepEqual(polygon.points[0],{x:0,y:0});
  const line=await parse(svg('<polyline points="20,30 100,30 100,110" fill="none" stroke="#00ff00" stroke-width="8"/>'));
  assert.equal(line.closed,false);
  const curve=await parse(svg('<path d="M10 20 C10 20 110 20 110 20 L110 120 L10 120 Z" fill="#0000ff"/>'));
  assert.equal(curve.segments[1].type,'cubic');
  const quadratic=await parse(svg('<path d="m10 20 q50 0 100 100 l-100 0 z" fill="#ff0000"/>'));
  assert.ok(Math.abs(quadratic.segments[1].c1x-100/3)<1e-8);
  assert.ok(Math.abs(quadratic.segments[1].c2y-100/3)<1e-8);
  assert.deepEqual((await parse(svg('<path d="M1e1 2e1 h100 v100 h-100 z"/>'))).segments[1],{type:'line',x:100,y:0});
  for(const bad of [
    '<svg><polygon',svg('<script>alert(1)</script>'),
    svg('<polygon points="10,20 110,20 10,120" transform="skewX(1)"/>'),svg('<path d="M10 20 A10 10 0 0 0 110 120"/>'),
    svg('<path d="M10 20 L110 20 M10 120 L110 120"/>'),svg('<path d="M10 20 C10 20 110 120"/>'),
    svg('<polyline points="10,20 110,120"/>'),svg('<polygon fill="url(#gradient)" points="10,20 110,20 10,120"/>'),
    svg('<polygon points="0,0 110,20 10,120"/>'),svg('<polygon points="NaN,20 110,20 10,120"/>'),
    svg('<polygon xmlns="urn:other" points="10,20 110,20 10,120"/>'),
  ]){
    const error=await page.evaluate('(()=>{try{window.svgTest.parseSvgGeometry('+JSON.stringify(bad)+');return null}catch(e){return e.message}})()');
    assert.ok(error,'Unsupported/malformed SVG must reject: '+bad);
  }
  const tiny='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1e-320 1e-320" width="100" height="100"><path d="M0 0 L1e-320 1e-320" fill="none"/></svg>';
  assert.match(await page.evaluate('(()=>{try{window.svgTest.parseSvgGeometry('+JSON.stringify(tiny)+');return null}catch(e){return e.message}})()'),/cannot be scaled safely|Invalid|inside/);
  const elements=[];
  for(const [index,geometry] of [polygon,line,curve].entries()){
    const element=await page.evaluate('window.svgTest.elementFromSvg('+JSON.stringify(geometry)+','+JSON.stringify(empty)+',0)');
    element.base.x=5+index*105;element.base.y=50;elements.push(element);
  }
  scene={...empty,elements};
  validateDocument(scene);
  const before=structuredClone(scene.elements[0]);
  before.base.rotation=20;before.tracks=[{property:'opacity',segments:[]}];before.parentId=null;
  const replaced=await page.evaluate('window.svgTest.replacePolygonFromSvg('+JSON.stringify({...scene,elements:[before]})+','+JSON.stringify(before.id)+','+JSON.stringify(polygon)+')');
  assert.deepEqual({...replaced.elements[0],points:before.points},before);
  const html=renderToStaticMarkup(createElement(DocumentFrameRenderer,{composition:scene,frame:0,loadAwareImages:false}));
  assert.match(html,/<polygon/);assert.match(html,/C 0 0, 100 0, 100 0/);assert.match(html,/fill="none"/);
  assert.ok(!html.includes('data-polygon-point'),'Export carries geometry without authoring handles.');

  // Existing image-backed paint uses the same reference traversal as usage and replacement.
  const imageAsset={id:'image',filename:'fixture.png',content_type:'image/png',size:1,created_at:'2026-10-07T00:00:00Z'};
  const painted={...before,kind:'shape',shapeAppearance:{fill:'url("/api/projects/p/assets/old") center / 100% 100% no-repeat',borderColor:'#000000',borderWidth:0,radius:0}};
  assert.ok(canReplaceMedia(painted as any,imageAsset));
  const next=replaceElementMedia(painted as any,imageAsset,'/api/projects/p/assets/new');
  assert.ok(next.shapeAppearance!.fill.includes('/assets/new'));assert.ok(painted.shapeAppearance.fill.includes('/assets/old'));
  assert.deepEqual(next.base,painted.base);assert.deepEqual(next.tracks,painted.tracks);
  assert.equal(mediaUsage({...scene,elements:[next]} as any,'/api/projects/p/assets/new').elements.length,1);
  assert.ok(!canReplaceMedia({...next,locked:true},imageAsset));
  console.log('PASS SVG relative/absolute M/L/H/V/C/Q/Z, offset viewBox, paint and error guards; shared media-backed usage/replacement');

  await page.evaluate('window.loadSvg('+JSON.stringify(scene)+')');await wait("document.querySelectorAll('#preview svg').length===3");
  const paintBounds=await page.evaluate(`(()=>[...document.querySelectorAll('#preview svg')].map(svg=>{
    const origin=new DOMPoint(0,0).matrixTransform(svg.getScreenCTM());
    const box=svg.parentElement.getBoundingClientRect();
    return {origin:{x:origin.x,y:origin.y},width:box.width,height:box.height,paintWidth:svg.width.baseVal.value};
  }))()`);
  for(const [index,bounds] of paintBounds.entries()){
    const base=scene.elements[index].base;
    assert.ok(Math.abs(bounds.origin.x-base.x)<0.001&&Math.abs(bounds.origin.y-base.y)<0.001,'SVG padding preserves the world origin. '+JSON.stringify({bounds,base}));
    assert.equal(bounds.width,base.width);assert.equal(bounds.height,base.height);
  }
  assert.ok(paintBounds[1].paintWidth>scene.elements[1].base.width,'Open imported miter stroke has a separate paint viewport.');
  const samples=await page.evaluate("(()=>{const svgs=[...document.querySelectorAll('#preview svg')];return [[30,30],[50,10],[30,30]].map(([x,y],i)=>{const p=new DOMPoint(x,y).matrixTransform(svgs[i].getScreenCTM());return {x:Math.round(p.x),y:Math.round(p.y)}})})()");
  const output=path.resolve('.cache/svg-import');await mkdir(output,{recursive:true});
  const screenshot=await page._client().send('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:320,height:180,scale:1}});
  await writeFile(path.join(output,'preview.png'),Buffer.from(screenshot.value.data,'base64'));
  await page.evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Export MP4').click()");
  await wait("!!document.querySelector('.sites-export a')||!!document.querySelector('.sites-export [role=alert]')");
  const error=await page.evaluate("document.querySelector('.sites-export [role=alert]')?.textContent");
  assert.ok(!error,error);
  const bytes=await page.evaluate("fetch(document.querySelector('.sites-export a').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  const mp4=path.join(output,'svg-import.mp4');await writeFile(mp4,Uint8Array.from(bytes));
  await exec(ffmpeg,['-y','-v','error','-i',mp4,'-frames:v','1',path.join(output,'export.png')],{windowsHide:true});
  for(const file of ['preview.png','export.png']){
    const pixels=(await exec(ffmpeg,['-v','error','-i',path.join(output,file),'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer',maxBuffer:1_000_000,windowsHide:true})).stdout as Buffer;
    samples.forEach((point:{x:number;y:number},index:number)=>{
      const rgb=[...pixels.subarray((point.y*320+point.x)*3,(point.y*320+point.x)*3+3)];
      assert.ok(rgb[index]>180&&rgb.filter((_,i)=>i!==index).every(v=>v<90),file+' imported SVG colour '+index+': '+rgb);
    });
  }
  console.log('PASS imported polygon, open polyline and cubic path preview/MP4 decoded pixels match');
}finally{await browser.close({silent:true});await new Promise<void>(resolve=>server.close(()=>resolve()));}
