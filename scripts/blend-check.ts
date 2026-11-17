import assert from 'node:assert/strict';
import { BLEND_MODES, canBlendElement, updateElement, makeTransition, type CompositionDocument } from '../src/editor/document';
import { blendFixtures, blendPixel } from './blend-fixtures';
import { validateDocument } from '../src/shared/documentValidation';
import { assertWebRenderSupported } from '../src/shared/webRenderSupport';
import { sourceForDocument } from '../src/shared/compositionSession';
import { queryCapabilities } from '../src/shared/compositionCapabilities';
import { extractDocumentDeclarations } from '../src/shared/compositionDeclarations.mjs';
import { readFile } from 'node:fs/promises';
import { completeWebRendererLayers } from './web-renderer-source';
import { scoreBlendSelection } from './blend-agent-cases';

const fixtures = blendFixtures();
for (const fixture of fixtures) { validateDocument(fixture.document); assertWebRenderSupported(fixture.document); }
const control = fixtures.find(f => f.id === 'ordinary-layering-control')!.document;
assert.ok(control.elements.every(e => e.blendMode === undefined));
for (const mode of BLEND_MODES) {
  const changed = updateElement(control, 'foreground', e => ({ ...e, blendMode: mode }));
  validateDocument(changed);
  assert.equal(control.elements[1].blendMode, undefined, 'Immutable direct SDK authoring');
  assert.equal(changed.elements[1].blendMode, mode);
  const portable = JSON.parse(JSON.stringify(changed)); validateDocument(portable); assert.deepEqual(portable, changed);
  assert.deepEqual(JSON.parse(sourceForDocument(changed)['baseline.json']), changed, 'Source/JSON retains typed mode');
}
for (const value of ['soft-light', 'source-over', 'Multiply', '', null, 7, {}, true]) {
  assert.throws(() => validateDocument({ ...control, elements: [{ ...control.elements[1], blendMode: value }] }), /blendMode.*Unknown blend mode/);
}
for (const kind of ['video', 'audio', 'path'] as const) {
  assert.equal(canBlendElement(kind), false);
  assert.throws(() => validateDocument({ ...control, elements: [{ ...control.elements[1], kind, blendMode: 'multiply' }] }), /deferred/);
}
const blend = fixtures.find(f => f.id === 'multiply-flat')!.document;
const videoScene: CompositionDocument = { ...blend, elements: [...blend.elements, { ...control.elements[0], id: 'video', kind: 'video', videoAppearance: { src: '/source.mp4', fit: 'cover', radius: 0, sourceStartFrame: 0 } }] };
assert.throws(() => validateDocument(videoScene), /Video blend scenes/); assert.throws(() => assertWebRenderSupported(videoScene), /Video blend scenes/);
assert.throws(() => validateDocument({ ...blend, elements: blend.elements.map(e => ({ ...e, tracks: [{ property: 'blendMode', segments: [makeTransition('invalid', 0, 10, 0, 1)] }] })) }), /property/);
const perspective = { ...blend, elements: blend.elements.map(e => ({ ...e, base: { ...e.base, rotationY: 10 } })) };
assert.throws(() => validateDocument(perspective), /2D/); assert.throws(() => assertWebRenderSupported(perspective), /2D/);
assert.throws(() => validateDocument({ ...blend, width: 5000 }), /4096/);
validateDocument({ ...control, width: 5000 });
for (const mode of BLEND_MODES.filter(mode => mode !== 'normal')) {
  const group = fixtures.find(f => f.id === `${mode}-group`)!.probes[0].rgba!;
  const child = fixtures.find(f => f.id === `${mode}-child`)!.probes[0].rgba!;
  assert.notDeepEqual(group, child, mode + ': child blend and completed Group blend have distinct analytic results');
  assert.notDeepEqual(fixtures.find(f => f.id === `${mode}-flat`)!.probes[0].rgba, fixtures.find(f => f.id === `${mode}-order-reversed`)!.probes[0].rgba, mode + ': order remains meaningful');
}
assert.deepEqual(blendPixel('normal', [0, 0, 0], [255, 255, 255], .5, .5), [170, 170, 170, 191.25]);
const declarations = extractDocumentDeclarations(await readFile('src/editor/document.ts', 'utf8'));
const capability = queryCapabilities('compositing', declarations)[0];
assert.deepEqual((capability.parameters as { modes: string[] }).modes, BLEND_MODES);
assert.deepEqual(capability.animatableProperties, []);
for (const kind of ['shape', 'polygon', 'filled-path', 'image', 'text', 'group'] as const) assert.ok(canBlendElement(kind) && capability.elementKinds.includes(kind));
const source = await readFile(new URL(import.meta.resolve('@remotion/web-renderer')), 'utf8');
assert.throws(() => completeWebRendererLayers(''), /seam changed/);
assert.throws(() => completeWebRendererLayers(completeWebRendererLayers(source)), /seam changed/);
const observation = (document: CompositionDocument) => ({ document, completed: true, agentExitCode: 0, events: [{ event: 'build-success' }], toolCalls: [{ name: 'eddy_preview_frame', arguments: { frame: 4 }, imageCount: 1 }] });
assert.ok(scoreBlendSelection('interacting-overlap', observation(blend)).pass);
assert.ok(scoreBlendSelection('ordinary-layering', observation(control)).pass);
assert.ok(!scoreBlendSelection('ordinary-layering', observation(blend)).pass, 'Control rejects gratuitous blend authoring');
assert.ok(!scoreBlendSelection('interacting-overlap', observation(control)).pass, 'Opaque occlusion cannot satisfy requested interaction');
assert.ok(scoreBlendSelection('interacting-overlap', observation(updateElement(control, 'foreground', e => ({ ...e, base: { ...e.base, opacity: .5 } })))).pass, 'Allow sufficient alpha layering rather than demanding one preferred style');
console.log(`PASS ${fixtures.length} valid fixtures; modes/targets, strict validation, SDK immutability, JSON/source persistence, static-only tracks, isolation/order analytics, bounded 2D admission and guarded exporter seams`);
