import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { makeBase, makeTransition, type CompositionElement } from '../src/editor/document';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/editor/contentSize';
  import { createElement } from 'react';
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { DocumentFrameRenderer } from './src/editor/DocumentRenderer';
  const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
  export function paint(composition,element,frame) {
    flushSync(()=>root.render(createElement(DocumentFrameRenderer,{composition:{...composition,elements:[element]},frame,interactive:true,loadAwareImages:false})));
    const range=document.createRange();range.selectNodeContents(host.querySelector('[data-composition-id]'));
    const r=range.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};
  }` }, define: { 'process.env.NODE_ENV': '"production"' }, bundle: true, write: false, format: 'iife', globalName: 'contentFit' });
const browser = await openBrowser('chrome', { logLevel: 'error' });
try {
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.goto({url:'about:blank',timeout:30000});
  await page.evaluate(bundle.outputFiles![0].text+'\nwindow.contentFit=contentFit;');
  const text: CompositionElement = { id:'text',name:'Text',kind:'text',parentId:null,visible:true,locked:false,inFrame:0,outFrame:90,
    base:makeBase({width:1000,height:300,fontSize:32}),text:'Fit this text',textAppearance:{fontFamily:'Arial',fontWeight:400,lineHeight:1.2,textAlign:'left',color:'#fff',italic:false},tracks:[] };
  const measure = (element: CompositionElement) => page.evaluate(`contentFit.contentSize({duration:90},${JSON.stringify(element)})`);
  const before = JSON.stringify(text), small: any = await measure(text);
  const animated = {...text,tracks:[{property:'fontSize' as const,segments:[makeTransition('font',0,89,32,64)]}]};
  const large: any = await measure(animated);
  assert.ok(large.width > small.width * 1.9 && large.height > small.height * 1.9, 'Fit includes the largest rendered text metrics.');
  const travel = {...animated,visible:false,tracks:[...animated.tracks,{property:'x' as const,segments:[makeTransition('travel',0,89,0,10000)]}]};
  assert.deepEqual(await measure(travel),large,'Hidden state and motion travel do not enlarge local content.');
  assert.equal(JSON.stringify(text),before,'Measurement preserves authored data.');
  const image: any = await measure({...text,kind:'image',imageAppearance:{src:'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="80" height="40"/%3E',fit:'contain',radius:0}});
  assert.deepEqual(image,{width:600,height:300},'Media fit removes empty space without changing its displayed size.');
  for (const kind of ['image', 'video'] as const) {
    const appearanceKey = kind === 'image' ? 'imageAppearance' : 'videoAppearance';
    const rounded = { ...text, kind, [appearanceKey]: { src: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="80" height="40"/%3E', fit: 'contain', radius: 40 } };
    assert.equal(await page.evaluate(`contentFit.canFitContentSize(${JSON.stringify(rounded)})`), false, 'Rounded contained media must preserve its clipping box.');
    await assert.rejects(measure(rounded), /rounded contained media/i, 'The sizing path also rejects unsafe rounded-media fits.');
    assert.equal(await page.evaluate(`contentFit.canFitContentSize(${JSON.stringify({ ...rounded, [appearanceKey]: { ...rounded[appearanceKey], fit: 'cover' } })})`), true, 'Cover keeps its existing dimensions and clipping.');
  }
  const sized={...text,tracks:[{property:'width' as const,segments:[makeTransition('width',0,60,100,200)]}]};
  assert.equal(await page.evaluate(`contentFit.canFitContentSize(${JSON.stringify(sized)})`),false,'Existing size animations are protected.');
  const fitted: any = await page.evaluate(`contentFit.fitContentToSize({duration:90},${JSON.stringify(travel)},${JSON.stringify(large)})`);
  assert.equal(fitted.base.x,travel.base.x);
  assert.equal(fitted.base.y,travel.base.y+(travel.base.height-large.height)/2);
  assert.deepEqual(fitted.tracks,travel.tracks,'Horizontal motion and all animation curves remain unchanged.');
  const movingY = {...text,tracks:[{property:'y' as const,segments:[makeTransition('vertical',0,89,20,100)]}]};
  const shifted: any = await page.evaluate(`contentFit.fitContentToSize({duration:90},${JSON.stringify(movingY)},${JSON.stringify(small)})`);
  const dy=(text.base.height-small.height)/2;
  assert.equal(shifted.tracks[0].segments[0].from,20+dy); assert.equal(shifted.tracks[0].segments[0].to,100+dy);
  const pathText={...text,motionPathId:'path',textAppearance:{...text.textAppearance!,textAlign:'center' as const}};
  const pathFit: any = await page.evaluate(`contentFit.fitContentToSize({paths:[{id:'path'}]},${JSON.stringify(pathText)},${JSON.stringify(small)})`);
  assert.equal(pathFit.base.x,pathText.base.x); assert.equal(pathFit.base.y,pathText.base.y,'Path-centred objects keep their existing anchor.');
  const composition={id:'fit-check',name:'Fit check',width:1920,height:1080,frameOriginX:0,frameOriginY:0,duration:90,fps:30,background:'#111',paths:[]};
  for(const alignment of ['left','center','right'] as const) {
    const element={...animated,text:'A clearer way\nto make motion.',base:{...animated.base,x:500,y:300,rotation:23,skewX:8,scaleX:1.2,scaleY:0.9},textAppearance:{...text.textAppearance!,textAlign:alignment},tracks:[...animated.tracks,{property:'x' as const,segments:[makeTransition('x',0,89,500,600)]},{property:'y' as const,segments:[makeTransition('y',0,89,300,400)]}]};
    const size=await measure(element);
    const fit=await page.evaluate(`contentFit.fitContentToSize(${JSON.stringify(composition)},${JSON.stringify(element)},${JSON.stringify(size)})`);
    for(const frame of [0,45,89]) {
      const bounds=(e:unknown)=>page.evaluate(`contentFit.paint(${JSON.stringify(composition)},${JSON.stringify(e)},${frame})`);
      const before:any=await bounds(element),after:any=await bounds(fit);
      assert.ok(['x','y','width','height'].every(key=>Math.abs(before[key]-after[key])<0.1),JSON.stringify({alignment,frame,before,after}));
    }
  }
  console.log('PASS content-size fit: full-range metrics, unchanged painted multiline text at 0/45/89 with alignment/rotation/skew/scale, translated motion and path anchors, media crop and size-animation guard');
} finally { await browser.close({silent:true}); }
