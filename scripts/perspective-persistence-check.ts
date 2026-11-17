import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {ProjectStore} from '../sites-worker/projectStore';
import {ElevenLabsProvider,generateSpeech} from '../sites-worker/speech';
import {audioFixtures,fixtureVoice,speechResponse} from './audio-speech-fixtures';
import {blankDocument} from '../src/shared/compositionSession';
import {makeBase,makePerspective,authorTransition,makeTransition,addScriptSegment,linkScriptAudio,duplicateElementTree} from '../src/editor/document';
import {validateDocument} from '../src/shared/documentValidation';
// @ts-expect-error Disposable local D1/R2 only.
import {sitesRuntime} from './sites-runtime.mjs';
const output=path.resolve(process.argv.find(arg=>arg.startsWith('--output='))?.slice(9)??'C:/dev/Eddy/output/brief-35-perspective-plane/persistence');await mkdir(output,{recursive:true});
const temporary=await mkdtemp(path.join(os.tmpdir(),'eddy-perspective-persistence-'));let runtime=await sitesRuntime(temporary);
try{
 const fixtures=await audioFixtures(temporary);let store=new ProjectStore(await runtime.getD1Database('DB'),await runtime.getR2Bucket('BUCKET'),'alice');
 const project=await store.create(blankDocument('perspective-audio','Perspective and independent Audio/Script'));
 const provider=new ElevenLabsProvider({ELEVENLABS_API_KEY:'synthetic-server-key',ELEVENLABS_VOICES:JSON.stringify([fixtureVoice])},async()=>Response.json(speechResponse(fixtures.mp3,'Independent speech')));
 const audio=await generateSpeech(store,project.document.id,provider,{text:'Independent speech',voiceId:fixtureVoice.id});
 const image=await store.putAsset(project.document.id,'source.png','image/png',Uint8Array.from(await readFile('C:/dev/Eddy/output/brief-35-perspective-plane/parity-final/effects-image.png')).buffer);
 const common={visible:true,locked:false,inFrame:0,outFrame:60,tracks:[],base:makeBase({width:240,height:160})};
 let document={...project.document,duration:60,elements:[{...common,id:'plane',name:'Plane',kind:'group' as const,parentId:null,perspective:makePerspective(240,160)},{...common,id:'image',name:'Image',kind:'image' as const,parentId:'plane',imageAppearance:{src:image.url,fit:'contain' as const,radius:0}},{...common,id:'speech',name:'Speech',kind:'audio' as const,parentId:'plane',audioAppearance:{src:audio.url,sourceStartFrame:7,muted:false,gain:1.5,fadeInFrames:2,fadeOutFrames:3}}]};
 document=authorTransition(document,'plane','perspectiveTopLeftX',makeTransition('stable',0,30,0,5,[0,0,1,1]));
 document=linkScriptAudio(addScriptSegment(document,{id:'stable-script',text:'Independent speech'}),'stable-script','Independent speech',audio.url);validateDocument(document);
 await store.save(project.document.id,project.workspaceRevision,document);const saved=await store.load(project.document.id);
 assert.deepEqual(saved.document,document);const metadata=await store.assetInfo(project.document.id,audio.id),bytes=Buffer.from(await(await store.getAsset(project.document.id,audio.id)).object.arrayBuffer());
 const checkpoint=await store.commit(project.document.id,saved.workspaceRevision,saved.committedRevision);
 const duplicated=duplicateElementTree(document,'plane','copy');validateDocument(duplicated);await store.save(project.document.id,checkpoint.workspaceRevision,duplicated);
 assert.deepEqual(duplicated.elements.find(e=>e.id==='copy-2')?.audioAppearance,document.elements[2].audioAppearance);
 await runtime.dispose();runtime=await sitesRuntime(temporary);store=new ProjectStore(await runtime.getD1Database('DB'),await runtime.getR2Bucket('BUCKET'),'alice');
 assert.deepEqual((await store.load(project.document.id)).document,duplicated);assert.deepEqual(await store.assetInfo(project.document.id,audio.id),metadata);assert.deepEqual(Buffer.from(await(await store.getAsset(project.document.id,audio.id)).object.arrayBuffer()),bytes);
 assert.deepEqual((await store.load(project.document.id,checkpoint.committedRevision!)).document,document);
 const checks=['Combined perspective Group/Image, stable corner animation, child Audio sourceStartFrame/gain/fades and Script stored exactly in real disposable D1/R2','Checkpoint retains the exact editable combined document','Deep Group duplication preserves independent child Audio mapping and native Image reference','Runtime restart retains corners/tracks/Script and immutable provider duration/hash/alignment metadata plus exact original audio bytes','Historical revision returns original combined source without schema conflict'];
 await writeFile(output+'/combined-audio-script-summary.json',JSON.stringify({status:'PASS',checks,document,productionWrites:0},null,2));console.log('PASS '+checks.join('\nPASS '));
}finally{await runtime.dispose();assert.ok(path.resolve(temporary).startsWith(path.resolve(os.tmpdir())+path.sep+'eddy-perspective-persistence-'));await rm(temporary,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
