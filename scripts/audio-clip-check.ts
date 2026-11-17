import assert from 'node:assert/strict';
import { blankDocument } from '../src/shared/compositionSession';
import { makeAudioAppearance, makeBase, makeTransition, type CompositionDocument, type CompositionElement } from '../src/editor/document';
import { validateDocument } from '../src/shared/documentValidation';
import { audibleClips, clipAudio, clipGain, detachVideoAudio, editMediaClip, enableCompositionAudio, rippleReplacement, splitMediaClip } from '../src/editor/mediaClips';

const source='/api/projects/audio-check/assets/source';
const audio=(id='audio',overrides:Partial<CompositionElement>={}):CompositionElement=>({id,name:id,kind:'audio',parentId:null,visible:true,locked:false,inFrame:30,outFrame:150,base:makeBase(),tracks:[],audioAppearance:{...makeAudioAppearance(source),sourceStartFrame:15,gain:.8,fadeInFrames:30,fadeOutFrames:30},...overrides});
const group=(id:string,parentId:string|null=null):CompositionElement=>({id,name:id,kind:'group',parentId,visible:true,locked:false,inFrame:0,outFrame:300,base:makeBase(),tracks:[]});
const document=(elements:CompositionElement[]):CompositionDocument=>({...blankDocument('audio-check','Audio checks'),elements});
const freeze=(value:any):any=>{if(value&&typeof value==='object'){Object.freeze(value);for(const child of Object.values(value))freeze(child);}return value;};
let original=document([audio()]);validateDocument(original);
assert.equal(audibleClips({...original,audioEnabled:undefined}).length,0,'Old compositions remain silent.');
assert.equal(audibleClips({...original,audioEnabled:false}).length,0);
assert.equal(clipAudio(enableCompositionAudio({...original,audioEnabled:undefined}).elements[0])!.muted,true,'Activation preserves old silence.');
const parent=group('parent');parent.inFrame=60;parent.outFrame=120;parent.base.opacity=0;
const child=audio('child',{parentId:'parent'});
assert.deepEqual(audibleClips(document([parent,child])).map(({start,end})=>[start,end]),[[60,120]],'Parent time gates sound, opacity does not.');
assert.equal(audibleClips(document([{...parent,visible:false},child])).length,0);
assert.equal(clipGain(original.elements[0],30),0);assert.equal(clipGain(original.elements[0],45),.4);assert.equal(clipGain(original.elements[0],135),.4);assert.equal(clipGain(original.elements[0],150),0);
freeze(original);
const cropped=editMediaClip(original,'audio','start',45),croppedAudio=clipAudio(cropped.elements[0])!;
assert.equal(croppedAudio.sourceStartFrame,30);assert.equal(clipGain(cropped.elements[0],45),.4);validateDocument(cropped);
const moved=editMediaClip(cropped,'audio','move',75);assert.equal(clipAudio(moved.elements[0])!.sourceStartFrame,30);assert.equal(clipGain(moved.elements[0],75),.4);validateDocument(moved);
for(const frame of [35,45,90,135,145]){
  const split=splitMediaClip(original,'audio',frame,'right');validateDocument(split);
  for(let at=30;at<150;at++){
    const active=split.elements.find(element=>at>=element.inFrame&&at<element.outFrame)!;
    assert.equal(clipGain(active,at),clipGain(original.elements[0],at),'Split preserves the audible envelope.');
    assert.equal(at-active.inFrame+clipAudio(active)!.sourceStartFrame,at-30+15,'Split preserves source time.');
  }
  validateDocument(editMediaClip(split,'right','move',0));
}
const video:CompositionElement={...audio('video'),kind:'video',audioAppearance:undefined,videoAppearance:{src:source,fit:'contain',radius:0,sourceStartFrame:15,audio:{muted:false,gain:.7,fadeInFrames:5,fadeOutFrames:10}}};
assert.equal(audibleClips(document([{...video,videoAppearance:{...video.videoAppearance!,audio:undefined}}])).length,0);
const detached=detachVideoAudio(freeze(document([video])),'video','/api/projects/audio-check/assets/extracted','detached');validateDocument(detached);
assert.equal(clipAudio(detached.elements[0])!.muted,true);assert.equal(clipAudio(detached.elements[1])!.gain,.7);
const independent=editMediaClip(detached,'video','move',60);assert.equal(independent.elements[1].inFrame,30,'Detached sound is independent.');
const scene=group('scene'),later=audio('later',{parentId:'scene',inFrame:150,outFrame:210}),other=audio('other',{inFrame:150,outFrame:240});
const nested=group('nested','scene');nested.inFrame=210;nested.outFrame=270;
const nestedChild=audio('nested-child',{parentId:'nested',inFrame:220,outFrame:260,audioAppearance:{...makeAudioAppearance(source),fadeInFrames:10,fadeOutFrames:10}});
const primary={...video,parentId:'scene',tracks:[{property:'x' as const,segments:[makeTransition('move',30,150,0,10)]}]};
const seed=freeze(document([scene,primary,later,other,nested,nestedChild]));
const before=JSON.stringify(seed),ripple=rippleReplacement(seed,'video',75);validateDocument(ripple);
assert.equal(ripple.elements.find(element=>element.id==='video')!.outFrame,90);
assert.equal(ripple.elements.find(element=>element.id==='later')!.inFrame,90);
assert.equal(ripple.elements.find(element=>element.id==='nested-child')!.inFrame,160);
assert.equal(ripple.elements.find(element=>element.id==='other')!.inFrame,150);
assert.equal(JSON.stringify(seed),before,'Ripple never mutates retained history.');
assert.throws(()=>rippleReplacement(document([scene,primary,{...later,locked:true}]),'video',75),/Unlock/);
assert.throws(()=>validateDocument({...original,audioEnabled:'yes'}),/audioEnabled/);
assert.throws(()=>validateDocument(document([{...video,videoAppearance:{...video.videoAppearance!,audio:{...video.videoAppearance!.audio!,src:source} as any}}])),/typed audio/);
console.log('PASS audio activation, hierarchy/mute, source trim, fade-preserving move/split, independent detach, group-scoped ripple, immutable history and typed validation');
