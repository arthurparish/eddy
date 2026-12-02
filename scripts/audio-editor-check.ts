import assert from 'node:assert/strict';
// @ts-ignore Shared editor-shell helpers.
import { menuItem, dialogOpen, closeDialog } from './editor-ui.mjs';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
import { blankDocument } from '../src/shared/compositionSession';
import { makeBase } from '../src/editor/document';
// @ts-expect-error Disposable local D1/R2 runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const output=path.resolve('.cache/audio-editor');await mkdir(output,{recursive:true});
const root=await mkdtemp(path.join(os.tmpdir(),'eddy-audio-editor-'));
const videoPath=path.join(root,'source.mp4'),wavPath=path.join(root,'replacement.wav');
execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','color=c=navy:s=320x180:r=30:d=4','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=4','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',videoPath],{windowsHide:true});
execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','sine=frequency=660:sample_rate=48000:duration=2',wavPath],{windowsHide:true});
const video=await readFile(videoPath),wav=await readFile(wavPath),runtime=await sitesRuntime(root),browser=await openEddyBrowser({logLevel:'error'});
let failPreference=true;
const proxy=http.createServer(async(req,res)=>{try{
  if(failPreference && req.url?.endsWith('/preferences')){failPreference=false;res.writeHead(503,{'Content-Type':'application/json'});res.end('{"error":"Injected preference failure"}');return;}
  const headers=new Headers();for(const [key,value] of Object.entries(req.headers))if(value)headers.set(key,String(value));headers.set('oai-authenticated-user-email','browser-check@example.test');
  const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);
  const response=await runtime.dispatchFetch('http://'+req.headers.host+req.url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method!)?undefined:Buffer.concat(chunks)});
  res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
}catch(error){res.writeHead(500);res.end(String(error));}});
try{
  await new Promise<void>(resolve=>proxy.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+(proxy.address() as {port:number}).port;
  const api=async(route:string,data?:unknown)=>{const response=await fetch(origin+route,data===undefined?undefined:{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;};
  const initial=await api('/api/projects',{document:{...blankDocument('seed','Audio editor acceptance'),width:320,height:180,duration:300,elements:[{id:'later',name:'Following title',kind:'shape',parentId:null,visible:true,locked:false,inFrame:150,outFrame:240,base:makeBase(),tracks:[],shapeAppearance:{fill:'#fff',borderColor:'#fff',borderWidth:0,radius:0}}]}});
  const id=initial.document.id,assetPath=`/api/projects/${id}/assets`,workspace=()=>api(`/api/projects/${id}/workspace`);
  const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page.setViewport({width:1440,height:900,deviceScaleFactor:1});await page._client().send('Network.setBlockedURLs',{urls:['https://*']});
  const wait=async(expression:string)=>{const deadline=Date.now()+30_000;while(!await page.evaluate(expression)){assert.ok(Date.now()<deadline,'Timed out '+expression+'\n'+await page.evaluate('document.body.innerText'));await new Promise(resolve=>setTimeout(resolve,80));}};
  const click=(label:string,scope='document')=>page.evaluate(`[...${scope}.querySelectorAll('button')].find(button=>button.textContent===${JSON.stringify(label)}&&!button.disabled).click()`);
  const field=async(label:string,value:number)=>{await page.evaluate(`(()=>{const input=document.querySelector('input[aria-label=${JSON.stringify(label)}]');input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'${value}');input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));input.blur();})()`);};
  const persist=async(test:(doc:any)=>boolean)=>{const deadline=Date.now()+30_000;for(;;){const value=await workspace();if(test(value.document)&&await page.evaluate("document.querySelector('.workspace-status b')?.textContent==='Saved'"))return value.document;assert.ok(Date.now()<deadline,'Autosave mismatch '+JSON.stringify(value.document)+'\n'+await page.evaluate('document.body.innerText'));await new Promise(resolve=>setTimeout(resolve,100));}};
  const upload=(name:string,bytes:Buffer,type:string)=>page.evaluate(`(()=>{const input=document.querySelector('[aria-label="Upload Project media"]'),transfer=new DataTransfer();transfer.items.add(new File([Uint8Array.from(atob('${bytes.toString('base64')}'),c=>c.charCodeAt(0))],${JSON.stringify(name)},{type:${JSON.stringify(type)}}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const select=(name:string)=>page.evaluate(`[...document.querySelectorAll('.sites-media-list button')].find(button=>button.querySelector('b').textContent===${JSON.stringify(name)}).click()`);
  const key=async(selector:string,key:string,shift=false)=>{await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);await page._client().send('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,modifiers:shift?8:0});await page._client().send('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,modifiers:0});};
  await page.goto({url:origin+'/?project='+id,timeout:30000});await wait("!!document.querySelector('.sites-editor')");await wait(menuItem('Media library…'));
  await upload('With sound.mp4',video,'video/mp4');await wait("!!document.querySelector('.audio-import-options')");
  assert.equal(await page.evaluate("document.querySelector('select[aria-label=\"Video import mode\"]').value"),'video-only');
  await page.evaluate("const select=document.querySelector('select[aria-label=\"Video import mode\"]');select.value='with-audio';select.dispatchEvent(new Event('change',{bubbles:true}))");await click('Import video');await wait("[...document.querySelectorAll('.audio-import-options button')].some(button=>button.textContent==='Save import preference'&&!button.disabled)");assert.equal((await api(assetPath)).length,1);await click('Save import preference');await wait("document.querySelectorAll('.sites-media-list li').length===1");assert.equal((await api(assetPath)).length,1,'Retry never uploads the preserved original again.');
  const original=(await api(assetPath))[0];assert.equal(original.metadata.importMode,'with-audio');assert.deepEqual(Buffer.from(await(await fetch(origin+assetPath+'/'+original.id)).arrayBuffer()),video);
  await click('Insert asset');let doc=await persist(doc=>doc.elements.length===2);const videoId=doc.elements[1].id;
  assert.equal(doc.audioEnabled,true);assert.equal(doc.elements[1].videoAppearance.audio.muted,false);assert.equal(doc.elements[1].outFrame,120);
  const bar=`[data-element-id="${videoId}"] .media-clip-bar`;
  await key(bar+' .media-clip-grip.start','ArrowRight',true);await persist(doc=>doc.elements[1].inFrame===10&&doc.elements[1].videoAppearance.sourceStartFrame===10);
  await key(bar+' .media-clip-grip.end','ArrowLeft',true);await persist(doc=>doc.elements[1].outFrame===110);
  await key(bar+' .media-clip-body','ArrowRight',true);await persist(doc=>doc.elements[1].inFrame===20&&doc.elements[1].videoAppearance.sourceStartFrame===10);await click('Undo');await persist(doc=>doc.elements[1].inFrame===10);
  await page.evaluate("document.querySelector('[aria-label=\"Magnify selected audio\"]').click()");await wait("!!document.querySelector('.audio-source-waveform svg')");
  await field('Audio gain',.75);await persist(doc=>doc.elements[1].videoAppearance.audio.gain===.75);await field('Audio fade in',6);await persist(doc=>doc.elements[1].videoAppearance.audio.fadeInFrames===6);
  await field('Current frame',60);await click('Split at playhead');doc=await persist(doc=>doc.elements.length===3);const right=doc.elements[2];assert.equal(right.videoAppearance.sourceStartFrame,60);
  await click('Detach Audio');doc=await persist(doc=>doc.elements.length===4);const detached=doc.elements[3];assert.equal(detached.kind,'audio');assert.equal(detached.inFrame,60);assert.equal(detached.outFrame,110);assert.equal(detached.audioAppearance.sourceStartFrame,60);assert.equal(detached.audioAppearance.gain,.75);assert.equal(doc.elements[2].videoAppearance.audio.muted,true);
  const info=await api(detached.audioAppearance.src+'/info');assert.ok(info.durationSeconds>3.95);assert.equal((await api(assetPath)).length,2);
  await click('Undo');await persist(doc=>doc.elements.length===3&&!doc.elements[2].videoAppearance.audio.muted);await click('Redo');await persist(doc=>doc.elements.length===4&&doc.elements[2].videoAppearance.audio.muted);
  await page.evaluate(`document.querySelector('[data-element-id="${detached.id}"] .timeline-layer-select').click();`);
  await page.evaluate("if(document.querySelector('[aria-label=\"Magnify selected audio\"]').getAttribute('aria-pressed')!=='true')document.querySelector('[aria-label=\"Magnify selected audio\"]').click()");
  await field('Audio gain',.4);await field('Audio source start',0);await persist(doc=>doc.elements[3].audioAppearance.gain===.4&&doc.elements[3].audioAppearance.sourceStartFrame===0&&doc.elements[2].videoAppearance.audio.gain===.75);
  for(const width of [1440,1280]){await page.setViewport({width,height:900,deviceScaleFactor:1});const shot=await page._client().send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(output,`magnify-${width}.png`),Buffer.from(shot.value.data,'base64'));assert.ok(await page.evaluate("(()=>{const rect=document.querySelector('.audio-magnifier').getBoundingClientRect();return rect.left>=0&&rect.right<=innerWidth})()"));}
  await click('Close audio magnifier');await upload('Replacement.wav',wav,'audio/wav');await wait("document.querySelectorAll('.sites-media-list li').length===3");await select('Replacement.wav');
  await page.evaluate("document.querySelector('.replacement-options input').click()");await wait("document.querySelector('[data-element-id=later]').classList.contains('is-ripple-target')");await click('Replace selected asset');doc=await persist(doc=>doc.elements[3].outFrame===120&&doc.elements[0].inFrame===160);assert.equal(doc.elements[3].audioAppearance.gain,.4);
  await click('Undo');await persist(doc=>doc.elements[3].outFrame===110&&doc.elements[0].inFrame===150&&doc.elements[3].audioAppearance.src===detached.audioAppearance.src);
  await page.evaluate("document.querySelector('.replacement-options input').click()");await click('Replace selected asset');doc=await persist(doc=>doc.elements[3].audioAppearance.src!==detached.audioAppearance.src);assert.equal(doc.elements[3].outFrame,110);assert.equal(doc.elements[0].inFrame,150);
  await page.goto({url:origin+'/?project='+id,timeout:30000});await wait("!!document.querySelector('.sites-editor')");assert.deepEqual((await workspace()).document,doc);
  await wait(`${dialogOpen('Media library')}||${menuItem('Media library…')}`);
  for(const mode of ['video-only','audio-only']){
    const before=(await workspace()).document.elements.length,count=(await api(assetPath)).length;
    await upload(mode+'.mp4',video,'video/mp4');await wait("!!document.querySelector('.audio-import-options')");
    await page.evaluate(`(()=>{const select=document.querySelector('select[aria-label="Video import mode"]');select.value='${mode}';select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await click('Import video');await wait(`document.querySelectorAll('.sites-media-list li').length===${count+1}`);await click('Insert asset');doc=await persist(doc=>doc.elements.length===before+1);
    const inserted=doc.elements.at(-1);assert.equal(inserted.kind,mode==='video-only'?'video':'audio');
    if(mode==='video-only')assert.equal(inserted.videoAppearance.audio,undefined);else assert.ok((await api(inserted.audioAppearance.src+'/info')).durationSeconds>3.95);
  }
  await page.evaluate("window.downloads=[];HTMLAnchorElement.prototype.click=function(){if(this.download)window.downloads.push(this.href)};URL.revokeObjectURL=()=>{};");await wait(menuItem('Export JSON'));await wait('window.downloads.length===1');
  const portable=await page.evaluate('fetch(window.downloads[0]).then(response=>response.json())');assert.equal(portable.document.audioEnabled,true);assert.equal(portable.assets.find((asset:any)=>asset.type==='video/mp4').metadata.importMode,'with-audio');
  await wait(menuItem('Import JSON…'));await page.evaluate(`(()=>{const input=document.querySelector('input[accept=".json,application/json"]'),transfer=new DataTransfer();transfer.items.add(new File([${JSON.stringify(JSON.stringify(portable))}],'audio.eddy.json',{type:'application/json'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait(`!!document.querySelector('.sites-editor')&&new URL(location.href).searchParams.get('project')!=='${id}'`);
  const importedId=await page.evaluate("new URL(location.href).searchParams.get('project')"),imported=await api(`/api/projects/${importedId}/workspace`),importedAssets=await api(`/api/projects/${importedId}/assets`);
  assert.deepEqual(imported.document.elements.map((element:any)=>[element.kind,element.inFrame,element.outFrame]),doc.elements.map((element:any)=>[element.kind,element.inFrame,element.outFrame]));assert.equal(imported.document.audioEnabled,true);
  assert.deepEqual(importedAssets.filter((asset:any)=>asset.content_type==='video/mp4').map((asset:any)=>asset.metadata.importMode).sort(),['video-only','with-audio']);
  assert.ok(!JSON.stringify(imported.document).includes('/api/projects/'+id+'/assets/'),'Portable references point only to the new project.');
  const foreign=await runtime.dispatchFetch(origin+assetPath+'/'+original.id+'/preferences',{method:'POST',headers:{Origin:origin,'oai-authenticated-user-email':'bob@example.test','Content-Type':'application/json'},body:JSON.stringify({importMode:'video-only'})});assert.equal(foreign.status,404);
  assert.deepEqual(Buffer.from(await(await fetch(origin+assetPath+'/'+original.id)).arrayBuffer()),video);
  await writeFile(path.join(output,'verification.json'),JSON.stringify({status:'PASS',checks:['Video-only default and remembered opt-in import, unchanged originals','Timeline keyboard movement/crops and undo/source mapping','Audio Magnify waveform/gain/fades/source trim','Aligned split and full-source independent detach, atomic Undo/Redo','Group-scoped replacement shift/highlight and preserved slot default','Autosave/reopen, portable video insertion preference, ownership'],document:doc},null,2));
  console.log('PASS actual editor import/crop/move/split/detach/mix/replace, atomic undo, waveform, responsive Magnify, durable reopen and portable audio/video data');
}finally{await browser.close({silent:true});proxy.closeAllConnections();await new Promise<void>(resolve=>proxy.close(()=>resolve()));await runtime.dispose();assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'eddy-audio-editor-'));await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
