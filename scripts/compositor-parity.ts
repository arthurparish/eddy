import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { mediaPreviewPlugin } from './media-preview-source';
import { openBrowser } from '@remotion/renderer';
import { blankDocument } from '../src/shared/compositionSession';
import { assertWebRenderSupported } from '../src/shared/webRenderSupport';
import { makeBase, makeLinearMask, makeTransition, type CompositionDocument, type CompositionElement } from '../src/editor/document';
import { exec, ffmpeg, videoFixture } from './video-fixture';
import { isNativeVideoPaintHistory, qualifyNativeCanvasPaint } from './native-canvas-paint';
import { effectsFixtures } from './effects-fixtures';
import { radialMaskFixtures } from './radial-mask-fixtures';
import { blendFixtures } from './blend-fixtures';

// Dedicated qualification, deliberately outside the normal regression suite.
// Run from repo root: node --import tsx scripts/compositor-parity.ts
// Exit 2 = observed parity failure; exit 1 = harness error; exit 0 = selected cases pass.
const W = 320, H = 240;
const option = (name: string) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const root = path.resolve(option('output') ?? `.cache/compositor-parity/${Date.now()}`);
const selected = option('cases')?.split(',');
const noMp4 = process.argv.includes('--no-mp4');
const instrument = !process.argv.includes('--no-instrument');
const maskRegressions = process.argv.includes('--mask-regressions');
const typedMasks = process.argv.includes('--typed-masks');
const effects = process.argv.includes('--effects');
const radialMasks = process.argv.includes('--radial-masks');
const blends = process.argv.includes('--blends');
assert.ok(!typedMasks || !maskRegressions, 'Typed feature and legacy stress fixtures are separate suites');
await mkdir(root, { recursive: true });
const sourceVideo = await readFile(await videoFixture(root));
const imagePath = path.join(root, 'image.png');
await exec(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=32x32', '-frames:v', '1', imagePath], { windowsHide: true });
const image = await readFile(imagePath);
const effectsImagePath = path.join(root, 'effects-image.png');
await exec(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=180x140:rate=1', '-frames:v', '1', effectsImagePath], {windowsHide:true});
const effectsImage = await readFile(effectsImagePath);
const radialImagePath = path.join(root, 'radial-image.png');
await exec(ffmpeg, ['-y','-v','error','-f','lavfi','-i', "nullsrc=s=180x140,geq=lum='64+128*X/W':cb=128:cr=128",'-frames:v','1',radialImagePath],{windowsHide:true});
const radialImage = await readFile(radialImagePath);
const element = (id: string, kind: CompositionElement['kind'], base: Partial<CompositionElement['base']> = {}, parentId: string | null = null): CompositionElement =>
  ({ id, name: id, kind, parentId, visible: true, locked: false, inFrame: 0, outFrame: 12, base: makeBase(base), tracks: [] });
const shape = (id: string, base: Partial<CompositionElement['base']> = {}, parentId: string | null = null): CompositionElement =>
  ({ ...element(id, 'shape', base, parentId), shapeAppearance: { fill: '#ffffff', borderColor: 'transparent', borderWidth: 0, radius: 0 } });
const group = (id: string, base: Partial<CompositionElement['base']> = {}, parentId: string | null = null) => element(id, 'group', { width: 280, height: 180, ...base }, parentId);
type Probe = { name: string; x: number; y: number; rgba?: number[] };
type Fixture = { id: string; expectation: string; document: CompositionDocument; frames: number[]; probes: Probe[]; decision?: string };
const fixtures: Fixture[] = [];
const add = (id: string, expectation: string, elements: CompositionElement[], probes: Probe[] = [], frames = [4], decision?: string) => fixtures.push({
  id, expectation, frames, probes, decision, document: { ...blankDocument(id, id), width: W, height: H, duration: 12, fps: 30, background: '#000000', elements },
});
const overlap = (parentOpacity = 1, childOpacity = 1, nested = false, filters = {}) => [
  ...(nested ? [group('outer', { opacity: 0.5 })] : []),
  group('g', { x: 24, y: 18, opacity: parentOpacity, ...filters }, nested ? 'outer' : null),
  shape('a', { x: 20, y: 30, width: 120, height: 100, opacity: childOpacity }, 'g'),
  shape('b', { x: 80, y: 60, width: 120, height: 100 }, 'g'),
];
const opacityProbes = (left: number, middle: number, right: number): Probe[] => [
  { name: 'a-only', x: 80, y: 60, rgba: [255, 255, 255, left] },
  { name: 'actual-overlap', x: 140, y: 100, rgba: [255, 255, 255, middle] },
  { name: 'b-only', x: 210, y: 130, rgba: [255, 255, 255, right] },
  { name: 'outside', x: 8, y: 8, rgba: [0, 0, 0, 0] },
];
// Expectations are authored here, before any renderer is invoked. White source-over
// alpha: a + b*(1-a); a completed group's alpha is then multiplied once.
add('control', 'Opaque children source-over in group local space, no effects.', overlap(), opacityProbes(255, 255, 255));
add('opacity-overlap', 'Composite opaque children, then multiply completed group alpha by .5 once.', overlap(0.5), opacityProbes(128, 128, 128));
add('opacity-nested', 'Composite children, apply inner .5 once, then outer .5 once.', overlap(0.5, 1, true), opacityProbes(64, 64, 64));
add('opacity-child', 'Child a .5, child b opaque; source-over children then group .5 once.', overlap(0.5, 0.5), opacityProbes(64, 128, 128));
add('parent-blur', 'Composite opaque children, then blur completed group by 8px once.', overlap(1, 1, false, { blur: 8 }));
add('parent-blur-seam', 'Two abutting opaque rectangles form one solid rectangle; completed parent blur must not introduce a translucent seam.', [group('g', { x: 24, y: 18, blur: 8 }), shape('a', { x: 20, y: 30, width: 90, height: 100 }, 'g'), shape('b', { x: 110, y: 30, width: 90, height: 100 }, 'g')], [{name:'seam',x:134,y:98,rgba:[255,255,255,255]}]);
add('nested-blur', 'Blur child a 4px, source-over with b, then blur completed group 8px.', overlap(1, 1, false, { blur: 8 }).map(e => e.id === 'a' ? { ...e, base: { ...e.base, blur: 4 } } : e));
add('parent-blur-child-glow', 'Child a white glow (existing drop-shadow) before source-over b, then parent blur 8px.', overlap(1, 1, false, { blur: 8 }).map(e => e.id === 'a' ? { ...e, base: { ...e.base, glow: 4 }, shapeAppearance: { ...e.shapeAppearance!, glowColor: '#ffffff' } } : e));
add('parent-blur-child-colour', 'Child a colourMix .5 resolves white to middle grey before completed parent blur. ColourMix is paint interpolation, not brightness.', overlap(1, 1, false, { blur: 8 }).map(e => e.id === 'a' ? { ...e, base: { ...e.base, colorMix: 0.5 }, shapeAppearance: { ...e.shapeAppearance!, fillTo: '#000000' } } : e));
add('parent-glow-opacity', 'Completed children receive parent white glow, then group .5 once.', overlap(0.5, 1, false, { glow: 8 }).map(e => e.id === 'g' ? { ...e, shapeAppearance: { fill: 'transparent', borderColor: 'transparent', borderWidth: 0, radius: 0, glowColor: '#ffffff' } } : e), opacityProbes(128, 128, 128));
add('nested-glow', 'Child glow, then parent glow, both on completed respective layers.', overlap(1, 1, false, { glow: 8 }).map(e => e.id === 'a' ? { ...e, base: { ...e.base, glow: 4 } } : e));
add('fill-border-blur', 'Paint white fill and grey 8px border together, then blur completed Shape 6px; retain expanded alpha edges.', [{ ...shape('border', { x: 60, y: 50, width: 160, height: 110, blur: 6 }), shapeAppearance: { fill: '#ffffff', borderColor: '#808080', borderWidth: 8, radius: 0 } }]);
add('fill-border-control', 'Unfiltered Shape fill and border source-over, for blur control.', [{ ...shape('border', { x: 60, y: 50, width: 160, height: 110 }), shapeAppearance: { fill: '#ffffff', borderColor: '#808080', borderWidth: 8, radius: 0 } }]);
const mask = (appearance: Partial<NonNullable<CompositionElement['shapeAppearance']>>, base = {}) => ({ ...shape('mask', { x: 40, y: 40, width: 200, height: 140, ...base }), shapeAppearance: { ...shape('unused').shapeAppearance!, ...appearance } });
add('clip-rect', 'Local hard inset clip intersects Shape alpha before layer opacity.', [mask({ clipPath: 'inset(20px 30px)' })], [{ name: 'inside', x: 100, y: 100, rgba: [255,255,255,255] }, { name: 'clipped', x: 50, y: 100, rgba: [0,0,0,0] }]);
add('clip-ellipse', 'Local ellipse clips the completed Shape.', [mask({ clipPath: 'ellipse(40% 35% at 50% 50%)' })]);
add('clip-inverted', 'Evenodd path subtracts local centre rectangle from an outer rectangle; inversion equivalent, not an inversion property.', [mask({ clipPath: 'path(evenodd, "M 0 0 H 200 V 140 H 0 Z M 60 40 H 140 V 100 H 60 Z")' })], [{ name: 'hole', x: 140, y: 110, rgba: [0,0,0,0] }, { name: 'rim', x: 70, y: 110, rgba: [255,255,255,255] }]);
const fade = 'linear-gradient(to right, #000 0%, transparent 100%)';
const inverseFade = 'linear-gradient(to right, transparent 0%, #000 100%)';
add('mask-linear', 'Completed Shape multiplied by linear alpha in target local coordinates.', [mask({ maskImage: fade })], [{ name: 'quarter', x: 90, y: 110, rgba: [255,255,255,191] }, { name: 'three-quarter', x: 190, y: 110, rgba: [255,255,255,63] }]);
add('mask-linear-inverse', 'Reversed linear alpha stops supply inversion-equivalent fade.', [mask({ maskImage: inverseFade })], [{ name: 'quarter', x: 90, y: 110, rgba: [255,255,255,64] }, { name: 'three-quarter', x: 190, y: 110, rgba: [255,255,255,192] }]);
add('mask-opacity', 'Apply local gradient then .5 layer opacity once.', [mask({ maskImage: fade }, { opacity: 0.5 })]);
add('mask-parent-opacity', 'Child mask and own .5 opacity before parent .5 opacity.', [group('g', { x: 12, y: 8, opacity: 0.5 }), { ...mask({ maskImage: fade }, { opacity: 0.5 }), parentId: 'g' }]);
add('mask-blur', 'CSS current order: filter completed Shape first, then local gradient mask clips filter output.', [mask({ maskImage: fade }, { blur: 6 })]);
add('clip-blur', 'CSS current order: blur completed Shape first, then local hard clip.', [mask({ clipPath: 'inset(20px 30px)' }, { blur: 6 })]);
add('mask-scale', 'Local gradient on a .8 centre-origin scaled target; no blur or ancestor opacity.', [mask({ maskImage: fade }, { scaleX: 0.8, scaleY: 0.8 })]);
add('mask-rotate', 'Local gradient on a 12deg rotated target; no blur or ancestor opacity.', [mask({ maskImage: fade }, { rotation: 12 })]);
add('clip-rotate', 'Local hard clip on a 12deg rotated target; no blur or opacity.', [mask({ clipPath: 'inset(20px 30px)' }, { rotation: 12 })]);
for (const [id, appearance] of [['clip-transformed', { clipPath: 'inset(20px 30px)' }], ['mask-transformed', { maskImage: fade }]] as const) {
  add(id, 'Nested translated/scaled group, rotated/scaled target; mask stays local, own .5 and parent .5 apply after target processing.', [group('g', { x: 21, y: 13, scaleX: 0.85, scaleY: 0.85, opacity: 0.5 }), { ...mask(appearance, { scaleX: 0.8, scaleY: 0.8, rotation: 12, opacity: 0.5, blur: 3 }), parentId: 'g' }]);
}
add('nested-transform', 'Centre-origin .8 outer scale and .75 inner scale; non-origin translations; opaque overlap remains opaque.', [group('outer', { x: 17, y: 11, scaleX: 0.8, scaleY: 0.8 }), ...overlap().map(e => e.id === 'g' ? { ...e, parentId: 'outer', base: { ...e.base, scaleX: 0.75, scaleY: 0.75 } } : e)]);
add('lifecycle-animation', 'Ancestor presence [2,10); child presence [3,9). Opacity linearly 1→.25 over [2,8], applied once to completed subtree.', [
  { ...group('outer', { x: 17, y: 11, scaleX: 0.8, scaleY: 0.8 }), inFrame: 2, outFrame: 10, tracks: [{ property: 'opacity', segments: [makeTransition('fade', 2, 8, 1, 0.25, [0,0,1,1])] }] },
  ...overlap().map(e => e.id === 'g' ? { ...e, parentId: 'outer', base: { ...e.base, scaleX: 0.75, scaleY: 0.75 } } : { ...e, inFrame: 3, outFrame: 9 }),
], [], [1,2,3,5,8,9,10]);
add('text', 'Arial text raster then layer .6 opacity; no group or blur.', [{ ...element('text', 'text', { x: 42, y: 65, width: 240, height: 65, fontSize: 36, opacity: 0.6 }), text: 'PARITY 42', textAppearance: { fontFamily: 'Arial', fontWeight: 400, lineHeight: 1.2, textAlign: 'left', color: '#ffffff', italic: false } }]);
add('polygon', 'Inline SVG triangle raster then .6 layer opacity in translated local box.', [{ ...element('polygon', 'polygon', { x: 50, y: 40, width: 180, height: 140, opacity: 0.6 }), points: [{x:0,y:140},{x:90,y:0},{x:180,y:140}], closed: true, geometryAppearance: { fill: '#ffffff', stroke: '#808080', strokeWidth: 4, lineJoin: 'round', lineCap: 'round' } }]);
add('image-fill', 'Canonical full-box image fill then Shape .5 opacity.', [{ ...shape('image-fill', { x: 45, y: 45, width: 180, height: 120, opacity: 0.5 }), shapeAppearance: { fill: 'url("/image.png") center / 100% 100% no-repeat', borderColor: 'transparent', borderWidth: 0, radius: 0 } }], [{name:'interior',x:100,y:100,rgba:[255,255,255,128]}]);
add('image', 'Standalone decoded Image then .5 opacity.', [{ ...element('image', 'image', { x: 45, y: 45, width: 180, height: 120, opacity: 0.5 }), imageAppearance: { src: '/image.png', fit: 'cover', radius: 0 } }], [{name:'interior',x:100,y:100,rgba:[255,255,255,128]}]);
add('video', 'Decoded media trim sourceStart=28, present [1,10): frame1 red source28, frame4 green source31; then .5 opacity.', [{ ...element('video', 'video', { x: 45, y: 45, width: 180, height: 120, opacity: 0.5 }), inFrame: 1, outFrame: 10, videoAppearance: { src: '/source.mp4', fit: 'cover', radius: 0, sourceStartFrame: 28 } }], [], [0,1,4,9,10]);

// Separate mask stress fixtures keep the canonical 34-case denominator unchanged.
if (maskRegressions) {
  fixtures.length = 0;
  add('mask-nested-rotate', 'Off-axis nested rotations, unequal scales and a vertical local fade.', [
    group('outer', { x: 11, y: 7, rotation: -23, scaleX: 0.9, scaleY: 0.8 }),
    group('inner', { x: 9, y: 5, rotation: 31, scaleX: 0.8, scaleY: 1.1 }, 'outer'),
    { ...mask({ maskImage: 'linear-gradient(to bottom, #000 0%, transparent 100%)' }, { rotation: -17, scaleX: 1.2, scaleY: 0.7 }), parentId: 'inner' },
  ]);
  add('mask-skew-inverse', 'Reflected/sheared local inverse fade.', [mask({ maskImage: inverseFade }, { rotation: -27, skewX: 19, scaleX: -0.9, scaleY: 0.8 })]);
  add('mask-entering-viewport', 'Local box outside the viewport scales back into visible output.', [mask({ maskImage: fade }, { x: 340, scaleX: 3 })]);
  add('mask-large-scale', 'Large affine scale must not enlarge the local mask surface.', [mask({ maskImage: fade }, { rotation: 37, scaleX: 100, scaleY: 80 })]);
  add('mask-tiny-scale', 'Near-degenerate scale remains bounded.', [mask({ maskImage: fade }, { rotation: 89, scaleX: 0.001, scaleY: 0.002 })]);
  add('mask-child-parent-effects', 'Completed image child and own blur/mask/opacity feed parent blur/opacity with an overlapping sibling.', [
    group('g', { x: 12, y: 8, opacity: 0.5, blur: 4 }),
    { ...mask({ maskImage: fade, fill: 'url("/image.png") center / 100% 100% no-repeat' }, { rotation: 12, opacity: 0.5, blur: 3 }), parentId: 'g' },
    shape('sibling', { x: 100, y: 70, width: 100, height: 80 }, 'g'),
  ]);
  add('mask-glow', 'Local glow is filtered before the transformed mask.', [mask({ maskImage: fade }, { rotation: 12, glow: 4 })]);
}

if (typedMasks) {
  const canonical = [...fixtures]; fixtures.length = 0;
  const typed = (item: CompositionElement, changes = {}) => ({ ...item, mask: { ...makeLinearMask(item.base.width, item.base.height), ...changes } });
  add('typed-linear', 'Default typed local fade equals the qualified linear CSS mask.', [typed(mask({}))], [{ name: 'quarter', x: 90, y: 110, rgba: [255,255,255,191] }, { name: 'three-quarter', x: 190, y: 110, rgba: [255,255,255,63] }]);
  add('typed-inverse', 'Inversion exchanges local alpha endpoints.', [typed(mask({}), { inverted: true })], [{ name: 'quarter', x: 90, y: 110, rgba: [255,255,255,64] }]);
  add('typed-strength', 'Half strength retains half alpha at the faded end, independently of opacity.', [typed(mask({}), { strength: 0.5 })], [{ name: 'quarter', x: 90, y: 110, rgba: [255,255,255,223] }]);
  add('typed-disabled', 'Disabled typed mask restores paint and suppresses legacy masking.', [typed(mask({ maskImage: fade }), { enabled: false })], [{ name: 'inside', x: 190, y: 110, rgba: [255,255,255,255] }]);
  add('typed-none', 'Explicit none removes a retained legacy mask without modifying geometry.', [{ ...mask({ maskImage: fade }), mask: { type: 'none' } }], [{ name: 'inside', x: 190, y: 110, rgba: [255,255,255,255] }]);
  add('typed-position-angle-extent', 'Local vertical fade starts at y=30 and ends at y=90.', [typed(mask({}), { x: 100, y: 30, angle: 90, extent: 60 })], [{ name: 'middle', x: 140, y: 100, rgba: [255,255,255,128] }]);
  add('typed-animation', 'Ordinary mask position and strength tracks render in preview, still and MP4.', [{ ...typed(mask({})), tracks: [
    { property: 'maskX', segments: [makeTransition('position', 0, 8, -20, 80, [0,0,1,1])] },
    { property: 'maskStrength', segments: [makeTransition('strength', 0, 8, 1, 0.5, [0,0,1,1])] },
  ] }], [], [0,4,8,11]);
  add('typed-angle-extent-animation', 'Angle, Y position and extent animate through the same numeric property resolver.', [{ ...typed(mask({})), tracks: [
    { property: 'maskAngle', segments: [makeTransition('angle', 0, 8, 0, 90, [0,0,1,1])] },
    { property: 'maskExtent', segments: [makeTransition('extent', 0, 8, 200, 80, [0,0,1,1])] },
    { property: 'maskY', segments: [makeTransition('y', 0, 8, 70, 10, [0,0,1,1])] },
  ] }], [], [0,4,8]);
  add('typed-outside-origin', 'An off-element origin and negative angle retain the analytic ramp without clamped parser stops.', [typed(mask({}), { x: -120, y: 20, angle: -45, extent: 500 })]);
  add('typed-nested-transform', 'Typed mask shares canonical nested translation, scale, rotation, opacity and filter semantics.', canonical.find(f => f.id === 'mask-transformed')!.document.elements.map(e => e.kind === 'shape' ? typed(e) : e));
  add('typed-glow', 'Completed glow before local typed mask on a rotated target.', [typed(mask({}, { rotation: 12, glow: 4 }))]);
  for (const id of ['polygon', 'image', 'text']) add(`typed-${id}`, `Typed fade on canonical ${id} paint, including its completed opacity.`, canonical.find(f => f.id === id)!.document.elements.map(e => typed(e)));
  add('typed-svg-path', 'Typed mask on imported-style cubic filled geometry with local stroke bounds.', [{ ...element('svg-path', 'filled-path', { x: 50, y: 40, width: 180, height: 140 }),
    segments: [{ type: 'move', x: 0, y: 140 }, { type: 'cubic', c1x: 20, c1y: 0, c2x: 160, c2y: 0, x: 180, y: 140 }, { type: 'close' }],
    geometryAppearance: { fill: '#ffffff', stroke: '#808080', strokeWidth: 4, lineJoin: 'round', lineCap: 'round' }, mask: makeLinearMask(180,140),
  }]);
}

const unsupported = [
  ['url-mask', { maskImage: 'url("/image.png")' }],
  ['radial-mask', { maskImage: 'radial-gradient(#000, transparent)' }],
  ['external-clip', { clipPath: 'url("#clip")' }],
] as const;
const exclusions: { id: string; classification: string; reason: string }[] = unsupported.map(([id, appearance]) => {
  const doc = { ...fixtures[0].document, elements: [mask(appearance)] };
  let reason = ''; try { assertWebRenderSupported(doc); } catch (error) { reason = String(error); }
  assert.ok(reason, `Guard must deliberately reject ${id}`);
  return { id, classification: 'UNSUPPORTED', reason };
});
exclusions.push({ id: 'child-brightness-filter', classification: 'UNSUPPORTED', reason: 'No current brightness/filter-stack document property. ColourMix fixture is paint interpolation only.' });
const importedDocuments = option('documents') ? JSON.parse(await readFile(option('documents')!, 'utf8')) as Fixture[] : undefined;
const cases = (importedDocuments ?? (blends ? blendFixtures() : radialMasks ? radialMaskFixtures() : effects ? effectsFixtures() : fixtures)).filter(f => !selected || selected.includes(f.id));
if (process.argv.includes('--radial-image-diagnostic')) for (const fixture of cases.filter(f => f.id === 'radial-image')) {
  fixture.document.elements = fixture.document.elements.map(element => ({ ...element, imageAppearance: element.imageAppearance ? { ...element.imageAppearance, src: '/effects-image.png' } : undefined, ...(process.argv.includes('--unmasked-image-control') ? { mask: { type: 'none' as const } } : {}) }));
}
assert.ok(cases.length && (!selected || selected.every(id => cases.some(f => f.id === id))), 'Unknown/empty --cases');
for (const fixture of cases) {
  assertWebRenderSupported(fixture.document);
  await mkdir(path.join(root, fixture.id), { recursive: true });
  await writeFile(path.join(root, fixture.id, 'fixture.json'), JSON.stringify(fixture, null, 2));
}

const bundle = await build({ stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
import React from 'react'; import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';
import {Player} from '@remotion/player'; import {DocumentRenderer} from './src/editor/DocumentRenderer';
import {waitForMedia} from './src/editor/Video'; import {renderStillOnWeb,renderMediaOnWeb} from '@remotion/web-renderer';
const player=React.createRef(); let setDoc;
const paint=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
function App(){const [doc,set]=React.useState(location.search==='?cold-video'?${JSON.stringify(cases.find(f=>f.id==='video')?.document??cases[0].document)}:${JSON.stringify(cases[0].document)});setDoc=set;return <div id="preview"><Player ref={player} component={DocumentRenderer} inputProps={{composition:doc}} durationInFrames={12} fps={30} compositionWidth={${W}} compositionHeight={${H}} style={{width:${W},height:${H}}}/></div>}
const bytes=async blob=>Array.from(new Uint8Array(await blob.arrayBuffer()));
const descriptor=doc=>({id:'parity',component:DocumentRenderer,width:${W},height:${H},fps:30,durationInFrames:12,defaultProps:{composition:doc}});
window.preview=async(doc,frame)=>{flushSync(()=>setDoc(doc));await paint();player.current.seekTo(frame);await waitForMedia(document.getElementById('preview'));await document.fonts.ready;await paint();return [...document.querySelectorAll('#preview [data-composition-id]')].map(el=>({id:el.dataset.compositionId,opacity:getComputedStyle(el).opacity,filter:getComputedStyle(el).filter,rect:el.getBoundingClientRect().toJSON()}));};
window.maskSpace=doc=>{
 const target=doc.elements.find(e=>e.id==='mask');let matrix=new DOMMatrix();let element=target;
 while(element){const b=element.base;const local=new DOMMatrix().translate(b.x+b.width/2,b.y+b.height/2).rotate(b.rotation)
  .multiply(new DOMMatrix([1,Math.tan(b.skewY*Math.PI/180),Math.tan(b.skewX*Math.PI/180),1,0,0]))
  .scale(b.scaleX,b.scaleY).translate(-b.width/2,-b.height/2);matrix=local.multiply(matrix);element=doc.elements.find(e=>e.id===element.parentId);}
 const m=matrix.inverse();return {width:target.base.width,height:target.base.height,inverse:[m.a,m.b,m.c,m.d,m.e,m.f]};
};
let resources=null; const surfaces=new WeakMap();
if(${instrument}){const Native=window.OffscreenCanvas;window.OffscreenCanvas=new Proxy(Native,{construct(Target,args){const canvas=new Target(...args);if(resources){const record={width:canvas.width,height:canvas.height,draws:0};surfaces.set(canvas,record);resources.push(record);}return canvas;}});
 for(const method of ['drawImage','fill','stroke','fillRect','fillText','strokeText']){const original=OffscreenCanvasRenderingContext2D.prototype[method];OffscreenCanvasRenderingContext2D.prototype[method]=function(...args){const s=surfaces.get(this.canvas);if(resources&&s){s.width=this.canvas.width;s.height=this.canvas.height;s.draws++;}return original.apply(this,args);};}}
window.still=async(doc,frame)=>{resources=[];try{const result=await renderStillOnWeb({composition:descriptor(doc),inputProps:{composition:doc},frame});return {png:await bytes(await result.blob({format:'png'})),surfaces:resources,precomposedTiles:result.internalState.getPrecomposedTiles(),drawn3dPixels:result.internalState.getDrawn3dPixels()};}finally{resources=null;}};
window.mp4=async(doc,frames)=>{const inputs={};let callbacks=0;const result=await renderMediaOnWeb({composition:descriptor(doc),inputProps:{composition:doc},container:'mp4',videoCodec:'h264',muted:true,
 onFrame:async frame=>{callbacks++;const n=Math.round(frame.timestamp*30/1000000);if(frames.includes(n)){const canvas=new OffscreenCanvas(${W},${H});canvas.getContext('2d').drawImage(frame,0,0);inputs[n]=await bytes(await canvas.convertToBlob({type:'image/png'}));}return frame;}});return {mp4:await bytes(await result.getBlob()),inputs,callbacks};};
createRoot(document.getElementById('app')).render(<App/>);window.ready=()=>!!player.current;
` }, bundle: true, write: false, format: 'esm', jsx: 'automatic', plugins: [mediaPreviewPlugin], define: { 'process.env.NODE_ENV': '"production"' } });
const requests: string[] = [];
const server = http.createServer((req, res) => {
  requests.push(`${req.method} ${req.url}`);
  if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bundle.outputFiles[0].text); }
  else if (req.url === '/image.png') { res.setHeader('Content-Type', 'image/png'); res.end(image); }
  else if (req.url === '/radial-image.png') { res.setHeader('Content-Type', 'image/png'); res.end(radialImage); }
  else if (req.url === '/effects-image.png') { res.setHeader('Content-Type', 'image/png'); res.end(effectsImage); }
  else if (req.url === '/source.mp4') { res.setHeader('Content-Type', 'video/mp4'); res.end(sourceVideo); }
  else if (req.url === '/' || req.url === '/?cold-video') { res.setHeader('Content-Type', 'text/html'); res.end('<html><head><style>body{margin:0;background:transparent}*{box-sizing:border-box}</style></head><body><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>'); }
  else { res.writeHead(404); res.end(); }
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await openBrowser('chrome', { logLevel: 'error' });
const results: any[] = [];
const pixels = async (file: string) => {
  const result = await exec(ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { encoding: 'buffer', maxBuffer: W * H * 8, windowsHide: true });
  assert.equal(result.stdout.length, W * H * 4); return result.stdout as Buffer;
};
// Premultiplied RGB avoids treating invisible RGB as image differences. Alpha
// is independently compared; no codec can explain an error in these PNG paths.
const difference = (a: Buffer, b: Buffer, channel: 'rgb' | 'alpha') => {
  const errors: number[] = [];
  for (let i = 0; i < a.length; i += 4) {
    if (channel === 'alpha') errors.push(Math.abs(a[i+3]-b[i+3]));
    else for (let c = 0; c < 3; c++) errors.push(Math.abs(a[i+c]*a[i+3]/255-b[i+c]*b[i+3]/255));
  }
  errors.sort((x,y)=>x-y);
  return { mean: errors.reduce((s,v)=>s+v,0)/errors.length, p99: errors[Math.floor(errors.length*0.99)], max: errors.at(-1)! };
};
const region = (a: Buffer, x: number, y: number) => {
  const sum = [0,0,0,0]; for (let yy=y-3;yy<y+3;yy++) for(let xx=x-3;xx<x+3;xx++) for(let c=0;c<4;c++) sum[c]+=a[(yy*W+xx)*4+c];
  return sum.map(v=>v/36);
};
const tight = (d: ReturnType<typeof difference>) => d.mean <= 0.75 && d.p99 <= 4 && d.max <= 8;
// Codec check only measures additional encode/decode error against the actual
// encoder input. It never relaxes the independent preview/lossless requirement.
const codecOK = (d: ReturnType<typeof difference>) => d.mean <= 2 && d.p99 <= 12;
try {
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page._client().send('Emulation.setDeviceMetricsOverride', { width: 640, height: 480, deviceScaleFactor: 1, mobile: false });
  await page._client().send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  // Chromium supports this CDP command; Remotion's narrower command typings omit it.
  const protocol = page._client() as unknown as { send(method: string, args?: Record<string, unknown>): Promise<unknown> };
  await protocol.send('Network.enable');
  await protocol.send('Network.setBlockedURLs', { urls: ['https://*'] });
  await page.goto({ url: `http://127.0.0.1:${(server.address() as {port:number}).port}`, timeout: 20000 });
  const deadline = Date.now()+20000;
  while (!await page.evaluate('!!window.ready && window.ready()')) { assert.ok(Date.now()<deadline, 'Preview startup timeout'); await new Promise(r=>setTimeout(r,50)); }
  const userAgent = await page.evaluate('navigator.userAgent');
  for (const fixture of cases) {
    const directory = path.join(root, fixture.id), samples: any[] = [], failures: string[] = [];
    for (const frame of fixture.frames) {
      const sample: any = { frame, probes: [] };
      if (maskRegressions) sample.maskSpace = await page.evaluate(`window.maskSpace(${JSON.stringify(fixture.document)})`);
      const images: Record<string,Buffer> = {};
      for (const alpha of [false,true]) {
        const doc = alpha ? { ...fixture.document, background: 'transparent' } : fixture.document;
        const suffix = `${frame}${alpha ? '-alpha' : ''}`;
        const dom = await page.evaluate(`window.preview(${JSON.stringify(doc)},${frame})`);
        const screenshot = await page._client().send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } });
        const nativeFile = path.join(directory, `preview-${suffix}.png`);
        await writeFile(nativeFile, Buffer.from(screenshot.value.data, 'base64'));
        if (fixture.id === 'video' && frame >= 1 && frame < 10) {
          sample[alpha ? 'transparentSource' : 'opaqueSource'] = await page.evaluate(`(()=>{const c=document.querySelector('#preview canvas');return {width:c.width,height:c.height,rect:c.getBoundingClientRect().toJSON(),dpr:devicePixelRatio,context:c.getContext('2d').getContextAttributes(),opaque:Array.from(c.getContext('2d').getImageData(0,0,c.width,c.height).data).every((v,i)=>i%4!==3||v===255)};})()`);
        }
        const still = await page.evaluate(`window.still(${JSON.stringify(doc)},${frame})`);
        const stillFile = path.join(directory, `still-${suffix}.png`); await writeFile(stillFile, Uint8Array.from(still.png));
        const a = await pixels(nativeFile), b = await pixels(stillFile);
        images[alpha?'previewAlpha':'preview']=a; images[alpha?'stillAlpha':'still']=b;
        const rgb = difference(a,b,'rgb'), alphaError = difference(a,b,'alpha');
        sample[alpha?'transparent':'opaque'] = { rgb, alpha: alphaError, dom, resources: { surfaces: still.surfaces, rgbaBytesAllocated: still.surfaces.reduce((s:any,c:any)=>s+c.width*c.height*4,0), precomposedTiles: still.precomposedTiles, drawn3dPixels: still.drawn3dPixels } };
        if (!tight(rgb) || !tight(alphaError)) failures.push(`frame ${frame} ${alpha?'alpha':'opaque'} native/still differs`);
        // Stress transforms can legitimately cover the canonical outside probe at (0,0).
        if (alpha && !maskRegressions) assert.equal(a[3], 0, 'Transparent native screenshot has transparent outside pixel');
      }
      for (const probe of fixture.probes) {
        const a=region(images.previewAlpha,probe.x,probe.y), b=region(images.stillAlpha,probe.x,probe.y);
        const expected=probe.rgba;
        // Transparent RGB is not observable; check premultiplied expected RGB plus alpha.
        const matches=(v:number[])=>!expected || Math.abs(v[3]-expected[3])<=3 && v.slice(0,3).every((n,c)=>Math.abs(n*v[3]/255-expected[c]*expected[3]/255)<=3);
        if(!matches(a)||!matches(b)) failures.push(`frame ${frame} analytic ${probe.name}: alpha ${a[3]}/${b[3]}, expected ${expected?.[3]}`);
        sample.probes.push({name:probe.name,preview:a,still:b,expected});
      }
      if (fixture.id === 'lifecycle-animation') {
        const active=frame>=3 && frame<9;
        const expected=active?255*(1-0.75*Math.max(0,Math.min(1,(frame-2)/6))):0;
        const a=region(images.previewAlpha,150,110), b=region(images.stillAlpha,150,110);
        sample.lifecycle={expectedAlpha:expected,preview:a,still:b};
        if(Math.abs(a[3]-expected)>3||Math.abs(b[3]-expected)>3) failures.push(`frame ${frame} analytic lifecycle/opacity`);
      }
      if(fixture.id==='video') {
        const a=region(images.preview,100,100),b=region(images.still,100,100),active=frame>=1&&frame<10,channel=frame<3?0:1;
        const alpha=[region(images.previewAlpha,100,100)[3],region(images.stillAlpha,100,100)[3]];
        sample.video={preview:a,still:b,alpha,expectedAlpha:active?128:0,expectedChannel:active?channel:null};
        if([a,b].some(v=>active?(v[channel]<80||v[(channel+1)%3]>20):v.slice(0,3).some(n=>n>3))||alpha.some(v=>Math.abs(v-(active?128:0))>3)) failures.push(`frame ${frame} decoded video colour/presence/alpha`);
      }
      samples.push(sample);
    }
    if (!noMp4) {
      const render = await page.evaluate(`window.mp4(${JSON.stringify(fixture.document)},${JSON.stringify(fixture.frames)})`);
      assert.equal(render.callbacks,12,'All encoder frames visited');
      const mp4File=path.join(directory,'export.mp4'); await writeFile(mp4File,Uint8Array.from(render.mp4));
      for(const sample of samples) {
        const frame=sample.frame, inputFile=path.join(directory,`input-${frame}.png`),decodedFile=path.join(directory,`decoded-${frame}.png`);
        assert.ok(render.inputs[frame]?.length,'Actual current encoder input captured');
        await writeFile(inputFile,Uint8Array.from(render.inputs[frame]));
        await exec(ffmpeg,['-y','-v','error','-i',mp4File,'-vf',`select=eq(n\\,${frame})`,'-frames:v','1',decodedFile],{windowsHide:true});
        const a=await pixels(path.join(directory,`preview-${frame}.png`)),b=await pixels(path.join(directory,`still-${frame}.png`)),input=await pixels(inputFile),decoded=await pixels(decodedFile);
        const probes=fixture.id==='video'?[{name:'decoded-media-interior',x:100,y:100}]:fixture.probes;
        sample.encoder={native:difference(a,input,'rgb'),still:difference(b,input,'rgb'),codec:difference(input,decoded,'rgb'),nativeDecoded:difference(a,decoded,'rgb'),regions:probes.map(p=>({name:p.name,preview:region(a,p.x,p.y),input:region(input,p.x,p.y),decoded:region(decoded,p.x,p.y)}))};
        if(!tight(sample.encoder.native)||!tight(sample.encoder.still)) failures.push(`frame ${frame} actual encoder input differs`);
        // YUV420 colour edges have larger local error than monochrome edges.
        // Keep reporting the full error, but for decoded video require mean<=2
        // AND the flat interior<=6 below; never use this exception for lossless.
        if(fixture.id==='video'?sample.encoder.codec.mean>2:!codecOK(sample.encoder.codec)) failures.push(`frame ${frame} codec exceeds separate tolerance`);
        if(sample.encoder.regions.some((p:any)=>p.input.slice(0,3).some((v:number,c:number)=>Math.abs(v-p.decoded[c])>6))) failures.push(`frame ${frame} codec interior region exceeds 6/255`);
      }
    }
    let nativePaint;
    if (fixture.id === 'video' && failures.length && failures.every(f => f.endsWith('native/still differs') || f.endsWith('actual encoder input differs'))) {
      const primitive = await qualifyNativeCanvasPaint(browser, path.join(directory, 'native-canvas'));
      const coldPage = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
      let verified = primitive.reproduced;
      try {
        await coldPage._client().send('Emulation.setDeviceMetricsOverride', { width: 640, height: 480, deviceScaleFactor: 1, mobile: false });
        await coldPage._client().send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
        const coldProtocol = coldPage._client() as unknown as { send(method: string, args?: Record<string, unknown>): Promise<unknown> };
        await coldProtocol.send('Network.enable'); await coldProtocol.send('Network.setBlockedURLs', { urls: ['https://*'] });
        await coldPage.goto({ url: `http://127.0.0.1:${(server.address() as {port:number}).port}/?cold-video`, timeout: 20000 });
        const coldDeadline = Date.now() + 20000;
        while (!await coldPage.evaluate('!!window.ready && window.ready()')) { assert.ok(Date.now() < coldDeadline, 'Cold preview startup timeout'); await new Promise(r => setTimeout(r, 50)); }
        for (const sample of samples) for (const alpha of [false, true]) {
          const suffix = `${sample.frame}${alpha ? '-alpha' : ''}`;
          const doc = alpha ? { ...fixture.document, background: 'transparent' } : fixture.document;
          await coldPage.evaluate(`window.preview(${JSON.stringify(doc)},${sample.frame})`);
          const shot = await coldPage._client().send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } });
          const file = path.join(directory, `cold-preview-${suffix}.png`); await writeFile(file, Buffer.from(shot.value.data, 'base64'));
          const cold = await pixels(file), still = await pixels(path.join(directory, `still-${suffix}.png`)), warm = await pixels(path.join(directory, `preview-${suffix}.png`));
          const rgb = difference(cold, still, 'rgb'), alphaError = difference(cold, still, 'alpha');
          const historySignature = isNativeVideoPaintHistory(warm, cold, still, alpha);
          sample[alpha ? 'transparent' : 'opaque'].cold = { rgb, alpha: alphaError, historySignature };
          verified &&= tight(rgb) && tight(alphaError);
          verified &&= historySignature || (tight(difference(warm, cold, 'rgb')) && tight(difference(warm, cold, 'alpha')));
          if (alpha && sample.frame >= 1 && sample.frame < 10) {
            const source = sample.transparentSource;
            verified &&= historySignature && source.opaque && source.context.desynchronized && source.dpr === 1
              && source.width === 64 && source.height === 36 && source.rect.x === 45 && source.rect.y === 45 && source.rect.width === 180 && source.rect.height === 120;
          }
        }
      } finally { await coldPage.close(); }
      nativePaint = { verified, owner: verified ? 'Chromium desynchronized canvas native paint' : 'Unresolved', correctSurface: verified ? 'Export still / encoder input' : 'Unresolved', exportVerified: noMp4 ? 'Still only' : 'Still, encoder input and decoded MP4', primitive };
    }
    const result={id:fixture.id,classification:fixture.decision?'PRODUCT DECISION REQUIRED':nativePaint?.verified?'FAIL — BROWSER NATIVE PAINT':failures.length?'FAIL — IMPLEMENTATION':'PASS',rawParity:failures.length?'FAIL':'PASS',nativePaint,expectation:fixture.expectation,decision:fixture.decision,failures:[...new Set(failures)],samples};
    results.push(result); await writeFile(path.join(directory,'metrics.json'),JSON.stringify(result,null,2));
    console.log(`${result.classification}: ${fixture.id} ${result.failures.join('; ')}`);
  }
  assert.ok(requests.every(r=>r.startsWith('GET ')), 'Qualification performs only local reads');
  const report={baseline:radialMasks?'896786636389d8d3f19681a05b3ccba25dd8cdb9':'0f5a8322cf39c5a2eb58e62d8be19297fbad54c5',userAgent,dimensions:[W,H],noMp4,instrument,thresholds:{lossless:{mean:0.75,p99:4,max:8,analytic:3},codec:{mean:2,p99:12,interior:6,video:'mean<=2 and interior<=6, colour edges reported separately'}},results,exclusions,requests};
  await writeFile(path.join(root,'metrics.json'),JSON.stringify(report,null,2));
  const summary={...report,requests:undefined,results:results.map(r=>({...r,samples:r.samples.map((s:any)=>({...s,opaque:{...s.opaque,dom:undefined},transparent:{...s.transparent,dom:undefined}}))}))};
  await writeFile(path.join(root,'summary.json'),JSON.stringify(summary,null,2));
  console.log(`Evidence: ${root}`);
} finally { await browser.close({silent:true}); await new Promise<void>(resolve=>server.close(()=>resolve())); }
process.exitCode=results.some(r=>r.rawParity==='FAIL')?2:0;
