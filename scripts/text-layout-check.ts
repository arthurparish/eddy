import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { blankDocument } from '../src/shared/compositionSession';
import { makeBase, makeTransition, makeTextAnimation, type CompositionElement } from '../src/editor/document';
import { textLayoutElements, textLayoutResult, validateTextMeasurements } from '../src/shared/textLayout';

const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export {measureTextLayout} from './src/editor/textLayout';
  import {createElement} from 'react';
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {DocumentFrameRenderer} from './src/editor/DocumentRenderer';
  import {AnimatedText} from './src/editor/AnimatedText';
  const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
  export function paint(composition,element,frame) {
    if(element.textAnimation?.enabled && element.textAnimation.mode!=='counter') {
      const a=element.textAppearance,b=element.base;
      flushSync(()=>root.render(createElement('div',{'data-composition-id':element.id,style:{position:'absolute',width:b.width,height:b.height,display:'flex',alignItems:'center',justifyContent:a.textAlign==='left'?'flex-start':a.textAlign==='right'?'flex-end':'center',fontFamily:a.fontFamily,fontSize:b.fontSize,fontWeight:a.fontWeight,lineHeight:a.lineHeight,whiteSpace:'pre-wrap',textAlign:a.textAlign}},createElement(AnimatedText,{element,frame,width:b.width,height:b.height,fontSize:b.fontSize,letterSpacing:b.letterSpacing}))));
    } else flushSync(()=>root.render(createElement(DocumentFrameRenderer,{composition:{...composition,elements:[element]},frame,interactive:true,loadAwareImages:false})));
    const node=host.querySelector('[data-composition-id]'),box=node.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(node);
    if(element.textAnimation?.enabled && element.textAnimation.mode!=='counter')range.selectNodeContents(node.querySelector('[data-text-ready] > span'));
    const rect=range.getBoundingClientRect();return {x:rect.x-box.x,y:rect.y-box.y,width:rect.width,height:rect.height};
  }
