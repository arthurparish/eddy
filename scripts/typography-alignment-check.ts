import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { blankDocument, sourceForDocument } from '../src/shared/compositionSession';
import { makeBase, makeTextAnimation, makeTransition, type CompositionElement } from '../src/editor/document';
import { validateDocument } from '../src/shared/documentValidation';
import { canFitContentSize } from '../src/editor/contentSize';
import { webRendererPlugin } from './web-renderer-source';

const element: CompositionElement = { id: 'title', name: 'Title', kind: 'text', parentId: null, visible: true, locked: false, inFrame: 0, outFrame: 90,
  base: makeBase({ x: 150, y: 120, width: 500, height: 200, fontSize: 80 }), tracks: [], text: 'gy',
  textAppearance: { fontFamily: 'Hanken Grotesk', fontWeight: 600, lineHeight: 1.05, textAlign: 'center', color: '#fff', italic: false } };
const composition = { ...blankDocument('alignment-check', 'Alignment'), width: 800, height: 500, duration: 90, background: '#000', elements: [element] };
const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
 import React from 'react'; import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';
 import {Player} from '@remotion/player'; import {DocumentRenderer} from './src/editor/DocumentRenderer';
 import {renderStillOnWeb} from '@remotion/web-renderer';
 export {measureTextLayout} from './src/editor/textLayout';
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host),player=React.createRef();
 const paint=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
 export async function preview(doc,frame){flushSync(()=>root.render(<Player ref={player} component={DocumentRenderer} inputProps={{composition:doc}} durationInFrames={doc.duration} fps={30} compositionWidth={800} compositionHeight={500} style={{width:800,height:500}}/>));await paint();player.current.seekTo(frame);await paint();
   const deadline=Date.now()+5000;while(host.querySelector('[data-text-alignment-ready="false"],[data-text-ready="false"]')){if(Date.now()>deadline)throw Error('Typography did not become ready');await paint();}await paint();}
 export async function still(doc,frame){const result=await renderStillOnWeb({composition:{id:'alignment',component:DocumentRenderer,width:800,height:500,fps:30,durationInFrames:doc.duration,defaultProps:{composition:doc}},inputProps:{composition:doc},frame});return Array.from(new Uint8Array(await (await result.blob({format:'png'})).arrayBuffer()));}
 export async function pixels(url){const image=new Image();image.src=url;await image.decode();const canvas=document.createElement('canvas');canvas.width=800;canvas.height=500;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);const data=ctx.getImageData(0,0,800,500).data;let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;for(let y=0;y<500;y++)for(let x=0;x<800;x++){const i=(y*800+x)*4;if(data[i]>32&&data[i+1]>32&&data[i+2]>32){left=Math.min(left,x);right=Math.max(right,x+1);top=Math.min(top,y);bottom=Math.max(bottom,y+1);}}return right===-Infinity?null:{x:left,y:top,width:right-left,height:bottom-top};}
