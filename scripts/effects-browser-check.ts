import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openBrowser } from '@remotion/renderer';
import { build } from 'esbuild';
import { mediaPreviewPlugin } from './media-preview-source';
import { blankDocument } from '../src/shared/compositionSession';
import { makeBase, makeLinearMask, makeTransition, type CompositionDocument } from '../src/editor/document';
// @ts-expect-error Disposable local Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const output=path.resolve(process.argv.find(arg=>arg.startsWith('--output='))?.slice(9)??'.cache/effects-browser');
await mkdir(output,{recursive:true});
const temporary=await mkdtemp(path.join(os.tmpdir(),'eddy-effects-browser-'));
const runtime=await sitesRuntime(temporary), browser=await openBrowser('chrome',{logLevel:'error'});
const resourceBundle=await build({stdin:{contents:`import React from 'react';import {renderStillOnWeb} from '@remotion/web-renderer';import {DocumentRenderer} from './src/editor/DocumentRenderer';window.effectStill=async(doc)=>{try{await renderStillOnWeb({composition:{id:'resource',component:DocumentRenderer,width:doc.width,height:doc.height,fps:30,durationInFrames:30,defaultProps:{composition:doc}},inputProps:{composition:doc},frame:0});return null;}catch(error){return String(error);}};
window.effectResourceControl=async(width,count)=>{const Control=()=> <div data-structured-effects style={{position:'absolute',width:320,height:240}}>{Array.from({length:count},(_,index)=><div key={index} style={{position:'absolute',width,height:width>4096?100:width,background:'#808080',filter:'blur(1px)'}} />)}</div>;try{await renderStillOnWeb({composition:{id:'control',component:Control,width:320,height:240,fps:30,durationInFrames:30,defaultProps:{}},frame:0});return null;}catch(error){return String(error);}};`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',plugins:[mediaPreviewPlugin]});
const proxy=http.createServer(async(req,res)=>{try{
  if(req.url==='/effects-resource.js'){res.setHeader('Content-Type','text/javascript');res.end(resourceBundle.outputFiles[0].text);return;}
  const headers=new Headers();for(const [key,value] of Object.entries(req.headers))if(value)headers.set(key,String(value));headers.set('oai-authenticated-user-email','browser-check@example.test');
  const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);
  const response=await runtime.dispatchFetch('http://'+req.headers.host+req.url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method!)?undefined:Buffer.concat(chunks)});
  res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
}catch(error){res.writeHead(500);res.end(String(error));}});
const checks:string[]=[];
try{
  await new Promise<void>(resolve=>proxy.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+(proxy.address() as {port:number}).port;
  const api=async(route:string,data?:unknown,method='POST')=>{const response=await fetch(origin+route,data===undefined?undefined:{method,headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;};
  const document:CompositionDocument={...blankDocument('effects-ui','Effects authoring'),width:320,height:240,duration:30,background:'#18212b',elements:[{id:'target',name:'Effect target',kind:'shape',parentId:null,visible:true,locked:false,inFrame:0,outFrame:30,base:makeBase({x:40,y:40,width:200,height:140}),shapeAppearance:{fill:'#808080',borderColor:'none',borderWidth:0,radius:0},mask:makeLinearMask(200,140),tracks:[{property:'x',segments:[makeTransition('unrelated',0,29,40,50)]}]}]};
  const created=await api('/api/projects',{document}), projectId=created.document.id;
  const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page._client().send('Network.setBlockedURLs',{urls:['https://*']});
  const wait=async(expression:string)=>{const deadline=Date.now()+30000;while(!await page.evaluate(expression)){assert.ok(Date.now()<deadline,'Timed out '+expression);await new Promise(resolve=>setTimeout(resolve,60));}};
  const workspace=()=>api(`/api/projects/${projectId}/workspace`);
  const persist=async(accept:(doc:any)=>boolean)=>{const deadline=Date.now()+30000;while(true){const value=await workspace();if(accept(value.document)){await wait("document.querySelector('.workspace-status b')?.textContent==='Saved'");return value.document;}assert.ok(Date.now()<deadline,'Effects edit not saved');await new Promise(resolve=>setTimeout(resolve,80));}};
  const click=(label:string)=>page.evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent===${JSON.stringify(label)}&&!button.disabled).click()`);
  const aria=(label:string)=>page.evaluate(`document.querySelector('button[aria-label=${JSON.stringify(label)}]').click()`);
  const select=async()=>{await page.evaluate("[...document.querySelectorAll('.timeline-layer-select')].find(button=>button.textContent.includes('Effect target')).click()");await wait("!!document.querySelector('.effects-controls')");};
  const go=async()=>{await page.goto({url:origin+'/?project='+projectId,timeout:30000});await wait("!!document.querySelector('.sites-editor')");await select();};
  const undo=async(redo=false)=>{await page.evaluate('document.activeElement?.blur()');for(const type of ['rawKeyDown','keyUp'] as const)await page._client().send('Input.dispatchKeyEvent',{type,key:'z',code:'KeyZ',modifiers:redo?10:2,windowsVirtualKeyCode:90});};
  const shot=async(name:string)=>{const result=await page._client().send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(output,name+'.png'),Buffer.from(result.value.data,'base64'));};
  await page.setViewport({width:1440,height:900,deviceScaleFactor:1});await go();
  assert.ok(await page.evaluate("document.querySelector('.effects-controls').getBoundingClientRect().height<140"));checks.push('Empty contextual Effects section remains compact');
  for(const name of ['Blur','Brightness','Contrast','Saturation','Hue Rotate']){await aria('Add Effect');await click(name);}
  let doc=await persist(doc=>doc.elements[0].effects?.length===5);const blurId=doc.elements[0].effects[0].id;
  const row=()=>`document.querySelector('[data-effect-id="${blurId}"]')`;
  await page.evaluate(`${row()}.querySelector('summary').click()`);
  await page.evaluate(`(()=>{const input=${row()}.querySelector('input[type=number]');input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'12');input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();})()`);
  await persist(doc=>doc.elements[0].effects[0].radius===12);
  await page.evaluate(`${row()}.querySelector('input[type=checkbox]').click()`);await persist(doc=>doc.elements[0].effects[0].enabled===false);await undo();await persist(doc=>doc.elements[0].effects[0].enabled===true);checks.push('Add all five types, edit parameter, enable/disable, undo');
  await page.evaluate(`[...${row()}.querySelectorAll('button')].find(button=>button.textContent==='Animate').click()`);
  doc=await persist(doc=>doc.elements[0].tracks.some(track=>track.property===`effect:${blurId}:radius`));const tracks=structuredClone(doc.elements[0].tracks);
  const before=doc.elements[0].effects.map(effect=>effect.id);
  const beforeFilter=await page.evaluate("getComputedStyle(document.querySelector('[data-composition-id=target]')).filter");
  await aria('Move Blur 1 down');doc=await persist(doc=>doc.elements[0].effects[1].id===blurId);assert.deepEqual(doc.elements[0].tracks,tracks);
  const afterFilter=await page.evaluate("getComputedStyle(document.querySelector('[data-composition-id=target]')).filter");assert.notEqual(afterFilter,beforeFilter,'Reorder immediately changes the native preview processing order');
  await undo();doc=await persist(doc=>doc.elements[0].effects[0].id===blurId);assert.deepEqual(doc.elements[0].effects.map(effect=>effect.id),before);
  await undo(true);await persist(doc=>doc.elements[0].effects[1].id===blurId);checks.push('One reorder action is one Undo/Redo transaction; effect-ID animation and unrelated track preserved');
  await go();doc=(await workspace()).document;assert.deepEqual(doc.elements[0].tracks,tracks);assert.equal(doc.elements[0].effects[1].id,blurId);checks.push('Reload retains order, stable IDs, parameters and animation');
  await page.evaluate(`${row()}.querySelector('summary').click()`);
  for(const [width,height] of [[1440,900],[1920,1080]]){await page.setViewport({width,height,deviceScaleFactor:1});await page.evaluate("document.querySelector('.effects-controls').scrollIntoView({block:'start'});new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");await shot(`effects-five-${width}`);assert.ok(await page.evaluate("(()=>{const section=document.querySelector('.effects-controls'),r=section.getBoundingClientRect();return r.height<500&&r.left>=0&&r.right<=innerWidth&&!!document.querySelector('.mask-controls')&&[...section.querySelectorAll('input[type=number]')].every(input=>input.getBoundingClientRect().width>=12)})()"));}
  checks.push('1440×900 and 1920×1080: five compact effects coexist with Mask; named reorder controls and useful parameter width');
  await aria('Remove Blur 2');doc=await persist(doc=>doc.elements[0].effects.length===4);assert.ok(!doc.elements[0].tracks.some(track=>track.property===`effect:${blurId}:radius`));assert.deepEqual(doc.elements[0].tracks.map(track=>track.property),['x']);
  await undo();await persist(doc=>doc.elements[0].effects.length===5&&doc.elements[0].tracks.length===2);checks.push('Removal deletes only effect-local animation; Undo restores it');
  await page.evaluate(`new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/effects-resource.js';script.onload=resolve;script.onerror=reject;document.head.appendChild(script)})`);
  const oversized={...doc,elements:[{...doc.elements[0],mask:undefined,tracks:[],base:makeBase({width:4090,height:100}),effects:[{id:'focus',type:'blur',enabled:true,radius:80}]}]};
  const rejection=await page.evaluate(`window.effectStill(${JSON.stringify(oversized)})`);assert.match(rejection,/4096|surface/i);checks.push('Oversized effect surface rejected explicitly');
  const overloaded={...doc,elements:Array.from({length:9},(_,index)=>({...doc.elements[0],id:'load'+index,mask:undefined,tracks:[],base:makeBase({width:2048,height:2048}),effects:[{id:'focus',type:'blur',enabled:true,radius:1}]}))};
  const allocationRejection=await page.evaluate(`window.effectStill(${JSON.stringify(overloaded)})`);assert.match(allocationRejection,/256 MiB/);checks.push('Excessive aggregate frame allocation rejected explicitly');
  const actualDimensionRejection=await page.evaluate('window.effectResourceControl(5000,1)');assert.match(actualDimensionRejection,/4096/);
  const actualAllocationRejection=await page.evaluate('window.effectResourceControl(2048,9)');assert.match(actualAllocationRejection,/256 MiB/);checks.push('Independent native DOM controls exercise actual exporter dimension and cumulative allocation rejection before new surfaces');
  await writeFile(path.join(output,'summary.json'),JSON.stringify({pass:true,checks,resourceRejection:rejection,allocationRejection,actualDimensionRejection,actualAllocationRejection,document:doc},null,2));console.log('Effects browser PASS: '+checks.join('; '));
}finally{await browser.close({silent:true});await runtime.dispose();await new Promise<void>(resolve=>proxy.close(()=>resolve()));assert.ok(path.resolve(temporary).startsWith(path.resolve(os.tmpdir())+path.sep+'eddy-effects-browser-'));await rm(temporary,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
