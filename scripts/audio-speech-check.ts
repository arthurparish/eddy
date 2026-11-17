import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { audioFixtures, fixtureVoice, speechResponse } from './audio-speech-fixtures';
import { audioDuration, sha256, validateAlignment } from '../src/shared/audio';
import { ElevenLabsProvider, generateSpeech, speechProviders, SPEECH_TEXT_LIMIT } from '../sites-worker/speech';
import { blankDocument } from '../src/shared/compositionSession';
import { validateDocument } from '../src/shared/documentValidation';
import { makeBase, makeAudioAppearance, validateAudio, addScriptSegment, updateScriptSegment, splitScriptSegment, mergeScriptSegments, duplicateScriptSegment, reorderScriptSegment, removeScriptSegment, linkScriptAudio, type CompositionDocument } from '../src/editor/document';
import {mapMediaCue} from '../src/shared/mediaCues';
import { documentAssets } from '../src/shared/documentAssets';
import { ProjectStore } from '../sites-worker/projectStore';

const root=await mkdtemp(path.join(os.tmpdir(),'eddy-audio-contract-'));
const output=path.resolve(process.argv.find(arg=>arg.startsWith('--output='))?.slice(9)??'../output/brief-32-audio-script-speech');await mkdir(output,{recursive:true});
const checks:string[]=[];const check=(name:string,run:()=>unknown)=>{run();checks.push(name);};
try {
  const fixture=await audioFixtures(root);
  for(const [type,bytes] of [['audio/wav',fixture.wav],['audio/mpeg',fixture.mp3],['audio/mp4',fixture.m4a]] as const){assert.ok(Math.abs(audioDuration(type,bytes)-2)<0.12);assert.throws(()=>audioDuration(type,bytes.subarray(0,20)));checks.push(type+' verified duration, truncation rejection');}
  assert.equal(audioDuration('audio/mp4',fixture.m4a),2);assert.ok(Math.abs(audioDuration('audio/mpeg',fixture.mp3)-2.037551)<0.000001);checks.push('M4A presentation duration and MP3 Xing/Info frame accounting match ffprobe');
  assert.throws(()=>audioDuration('audio/aac',fixture.m4a));
  for(const [type,bytes] of [['audio/x-wav',fixture.wav],['audio/mp3',fixture.mp3],['audio/x-m4a',fixture.m4a]] as const)assert.ok(Math.abs(audioDuration(type,bytes)-2)<0.12);checks.push('Browser WAV/MP3/M4A MIME aliases');
  const old=blankDocument('audio-test','Audio test');const oldBytes=JSON.stringify(old);validateDocument(old);assert.equal(JSON.stringify(old),oldBytes);
  const src='/api/projects/audio-test/assets/test';
  const document:CompositionDocument={...old,elements:[{id:'sound',name:'Sound',kind:'audio',parentId:null,inFrame:10,outFrame:70,visible:true,locked:false,base:makeBase(),tracks:[],audioAppearance:{...makeAudioAppearance(src),sourceStartFrame:5,gain:0.8,fadeInFrames:10,fadeOutFrames:12}}]};validateDocument(document);
  const mapped=mapMediaCue(document,'sound',1);assert.equal(mapped.compositionFrame,35);assert.equal(mapped.elementLocalTimeSeconds,25/30);assert.equal(mapped.active,true);assert.equal(mapMediaCue(document,'sound',3).active,false);checks.push('Audio alignment uses the shared Video source-trim/frame mapper');
  for(const field of ['sourceStartFrame','gain','fadeInFrames','fadeOutFrames'] as const)for(const value of [NaN,Infinity,-1])check(field+' invalid '+String(value),()=>assert.throws(()=>validateAudio({...makeAudioAppearance(src),[field]:value},0,30)));
  check('bounded gain/fades/in/out',()=>{assert.throws(()=>validateAudio({...makeAudioAppearance(src),gain:5},0,30));assert.throws(()=>validateAudio({...makeAudioAppearance(src),fadeInFrames:31},0,30));assert.throws(()=>validateAudio(makeAudioAppearance(src),0.5,30));});
  let script=addScriptSegment(document,{id:'a',text:'First',audioSrc:src});script=addScriptSegment(script,{id:'b',text:'Second',notes:'A note'});const baseline=structuredClone(script);
  const revised=updateScriptSegment(script,'b',{text:'Revised'});assert.deepEqual(revised.script!.segments[0],baseline.script!.segments[0]);assert.deepEqual(script,baseline);
  script=duplicateScriptSegment(script,'a','duplicate');assert.equal(script.script!.segments[1].audioSrc,src);
  script=reorderScriptSegment(script,'duplicate',2);assert.equal(script.script!.segments[2].id,'duplicate');script=removeScriptSegment(script,'duplicate');
  script=splitScriptSegment(script,'b',3,'split');assert.equal(script.script!.segments[1].id,'b');assert.equal(script.script!.segments[2].text,'ond');script=mergeScriptSegments(script,'b');assert.equal(script.script!.segments[1].id,'b');
  assert.throws(()=>addScriptSegment(script,{id:'a',text:'duplicate'}));assert.throws(()=>addScriptSegment(script,{id:'long',text:'a'.repeat(10001)}));assert.throws(()=>validateDocument({...old,script:{segments:Array.from({length:201},(_,index)=>({id:'s'+index,text:''}))}}));
  assert.throws(()=>validateDocument({...old,script:{segments:Array.from({length:11},(_,index)=>({id:'s'+index,text:'a'.repeat(10000)}))}}));
  assert.throws(()=>validateDocument({...old,script:{segments:[{id:'a',text:'text',range:{inFrame:NaN,outFrame:10}}]}}));
  assert.equal(documentAssets(baseline).filter(asset=>asset.kind==='audio').length,2);
  const remapped=structuredClone(baseline);for(const ref of documentAssets(remapped))ref.replace('/new/audio');assert.equal(remapped.script!.segments[0].audioSrc,'/new/audio');assert.equal(remapped.elements[0].audioAppearance!.src,'/new/audio');
  assert.throws(()=>linkScriptAudio(baseline,'b','changed text','/new/audio'));assert.equal(linkScriptAudio(baseline,'b','Second','/new/audio').script!.segments[1].id,'b');
  checks.push('optional Script, stable IDs, immutable segment operations, source link race, shared references, limits');
  let mode='', authHeaders=0;
  const transport:typeof fetch=async(input,init)=>{
    const request=new Request(input,init);assert.equal(request.headers.get('xi-api-key'),'synthetic-server-key');authHeaders++;
    if(mode==='timeout')return new Promise((_resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('fixture timeout not observed')),200);request.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(request.signal.reason);},{once:true});});
    assert.equal(request.redirect,'manual');
    if(mode==='redirect')return new Response(null,{status:302,headers:{Location:'https://other.test'}});
    if(['401','429','500'].includes(mode))return Response.json({detail:'SENSITIVE_PROVIDER_MESSAGE'},{status:Number(mode)});
    if(mode==='bad-json')return new Response('{',{headers:{'Content-Type':'application/json'}});
    if(mode==='bad-voices')return Response.json({voices:[{voice_id:'bad',name:null}]});
    if(new URL(request.url).pathname==='/v1/voices')return Response.json({voices:[{voice_id:fixtureVoice.id,name:fixtureVoice.name}]});
    const payload=speechResponse(fixture.mp3,(await request.json() as {text:string}).text);
    if(mode==='bad-audio')payload.audio_base64='invalid bytes';
    if(mode==='bad-alignment')payload.alignment.character_end_times_seconds=[NaN];
    if(mode==='no-alignment')delete (payload as any).alignment;
    if(mode==='oversize')return new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array(44_000_000));controller.close();}}),{headers:{'Content-Type':'application/json'}});
    return Response.json(payload);
  };
  const env={ELEVENLABS_API_KEY:'synthetic-server-key'}, provider=new ElevenLabsProvider(env,transport,30);
  assert.deepEqual(await speechProviders({}),[]);assert.deepEqual(await provider.listVoices(),[fixtureVoice]);
  const result=await provider.synthesize({text:'Test',voiceId:fixtureVoice.id});assert.equal(result.alignment?.items.length,4);assert.ok(result.durationSeconds>2);assert.ok(authHeaders>=3);
  const configured=new ElevenLabsProvider({...env,ELEVENLABS_VOICES:JSON.stringify([fixtureVoice])},transport);assert.deepEqual(await configured.listVoices(),[fixtureVoice]);
  for(const failure of ['401','429','500','redirect','timeout','bad-json','bad-voices','bad-audio','bad-alignment','oversize']){mode=failure;await assert.rejects(provider.synthesize({text:'Test',voiceId:fixtureVoice.id}),error=>{assert.ok(!String(error).includes('SENSITIVE_PROVIDER_MESSAGE'));return true;});checks.push('provider '+failure+' rejection without secret reflection');}
  mode='no-alignment';assert.equal((await provider.synthesize({text:'Test',voiceId:fixtureVoice.id})).alignment,undefined);mode='';
  await assert.rejects(provider.synthesize({text:'x'.repeat(SPEECH_TEXT_LIMIT+1),voiceId:fixtureVoice.id}));await assert.rejects(provider.synthesize({text:'Test',voiceId:'unknown'}));
  assert.throws(()=>validateAlignment({unit:'word',items:[{text:'wrong',startSeconds:1,endSeconds:0}]},2));
  assert.throws(()=>validateAlignment({unit:'character',items:Array.from({length:20000},()=>({text:'界'.repeat(8),startSeconds:0,endSeconds:1}))},2),/excessive/);checks.push('UTF-8 alignment byte limit');
  let stored=0;const store={project:async()=>({}),putAsset:async(_id:string,_name:string,_mime:string,bytes:ArrayBuffer,generation:any)=>{stored++;assert.equal(generation.provider,'elevenlabs');assert.equal(generation.textSha256,await sha256(new TextEncoder().encode('Revised')));return {url:'/new/audio',bytes:bytes.byteLength};}} as unknown as ProjectStore;
  mode='429';await assert.rejects(generateSpeech(store,'audio-test',provider,{text:'Revised',voiceId:fixtureVoice.id}));assert.equal(stored,0);assert.deepEqual(baseline.script!.segments[0],{id:'a',text:'First',audioSrc:src});
  mode='';await assert.rejects(generateSpeech(store,'audio-test',provider,{text:'Revised',voiceId:fixtureVoice.id},async()=>{throw new Error('Lost authority');}));assert.equal(stored,0);
  await generateSpeech(store,'audio-test',provider,{text:'Revised',voiceId:fixtureVoice.id});assert.equal(stored,1);checks.push('durability before link; failed provider or stale authority leaves existing audio untouched');
  const clientDir=path.resolve('dist/client');if(await readFile(path.join(clientDir,'source-compiler.js')).catch(()=>null)){const {readdir}=await import('node:fs/promises');for(const file of await readdir(clientDir,{recursive:true})){if(/\.(js|json)$/.test(file)){const content=await readFile(path.join(clientDir,file),'utf8');assert.ok(!content.includes('xi-api-key')&&!content.includes('ELEVENLABS_API_KEY'),'server secret handling absent from browser bundle');}}checks.push('browser bundle excludes provider authentication/runtime');}
  await writeFile(path.join(output,'audio-speech-tests.json'),JSON.stringify({status:'PASS',checks,liveSmoke:process.env.ELEVENLABS_API_KEY?'Configured; no live paid request performed':'SKIPPED — ElevenLabs live credential not configured'},null,2));
  console.log(`PASS ${checks.length} Audio/Script/provider checks; deterministic audio fixtures, no paid key required.`);
}finally{assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'eddy-audio-contract-'));await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
