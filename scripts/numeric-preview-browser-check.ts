import assert from 'node:assert/strict';
// @ts-ignore Shared editor-shell helpers.
import { menuItem, dialogOpen, closeDialog } from './editor-ui.mjs';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
import {blankDocument} from '../src/shared/compositionSession';
import {makeBase, makePerspective} from '../src/editor/document';
// @ts-expect-error Disposable local D1/R2 runtime.
import {sitesRuntime} from './sites-runtime.mjs';

const output = path.resolve(process.argv.find(arg => arg.startsWith('--output='))?.slice(9) ?? 'C:/dev/Eddy/output/perspective-input-recovery/browser');
await mkdir(output, {recursive:true});
const temporary = await mkdtemp(path.join(os.tmpdir(), 'eddy-numeric-recovery-'));
const runtime = await sitesRuntime(temporary), browser = await openEddyBrowser({logLevel:'error'});
const checks: string[] = [];
const proxy = http.createServer(async (req,res) => {
  try {
    const headers = new Headers();
    for (const [key,value] of Object.entries(req.headers)) if (value) headers.set(key,String(value));
    headers.set('oai-authenticated-user-email','browser-check@example.test');
    const chunks:Buffer[]=[]; for await (const chunk of req) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://'+req.headers.host+req.url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks)});
    res.writeHead(response.status,Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {res.writeHead(500);res.end(String(error));}
});
try {
  await new Promise<void>(resolve => proxy.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:'+(proxy.address() as {port:number}).port;
  const api = async (route:string,data?:unknown) => {
    const response=await fetch(origin+route,data===undefined ? undefined : {method:route==='/api/projects'?'POST':'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});
    const value=await response.json();assert(response.ok,JSON.stringify(value));return value;
  };
  const initial = {...blankDocument('numeric-recovery','Numeric recovery'),width:640,height:480,duration:90,script:{segments:[{id:'timing',text:'Sample timing',range:{inFrame:0,outFrame:30}}]},elements:[
    {id:'plane',name:'Plane',kind:'group',parentId:null,visible:true,locked:false,inFrame:0,outFrame:90,base:makeBase({x:30,y:30,width:180,height:140}),tracks:[],perspective:makePerspective(180,140),effects:[{id:'paint',type:'blur',enabled:true,radius:1}]},
    {id:'child',name:'Child',kind:'shape',parentId:'plane',visible:true,locked:false,inFrame:0,outFrame:90,base:makeBase({width:180,height:140}),tracks:[],shapeAppearance:{fill:'#63e6d7',borderColor:'transparent',borderWidth:0,radius:0}},
  ]};
  const created = await api('/api/projects',{document:initial});
  const projectId = created.document.id, workspace = () => api(`/api/projects/${projectId}/workspace`);
  const page = await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page.setViewport({width:1440,height:900,deviceScaleFactor:1});
  const wait = async (expression:string,target=page,timeout=15000) => {
    const deadline=Date.now()+timeout;
    while (!await target.evaluate(expression)) {assert(Date.now()<deadline,expression+' | '+await target.evaluate('document.querySelector("[data-media-error]")?.textContent'));await new Promise(resolve=>setTimeout(resolve,30));}
  };
  const saved = async (predicate:(doc:any)=>boolean) => {
    const deadline=Date.now()+20000;
    while (true) {const state=await workspace();if(predicate(state.document)){await wait("document.querySelector('.workspace-status b')?.textContent==='Saved'");return state;}assert(Date.now()<deadline,'Workspace save');await new Promise(resolve=>setTimeout(resolve,60));}
  };
  const click = (label:string) => page.evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)}||b.textContent.trim()===${JSON.stringify(label)});if(!b)throw Error('Missing button');b.click();})()`);
  const key = async (key:string,modifiers=0,target=page) => {
    await target._client().send('Input.dispatchKeyEvent',{type:'rawKeyDown',key,code:key,modifiers,windowsVirtualKeyCode:({Enter:13,Escape:27,Backspace:8,a:65,z:90} as Record<string,number>)[key]});
    await target._client().send('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,modifiers});
  };
  // Opens the field's section (fields beyond the fixed selection sections sit under More…) before focusing it.
  const focus = async (label:string,target=page) => {await target.evaluate(`(e=>{for(let d=e.closest('details');d;d=d.parentElement?.closest('details'))d.open=true;e.focus()})(document.querySelector('[aria-label=${JSON.stringify(label)}]'))`);await key('a',2,target);};
  const type = async (label:string,text:string,finish='Enter',target=page) => {await focus(label,target);if(!text)await key('Backspace',0,target);for(const character of text)await target._client().send('Input.insertText',{text:character});if(finish)await key(finish,0,target);};
  const undo = async () => {await page.evaluate('document.activeElement?.blur()');await key('z',2);};
  const ready = "!document.querySelector('.stage-viewport [data-media-error]')&&!!document.querySelector('.stage-viewport canvas[data-projective-ready=\"true\"]')";
  const shot = async (name:string) => {const screenshot=await page._client().send('Page.captureScreenshot',{format:'png'});await writeFile(output+'/'+name+'.png',Buffer.from(screenshot.value.data,'base64'));};
  await page.goto({url:origin+'/?project='+projectId,timeout:30000});await wait("!!document.querySelector('.sites-editor')");
  await page.evaluate("[...document.querySelectorAll('.timeline-layer-select')].find(b=>b.querySelector('span')?.textContent==='Plane').click()");await wait(ready);
  await type('Current frame','17');await wait("document.querySelector('.stage-viewport canvas').dataset.projectiveFrame==='17'");
  await page.evaluate("window.healthyCanvas=document.querySelector('.stage-viewport canvas')");
  const before=await workspace();await focus('Width');
  for (const character of '500') {
    await page._client().send('Input.insertText',{text:character});
    const state=await workspace();assert.equal(state.workspaceRevision,before.workspaceRevision);assert.equal(state.document.elements[0].base.width,180);
    assert(await page.evaluate("window.healthyCanvas===document.querySelector('.stage-viewport canvas')"));
  }
  assert.equal(await page.evaluate("document.querySelector('[aria-label=\"Width\"]').value"),'500');await key('Enter');await saved(doc=>doc.elements[0].base.width===500);
  assert(await page.evaluate("window.healthyCanvas===document.querySelector('.stage-viewport canvas')"),'Healthy edits retain the mounted player');
  await undo();await saved(doc=>doc.elements[0].base.width===180);checks.push('Real keyboard 5 → 50 → 500 creates no partial autosave, one complete edit and one Undo; healthy player retained');
  await type('Width','777','Escape');await type('Width','','Enter');assert.equal((await workspace()).document.elements[0].base.width,180);
  await type('X','-12.5');await saved(doc=>doc.elements[0].base.x===-12.5);await undo();await saved(doc=>doc.elements[0].base.x===30);
  await type('Width','5e');assert.equal((await workspace()).document.elements[0].base.width,180);checks.push('Real signed decimal typing commits once; incomplete exponent never reaches source');
  await page.evaluate("(b=>b.getAttribute('aria-expanded')!=='true'&&b.click())(document.querySelector('[aria-label=\"Project settings\"]'))");await type('Canvas width','500');await saved(doc=>doc.width===500);await undo();await saved(doc=>doc.width===640);
  for(const value of ['5','9000',''])await type('Canvas width',value);assert.equal((await workspace()).document.width,640);checks.push('Canvas bounds apply only to completed values; Escape/blank/out-of-range drafts preserve saved source');
  await type('Top right X','2');await wait("document.querySelector('.stage-viewport [data-media-error]')?.textContent.includes('projective horizon')");await saved(doc=>doc.elements[0].perspective.topRight.x===2);await shot('error-before-correction');
  await type('Top right X','180');await saved(doc=>doc.elements[0].perspective.topRight.x===180);await wait(ready);
  assert.equal(await page.evaluate("document.querySelector('[aria-label=\"Current frame\"]').value"),'17');assert.equal(await page.evaluate("document.querySelector('[aria-label=\"Top right X\"]').value"),'180');
  await type('Top right X','2');await wait("!!document.querySelector('.stage-viewport [data-media-error]')");await saved(doc=>doc.elements[0].perspective.topRight.x===2);await undo();await saved(doc=>doc.elements[0].perspective.topRight.x===180);await wait(ready);checks.push('Docked error recovers through actual corner correction and Undo; frame 17 and selected Inspector retained');
  await click('Play');await wait("Number(document.querySelector('[aria-label=\"Current frame\"]').value)>17");await click('Pause');checks.push('Recovered Player reconnects transport and playback listeners');
  await shot('recovered-editor');
  await wait(menuItem('Audio & speech…'));await wait("!!document.querySelector('.script-segment details')");await page.evaluate("document.querySelector('.script-segment details').open=true");
  await type('Segment 1 inFrame','5');await saved(doc=>doc.script.segments[0].range.inFrame===5);await undo();await saved(doc=>doc.script.segments[0].range.inFrame===0);
  await type('Segment 1 outFrame','50');await saved(doc=>doc.script.segments[0].range.outFrame===50);await undo();await saved(doc=>doc.script.segments[0].range.outFrame===30);checks.push('Script range fields apply complete values with one Undo');
  // The actual detached preview receives document corrections over its existing channel.
  const state=await workspace(), session='numeric-recovery';
  await page.evaluate(`localStorage.setItem('eddy.preview.${projectId}.${session}',${JSON.stringify(JSON.stringify({composition:state.document,frame:17,playing:false}))})`);
  const detached=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:1,onBrowserLog:null,onLog:()=>{}});
  await detached.goto({url:origin+'/?preview=1&project='+projectId+'&session='+session,timeout:30000});
  await wait("!!document.querySelector('.detached-preview-stage canvas[data-projective-ready=\"true\"]')",detached);
  const send=async (doc:any) => page.evaluate(`(()=>{const channel=new BroadcastChannel('eddy.preview.v1:${session}');channel.postMessage({type:'composition',payload:{composition:${JSON.stringify(doc)},frame:17,playing:false},sentAt:Date.now()});channel.close()})()`);
  const bad={...state.document,elements:state.document.elements.map((e:any)=>e.id==='plane'?{...e,perspective:{...e.perspective,topRight:{x:2,y:0}}}:e)};
  await send(bad);await wait("!!document.querySelector('.detached-preview-stage [data-media-error]')",detached);await send(state.document);
  await wait("!document.querySelector('.detached-preview-stage [data-media-error]')&&!!document.querySelector('.detached-preview-stage canvas[data-projective-ready=\"true\"]')",detached);
  await type('Current frame','25','Enter',detached);await wait("document.querySelector('.detached-preview-stage canvas').dataset.projectiveFrame==='25'",detached);
  checks.push('Actual detached preview recovers on composition correction and retains working numeric transport');
  await writeFile(output+'/summary.json',JSON.stringify({status:'PASS',checks,projectId,retainedProductionWrites:0},null,2));console.log(checks.map(check=>'PASS '+check).join('\n'));
} catch(error) {await writeFile(output+'/failure.json',JSON.stringify({status:'FAIL',checks,error:String(error),stack:(error as Error).stack},null,2));throw error;}
finally {
  await browser.close({silent:true});proxy.closeAllConnections();if(proxy.listening)await new Promise<void>(resolve=>proxy.close(()=>resolve()));await runtime.dispose();
  assert(path.resolve(temporary).startsWith(path.resolve(os.tmpdir())+path.sep+'eddy-numeric-recovery-'));await rm(temporary,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
