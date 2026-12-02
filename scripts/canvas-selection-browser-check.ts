import assert from 'node:assert/strict';
// @ts-ignore Shared editor-shell helpers.
import { menuItem, dialogOpen, closeDialog } from './editor-ui.mjs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { openEddyBrowser } from './eddy-browser.mjs';
import { makeBase, makeLinearMask, makePerspective, makeTransition, type CompositionDocument } from '../src/editor/document';
import { mediaPreviewPlugin } from './media-preview-source';
import sharp from 'sharp';
import { videoFixture } from './video-fixture';

const testCase = process.argv.find(arg => arg.startsWith('--case='))?.slice(7) ?? 'all';
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-canvas-selection-'));
const video = await readFile(await videoFixture(root));

const fixture: CompositionDocument = {
  version: 1, id: 'canvas-selection', name: 'Canvas selection', presetName: '', width: 320, height: 180,
  fps: 30, duration: 60, frameOriginX: 0, frameOriginY: 0, background: '#000000',
  elements: ['rectangle', 'ellipse'].map((id, index) => ({
    id, name: id, kind: 'shape', parentId: null, visible: true, locked: false, inFrame: 0, outFrame: 60,
    base: makeBase({ x: 40 + index * 140, y: 40, width: 80, height: 60 }), tracks: [],
    shapeAppearance: { fill: '#ffffff', borderColor: 'transparent', borderWidth: 0, radius: 0, ellipse: index === 1 },
  })),
};
const { shapeAppearance: _paint, ...groupTemplate } = fixture.elements[0];
const bundle = await build({ stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {App} from './src/App';import {validateDocument} from './src/shared/documentValidation';
  window.editor=React.createRef();const initial=${JSON.stringify(fixture)};validateDocument(initial);
  function Harness(){const [document,setDocument]=React.useState(initial);const [key,setKey]=React.useState(0);window.load=d=>{validateDocument(d);setDocument(d);setKey(k=>k+1)};
  const noop=()=>{};return <App key={key} workspaceId="canvas-selection" previewHandle={window.editor} server={{initialWorkspace:{document,workspaceRevision:1,sourceRevision:1,committedRevision:1,workingRevision:1,currentRunId:null,workingDirty:false},userId:'local',readOnly:false,onExit:noop,onLockLost:noop,onWorkspaceRevisionChange:noop,onSaveStateChange:noop,onNewProject:noop,onCompose:noop,onSaveVersion:noop,onImportProject:noop,onExportMp4:noop,onShowHistory:noop,onShowAgentRuns:noop,uploadImage:async()=>''}}/>}
  createRoot(document.getElementById('app')).render(<Harness/>);`, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', jsx: 'automatic', plugins: [mediaPreviewPlugin], define: { 'process.env.NODE_ENV': '"production"' } });
const css = (await readFile('src/styles.css', 'utf8') + await readFile('src/sites/sites.css', 'utf8')).replace(/^@import.*$/gm, '');
const server = http.createServer((req, res) => {
  if (req.url === '/fixture.mp4') { res.setHeader('Content-Type', 'video/mp4'); res.end(video); }
  else if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bundle.outputFiles[0].text); }
  else if (req.url === '/style.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
  else { res.setHeader('Content-Type', 'text/html'); res.end('<html><head><link rel="stylesheet" href="/style.css"></head><body><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>'); }
});
const browser = await openEddyBrowser({ logLevel: 'error' });
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.goto({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, timeout: 20_000 });
  const wait = async (expression: string) => { const end = Date.now() + 10_000; while (!await page.evaluate(expression)) { if (Date.now() > end) throw new Error('Timed out: ' + expression); await new Promise(resolve => setTimeout(resolve, 25)); } };
  const paint = () => page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  const feedbackPixels = async () => {
    const clip = await page.evaluate('(()=>{const r=document.querySelector(".preview-fit").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};})()');
    const shot = await page._client().send('Page.captureScreenshot', { format: 'png', clip });
    const { data, info } = await sharp(Buffer.from(shot.value.data, 'base64')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let selected = 0, highlighted = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      if (data[i] < 150 && data[i + 1] > 180 && data[i + 2] > 160) selected++;
      if (data[i] > 220 && data[i + 1] > 200 && data[i + 2] < 160) highlighted++;
    }
    return { selected, highlighted };
  };
  const selected = () => page.evaluate("[...document.querySelectorAll('[data-element-row].is-expanded')].map(row=>row.dataset.elementId).sort()");
  const tap = async (id: string, modifiers = 0) => {
    const p = await page.evaluate(`(()=>{const r=document.querySelector('.preview-fit [data-composition-id="${id}"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await page._client().send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: 'left', clickCount: 1, modifiers });
    await page._client().send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button: 'left', clickCount: 1, modifiers });
    await paint();
  };
  await wait('!!window.editor?.current&&!!document.querySelector(".preview-fit [data-composition-id=ellipse]")');
  await tap('rectangle');
  assert.deepEqual(await selected(), ['rectangle'], 'A canvas click selects the rectangle.');
  await tap('ellipse', 8);
  assert.deepEqual(await selected(), ['ellipse', 'rectangle'], 'Shift-click adds exactly once.');
  await tap('rectangle', 8);
  assert.deepEqual(await selected(), ['ellipse'], 'Shift-click toggles exactly once.');
  console.log('PASS canvas click and additive selection');
  if (testCase !== 'projective') for (const id of ['rectangle', 'ellipse']) {
    await page.evaluate(`document.querySelector('[data-element-id="${id}"] .timeline-flash').click()`);
    await paint();
    assert.equal(await page.evaluate(`!!document.querySelector('.preview-fit [data-preview-feedback-id="${id}"].is-preview-highlighted')`), true, `Flash visibly animates ${id}.`);
    assert.deepEqual(await selected(), ['ellipse'], 'Flash preserves the current selection.');
    assert.equal(await page.evaluate('window.editor.current.player.getCurrentFrame()'), 0, 'Flash preserves the current frame.');
  }
  assert.deepEqual(await page.evaluate('window.editor.current.document'), fixture, 'Selection and Flash do not change the document.');
  if (testCase !== 'projective') console.log('PASS Flash for rectangles and ellipses without changing selection, frame or document');
  if (testCase !== 'projective') {
    await wait('!document.querySelector(".is-preview-highlighted")');
    await page.evaluate('document.querySelector("[data-element-id=ellipse] .timeline-flash").click()');
    await new Promise(resolve => setTimeout(resolve, 650));
    await page.evaluate('document.querySelector("[data-element-id=ellipse] .timeline-flash").click()');
    await new Promise(resolve => setTimeout(resolve, 650));
    assert.equal(await page.evaluate('!!document.querySelector(".is-preview-highlighted")'), true, 'A repeated Flash gets its full duration instead of the first timer clearing it.');
    await wait('!document.querySelector(".is-preview-highlighted")');
    console.log('PASS repeated Flash duration');
  }
  if (testCase !== 'flash') {
    const projected: CompositionDocument = { ...fixture, elements: [
      { ...groupTemplate, id: 'plane', name: 'Plane', kind: 'group', base: makeBase({ width: 320, height: 180 }), perspective: makePerspective(320, 180) },
      ...fixture.elements.map(element => element.id === 'rectangle' ? { ...element, parentId: 'plane' } : element),
    ] };
    await page.evaluate(`window.load(${JSON.stringify(projected)})`);
    await wait('!!document.querySelector(".preview-fit canvas[data-projective-ready=true]")');
    await paint();
    const pixels = () => page.evaluate('document.querySelector(".preview-fit canvas[data-projective-ready=true]").toDataURL()');
    const before = await pixels();
    await tap('ellipse');
    assert.deepEqual(await selected(), ['ellipse'], 'A canvas click still selects when the composition contains Corner Pin.');
    await paint();
    assert.ok((await feedbackPixels()).selected > 100, 'Selection feedback is visibly painted over a scene rendered through Corner Pin.');
    assert.equal(await pixels() === before, true, 'Selection feedback leaves the captured composition pixels unchanged.');
    await page.evaluate('document.querySelector("[data-element-id=rectangle] .timeline-flash").click()');
    await paint();
    assert.ok((await feedbackPixels()).highlighted > 100, 'Flash is visibly painted on a Corner Pin object.');
    await tap('rectangle');
    assert.deepEqual(await selected(), ['plane'], 'Corner Pin hit testing selects the projected object boundary.');
    assert.deepEqual(await page.evaluate('window.editor.current.document'), projected);
    await wait('!document.querySelector(".is-preview-highlighted")');
    for (const [width, height] of [[1366, 768], [1440, 900], [1920, 1080]]) {
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
      await paint();
      assert.ok((await feedbackPixels()).selected > 100, `Corner Pin selection remains visible at ${width} × ${height}.`);
    }
    if (process.env.EDDY_SELECTION_OUTPUT) {
      const shot = await page._client().send('Page.captureScreenshot', { format: 'png' });
      await writeFile(path.join(process.env.EDDY_SELECTION_OUTPUT, 'corner-pin-selection.png'), Buffer.from(shot.value.data, 'base64'));
    }
    console.log('PASS Corner Pin scene click selection and visible feedback');
  }
  {
    const document: CompositionDocument = { ...fixture, elements: [
      { ...groupTemplate, id: 'video', name: 'Video', kind: 'video',
        videoAppearance: { src: '/fixture.mp4', fit: 'cover', sourceStartFrame: 0, radius: 0 } },
    ] };
    await page.evaluate(`window.load(${JSON.stringify(document)})`);
    await wait('!!document.querySelector(".preview-fit [data-composition-id=video]")');
    await wait(`!!document.querySelector('.preview-fit [data-media-target][data-media-frame="0"]')`);
    await tap('video');
    assert.deepEqual(await selected(), ['video'], 'Video can be selected through the canvas.');
    await page.evaluate('document.querySelector("[data-element-id=video] .timeline-flash").click()');
    await paint();
    assert.ok((await feedbackPixels()).highlighted > 100, 'Video Flash visibly highlights the video bounds.');
    assert.equal(await page.evaluate('document.querySelectorAll("[data-media-target]").length'), 1, 'Feedback and hit testing do not create additional video decoders.');
    assert.deepEqual(await page.evaluate('window.editor.current.document'), document);
  }
  console.log('PASS video selection and Flash with one media renderer');
  const grouped: CompositionDocument = { ...fixture, elements: [
    { ...groupTemplate, id: 'scene', name: 'Scene', kind: 'group', base: makeBase({ width: 320, height: 180 }), tracks: [{ property: 'opacity', segments: [makeTransition('scene-fade', 50, 59, 1, 0)] }] },
    { ...groupTemplate, id: 'masked-object', name: 'Object frame', kind: 'group', parentId: 'scene', perspective: makePerspective(80, 60) },
    { ...groupTemplate, id: 'artwork', name: 'Artwork', kind: 'group', parentId: 'masked-object', base: makeBase({ width: 80, height: 60 }) },
    { ...fixture.elements[0], id: 'painted-child', name: 'Painted child', parentId: 'artwork', base: makeBase({ width: 80, height: 60 }), mask: makeLinearMask(80, 60) },
    { ...groupTemplate, id: 'motion-object', name: 'Motion object', kind: 'group', parentId: 'scene', base: fixture.elements[1].base, tracks: [{ property: 'x', segments: [makeTransition('object-motion', 0, 59, 180, 180)] }] },
    { ...fixture.elements[1], id: 'motion-child', name: 'Motion child', parentId: 'motion-object', base: makeBase({ width: 80, height: 60 }) },
  ] };
  await page.evaluate(`window.load(${JSON.stringify(grouped)})`);
  await wait('!!document.querySelector(".preview-fit [data-composition-id=painted-child]")&&!!document.querySelector(".preview-fit canvas[data-projective-ready=true]")');
  await page.evaluate('document.querySelector("[data-element-id=scene] .timeline-disclosure").click()');
  await paint();
  await tap('painted-child');
  assert.deepEqual(await selected(), ['masked-object'], 'Canvas selection stops at the projected object boundary instead of selecting its deepest painted child.');
  assert.equal(await page.evaluate('document.querySelector("[data-element-id=scene] .timeline-disclosure").getAttribute("aria-expanded")'), 'true', 'Canvas selection reveals the chosen object in a collapsed timeline.');
  assert.equal(await page.evaluate('document.querySelector("#selection-tab").getAttribute("aria-selected")'), 'true');
  await tap('painted-child', 1);
  assert.deepEqual(await selected(), ['painted-child'], 'Alt-click explicitly selects the painted child.');
  for (const id of ['artwork', 'masked-object', 'scene']) {
    await page.evaluate(`document.querySelector('.action-menu-trigger[aria-label="Object actions"]').click()`);
    await paint();
    await page.evaluate(`(()=>{const menu=document.querySelector('.action-menu[aria-label="Object actions"]');[...menu.querySelectorAll('button')].find(button=>button.textContent==='Jump to parent').click();})()`);
    await paint();
    assert.deepEqual(await selected(), [id], 'Jump to parent moves up exactly one level.');
  }
  await page.evaluate(`document.querySelector('.action-menu-trigger[aria-label="Object actions"]').click()`);
  await paint();
  assert.equal(await page.evaluate(`(()=>{const menu=document.querySelector('.action-menu[aria-label="Object actions"]');return [...menu.querySelectorAll('button')].find(button=>button.textContent==='Jump to parent').disabled;})()`), true, 'Root objects have no parent to jump to.');
  await page.evaluate(`document.querySelector('.action-menu-trigger[aria-label="Object actions"]').click()`);
  assert.equal(await page.evaluate('window.editor.current.player.getCurrentFrame()'), 0, 'Parent navigation does not move the playhead.');
  assert.deepEqual(await page.evaluate('window.editor.current.document'), grouped, 'Parent navigation does not author changes.');
  await tap('painted-child', 1);
  console.log('PASS timeline Jump to parent through nested groups, with root disabled and unchanged frame/document');
  if (process.env.EDDY_SELECTION_OUTPUT) {
    const shot = await page._client().send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(process.env.EDDY_SELECTION_OUTPUT, 'object-hierarchy.png'), Buffer.from(shot.value.data, 'base64'));
  }
  await page.evaluate(`document.querySelector('[aria-label="Object hierarchy"] button[data-select-element=masked-object]').click()`);
  await paint();
  assert.deepEqual(await selected(), ['masked-object'], 'The hierarchy can select a parent without finding it in the timeline.');
  await tap('motion-child');
  assert.deepEqual(await selected(), ['motion-object'], 'Canvas selection finds the group that owns spatial animation.');
  await tap('painted-child', 8);
  assert.deepEqual(await selected(), ['masked-object', 'motion-object'], 'Shift-click adds the visual owner instead of the child.');
  assert.deepEqual(await page.evaluate('window.editor.current.document'), grouped);
  console.log('PASS projected object and motion owner selection, explicit masked child selection and hierarchy navigation');
  const transparent: CompositionDocument = { ...grouped, elements: grouped.elements.map(element => element.id === 'masked-object'
    ? { ...element, base: { ...element.base, opacity: 0 } } : element) };
  await page.evaluate(`window.load(${JSON.stringify(transparent)})`);
  await wait('!!document.querySelector("[data-element-id=masked-object] .timeline-flash")');
  await page.evaluate('document.querySelector("[data-element-id=painted-child] .timeline-flash").click()');
  await paint();
  assert.ok((await feedbackPixels()).highlighted > 100, 'Flash identifies the bounds even when opacity or a mask removes the object paint.');
  assert.deepEqual(await selected(), [], 'Flashing an unpainted object does not select it.');
  assert.equal(await page.evaluate('window.editor.current.player.getCurrentFrame()'), 0);
  assert.deepEqual(await page.evaluate('window.editor.current.document'), transparent);
  await page.evaluate('document.querySelector("[data-element-id=scene] .timeline-flash").click()');
  await paint();
  assert.ok((await feedbackPixels()).highlighted > 100, 'The bounds of a full-canvas group still produce a visible Flash.');
  for (const [name, change] of [['hidden', { visible: false }], ['inactive', { inFrame: 20, outFrame: 40 }]] as const) {
    const document: CompositionDocument = { ...transparent, elements: transparent.elements.map(element => element.id === 'scene' ? { ...element, ...change } : element) };
    await page.evaluate(`window.load(${JSON.stringify(document)})`);
    await wait('!!document.querySelector("[data-element-id=masked-object] .timeline-flash")');
    await page.evaluate('document.querySelector("[data-element-id=painted-child] .timeline-flash").click()');
    await paint();
    assert.ok((await feedbackPixels()).highlighted > 100, `Flash still locates an object through a ${name} parent.`);
    assert.equal(await page.evaluate('window.editor.current.player.getCurrentFrame()'), 0);
    assert.deepEqual(await page.evaluate('window.editor.current.document'), document);
  }
  console.log('PASS paint-independent Flash for invisible objects and full-canvas groups');
} finally {
  await browser.close({ silent: true });
  await new Promise<void>(resolve => server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
}