` }, define: { 'process.env.NODE_ENV': '"production"' }, jsx: 'automatic', bundle: true, write: false, format: 'iife', globalName: 'textLayoutCheck' });
const browser = await openBrowser('chrome', { logLevel: 'error' });
try {
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.goto({ url: 'about:blank', timeout: 30000 });
  await page.evaluate(bundle.outputFiles![0].text + '\nwindow.textLayoutCheck=textLayoutCheck;');
  const element: CompositionElement = { id: 'text', name: 'Text', kind: 'text', parentId: null, visible: true, locked: false, inFrame: 0, outFrame: 90,
    base: makeBase({ x: 321, y: 177, width: 285, height: 175, fontSize: 42 }), tracks: [], text: 'Choose the\nformat you need.',
    textAppearance: { fontFamily: 'Arial', fontWeight: 700, lineHeight: 1.08, textAlign: 'left', color: '#fff', italic: false } };
  const composition = { ...blankDocument('layout-check', 'Layout check'), duration: 90, elements: [element] };
  const measure = (doc = composition, frame = 0, ids = ['text']) => page.evaluate(`textLayoutCheck.measureTextLayout(${JSON.stringify(doc)},${frame},${JSON.stringify(ids)})`);
  const before = JSON.stringify(composition);
  for (const alignment of ['left', 'center', 'right'] as const) {
    for (const text of ['Choose the\nformat you need.', 'One line', 'A\n\nB', '', 'LongUnbrokenProductName']) for (const choreography of [false, true]) {
      const item = { ...element, text, textAppearance: { ...element.textAppearance!, textAlign: alignment }, ...(choreography ? { textAnimation: makeTextAnimation('stagger', 0) } : {}) }, doc = { ...composition, elements: [item] };
      const [measured]: any = await measure(doc);
      if (!text) { assert.equal(measured.textBounds, null); continue; }
      const native: any = await page.evaluate(`textLayoutCheck.paint(${JSON.stringify(doc)},${JSON.stringify(item)},0)`);
      for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(native[key] - measured.textBounds[key]) < 0.1, JSON.stringify({ alignment, text, native, measured }));
    }
  }
  const [wrapped]: any = await measure();
  assert.ok(Array.isArray(wrapped.lineBaselines), 'Typography tool must expose alphabetic baselines.');
  assert.ok(wrapped.glyphBounds?.height > 0, 'Typography tool must expose painted-glyph bounds.');
  assert.equal(wrapped.lineCount, 3, 'Report actual soft wrapping without treating it as a design error.');
  assert.ok(wrapped.textBounds.y > 0, 'Report the actual centring offset inside the authored box.');
  const [many]: any = await measure({ ...composition, elements: [{ ...element, text: 'Line\n'.repeat(200) }] });
  assert.equal(many.lineRects.length, 128); assert.ok(many.lineCount > 128); assert.equal(many.truncated, true);
  assert.equal(many.lineBaselines.length, 128); assert.equal(many.lineGlyphBounds.length, 128);
  assert.ok(many.glyphBounds.y + many.glyphBounds.height > many.lineGlyphBounds.at(-1).y + many.lineGlyphBounds.at(-1).height, 'Aggregate glyph bounds include truncated lines.');
  const animated = { ...element, tracks: [{ property: 'fontSize' as const, segments: [makeTransition('size', 0, 89, 42, 60)] }], textCues: [{ frame: 45, text: 'Changed copy' }] };
  const [atStart]: any = await measure({ ...composition, elements: [animated] }, 0), [atEnd]: any = await measure({ ...composition, elements: [animated] }, 89);
  assert.notDeepEqual(atStart.textBounds, atEnd.textBounds, 'Frame-specific text cues and typography are measured.');
  const staggered = { ...element, textAnimation: makeTextAnimation('stagger', 0) };
  assert.deepEqual(await measure({ ...composition, elements: [staggered] }, 0), await measure(), 'Choreography is explicitly separate from full text layout.');
  const parent = { ...element, id: 'parent', kind: 'group' as const, text: undefined, textAppearance: undefined, base: makeBase({ x: 100, y: 200, width: 800, height: 600, rotation: 23, scaleX: 1.5 }), outFrame: 70 };
  const grouped = { ...composition, frameOriginX: 20, frameOriginY: 30, elements: [parent, { ...element, parentId: 'parent' }] };
  const result = textLayoutResult(grouped, 0, ['text'], await measure(grouped));
  assert.equal(result.elements[0].box.x, 321); assert.equal(result.elements[0].parentChain[0].box.x, 100);
  assert.equal(result.elements[0].parentChain[0].transform.rotation, 23); assert.equal(result.elements[0].parentChain[0].transform.scaleX, 1.5);
  assert.equal(result.composition.frameOriginX, 20); assert.equal(result.elements[0].typography.verticalAlign, 'center');
  assert.equal(result.elements[0].activeRange.outFrame, 70);
  assert.deepEqual(result.elements[0].textBounds, wrapped.textBounds, 'Parent transforms do not contaminate element-local typography measurements.');
  assert.equal(JSON.stringify(composition), before, 'Metadata never changes authored content.');
  assert.equal(await page.evaluate("document.querySelectorAll('[style*=\"-100000px\"]').length"), 0, 'Measurement leaves no editor controls, overlays or retained measurement hosts.');
  for (const ids of [[], ['text', 'text'], ['missing'], ['parent'], Array(9).fill('text')]) assert.throws(() => textLayoutElements(grouped, 0, ids));
  assert.throws(() => textLayoutElements(composition, 90, ['text']));
  assert.throws(() => validateTextMeasurements([{ ...wrapped, elementId: 'other' }], ['text']));
  assert.throws(() => validateTextMeasurements([{ ...wrapped, textBounds: { x: NaN, y: 0, width: 1, height: 1 } }], ['text']));
  for (const change of [{ lineBaselines: [NaN] }, { lineGlyphBounds: [] }, { glyphBounds: { x: 0, y: 0, width: -1, height: 1 } }, { alignmentOffset: { x: 0, y: Infinity } }]) assert.throws(() => validateTextMeasurements([{ ...wrapped, ...change }], ['text']));
  console.log('PASS text layout metadata: native renderer bounds for all alignments, wrapping, empty lines, truncation, frame-specific typography, parent/frame-origin context and unchanged document/UI');
} finally { await browser.close({ silent: true }); }
