import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import * as sdk from '../src/editor/document';
import { blankDocument } from '../src/shared/compositionSession';
import { capabilityIndex, queryCapabilities } from '../src/shared/compositionCapabilities';
import { extractDocumentDeclarations } from '../src/shared/compositionDeclarations.mjs';
import { validateDocument } from '../src/shared/documentValidation';
import { documentAssets, shapeImageSource } from '../src/shared/documentAssets';
import { assertWebRenderSupported } from '../src/shared/webRenderSupport';

const declarations = extractDocumentDeclarations(await readFile('src/editor/document.ts', 'utf8'));
const ids = (query: string) => queryCapabilities(query, declarations).map(entry => entry.id);
assert.match(capabilityIndex.find(entry => entry.id === 'masks')!.summary, /Editable element-local linear/);
assert.match(queryCapabilities('masks', declarations)[0].semantics, /makeLinearMask/);
assert.match(queryCapabilities('transforms', declarations)[0].semantics, /Scale is a factor/);
const element = (kind: sdk.ElementKind): sdk.CompositionElement => ({
  id: 'connector', name: 'Connector', kind, parentId: null, visible: true, locked: false,
  inFrame: 0, outFrame: 30, base: sdk.makeBase({ width: 100, height: 40 }), tracks: [],
});
const geometry = { fill: 'none', stroke: '#ffffff', strokeWidth: 4, lineJoin: 'round', lineCap: 'round' } as const;
const open = { ...element('filled-path'), geometryAppearance: geometry, segments: [{ type: 'move', x: 10, y: 20 }, { type: 'line', x: 90, y: 20 }] };
const doc = (elements: unknown[] = [open]): any => ({ ...blankDocument('authoring-check', 'Authoring check'), width: 200, height: 80, duration: 30, background: '#000000', elements });
const validGeometry = () => doc([structuredClone({ ...open, segments: [...open.segments, { type: 'close' }] })]);
const failures: string[] = [];
async function check(name: string, test: () => unknown | Promise<unknown>) {
  try { await test(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error}`); }
}

await check('every composing agent receives typography defaults and a geometry inspection step', async () => {
  const contract = await readFile('agent/composition-contract.md', 'utf8');
  assert.ok(contract.length < 2000, 'Startup guidance stays compact.');
  for (const term of ['textAppearance.alignment', 'visual', 'baseline', 'eddy_get_text_layout', 'glyphBounds', 'lineBaselines', 'Timeless Sans', 'Timeless Serif']) assert.ok(contract.includes(term), `Startup omits ${term}`);
  assert.match(queryCapabilities('text', declarations)[0].semantics, /new text.*visual/i);
  assert.match(queryCapabilities('text', declarations)[0].semantics, /"Timeless Sans".*default for new text/);
});

await check('open filled-path returns a closure correction', () => {
  assert.throws(() => validateDocument(doc()), error => {
    const message = String(error);
    return /elements\[0\].*connector/.test(message) && /segments.*close/.test(message) && /line/.test(message) && /kind.*path/.test(message);
  });
});
await check('known validation causes identify field, value, rule and correction', () => {
  const cases: [string, (document: any) => void, string][] = [
    ['document.version', d => { d.version = 2; }, '2'],
    ['document.name', d => { d.name = ' '; }, 'nonblank'],
    ['document.width', d => { d.width = 16001; }, '16001'],
    ['document.duration', d => { d.duration = 2.5; }, 'integer'],
    ['document.frameOriginX', d => { d.frameOriginX = NaN; }, 'NaN'],
    ['document.sourceRevision', d => { d.sourceRevision = 1.5; }, 'safe integer'],
    ['document.elements', d => { d.elements = null; }, 'array'],
    ['document.elements', d => { d.elements = Array(5001).fill(d.elements[0]); }, '5001'],
    ['document.paths', d => { d.paths = {}; }, 'array'],
    ['paths[0]', d => { d.paths = [null]; }, 'motion path object'],
    ['paths[0]', d => { d.paths = [{ id: 'curve', name: 'Curve', start: { x: 0, y: 'bad' } }]; }, 'start.y'],
    ['elements[0]', d => { d.elements = [null]; }, 'element object'],
    ['.id', d => { d.elements[0].id = ''; }, 'unique'],
    ['elements[1]', d => { d.elements.push(structuredClone(d.elements[0])); }, 'unique'],
    ['.kind', d => { d.elements[0].kind = 'polyline'; }, 'polyline'],
    ['.parentId', d => { delete d.elements[0].parentId; }, 'missing'],
    ['.visible', d => { d.elements[0].visible = 1; }, 'boolean'],
    ['.outFrame', d => { d.elements[0].outFrame = 0; }, 'inFrame (0)'],
    ['.base', d => { delete d.elements[0].base; }, 'makeBase'],
    ['.base.pathProgress', d => { delete d.elements[0].base.pathProgress; }, 'missing'],
    ['.tracks', d => { d.elements[0].tracks = {}; }, 'array'],
    ['.zIndex', d => { d.elements[0].zIndex = Infinity; }, 'Infinity'],
    ['.motionPathId', d => { d.elements[0].motionPathId = 'missing-path'; }, 'document.paths'],
    ['.text', d => { d.elements[0].kind = 'text'; }, 'string'],
    ['.shapeAppearance', d => { d.elements[0].kind = 'shape'; }, 'appearance object'],
    ['.geometryAppearance.fill', d => { d.elements[0].geometryAppearance.fill = null; }, 'string'],
    ['.geometryAppearance.strokeWidth', d => { d.elements[0].geometryAppearance.strokeWidth = '4'; }, 'finite number'],
    ['.imageAppearance.src', d => { Object.assign(d.elements[0], { kind: 'image', imageAppearance: { src: 1, fit: 'cover' } }); }, 'string'],
    ['.imageAppearance.fit', d => { Object.assign(d.elements[0], { kind: 'image', imageAppearance: { src: '/raster.png', fit: 'stretch' } }); }, 'contain or cover'],
    ['.videoAppearance.sourceStartFrame', d => { Object.assign(d.elements[0], { kind: 'video', videoAppearance: { src: '/clip.mp4', fit: 'cover', radius: 0, sourceStartFrame: -1 } }); }, 'nonnegative safe integer'],
    ['.videoAppearance.radius', d => { Object.assign(d.elements[0], { kind: 'video', videoAppearance: { src: '/clip.mp4', fit: 'cover', radius: -1, sourceStartFrame: 0 } }); }, '>= 0'],
    ['.points', d => { d.elements[0].kind = 'polygon'; d.elements[0].points = []; }, '3 points'],
    ['.closed', d => { Object.assign(d.elements[0], { kind: 'polygon', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] }); }, 'true'],
    ['.segments[0].type', d => { d.elements[0].segments[0].type = 'line'; }, 'move'],
    ['.segments[1].x', d => { d.elements[0].segments[1].x = 'bad'; }, 'finite number'],
    ['.segments[1].c1x', d => { d.elements[0].segments[1].type = 'cubic'; }, 'missing'],
    ['.parentId', d => { d.elements[0].parentId = 'absent'; }, 'existing group'],
    ['.parentId', d => { d.elements[0].kind = 'group'; d.elements[0].parentId = 'connector'; }, 'acyclic'],
    ['.parentId', d => { d.elements.push({ ...d.elements[0], id: 'child', parentId: 'connector' }); }, 'non-group'],
    ['.shapeAppearance.fill', d => { Object.assign(d.elements[0], { kind: 'shape', shapeAppearance: { fill: 'var(--image)', borderColor: 'none' } }); }, 'makeImageFill'],
    ['.shapeAppearance.fill', d => { Object.assign(d.elements[0], { kind: 'shape', shapeAppearance: { fill: 'url("bad)', borderColor: 'none' } }); }, 'Invalid asset URL'],
  ];
  for (const [field, mutate, detail] of cases) {
    const document = validGeometry();
    mutate(document);
    assert.throws(() => validateDocument(document), error => {
      const message = String(error);
      assert.ok(message.includes(field) && message.includes(detail), message);
      assert.match(message, /expected|Expected/);
      if (field.startsWith('.')) assert.match(message, /elements\[\d+\] \(id /);
      return true;
    }, field);
  }
  const trackDocument = () => { const document = validGeometry(); document.elements[0].tracks = [{ property: 'x', segments: [sdk.makeTransition('motion', 0, 20, 0, 10)] }]; return document; };
  for (const [field, mutate] of [
    ['property', (t: any) => { t.property = 'missing'; }],
    ['segments', (t: any) => { t.segments = null; }],
    ['segments[0].end', (t: any) => { t.segments[0].end = 0; }],
    ['segments[0].from', (t: any) => { t.segments[0].from = NaN; }],
    ['segments[0].curve', (t: any) => { t.segments[0].curve = [0, 0, 1]; }],
    ['segments[0].curve[1]', (t: any) => { t.segments[0].curve[1] = 'bad'; }],
    ['segments[0].curve[2]', (t: any) => { t.segments[0].curve[2] = 2; }],
  ] as const) {
    const document = trackDocument(); mutate(document.elements[0].tracks[0]);
    assert.throws(() => validateDocument(document), error => String(error).includes(`tracks[0].${field}`) && String(error).includes('expected'));
  }
  const oversized = validGeometry();
  oversized.elements = Array.from({ length: 20 }, (_, index) => ({ ...structuredClone(oversized.elements[0]), id: `large-${index}`, text: 'x'.repeat(50000) }));
  assert.throws(() => validateDocument(oversized), /document.encodedSource: got \d+; expected at most 900000 bytes.*Reduce/);
});
await check('several capability names in one string return their union', () => {
  for (const query of ['geometry paths images masks', 'geometry, paths, images, masks', 'geometry; paths | images\nmasks', 'geometry, paths, images, masks, ']) {
    assert.deepEqual(ids(query), ['geometry', 'images', 'paths', 'masks'], query);
  }
  assert.deepEqual(ids('MotionPathDefinition PathAppearance ImageAppearance'), ['images', 'paths', 'layering', 'media', 'clips']);
  assert.deepEqual(ids('makePathBase makeImageFill'), ['images', 'paths', 'media']);
  for (const entry of capabilityIndex) assert.ok(ids(entry.id).includes(entry.id));
  assert.ok(ids('cubic motion').includes('paths'), 'Keyword phrases retain AND matching.');
  assert.deepEqual(ids(''), capabilityIndex.map(entry => entry.id));
  assert.deepEqual(ids('not-a-capability'), []);
  assert.throws(() => ids('x'.repeat(201)), /200/);
});
await check('static open paths have a discoverable safe default', () => {
  assert.equal(typeof sdk.makePathBase, 'function');
  assert.equal(sdk.makePathBase().pathProgress, 1);
  assert.equal(sdk.makePathBase({ pathProgress: 0 }).pathProgress, 0, 'Draw-on remains explicit.');
  assert.equal(sdk.makeBase().pathProgress, 0, 'Historical defaults remain unchanged.');
  const paths = queryCapabilities('paths', declarations).find(entry => entry.id === 'paths')!;
  assert.ok(paths.declarations.some(value => value.includes('export const makePathBase')));
  assert.match(paths.semantics, /open.*cubic/i);
  assert.match(paths.semantics, /pathProgress.*0.*invisible/i);
});
await check('canonical image fill is discoverable and preserves asset accounting', () => {
  assert.equal(typeof sdk.makeImageFill, 'function');
  const src = '/api/projects/authoring-check/assets/raster';
  const fill = sdk.makeImageFill(src);
  assert.equal(shapeImageSource(fill), src);
  const image = doc([{ ...element('shape'), shapeAppearance: { fill, borderColor: 'transparent', borderWidth: 0, radius: 0 } }]);
  validateDocument(image); assertWebRenderSupported(image);
  documentAssets(image)[0].replace('/api/projects/copied/assets/raster');
  assert.equal(shapeImageSource(image.elements[0].shapeAppearance.fill), '/api/projects/copied/assets/raster');
  for (const bad of ['', 'bad"url', 'bad\\url', 'bad\nurl']) assert.throws(() => sdk.makeImageFill(bad), /source|URL/i);
  assert.ok(queryCapabilities('images', declarations).some(entry => entry.declarations.some(value => value.includes('export const makeImageFill'))));
});
await check('mask discovery names typed linear/radial authoring and deferred resource masks', () => {
  const masks = queryCapabilities('masks', declarations).find(entry => entry.id === 'masks')!;
  assert.match(masks.summary, /Editable element-local linear/);
  assert.match(masks.semantics, /RadialMask is/);
  assert.match(masks.semantics, /Resource masks are deferred/i);
  assert.ok(masks.declarations.some(value => value.includes('export const makeRadialMask')));
  const masked = doc([{ ...element('shape'), shapeAppearance: { fill: '#ffffff', borderColor: 'transparent', borderWidth: 0, radius: 0, maskImage: 'radial-gradient(black, transparent)' } }]);
  validateDocument(masked);
  assert.throws(() => assertWebRenderSupported(masked), /typed linear\/radial mask/);
});
await check('the real authoring compiler resolves both helpers from the SDK', async () => {
  const compiler = await build({ entryPoints: ['src/sites/sourceCompiler.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' });
  let result: any;
  const worker = { onmessage: null as any, postMessage: (value: unknown) => { result = value; } };
  new Function('self', 'process', compiler.outputFiles[0].text)(worker, undefined);
  await worker.onmessage({ data: { files: {
    'sdk/document.ts': await readFile('src/editor/document.ts', 'utf8'),
    'project.ts': `import {makePathBase,makeImageFill} from './sdk/document';
      export const projectDefinition = {createDocument: () => {const document=${JSON.stringify(doc([{ ...element('shape'), shapeAppearance: { fill: 'none', borderColor: 'none', borderWidth: 0, radius: 0 } }]))};
      document.elements[0].base=makePathBase();document.elements[0].shapeAppearance.fill=makeImageFill('/api/projects/authoring-check/assets/raster');return document;}};`,
  } } });
  assert.equal(result.error, undefined);
  validateDocument(result.document); assertWebRenderSupported(result.document);
  assert.equal(result.document.elements[0].base.pathProgress, 1);
  assert.equal(shapeImageSource(result.document.elements[0].shapeAppearance.fill), '/api/projects/authoring-check/assets/raster');
});
assert.deepEqual(failures, [], 'Authoring failures remain.');

// Render the actual document model in a standalone localhost page; no Site or sign-in.
await check('local rendered pixels show static connector and canonical raster fill', async () => {
  const composition = doc([
    { ...element('path'), motionPathId: 'open-cubic', base: sdk.makePathBase({ width: 100, height: 40 }), pathAppearance: { fill: 'none', stroke: '#ffffff', strokeWidth: 4 } },
    { ...element('shape'), id: 'raster', base: sdk.makeBase({ x: 100, width: 100, height: 40 }), shapeAppearance: { fill: sdk.makeImageFill('/raster.png'), borderColor: 'transparent', borderWidth: 0, radius: 0 } },
    { ...element('path'), id: 'historical-zero', motionPathId: 'open-cubic', base: sdk.makeBase({ y: 40, width: 100, height: 40 }), pathAppearance: { fill: 'none', stroke: '#ffffff', strokeWidth: 4 } },
  ]);
  composition.paths = [{ id: 'open-cubic', name: 'Open connector', width: 100, height: 40, start: { x: 10, y: 20 }, control1: { x: 30, y: 20 }, control2: { x: 70, y: 20 }, end: { x: 90, y: 20 } }];
  validateDocument(composition); assertWebRenderSupported(composition);
  const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import {DocumentFrameRenderer} from './src/editor/DocumentRenderer';
    createRoot(document.getElementById('app')).render(<DocumentFrameRenderer composition={${JSON.stringify(composition)}} frame={0} loadAwareImages={false}/>);`, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  let rasterPng: Buffer;
  const server = http.createServer((req, res) => {
    if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bundle.outputFiles[0].text); }
    else if (req.url === '/raster.png') { res.setHeader('Content-Type', 'image/png'); res.end(rasterPng); }
    else { res.setHeader('Content-Type', 'text/html'); res.end('<body style="margin:0"><div id="app"></div><script type="module" src="/bundle.js"></script></body>'); }
  });
  const browser = await openBrowser('chrome', { logLevel: 'error' });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    const png = await page.evaluate("(()=>{const canvas=document.createElement('canvas');canvas.width=2;canvas.height=2;const ctx=canvas.getContext('2d');ctx.fillStyle='#ff0000';ctx.fillRect(0,0,2,2);return canvas.toDataURL('image/png').split(',')[1];})()");
    rasterPng = Buffer.from(png, 'base64');
    await page._client().send('Emulation.setDeviceMetricsOverride', { width: 200, height: 80, deviceScaleFactor: 1, mobile: false });
    await page.goto({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, timeout: 20000 });
    const deadline = Date.now() + 10000;
    while (!await page.evaluate("!!document.querySelector('img')?.complete && !!document.querySelector('img')?.naturalWidth")) {
      if (Date.now() > deadline) throw new Error('Local raster did not load.');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const screenshot = await page._client().send('Page.captureScreenshot', { format: 'png' });
    const pixels = await page.evaluate(`(async()=>{const image=new Image();image.src=${JSON.stringify('data:image/png;base64,' + screenshot.value.data)};await image.decode();const canvas=document.createElement('canvas');canvas.width=200;canvas.height=80;const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);return [[50,20],[150,20],[50,60]].map(([x,y])=>Array.from(ctx.getImageData(x,y,1,1).data).slice(0,3));})()`);
    assert.deepEqual(pixels, [[255, 255, 255], [255, 0, 0], [0, 0, 0]], 'Visible static path/raster; historical zero path still hidden.');
  } finally { await browser.close({ silent: true }); await new Promise<void>(resolve => server.close(() => resolve())); }
});
assert.deepEqual(failures, []);
