import assert from 'node:assert/strict';
// @ts-ignore Shared editor-shell helpers.
import { menuItem, dialogOpen, closeDialog } from './editor-ui.mjs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { openEddyBrowser } from './eddy-browser.mjs';
import { makeBase, type CompositionDocument, type CompositionElement } from '../src/editor/document';
import { blankDocument } from '../src/shared/compositionSession';
import { exec } from './video-fixture';
// @ts-expect-error Local disposable Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const radial = process.argv.includes('--radial');
const maskType=radial?'radial':'linear', maskLabel=radial?'Radial':'Linear fade', sizeKey=radial?'radiusX':'extent';
const output = path.resolve(process.argv.find(arg=>arg.startsWith('--output='))?.slice(9) ?? '.cache/mask-browser');
await mkdir(output,{recursive:true});
const temporary = await mkdtemp(path.join(os.tmpdir(),'eddy-mask-browser-'));
const runtime = await sitesRuntime(temporary);
const browser = await openEddyBrowser({logLevel:'error'});
const authoring = await build({stdin:{contents:"import {buildSource} from './src/sites/buildSource';window.maskTest={buildSource};",resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'iife'});
const proxy = http.createServer(async(req,res)=>{
  try {
    if(req.url==='/mask-test.js'){res.setHeader('Content-Type','text/javascript');res.end(authoring.outputFiles[0].text);return;}
    const headers=new Headers();for(const [key,value] of Object.entries(req.headers))if(value)headers.set(key,String(value));
    headers.set('oai-authenticated-user-email','browser-check@example.test');
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);
    const response=await runtime.dispatchFetch('http://'+req.headers.host+req.url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method!)?undefined:Buffer.concat(chunks)});
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  }catch(error){res.writeHead(500);res.end(String(error));}
});
const checks:string[]=[];
try {
  await new Promise<void>(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+(proxy.address() as {port:number}).port;
  const api=async(route:string,data?:unknown,method='POST',token='')=>{
    const response=await fetch(origin+route,data===undefined?undefined:{method,headers:{Origin:origin,'Content-Type':'application/json','X-Composition-Claim':token},body:JSON.stringify(data)});
    const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;
  };
  const shape=(id:string,name:string,x:number,y:number,width:number,height:number):CompositionElement=>({id,name,kind:'shape',parentId:null,visible:true,locked:false,inFrame:0,outFrame:30,base:makeBase({x,y,width,height}),tracks:[],shapeAppearance:{fill:'#63e6d7',borderColor:'transparent',borderWidth:0,radius:0}});
  const document:CompositionDocument={...blankDocument('mask-browser','Mask authoring'),width:320,height:240,duration:30,background:'#18212b',elements:[shape('target','Mask target',40,40,200,140),shape('tiny','Tiny target',260,20,3,2)]};
  document.elements.push({...shape('svg','Polygon target',20,180,80,48),kind:'polygon',points:[{x:0,y:48},{x:40,y:0},{x:80,y:48}],closed:true,shapeAppearance:undefined,geometryAppearance:{fill:'#ffffff',stroke:'none',strokeWidth:0,lineJoin:'round',lineCap:'round'}});
  document.elements.push({id:'text',name:'Text target',kind:'text',parentId:null,visible:true,locked:false,inFrame:0,outFrame:30,base:makeBase({x:130,y:195,width:170,height:35,fontSize:24}),tracks:[],text:'MASK TEXT',textAppearance:{fontFamily:'Arial',fontWeight:400,lineHeight:1.2,textAlign:'left',color:'#ffffff',italic:false}});
  const created=await api('/api/projects',{document});let projectId=created.document.id;
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lxoAAAAASUVORK5CYII=','base64');
  const assetResponse=await fetch(origin+`/api/projects/${projectId}/assets`,{method:'POST',headers:{Origin:origin,'Content-Type':'image/png','X-Filename':'mask.png'},body:png});assert.equal(assetResponse.status,201);
  const asset=await assetResponse.json();
  const withImage={...created.document,elements:[...created.document.elements,{...shape('image','Image target',250,90,60,80),kind:'image',shapeAppearance:undefined,imageAppearance:{src:asset.url,fit:'cover',radius:0}}]};
  await api(`/api/projects/${projectId}/workspace`,{expectedRevision:created.workspaceRevision,document:withImage},'PUT');
  const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  page._client().on('Page.javascriptDialogOpening',()=>{void page._client().send('Page.handleJavaScriptDialog',{accept:true});});
  await page._client().send('Network.setBlockedURLs',{urls:['https://*']});
  await page.setViewport({width:1440,height:900,deviceScaleFactor:1});
  const wait=async(expression:string,timeout=30000)=>{const deadline=Date.now()+timeout;while(!await page.evaluate(expression)){assert.ok(Date.now()<deadline,'Timed out: '+expression+' '+await page.evaluate('document.body.innerText'));await new Promise(r=>setTimeout(r,60));}};
  const workspace=()=>api(`/api/projects/${projectId}/workspace`);
  const persist=async(accept:(doc:any)=>boolean)=>{const deadline=Date.now()+30000;while(true){const value=await workspace();if(accept(value.document)){await wait("document.querySelector('.workspace-status b')?.textContent==='Saved'");return value;}assert.ok(Date.now()<deadline,'Mask edit did not autosave');await new Promise(r=>setTimeout(r,80));}};
  const click=(label:string,scope='document')=>page.evaluate(`[...${scope}.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(label)}&&!b.disabled).click()`);
  // Mask controls sit under the inspector's More… disclosure; open it as a person would before reaching them.
  const openMore=()=>page.evaluate("(()=>{const more=document.querySelector('.inspector-more');if(more&&!more.open)more.querySelector('summary').click();})()");
  const select=async(name:string)=>{await page.evaluate(`[...document.querySelectorAll('.timeline-layer-select')].find(b=>b.textContent.includes(${JSON.stringify(name)})).click()`);await wait("!!document.querySelector('.mask-controls')");await openMore();await wait("!!document.querySelector('.inspector-more')?.open");};
  const choose=async(label:string)=>{await page.evaluate("document.querySelector('.mask-controls button[aria-label=\"Mask type\"]').click()");await click(label,"document.querySelector('.action-menu')");};
  const field=async(label:string,value:number)=>{await openMore();await page.evaluate(`(()=>{const input=document.querySelector('.mask-controls input[aria-label=${JSON.stringify(label)}]');input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(String(value))});input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();})()`);};
  const key=async(value:string,modifiers=0)=>{await page._client().send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:value,code:value,modifiers,windowsVirtualKeyCode:({z:90,ArrowRight:39,ArrowDown:40,Escape:27} as Record<string,number>)[value]});await page._client().send('Input.dispatchKeyEvent',{type:'keyUp',key:value,code:value,modifiers});};
  const undo=async(redo=false)=>{await page.evaluate('document.activeElement?.blur()');await key('z',redo?10:2);};
  const shot=async(name:string)=>{const screenshot=await page._client().send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(output,name+'.png'),Buffer.from(screenshot.value.data,'base64'));};
  const go=async()=>{await page.goto({url:origin+'/?project='+projectId,timeout:30000});await wait("!!document.querySelector('.sites-editor')");};
  await go();await select('Mask target');
  for(const [width,height] of [[1440,900],[1920,1080]]){await page.setViewport({width,height,deviceScaleFactor:1});await page.evaluate("document.querySelector('.mask-controls').scrollIntoView({block:'center'})");await shot(`mask-none-${width}`);assert.ok(await page.evaluate("document.querySelector('.mask-controls').getBoundingClientRect().height<140&&!document.querySelector('.mask-controls input')"),'Unused mask contains just its compact selector');}
  await choose(maskLabel);await persist(d=>d.elements[0].mask?.type===maskType);
  await field(radial?'Centre X':'Position X',20);await field('Angle',25);await field(radial?'Radius X':'Extent',120);await field('Strength',75);
  await page.evaluate("document.querySelector('input[aria-label=\"Invert mask\"]').click()");
  let edited=await persist(d=>d.elements[0].mask?.inverted&&d.elements[0].mask?.[sizeKey]===120&&d.elements[0].mask?.strength===.75&&d.elements[0].mask?.angle===25&&d.elements[0].mask?.x===20);
  assert.deepEqual(edited.document.elements[0].base,withImage.elements[0].base);
  await undo();await persist(d=>d.elements[0].mask?.inverted===false);await undo(true);await persist(d=>d.elements[0].mask?.inverted===true);
  await page.evaluate("document.querySelector('input[aria-label=\"Enable mask\"]').click()");await persist(d=>d.elements[0].mask?.enabled===false);await undo();await persist(d=>d.elements[0].mask?.enabled===true);
  if(radial){await field('Softness',35);await field('Radius Y',60);edited=await persist(d=>d.elements[0].mask.softness===.35&&d.elements[0].mask.radiusY===60);}
  const savedMask=structuredClone(edited.document.elements[0].mask);
  if(radial){await choose('Linear fade');await persist(d=>d.elements[0].mask.type==='linear');await undo();await persist(d=>d.elements[0].mask.type==='radial');assert.deepEqual((await workspace()).document.elements[0].mask,savedMask);await undo(true);await persist(d=>d.elements[0].mask.type==='linear');await undo();await persist(d=>d.elements[0].mask.type==='radial');checks.push('Radial/Linear switching is one undoable edit restoring the exact prior record');}
  await choose('None');await persist(d=>d.elements[0].mask?.type==='none');await undo();await persist(d=>d.elements[0].mask?.type===maskType);await undo(true);await persist(d=>d.elements[0].mask?.type==='none');await undo();await persist(d=>d.elements[0].mask?.type===maskType);
  checks.push('create/edit/invert/disable/remove; undo/redo; unchanged geometry; autosave');
  await go();await select('Mask target');assert.deepEqual((await workspace()).document.elements[0].mask,savedMask);checks.push('reload retains exact typed mask');
  for(const [width,height] of [[1440,900],[1920,1080]]){await page.setViewport({width,height,deviceScaleFactor:1});await page.evaluate("document.querySelector('.mask-controls').scrollIntoView({block:'center'})");await shot(`mask-linear-${width}`);assert.ok(await page.evaluate("(()=>{const section=document.querySelector('.mask-controls'),r=section.getBoundingClientRect();return r.height<360&&r.left>=0&&r.right<=innerWidth&&[...section.querySelectorAll('input')].every(i=>i.getBoundingClientRect().width>=12)})()"));}
  await select('Tiny target');await choose(maskLabel);await persist(d=>d.elements[1].mask?.[sizeKey]===(radial?1.5:3));
  console.log('Tiny mask: opening focused editor');
  await page.evaluate("document.querySelector('button[aria-label=\"Edit mask on canvas\"]').click()");await wait("!!document.querySelector('[data-mask-handle=\"0\"]')");
  console.log('Tiny mask: focused editor mounted');
  const beforeDrag=(await workspace()).document.elements[1].mask;
  const handle=await page.evaluate("(()=>{const r=document.querySelector('[data-mask-handle=\"0\"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width}})()");assert.ok(handle.width>=15,'Tiny mask handle stays screen-sized');
  await page._client().send('Input.dispatchMouseEvent',{type:'mousePressed',x:handle.x,y:handle.y,button:'left',clickCount:1});
  for(const delta of [10,20,30,40])await page._client().send('Input.dispatchMouseEvent',{type:'mouseMoved',x:handle.x+delta,y:handle.y,button:'left',buttons:1});
  await page._client().send('Input.dispatchMouseEvent',{type:'mouseReleased',x:handle.x+40,y:handle.y,button:'left',clickCount:1});
  const afterDrag=await persist(d=>d.elements[1].mask.x>beforeDrag.x);await undo();await persist(d=>d.elements[1].mask.x===beforeDrag.x);await undo(true);await persist(d=>d.elements[1].mask.x===afterDrag.document.elements[1].mask.x);
  console.log('Tiny mask: pointer drag, undo and redo passed');
  await page.evaluate("document.querySelector('[data-mask-handle=\"1\"]').focus()");const beforeNudge=(await workspace()).document.elements[1].mask[sizeKey];await key('ArrowRight');await persist(d=>d.elements[1].mask[sizeKey]>beforeNudge);
  if(radial){const beforeY=(await workspace()).document.elements[1].mask.radiusY;await page.evaluate("document.querySelector('[data-mask-handle=\"2\"]').focus()");await key('ArrowDown');await persist(d=>d.elements[1].mask.radiusY>beforeY);await page.evaluate("document.querySelector('[data-mask-handle=\"3\"]').focus()");await key('ArrowRight');await persist(d=>d.elements[1].mask.angle>0);checks.push('Vertical radius and rotation handles support direct keyboard manipulation');}
  await click('Focus',"document.querySelector('.focused-mask')");
  for(const [width,height] of [[1440,900],[1920,1080]]){await page.setViewport({width,height,deviceScaleFactor:1});await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');assert.ok(await page.evaluate("document.querySelector('[data-mask-handle=\"0\"]').getBoundingClientRect().width>=15"));await shot(`mask-focused-tiny-${width}`);}
  await key('Escape');await wait("!document.querySelector('.focused-mask')");
  checks.push('tiny target focus; real pointer drag coalesces to one undo; redo; keyboard end-handle nudge; Escape; both viewport sizes');
  for(const name of ['Polygon target','Text target','Image target']){await select(name);await choose(maskLabel);await persist(d=>d.elements.find((e:any)=>e.name===name).mask?.type===maskType);}
  await click('Insert');await click('SVG…');await wait("!!document.querySelector('.svg-import-dialog[open]')");
  await page.evaluate(`(()=>{const input=document.querySelector('[aria-label="SVG markup"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><path d="M0 60 C20 0 80 0 100 60 Z" fill="#ffffff"/></svg>');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await wait("!!document.querySelector('[aria-label=\"Validated SVG preview\"]')");await click('Insert SVG',"document.querySelector('.svg-import-dialog')");await persist(d=>d.elements.length===6);await choose(maskLabel);await persist(d=>d.elements.at(-1).mask?.type===maskType);
  checks.push('Inspector masks on SVG-derived Polygon, Text and durable Image');
  console.log('PASS Inspector authoring on Polygon, actual SVG import, Text and Image');
  await select('Mask target');await wait(menuItem('Save version'));await wait("!!document.querySelector('.sites-revisions li')");
  const checkpoint=await workspace();assert.equal(checkpoint.workingDirty,false);
  await choose('None');await persist(d=>d.elements[0].mask.type==='none');
  await page.evaluate(`(()=>{const row=[...document.querySelectorAll('.sites-revisions li')].find(row=>row.querySelector('b').textContent==='Revision ${checkpoint.committedRevision}');[...row.querySelectorAll('button')].find(b=>b.textContent==='Restore').click()})()`);
  await persist(d=>d.elements[0].mask.type===maskType);assert.deepEqual((await workspace()).document.elements[0].mask,savedMask);checks.push('File History checkpoint and UI restore retain mask state');
  console.log('PASS History checkpoint and restore');
  await page.evaluate("window.maskDownloads=[];const original=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download){window.maskDownloads.push({href:this.href,name:this.download});}else original.call(this)};URL.revokeObjectURL=()=>{};");
  await wait(menuItem('Export JSON'));await wait('window.maskDownloads.length===1');
  const snapshot=await page.evaluate('fetch(window.maskDownloads[0].href).then(r=>r.json())');assert.deepEqual(snapshot.document.elements[0].mask,savedMask);assert.equal(snapshot.assets.length,1);
  await wait(menuItem('Import JSON…'));
  await page.evaluate(`(()=>{const input=document.querySelector('input[accept=".json,application/json"]'),transfer=new DataTransfer();transfer.items.add(new File([${JSON.stringify(JSON.stringify(snapshot))}],'masks.eddy.json',{type:'application/json'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait(`new URL(location.href).searchParams.get('project')!==${JSON.stringify(projectId)}&&!!document.querySelector('.sites-editor')`);projectId=await page.evaluate("new URL(location.href).searchParams.get('project')");
  const portable=await workspace();assert.deepEqual(portable.document.elements.map((e:any)=>e.mask),snapshot.document.elements.map((e:any)=>e.mask));assert.notEqual(portable.document.elements.find((e:any)=>e.id==='image').imageAppearance.src,asset.url);
  checks.push('real JSON download/import; all typed masks retained; image asset packaged and remapped');
  console.log('PASS portable JSON download and import');
  const run=await api('/api/composition/sessions',{projectId,expectedRevision:portable.workspaceRevision,expectedCommittedRevision:portable.committedRevision,workingState:'commit',request:'Exercise typed mask SDK operations',requestId:'brief14-mask-operation'});
  const route='/api/composition/sessions/'+run.id,claim=await api(route+'/claim',{});
  const source=`import baseline from './baseline.json';import {${radial?'makeRadialMask':'makeLinearMask'},updateElement,isMaskProperty,authorTransition,makeTransition} from './sdk/document';
export const projectDefinition={createDocument:()=>{
 let d=updateElement(baseline,'target',e=>({...e,mask:${radial?'makeRadialMask':'makeLinearMask'}(e.base.width,e.base.height)}));
 d=updateElement(d,'target',e=>({...e,mask:{...e.mask,x:15,angle:25,${sizeKey}:120,strength:.75}}));
 d=updateElement(d,'target',e=>({...e,mask:{...e.mask,inverted:true}}));
 d=updateElement(d,'target',e=>({...e,mask:{type:'none'},tracks:e.tracks.filter(t=>!isMaskProperty(t.property))}));
 d=updateElement(d,'target',e=>({...e,mask:{...${radial?'makeRadialMask':'makeLinearMask'}(e.base.width,e.base.height),x:15,angle:25,${sizeKey}:120,strength:.75,inverted:true}}));
 return authorTransition(d,'target','maskX',makeTransition('sdk-mask-motion',0,20,15,45,[0,0,1,1]));}};`;
  const written=await api(route+'/source',{expectedVersion:claim.session.version,files:{'baseline.json':JSON.stringify(portable.document),'project.ts':source}},'POST',claim.claimToken);
  const readSource=await api(route+'/source'),sdk=await api(route+'/sdk');
  await page.evaluate("new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='/mask-test.js';s.onload=resolve;s.onerror=reject;document.head.append(s)})");
  const compiled=await page.evaluate('window.maskTest.buildSource('+JSON.stringify({...readSource.files,'sdk/document.ts':sdk})+')');
  const target=compiled.elements.find((e:any)=>e.id==='target');assert.deepEqual(target.base,portable.document.elements[0].base);assert.equal(target.mask.inverted,true);assert.equal(target.mask.x,15);assert.equal(target.tracks[0].property,'maskX');
  const built=await api(route+'/build',{expectedVersion:written.version,sourceRevision:readSource.revision,sourceHash:readSource.hash,document:compiled},'POST',claim.claimToken);
  await api(route+'/complete',{expectedVersion:built.session.version},'POST',claim.claimToken);
  await go();assert.deepEqual((await workspace()).document.elements.find((e:any)=>e.id==='target').mask,target.mask);
  assert.ok(JSON.stringify(await api(route+'/capabilities?query=masks')).includes(radial?'makeRadialMask':'makeLinearMask'));
  await writeFile(path.join(output,'sdk-agent-result.json'),JSON.stringify({status:'PASS',operations:['add','parameter update','invert','remove','re-add','numeric animation'],flow:['source write','real browser SDK compilation','build with matching source hash','session complete','reload','capability discovery'],sourceRevision:readSource.revision,sourceHash:readSource.hash,mask:target.mask,tracks:target.tracks},null,2));
  checks.push('real SDK/agent source-write/build/complete/reload; add/update/invert/remove and ordinary numeric animation');
  console.log('PASS SDK/agent operations through source, browser build, complete and reload');
  await select('Mask target');await page.evaluate("document.querySelector('button[aria-label=\"Edit mask on canvas\"]').click()");await wait("!!document.querySelector('.mask-animation-note')");assert.equal(await page.evaluate("document.querySelector('[data-mask-handle=\"0\"]').getAttribute('aria-disabled')"),'true');await key('Escape');
  checks.push('animated geometry exposes read-only guide and directs to existing transition editing');
  await page.evaluate("(()=>{const select=document.querySelector('.add-transition select');select.closest('details').open=true;Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'maskStrength');select.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await click('Add transition');await wait("!!document.querySelector('.transition-editor input[aria-label=\"From\"]')");
  await page.evaluate("(()=>{const input=document.querySelector('.transition-editor input[aria-label=\"From\"]');input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'25');input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();})()");
  await persist(d=>d.elements.find((e:any)=>e.id==='target').tracks.some((t:any)=>t.property==='maskStrength'&&t.segments[0].from===.25));
  await undo();await persist(d=>d.elements.find((e:any)=>e.id==='target').tracks.find((t:any)=>t.property==='maskStrength').segments[0].from===.75);
  await undo(true);await persist(d=>d.elements.find((e:any)=>e.id==='target').tracks.find((t:any)=>t.property==='maskStrength').segments[0].from===.25);
  checks.push('Inspector adds mask transition; percentage endpoint editing and transition undo/redo use ordinary timeline machinery');
  await page.evaluate("document.querySelector('.sites-export button').click()");await wait("!!document.querySelector('.sites-export a')||!!document.querySelector('.sites-export [role=alert]')",180000);
  const exportError=await page.evaluate("document.querySelector('.sites-export [role=alert]')?.textContent");assert.equal(exportError,undefined);
  const bytes=await page.evaluate("fetch(document.querySelector('.sites-export a').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  const mp4=path.join(output,'mask-authoring.mp4');await writeFile(mp4,Uint8Array.from(bytes));
  const probe=JSON.parse((await exec('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=codec_name,width,height,r_frame_rate,nb_frames','-of','json',mp4],{windowsHide:true})).stdout).streams[0];
  assert.equal(probe.codec_name,'h264');assert.equal(probe.width,320);assert.equal(probe.height,240);assert.equal(probe.r_frame_rate,'30/1');checks.push('actual Project MP4 export of masked composition with animation, SVG, Text and Image');
  if(radial){await choose('Linear fade');await persist(d=>d.elements.find((e:any)=>e.id==='target').mask.type==='linear'&&!d.elements.find((e:any)=>e.id==='target').tracks.some((t:any)=>t.property.startsWith('mask')));await undo();await persist(d=>d.elements.find((e:any)=>e.id==='target').mask.type==='radial'&&d.elements.find((e:any)=>e.id==='target').tracks.length===2);checks.push('Type switching removes incompatible tracks in one edit; Undo restores both');const before=(await workspace()).document.elements.find((e:any)=>e.id==='target');await click('Object actions');await click('Duplicate object');let duplicated=await persist(d=>d.elements.some((e:any)=>e.name==='Mask target copy'));const copy=duplicated.document.elements.find((e:any)=>e.name==='Mask target copy');assert.deepEqual(copy.mask,before.mask);assert.deepEqual(copy.tracks.map((t:any)=>t.property),before.tracks.map((t:any)=>t.property));await field('Centre X',123);duplicated=await persist(d=>d.elements.find((e:any)=>e.name==='Mask target copy').mask.x===123);assert.deepEqual(duplicated.document.elements.find((e:any)=>e.id==='target').mask,before.mask);checks.push('Duplication preserves radial record/tracks and independent edits');}
  await writeFile(path.join(output,'browser-verification.json'),JSON.stringify({status:'PASS',viewports:[[1440,900],[1920,1080]],checks,mp4:probe},null,2));
  console.log('PASS '+checks.join('\nPASS '));
} catch(error) { console.error(error); throw error; } finally {
  await browser.close({silent:true});proxy.closeAllConnections();if(proxy.listening)await new Promise<void>(resolve=>proxy.close(()=>resolve()));await runtime.dispose();
  assert.ok(path.resolve(temporary).startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(temporary).startsWith('eddy-mask-browser-'));
  await rm(temporary,{recursive:true,force:true});
}
