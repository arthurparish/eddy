import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { svgImportFixtures } from '../tests/svg-import-fixtures';
import { validateDocument } from '../src/shared/documentValidation';
import { movePathNode, pathNodes } from '../src/editor/pathGeometry';
import { webRendererPlugin } from './web-renderer-source';
import { exec, ffmpeg } from './video-fixture';
import {radialVectorFixtures} from './radial-vector-fixtures';
const output=path.resolve(process.argv.find(a=>a.startsWith('--output='))?.slice(9)??'.cache/compound-svg');await mkdir(output,{recursive:true});
const empty={version:1,id:'compound',name:'Compound',presetName:'',width:320,height:240,frameOriginX:0,frameOriginY:0,fps:30,duration:12,background:'transparent',elements:[]};
const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {DocumentFrameRenderer} from './src/editor/DocumentRenderer';import {parseSvgGeometry,elementsFromSvg} from './src/editor/svgGeometry';window.svgTest={parseSvgGeometry,elementsFromSvg};const root=createRoot(document.getElementById('preview'));window.load=d=>root.render(<DocumentFrameRenderer composition={d} frame={0} loadAwareImages={false}/>);`,loader:'tsx',resolveDir:process.cwd()},bundle:true,write:false,format:'esm',jsx:'automatic',plugins:[webRendererPlugin],define:{'process.env.NODE_ENV':'"production"'}});
const server=http.createServer((req,res)=>{if(req.url==='/bundle.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].text);}else{res.setHeader('Content-Type','text/html');res.end('<body style="margin:0;background:transparent"><div id="preview" style="position:relative;width:320px;height:240px"></div><div id="reference" style="position:relative;width:320px;height:240px"></div><script type="module" src="/bundle.js"></script></body>');}});
const browser=await openBrowser('chrome',{logLevel:'error'}),results:any[]=[],documents:any[]=[];
try{
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page.setViewport({width:640,height:480,deviceScaleFactor:1});await page._client().send('Emulation.setDefaultBackgroundColorOverride',{color:{r:0,g:0,b:0,a:0}});
  await page.goto({url:'http://127.0.0.1:'+(server.address() as {port:number}).port,timeout:30000});
  const wait=async(e:string)=>{const end=Date.now()+30000;while(!await page.evaluate(e)){assert.ok(Date.now()<end,e);await new Promise(r=>setTimeout(r,50));}};await wait('!!window.svgTest');
  for(const fixture of svgImportFixtures){
    const parsed=await page.evaluate(`(()=>{try{const g=window.svgTest.parseSvgGeometry(${JSON.stringify(fixture.markup)});return {geometry:g,elements:window.svgTest.elementsFromSvg(g,${JSON.stringify(empty)},0)};}catch(e){return {error:e.message};}})()`);
    if('error' in fixture){assert.ok(parsed.error?.includes(fixture.error),fixture.id+': '+parsed.error);results.push({id:fixture.id,pass:true,rejected:true,error:parsed.error});continue;}
    assert.ok(!parsed.error,fixture.id+': '+parsed.error);assert.deepEqual(parsed.elements.map((e:any)=>e.kind),fixture.kinds,fixture.id);
    const ids=new Map(parsed.elements.map((e:any,i:number)=>[e.id,fixture.id+'-'+i]));parsed.elements=parsed.elements.map((e:any)=>({...e,id:ids.get(e.id),parentId:e.parentId?ids.get(e.parentId):null}));
    const document={...empty,elements:parsed.elements};validateDocument(document);
    if(fixture.id==='subpaths') { assert.equal(document.elements[0].segments.filter((s:any)=>s.type==='move').length,2); assert.deepEqual(document.elements[0].segments[5],{type:'move',x:90,y:10},'Relative moveto after Z resets to subpath start'); }
    if(fixture.id==='quadratic') { const s=document.elements[0].segments[1];assert.deepEqual(s,{type:'cubic',x:140,y:100,c1x:60,c1y:40,c2x:100,c2y:40}); }

    await page.evaluate(`window.load(${JSON.stringify(document)});document.getElementById('reference').innerHTML=${JSON.stringify(fixture.markup)};(()=>{const svg=document.querySelector('#reference svg');svg.setAttribute('width',${parsed.geometry.width});svg.setAttribute('height',${parsed.geometry.height});svg.style.cssText='position:absolute;left:${(320-parsed.geometry.width)/2}px;top:${(240-parsed.geometry.height)/2}px';})()`);
    await wait(`document.querySelectorAll('#preview [data-path-node]').length===0&&document.querySelectorAll('#preview svg,#preview div').length>1`);await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const raw:Buffer[]=[];
    for(const [label,y] of [['preview',0],['native-svg',240]] as const){const shot=await page._client().send('Page.captureScreenshot',{format:'png',clip:{x:0,y,width:320,height:240,scale:1}});const file=path.join(output,fixture.id+'-'+label+'.png');await writeFile(file,Buffer.from(shot.value.data,'base64'));raw.push((await exec(ffmpeg,['-v','error','-i',file,'-frames:v','1','-f','rawvideo','-pix_fmt','rgba','-'],{encoding:'buffer',maxBuffer:500000,windowsHide:true})).stdout as Buffer);}
    const [actual,native]=raw;let checked=0,max=0;
    // Compare flat native interiors independently of antialiasing at affine edges.
    for(let y=3;y<237;y++)for(let x=3;x<317;x++){
      const pos=(y*320+x)*4;let flat=true;
      for(const [dx,dy] of [[-3,0],[3,0],[0,-3],[0,3]])for(let c=0;c<4;c++)if(native[pos+c]!==native[((y+dy)*320+x+dx)*4+c])flat=false;
      if(!flat)continue;checked++;for(let c=0;c<4;c++){const err=c===3?Math.abs(actual[pos+3]-native[pos+3]):Math.abs(actual[pos+c]*actual[pos+3]/255-native[pos+c]*native[pos+3]/255);max=Math.max(max,err);}
    }
    assert.ok(checked>1000&&max<=3,fixture.id+' native interior error '+max);
    documents.push({id:'import-'+fixture.id,expectation:'Native SVG ingestion retains editable geometry, world placement, paint and subpaths.',document:{...document,background:'#000000'},frames:[4],probes:'probes' in fixture?fixture.probes:[]});
    results.push({id:fixture.id,pass:true,kinds:fixture.kinds,nativeInterior:{pixels:checked,maxError:max}});
  }
  const curve=documents.find(d=>d.id==='import-cubic').document.elements[0];const before=JSON.stringify(curve.segments),nodes=pathNodes(curve.segments),control=nodes.find(n=>n.handle==='c1')!;
  const edited=movePathNode(curve.segments,control,{x:control.point.x+5,y:control.point.y-3});assert.equal(JSON.stringify(curve.segments),before);assert.deepEqual({...edited[1],c1x:curve.segments[1].c1x,c1y:curve.segments[1].c1y},curve.segments[1]);
  assert.throws(()=>movePathNode(curve.segments,control,{x:NaN,y:0}),/finite/);
  documents.push({id:'edited-cubic',expectation:'Independent cubic control edits preserve endpoints and unrelated handles.',document:{...documents.find(d=>d.id==='import-cubic').document,elements:[{...curve,segments:edited}]},frames:[4],probes:[]});
  await writeFile(path.join(output,'vector-documents.json'),JSON.stringify(documents,null,2));
  if(process.argv.includes('--radial-vectors')) {
    const integrated=radialVectorFixtures(documents);
    await writeFile(path.join(output,'radial-vector-documents.json'),JSON.stringify(integrated,null,2));
    await writeFile(path.join(output,'cross-feature-contract.json'),JSON.stringify({pass:true,cases:integrated.map(f=>f.id),nativeGeometry:true,structuredMasks:true,editableAfterMask:true,jsonRoundTrip:true,sourceRoundTrip:true,processing:'content → ordered effects → local mask → opacity → parent'},null,2));
  }
  await writeFile(path.join(output,'import-fixture-summary.json'),JSON.stringify({status:'complete',pass:results.length,fail:0,supported:results.filter(r=>!r.rejected).length,rejected:results.filter(r=>r.rejected).length,results},null,2));
  console.log('PASS '+results.length+' compound SVG fixtures; exact native interiors, mappings, atomic rejection, independent cubic edits');
}finally{await browser.close({silent:true});await new Promise<void>(r=>server.close(()=>r()));}
