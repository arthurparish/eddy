import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { audioFixtures, fixtureVoice, speechResponse, fakeSpeechEndpoint } from './audio-speech-fixtures';
import { ElevenLabsProvider, generateSpeech } from '../sites-worker/speech';
import { ProjectStore } from '../sites-worker/projectStore';
import { blankDocument } from '../src/shared/compositionSession';
import { addScriptSegment, linkScriptAudio } from '../src/editor/document';
// @ts-expect-error Disposable local runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const output=path.resolve(process.argv.find(arg=>arg.startsWith('--output='))?.slice(9)??'.scratch/evidence');await mkdir(output,{recursive:true});
const root=await mkdtemp(path.join(os.tmpdir(),'eddy-audio-store-'));let runtime=await sitesRuntime(root);
try {
  const fixtures=await audioFixtures(root), db=await runtime.getD1Database('DB'), bucket=await runtime.getR2Bucket('BUCKET');
  const store=new ProjectStore(db,bucket,'alice');
  const provider=new ElevenLabsProvider({ELEVENLABS_API_KEY:'synthetic-server-key',ELEVENLABS_VOICES:JSON.stringify([fixtureVoice])},async()=>Response.json(speechResponse(fixtures.mp3,'Text')));
  const project=await store.create(blankDocument('store-audio','Audio storage'));const id=project.document.id;
  const asset=await generateSpeech(store,id,provider,{text:'Text',voiceId:fixtureVoice.id});
  const document=linkScriptAudio(addScriptSegment(project.document,{id:'stable',text:'Text'}),'stable','Text',asset.url);
  await store.save(id,project.workspaceRevision,document);const original=await store.load(id), assets=await store.listAssets(id);
  const originalBytes=Buffer.from(await (await store.getAsset(id,asset.id)).object.arrayBuffer());assert.deepEqual(originalBytes,fixtures.mp3);
  const generation=asset.metadata.generation;
  await assert.rejects(store.assetInfo(id,asset.id,{...generation,voiceId:'changed_voice'}),error=>(error as any).status===409);
  const failedBucket=new Proxy(bucket,{get(target,key){if(key==='put')return async()=>{throw new Error('Injected R2 write failure');};const member=Reflect.get(target,key);return typeof member==='function'?member.bind(target):member;}});
  await assert.rejects(generateSpeech(new ProjectStore(db,failedBucket,'alice'),id,provider,{text:'Text',voiceId:fixtureVoice.id}),/R2 write failure/);
  assert.deepEqual(await store.listAssets(id),assets);assert.deepEqual(await store.load(id),original);
  const failedDb=new Proxy(db,{get(target,key){if(key==='batch')return async()=>{throw new Error('Injected D1 record failure');};const member=Reflect.get(target,key);return typeof member==='function'?member.bind(target):member;}});
  await assert.rejects(generateSpeech(new ProjectStore(failedDb,bucket,'alice'),id,provider,{text:'Text',voiceId:fixtureVoice.id}),/D1 record failure/);
  assert.deepEqual(await store.listAssets(id),assets);assert.deepEqual(await store.load(id),original);
  await assert.rejects(store.verifyAssetReferences({...document,script:{segments:[{id:'invalid',text:'Text',audioSrc:'/api/projects/other/assets/missing'}]}}),/this project/);
  const image=await store.putAsset(id,'image.png','image/png',Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lxoAAAAASUVORK5CYII=','base64')).buffer);
  await assert.rejects(store.verifyAssetReferences({...document,script:{segments:[{id:'invalid',text:'Text',audioSrc:image.url}]}}),/incompatible media type/);
  const usage=await db.prepare("SELECT d1_bytes FROM storage_usage WHERE scope = 'project' AND id = ?").bind(id).first();
  await store.assetInfo(id,asset.id,generation);assert.equal((await db.prepare("SELECT d1_bytes FROM storage_usage WHERE scope = 'project' AND id = ?").bind(id).first()).d1_bytes,usage.d1_bytes,'Idempotent provenance receipt adds no bytes');
  await runtime.dispose();runtime=await sitesRuntime(root);const restored=new ProjectStore(await runtime.getD1Database('DB'),await runtime.getR2Bucket('BUCKET'),'alice');
  assert.deepEqual(await restored.load(id),original);assert.deepEqual(await restored.assetInfo(id,asset.id),asset.metadata);assert.deepEqual(Buffer.from(await (await restored.getAsset(id,asset.id)).object.arrayBuffer()),fixtures.mp3);
  await runtime.dispose();runtime=await sitesRuntime(root,undefined,{ELEVENLABS_API_KEY:'synthetic-server-key'},{outboundService:fakeSpeechEndpoint(fixtures.mp3)});
  const site=async(route:string,data?:unknown,token?:string)=>{const response=await runtime.dispatchFetch('https://eddy.test'+route,{method:data===undefined?'GET':'POST',headers:{Origin:'https://eddy.test','oai-authenticated-user-email':'alice@example.test','Content-Type':'application/json',...(token?{'X-Composition-Claim':token}:{})},body:data===undefined?undefined:JSON.stringify(data)});const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;};
  const session=await site('/api/composition/sessions',{title:'Site speech qualification',request:'Generate supplied speech through Site tools'}),route='/api/composition/sessions/'+session.id,claim=await site(route+'/claim',{});
  assert.ok((await site(route+'/context')).tools.includes('eddy_generate_speech'));assert.equal((await site(route+'/speech-providers'))[0].voices[0].id,fixtureVoice.id);
  const siteAsset=await site(route+'/speech',{expectedVersion:claim.session.version,provider:'elevenlabs',voiceId:fixtureVoice.id,text:'Site speech'},claim.claimToken);assert.ok(siteAsset.metadata.durationSeconds>0);assert.equal((await site(route)).version,claim.session.version,'Speech stores Media without advancing source CAS');
  await site(route+'/cancel',{expectedVersion:claim.session.version});
  const checks=['Verified durable D1/R2 generation and exact bytes','R2 write failure preserves linked audio and document','D1 record failure preserves old usable asset and document; uncertain new bytes retained for ordinary cleanup','Cross-project and incompatible-type Script references rejected','Generation provenance immutable/idempotent','D1/R2 restart retains stable Script identity, audio bytes, duration/hash/provenance/alignment','Site session provider discovery/generation uses writer authority, stores durable Media, and leaves source/CAS unchanged'];
  await writeFile(path.join(output,'speech-store-tests.json'),JSON.stringify({status:'PASS',checks},null,2));console.log('PASS '+checks.join('\nPASS '));
}finally{await runtime.dispose();assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'eddy-audio-store-'));await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
