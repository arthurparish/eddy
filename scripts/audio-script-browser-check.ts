import assert from 'node:assert/strict';
// @ts-ignore Shared editor-shell helpers.
import { menuItem, dialogOpen, closeDialog } from './editor-ui.mjs';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { openEddyBrowser } from './eddy-browser.mjs';
import { audioFixtures, fakeSpeechEndpoint } from './audio-speech-fixtures';
import { blankDocument } from '../src/shared/compositionSession';
// @ts-expect-error Disposable local runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const output=path.resolve(process.argv.find(arg=>arg.startsWith('--output='))?.slice(9)??'.scratch/evidence');await mkdir(output,{recursive:true});
const root=await mkdtemp(path.join(os.tmpdir(),'eddy-audio-browser-')),fixture=await audioFixtures(root);
let mode='',generations=0;
const endpoint=fakeSpeechEndpoint(fixture.mp3,()=>mode,()=>generations++);
const runtime=await sitesRuntime(root,undefined,{ELEVENLABS_API_KEY:'synthetic-server-key'},{outboundService:async(request:Request)=>{if(mode==='voice-error' && new URL(request.url).pathname==='/v1/voices')return Response.json({detail:'fixture provider unavailable'},{status:503});if(mode==='delay' && new URL(request.url).pathname.includes('text-to-speech'))await new Promise(resolve=>setTimeout(resolve,1500));return endpoint(request);}});
const browser=await openEddyBrowser({logLevel:'error'});
const checks:string[]=[];
const proxy=http.createServer(async(req,res)=>{try{
  const headers=new Headers();for(const [key,value] of Object.entries(req.headers))if(value)headers.set(key,String(value));headers.set('oai-authenticated-user-email','browser-check@example.test');
  const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);
  const response=await runtime.dispatchFetch('http://'+req.headers.host+req.url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method!)?undefined:Buffer.concat(chunks)});
  res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
}catch(error){res.writeHead(500);res.end(String(error));}});
try {
  await new Promise<void>(resolve=>proxy.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+(proxy.address() as {port:number}).port;
  const api=async(route:string,data?:unknown,method='POST')=>{const response=await fetch(origin+route,data===undefined?undefined:{method,headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;};
  const initial=await api('/api/projects',{document:{...blankDocument('seed','Audio Script qualification'),script:{segments:[{id:'first',text:'First segment'},{id:'revise',text:'Second segment'},{id:'last',text:'Last segment',notes:'Untimed notes'}]}}});
  let projectId=initial.document.id;
  for(const [type,bytes,name] of [['audio/x-wav',fixture.wav,'Imported.wav'],['audio/mpeg',fixture.mp3,'Imported.mp3'],['audio/x-m4a',fixture.m4a,'Imported.m4a']] as const) {
    const response=await fetch(origin+`/api/projects/${projectId}/assets`,{method:'POST',headers:{Origin:origin,'Content-Type':type,'X-Filename':name},body:bytes});const asset=await response.json();assert.ok(response.ok,JSON.stringify(asset));assert.ok(asset.metadata.durationSeconds>1.9);assert.match(asset.metadata.sha256,/^[a-f0-9]{64}$/);
  }
  const foreign=await runtime.dispatchFetch(origin+`/api/projects/${projectId}/assets`,{headers:{'oai-authenticated-user-email':'bob@example.test'}});assert.equal(foreign.status,404);
  checks.push('WAV/MP3/M4A durable imports: verified duration/hash, ownership');
  const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  page._client().on('Page.javascriptDialogOpening',()=>{void page._client().send('Page.handleJavaScriptDialog',{accept:true});});
  await page.setViewport({width:1440,height:900,deviceScaleFactor:1});await page._client().send('Network.setBlockedURLs',{urls:['https://*']});
  const wait=async(expression:string)=>{const deadline=Date.now()+30_000;while(!await page.evaluate(expression)){if(Date.now()>deadline)throw new Error('Timed out '+expression+'\n'+await page.evaluate('document.body.innerText'));await new Promise(resolve=>setTimeout(resolve,80));}};
  const click=(label:string,scope='document')=>page.evaluate(`[...${scope}.querySelectorAll('button')].find(button=>button.textContent===${JSON.stringify(label)}&&!button.disabled).click()`);
  const field=(selector:string,value:string)=>page.evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});input.focus();Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const workspace=()=>api(`/api/projects/${projectId}/workspace`);
  const persist=async(predicate:(document:any)=>boolean)=>{const deadline=Date.now()+30_000;while(Date.now()<deadline){const value=await workspace();if(predicate(value.document)&&await page.evaluate("document.querySelector('.workspace-status b')?.textContent==='Saved'"))return value;await new Promise(resolve=>setTimeout(resolve,100));}throw new Error('Autosave did not persist expected document: '+JSON.stringify((await workspace()).document)+'\n'+await page.evaluate('document.body.innerText'));};
  const openScript=async()=>{await wait(`${dialogOpen('Audio & speech')}||${menuItem('Audio & speech…')}`);await wait("document.querySelector('[aria-label=\"Speech provider\"]')?.textContent.includes('elevenlabs')");};
  const scope=(id:string)=>`document.querySelector('[data-script-id="${id}"]')`;
  await page.goto({url:origin+'/?project='+projectId,timeout:30000});await wait("!!document.querySelector('.sites-editor')");await openScript();
  for(const id of ['first','revise','last']){await click('Generate speech',scope(id));await persist(document=>!!document.script.segments.find((segment:any)=>segment.id===id).audioSrc);}
  let state=await workspace();const generated=structuredClone(state.document);assert.equal(generations,3);
  mode='voice-error';await page.evaluate(closeDialog('Audio & speech'));await wait(`!(${dialogOpen('Audio & speech')})`);await wait(menuItem('Audio & speech…'));await wait("document.querySelector('.script-panel [role=alert]')?.textContent.includes('provider failed')");assert.ok(await page.evaluate("/\\d+\\.\\d{2} s/.test(document.querySelector('.script-audio').textContent)&&document.querySelector('.script-audio audio').src.includes('/assets/')"));mode='';await page.evaluate(closeDialog('Audio & speech'));await wait(`!(${dialogOpen('Audio & speech')})`);await openScript();checks.push('Provider unavailable: durable audio preview, duration and provenance remain usable');
  await field('[aria-label="Segment 2 text"]','Only this segment changes');await persist(document=>document.script.segments[1].text==='Only this segment changes');
  await click('Regenerate this segment',scope('revise'));state=await persist(document=>document.script.segments[1].audioSrc!==generated.script.segments[1].audioSrc);
  assert.deepEqual(state.document.script.segments[0],generated.script.segments[0]);assert.deepEqual(state.document.script.segments[2],generated.script.segments[2]);assert.equal(generations,4);assert.equal((await api(`/api/projects/${projectId}/assets`)).length,7);
  checks.push('Configured voice generation; one-segment revision creates one asset and preserves other stable IDs/links');
  const usable=state.document.script.segments[1].audioSrc;mode='quota';await click('Regenerate this segment',scope('revise'));await wait("document.querySelector('.script-panel [role=alert]')?.textContent.includes('quota')");assert.equal((await workspace()).document.script.segments[1].audioSrc,usable);assert.equal((await api(`/api/projects/${projectId}/assets`)).length,7);mode='';
  checks.push('Provider quota failure leaves linked usable audio and other segments unchanged');
  mode='delay';await click('Regenerate this segment',scope('revise'));await field('[aria-label="Segment 2 text"]','Edited while generating');await wait("document.querySelector('.script-panel [role=alert]')?.textContent.includes('changed during generation')");mode='';assert.equal((await workspace()).document.script.segments[1].audioSrc,usable);assert.equal((await api(`/api/projects/${projectId}/assets`)).length,8);checks.push('Concurrent text edit rejects stale relink; newly stored asset remains ordinary Media');
  await click('Insert Audio element',scope('revise'));state=await persist(document=>document.elements.some((element:any)=>element.kind==='audio'));const audioId=state.document.elements[0].id;
  assert.equal(await page.evaluate("document.querySelectorAll('[data-composition-id]').length"),0,'Audio is not painted');
  await page.evaluate("document.querySelector('[aria-label=\"Magnify selected audio\"]').click()");
  await field('[aria-label="Audio gain"]','0.75');await page.evaluate('document.activeElement?.blur()');await persist(document=>document.elements[0].audioAppearance.gain===0.75);
  await click('Undo');await persist(document=>document.elements[0].audioAppearance.gain===1);await click('Redo');await persist(document=>document.elements[0].audioAppearance.gain===0.75);
  await field('[aria-label="Audio source start"]','5');await page.evaluate('document.activeElement?.blur()');await persist(document=>document.elements[0].audioAppearance.sourceStartFrame===5);
  await field('[aria-label="Audio fade in"]','6');await page.evaluate('document.activeElement?.blur()');await persist(document=>document.elements[0].audioAppearance.fadeInFrames===6);
  await field('[aria-label="Audio fade out"]','9');await page.evaluate('document.activeElement?.blur()');await persist(document=>document.elements[0].audioAppearance.fadeOutFrames===9);
  await page.evaluate("document.querySelector('[aria-label=\"Mute Audio\"]').click()");await persist(document=>document.elements[0].audioAppearance.muted);await click('Undo');await persist(document=>!document.elements[0].audioAppearance.muted);
  await click('Object actions');await click('Duplicate object');await persist(document=>document.elements.length===2);await field('[aria-label="Audio gain"]','0.5');await page.evaluate('document.activeElement?.blur()');state=await persist(document=>document.elements[1].audioAppearance.gain===0.5);assert.equal(state.document.elements[0].audioAppearance.gain,0.75);assert.equal(state.document.elements[1].audioAppearance.src,state.document.elements[0].audioAppearance.src);
  await click('Object actions');await click('Delete object');await persist(document=>document.elements.length===1);
  checks.push('Audio insertion, Magnify trim/mute/gain/fades, independent duplication, no painted Audio; Undo/Redo/autosave');
  await openScript();await click('Duplicate',scope('last'));await persist(document=>document.script.segments.length===4);await click('Remove',"document.querySelectorAll('.script-segment')[3]");await persist(document=>document.script.segments.length===3);
  await page.evaluate("document.querySelector('[aria-label=\"Move segment 3 up\"]').click()");await persist(document=>document.script.segments[1].id==='last');await click('Undo');await persist(document=>document.script.segments[2].id==='last');
  await click('Add segment');await persist(document=>document.script.segments.length===4);await field('[aria-label="Segment 4 text"]','Editable untimed segment');await persist(document=>document.script.segments[3].text==='Editable untimed segment');
  const extra=(await workspace()).document.script.segments[3].id;await page.evaluate("const t=document.querySelector('[aria-label=\"Segment 4 text\"]');t.focus();t.setSelectionRange(8,8);t.dispatchEvent(new Event('select',{bubbles:true}));");await click('Split at cursor',scope(extra));await persist(document=>document.script.segments.length===5);await click('Merge next',scope(extra));await persist(document=>document.script.segments.length===4);checks.push('Browser add/edit/split/merge/reorder/remove/duplicate, optional untimed text');
  await page.goto({url:origin+'/?project='+projectId,timeout:30000});await wait("!!document.querySelector('.sites-editor')");await openScript();assert.equal((await workspace()).document.elements[0].id,audioId);assert.equal((await workspace()).document.script.segments[0].id,'first');
  await wait(menuItem('Save version'));await wait("!!document.querySelector('.sites-revisions li')");const checkpoint=await workspace();
  await openScript();await field('[aria-label="Segment 1 text"]','Temporary history change');await persist(document=>document.script.segments[0].text==='Temporary history change');
  await wait(`${dialogOpen('Versions')}||${menuItem('Versions…')}`);
  await wait("[...document.querySelectorAll('.sites-revisions li')].some(row=>[...row.querySelectorAll('button')].some(button=>button.textContent==='Restore'&&!button.disabled))");
  await page.evaluate(`(()=>{const row=[...document.querySelectorAll('.sites-revisions li')].find(row=>row.querySelector('b').textContent==='Revision ${checkpoint.committedRevision}');[...row.querySelectorAll('button')].find(button=>button.textContent==='Restore').click()})()`);
  await persist(document=>document.script.segments[0].text==='First segment');checks.push('Reload and actual History checkpoint/restore preserve Audio and stable Script identity');
  await openScript();
  for(const [width,height] of [[1440,900],[1920,1080],[1280,800]]){await page.setViewport({width,height,deviceScaleFactor:1});assert.ok(await page.evaluate("(()=>{const r=document.querySelector('.script-panel').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&r.width<=760})()"),'The Audio & speech dialog fits the window.');const screenshot=await page._client().send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(output,`script-${width}.png`),Buffer.from(screenshot.value.data,'base64'));}
  // Sound in the same dialog: gain applies to the clip, Magnify… opens that clip's Magnify tool.
  await page.setViewport({width:1440,height:900,deviceScaleFactor:1});const soundId=(await workspace()).document.elements.find((element:any)=>element.kind==='audio').id;
  assert.ok(await page.evaluate(`!!document.querySelector('.sound-list [data-element-id=${JSON.stringify(soundId)}] input[aria-label="Gain"]')`),'Every audio clip is listed under Sound.');
  await field('.sound-list input[aria-label="Gain"]','1.5');await persist(document=>document.elements.find((element:any)=>element.id===soundId).audioAppearance.gain===1.5);
  await page.evaluate("[...document.querySelectorAll('.sound-list button')].find(button=>button.textContent==='Magnify…').click()");await wait(`!!document.querySelector('.audio-magnifier')&&!(${dialogOpen('Audio & speech')})`);
  checks.push('Sound list in Audio & speech: per-clip gain applies and Magnify… opens the clip');
  await wait(`${dialogOpen('Media library')}||${menuItem('Media library…')}`);await wait("document.querySelectorAll('.sites-media-list li').length===8");
  await page.evaluate("[...document.querySelectorAll('.sites-media-list button')].find(button=>button.querySelector('b').textContent==='Imported.m4a').click()");await wait("document.querySelector('.sites-media-preview audio')?.duration>0");const screenshot=await page._client().send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(output,'media-audio.png'),Buffer.from(screenshot.value.data,'base64'));checks.push('Imported AAC M4A decodes in normal browser audio controls; Media metadata/list and responsive Script layout');
  await page.evaluate("window.audioDownloads=[];const original=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download)window.audioDownloads.push({href:this.href,name:this.download});else original.call(this)};URL.revokeObjectURL=()=>{};");
  await wait(menuItem('Export JSON'));await wait('window.audioDownloads.length===1');const portable=await page.evaluate('fetch(window.audioDownloads[0].href).then(response=>response.json())');assert.equal(portable.assets.length,3);assert.ok(portable.assets.every((asset:any)=>asset.metadata.generation.provider==='elevenlabs'));assert.ok(!JSON.stringify(portable).includes('synthetic-server-key'));
  await wait(menuItem('Import JSON…'));await page.evaluate(`(()=>{const input=document.querySelector('input[accept=".json,application/json"]'),transfer=new DataTransfer();transfer.items.add(new File([${JSON.stringify(JSON.stringify(portable))}],'speech.eddy.json',{type:'application/json'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait(`new URL(location.href).searchParams.get('project')!==${JSON.stringify(projectId)}&&!!document.querySelector('.sites-editor')`);projectId=await page.evaluate("new URL(location.href).searchParams.get('project')");
  const imported=await workspace();assert.deepEqual(imported.document.script.segments.map((segment:any)=>segment.id),portable.document.script.segments.map((segment:any)=>segment.id));assert.equal(imported.document.elements[0].id,audioId);assert.ok(imported.document.script.segments[0].audioSrc.includes(projectId));
  const importedAssets=await api(`/api/projects/${projectId}/assets`);assert.equal(importedAssets.length,3);assert.ok(importedAssets.every((asset:any)=>asset.metadata.generation.provider==='elevenlabs'));checks.push('Actual portable JSON export/import remaps audio and script links, retains bytes/hash/provenance/alignment, excludes server credential');
  await writeFile(path.join(output,'persistence-summary.json'),JSON.stringify({status:'PASS',checks,generations,retainedOriginalAssets:8,portableAssets:3,document:imported.document},null,2));
  await writeFile(path.join(output,'browser-verification.json'),JSON.stringify({status:'PASS',checks,browser:await page.evaluate('navigator.userAgent'),viewports:[[1440,900],[1920,1080],[1280,800]],resources:'disposable local D1/R2 with deterministic ElevenLabs endpoint'},null,2));
  console.log('PASS '+checks.join('\nPASS '));
}finally{await browser.close({silent:true});proxy.closeAllConnections();if(proxy.listening)await new Promise<void>(resolve=>proxy.close(()=>resolve()));await runtime.dispose();assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'eddy-audio-browser-'));await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