` }, define: { 'process.env.NODE_ENV': '"production"' }, plugins: [webRendererPlugin], jsx: 'automatic', bundle: true, write: false, format: 'iife', globalName: 'alignmentCheck' });
const server = http.createServer((_request, response) => { response.setHeader('Content-Type', 'text/html'); response.end('<html><body></body></html>'); });
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await openBrowser('chrome', { logLevel: 'error' });
let cases = 0;
try {
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.setViewport({ width: 800, height: 500, deviceScaleFactor: 1 });
  await page.goto({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, timeout: 30000 });
  await page.evaluate(bundle.outputFiles![0].text + '\nwindow.alignmentCheck=alignmentCheck;document.body.style.margin="0";');
  const font = (await readFile('src/assets/hanken-grotesk-latin.woff2')).toString('base64');
  await page.evaluate(`(async()=>{const f=new FontFace('Hanken Grotesk','url(data:font/woff2;base64,${font})',{weight:'100 900'});await f.load();document.fonts.add(f);})()`);
  const metadata = async (item: CompositionElement, frame = 0): Promise<any> => (await page.evaluate(`alignmentCheck.measureTextLayout(${JSON.stringify({ ...composition, elements: [item] })},${frame},['title'])`))[0];
  const preview = async (item: CompositionElement, frame = 0) => {
    await page.evaluate(`alignmentCheck.preview(${JSON.stringify({ ...composition, elements: [item] })},${frame})`);
    const shot = await page._client().send('Page.captureScreenshot', { format: 'png' });
    return { png: shot.value.data, bounds: await page.evaluate(`alignmentCheck.pixels(${JSON.stringify('data:image/png;base64,' + shot.value.data)})`) as any };
  };
  const close = (actual: number, expected: number, message: string, tolerance = 1.5) => assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} vs ${expected}`);
  for (const text of ['gy', 'Ágj', 'Typography', 'HELLO', 'A\n\nB', 'Choose the format you need.', ' leading  ', 'A\tB', 'office fi', 'مرحبا', 'Hi 😀']) {
    for (const textAlign of ['left', 'center', 'right'] as const) {
      const item: CompositionElement = { ...element, text, base: { ...element.base, letterSpacing: text === 'HELLO' ? 16 : 0, width: text.includes('Choose') ? 350 : 500 }, textAppearance: { ...element.textAppearance!, alignment: 'visual', textAlign } };
      const measured = await metadata(item), painted = (await preview(item)).bounds;
      assert.ok(painted && measured.glyphBounds, text);
      for (const key of ['x','y'] as const) close(painted[key] - item.base[key], measured.glyphBounds[key], `${text}/${textAlign} glyph ${key}`);
      for (const key of ['width','height'] as const) close(painted[key], measured.glyphBounds[key], `${text}/${textAlign} glyph ${key}`, 2);
      close(painted.y + painted.height / 2, item.base.y + item.base.height / 2, `${text}/${textAlign} visual Y`);
      const anchor = { left: 0, center: 0.5, right: 1 }[textAlign];
      close(painted.x + painted.width * anchor, item.base.x + item.base.width * anchor, `${text}/${textAlign} visual X`);
      cases++;
    }
  }
  for (const text of ['gy', 'HELLO', 'A\n\nB', '\nA', '']) {
    const item: CompositionElement = { ...element, text, textAppearance: { ...element.textAppearance!, alignment: 'baseline', baseline: 70 } };
    const measured = await metadata(item);
    if (text) close(measured.lineBaselines[0], 70, 'First baseline is the explicit anchor', 0.01);
    else { assert.equal(measured.glyphBounds, null); assert.deepEqual(measured.lineBaselines, []); }
    const painted = (await preview(item)).bounds;
    if (painted) close(painted.y - item.base.y, measured.glyphBounds.y, 'Baseline preview matches metadata');
    validateDocument({ ...composition, elements: [item] });
    assert.equal(canFitContentSize(item), false, 'Fit cannot silently move an explicit anchor');
  }
  const legacy = await preview(element), explicit = await preview({ ...element, textAppearance: { ...element.textAppearance!, alignment: 'layout' } });
  assert.equal(explicit.png, legacy.png, 'Omitted and explicit layout alignment have identical pixels');
  assert.equal(await page.evaluate("document.querySelectorAll('[data-text-alignment-ready]').length"), 0, 'Legacy rendering has no new wrapper');
  const noInk = await metadata({ ...element, text: '  \n  ', textAppearance: { ...element.textAppearance!, alignment: 'visual' } });
  assert.equal(noInk.glyphBounds, null); assert.deepEqual(noInk.alignmentOffset, { x: 0, y: 0 });
  for (const appearance of [{ alignment: 'invalid' }, { alignment: 'baseline' }, { alignment: 'baseline', baseline: NaN }]) {
    assert.throws(() => validateDocument({ ...composition, elements: [{ ...element, textAppearance: { ...element.textAppearance, ...appearance } }] }), /textAppearance/);
  }
  const aligned: CompositionElement = { ...element, textAppearance: { ...element.textAppearance!, alignment: 'visual' } };
  for (const item of [aligned, { ...aligned, textAppearance: { ...aligned.textAppearance!, alignment: 'baseline' as const, baseline: 80 } },
    { ...aligned, textAnimation: { ...makeTextAnimation('stagger', 0), fromX: 0, fromY: 0, fromScale: 1, fromRotation: 0, fromOpacity: 1 } },
    { ...aligned, textCues: [{ frame: 30, text: 'Typography' }], tracks: [{ property: 'fontSize' as const, segments: [makeTransition('size', 0, 60, 80, 95)] }] }]) {
    for (const frame of [0, 45, 89]) {
      const painted = await preview(item, frame), bytes: any = await page.evaluate(`alignmentCheck.still(${JSON.stringify({ ...composition, elements: [item] })},${frame})`);
      const bounds: any = await page.evaluate(`alignmentCheck.pixels(${JSON.stringify('data:image/png;base64,' + Buffer.from(bytes).toString('base64'))})`);
      assert.deepEqual(bounds, painted.bounds, 'Native preview and real PNG export agree at frame ' + frame + ' / ' + JSON.stringify({ animation: item.textAnimation?.mode, cues: !!item.textCues, alignment: item.textAppearance?.alignment }));
    }
  }
  const restored = JSON.parse(sourceForDocument({ ...composition, elements: [aligned] })['baseline.json']);
  assert.equal(restored.elements[0].textAppearance.alignment, 'visual');
  assert.equal(await page.evaluate("document.querySelectorAll('[style*=\"-100000px\"]').length"), 0, 'No measurement hosts remain');
  console.log(`PASS typography alignment: ${cases} glyph/pixel cases, baseline anchors, legacy pixel identity, tracking/wrapping/whitespace, validation, source persistence and native/PNG animation/cue parity`);
} finally { await browser.close({ silent: true }); await new Promise<void>(resolve => server.close(() => resolve())); }
