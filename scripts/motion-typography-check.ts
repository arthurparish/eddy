import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { makeBase,makeSpring,makeSpringTransition,makeTextAnimation,motionProgress,curveProgress,resolveProperty,textGraphemes,textAtFrame,cloneElementEffects,setTextAnimation,type MotionEasing } from '../src/editor/document';
import { validateDocument } from '../src/shared/documentValidation';
import { extractDocumentDeclarations } from '../src/shared/compositionDeclarations.mjs';
import { queryCapabilities } from '../src/shared/compositionCapabilities';
import { getCompositionVisualBoundsKey } from '../src/editor/editorViewModel';
import { motionTypographyFixtures,typographyTarget } from './motion-typography-fixtures';
const curve:[number,number,number,number]=[0,0,1,1], close=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);
const fixtures=motionTypographyFixtures();for(const fixture of fixtures)validateDocument(fixture.document);
for(const easing of [makeSpring(.7),makeSpring(0),{...makeSpring(0),damping:40},{type:'bounce'},{type:'elastic'}] as MotionEasing[]) {
  assert.equal(motionProgress(-1,curve,easing),0);assert.equal(motionProgress(0,curve,easing),0);assert.equal(motionProgress(1,curve,easing),1);assert.equal(motionProgress(2,curve,easing),1);
  for(let i=0;i<=100;i++)assert.ok(Number.isFinite(motionProgress(i/100,curve,easing)));
}
assert.ok(Array.from({length:100},(_,i)=>motionProgress(i/100,curve,makeSpring(.7))).some(v=>v>1.1),'Spring has measurable overshoot');
const critical=makeSpring(0),log=-Math.log(critical.settling),t=.2*(log+Math.log(1+log)+2)/10;
close(motionProgress(.2,curve,critical),1-Math.exp(-10*t)*(1+10*t));
for(const progress of [0,.1,.25,.8,1])close(motionProgress(progress,curve),curveProgress(progress,curve));
const element={...typographyTarget(),base:makeBase({x:7}),tracks:[{property:'x' as const,segments:[makeSpringTransition('move',10,40,10,100)]}]};
const expected=new Map(Array.from({length:55},(_,frame)=>[frame,resolveProperty(element,'x',frame)]));
for(const frame of [40,15,0,39,12,54,20,11,40])assert.equal(resolveProperty(element,'x',frame),expected.get(frame));
assert.equal(resolveProperty(element,'x',0),7);assert.equal(resolveProperty(element,'x',10),10);assert.equal(resolveProperty(element,'x',40),100);assert.equal(resolveProperty(element,'x',54),100);
assert.deepEqual(textGraphemes('Ae\u0301👩‍💻🇦🇺').map(part=>part.text),['A','e\u0301','👩‍💻','🇦🇺']);
const counter={...typographyTarget(),textAnimation:{...makeTextAnimation('counter',2),duration:8,curve,counter:{from:10,to:20,decimals:2,prefix:'$',suffix:'k'}}};
assert.equal(textAtFrame(counter,0),'$10.00k');assert.equal(textAtFrame(counter,10),'$20.00k');
const largeCounter={...counter,textAnimation:{...counter.textAnimation,counter:{...counter.textAnimation.counter,from:0,to:1e12,decimals:6}}};assert.equal(textAtFrame(largeCounter,0),'$0.000000k');assert.equal(textAtFrame(largeCounter,10),'$1000000000000.000000k');
const cued={...typographyTarget(),text:'Original',textCues:[{frame:3,text:'First'},{frame:7,text:'Next'}]};
assert.equal(textAtFrame(cued,2),'Original');assert.equal(textAtFrame(cued,3),'First');assert.equal(textAtFrame(cued,6),'First');assert.equal(textAtFrame(cued,7),'Next');assert.equal(textAtFrame(cued,0),'Original');
const document={...fixtures[0].document,elements:[element]};const cloned=cloneElementEffects(element);assert(cloned.tracks[0].segments[0].easing?.type==='spring');cloned.tracks[0].segments[0].easing.damping=42;assert.notDeepEqual(cloned.tracks,element.tracks);
const changed={...document,elements:[{...element,tracks:[{property:'x' as const,segments:[makeSpringTransition('move',10,40,10,100,makeSpring(.9))]}]}]};assert.notEqual(getCompositionVisualBoundsKey(document),getCompositionVisualBoundsKey(changed));
for(const fixture of fixtures){const encoded=JSON.stringify(fixture.document),copy=JSON.parse(encoded);validateDocument(copy);assert.equal(JSON.stringify(copy),encoded);}
const withText=setTextAnimation(fixtures[0].document,'title',makeTextAnimation());assert.equal(withText.elements[0].text,fixtures[0].document.elements[0].text);
for(const invalid of [{...makeSpring(),damping:0},{...makeSpring(),mass:NaN},{type:'unknown'}, {...makeSpring(),settling:1}])assert.throws(()=>validateDocument({...document,elements:[{...element,tracks:[{property:'x',segments:[{...makeSpringTransition('bad',0,4,0,1),easing:invalid}]}]}]}));
for(const patch of [{duration:0},{fromOpacity:2},{stagger:-1},{counter:{from:0,to:Infinity,decimals:1,prefix:'',suffix:''}}])assert.throws(()=>setTextAnimation(withText,'title',{...makeTextAnimation(),...patch}));
assert.throws(()=>setTextAnimation({...withText,elements:[{...withText.elements[0],text:'x'.repeat(2001)}]},'title',makeTextAnimation()));
assert.throws(()=>validateDocument({...withText,elements:[{...withText.elements[0],textCues:[{frame:2,text:'a'},{frame:2,text:'b'}]}]}));
const declarations=extractDocumentDeclarations(await readFile('src/editor/document.ts','utf8'));
assert(queryCapabilities('spring',declarations).some(entry=>entry.helpers?.includes('makeSpringTransition')));assert(queryCapabilities('text',declarations)[0].helpers?.includes('makeTextAnimation'));
console.log('PASS: analytic springs, finite endpoints, arbitrary seeks, legacy curves, Unicode, counters/cues, cloning, cache invalidation, JSON, validation and agent declarations; '+fixtures.length+' render fixtures.');
