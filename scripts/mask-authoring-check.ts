import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { authorTransition, defaultProperty, isMaskProperty, makeBase, makeLinearMask, makeTransition, resolveProperty, setPropertyDefault, updateElement, type CompositionDocument } from '../src/editor/document';
import { maskEndpoints, maskImageForElement, resolvedLinearMask } from '../src/editor/mask';
import { blankDocument, sourceForDocument } from '../src/shared/compositionSession';
import { validateDocument } from '../src/shared/documentValidation';
import { assertWebRenderSupported } from '../src/shared/webRenderSupport';
import { queryCapabilities } from '../src/shared/compositionCapabilities';
import { extractDocumentDeclarations } from '../src/shared/compositionDeclarations.mjs';

const output = process.argv.find(arg => arg.startsWith('--output='))?.slice(9);
const original: CompositionDocument = { ...blankDocument('mask-contract', 'Mask contract'), width: 320, height: 240, duration: 60, elements: [{
  id: 'shape', name: 'Shape', kind: 'shape', parentId: null, visible: true, locked: false, inFrame: 0, outFrame: 60,
  base: makeBase({ x: 40, y: 40, width: 200, height: 140, rotation: 12, scaleX: 0.8, scaleY: 1.2 }), tracks: [],
  shapeAppearance: { fill: '#ffffff', borderColor: 'transparent', borderWidth: 0, radius: 0 },
}] };
validateDocument(original);
const add = updateElement(original, 'shape', e => ({ ...e, mask: makeLinearMask(e.base.width, e.base.height) }));
assert.deepEqual(add.elements[0].mask, { type: 'linear', enabled: true, x: 0, y: 70, angle: 0, extent: 200, inverted: false, strength: 1 });
assert.equal(original.elements[0].mask, undefined, 'Immutable SDK update preserves undo input');
const edited = updateElement(add, 'shape', e => ({ ...e, mask: { ...makeLinearMask(200,140), x: 20, y: 30, angle: 90, extent: 60, strength: 0.8, inverted: true } }));
assert.deepEqual(maskEndpoints(edited.elements[0].mask as ReturnType<typeof makeLinearMask>), [{ x: 20, y: 30 }, { x: 20.000000000000004, y: 90 }]);
assert.match(maskImageForElement(edited.elements[0], 0, 200, 140)!, /^linear-gradient\(180\.00000000deg, rgba\(0,0,0,0\.20000000\)/);
for (const property of ['maskX', 'maskY', 'maskAngle', 'maskExtent', 'maskStrength'] as const) {
  const from = defaultProperty(edited.elements[0], property), to = property === 'maskStrength' ? 0.4 : from + 20;
  const animated = authorTransition(edited, 'shape', property, makeTransition('animate', 10, 30, from, to, [0,0,1,1]));
  validateDocument(animated);
  assert.equal(resolveProperty(animated.elements[0], property, 0), from);
  assert.ok(Math.abs(resolveProperty(animated.elements[0], property, 20) - (from + to) / 2) < 0.01);
  assert.equal(resolveProperty(animated.elements[0], property, 40), to);
  const changed = setPropertyDefault(animated.elements[0], property, to);
  assert.equal(defaultProperty(changed, property), to);
  assert.deepEqual(changed.base, original.elements[0].base, 'Mask animation never duplicates values in base');
}
const overshoot = authorTransition(add, 'shape', 'maskStrength', makeTransition('overshoot', 0, 30, 0, 1, [0,2,1,2]));
assert.equal(resolvedLinearMask(overshoot.elements[0], 20)!.strength, 1);
assert.throws(() => authorTransition(original, 'shape', 'maskX', makeTransition('invalid', 0, 10, 0, 10)), /Add a linear mask/);
assert.throws(() => authorTransition(add, 'shape', 'maskExtent', makeTransition('invalid', 0, 10, 0, 10)), /positive/);
assert.throws(() => authorTransition(add, 'shape', 'maskStrength', makeTransition('invalid', 0, 10, 1, 2)), /\[0, 1\]/);
const invalid: unknown[] = [null, 'linear-gradient(#000,transparent)', { type: 'radial' }, { ...makeLinearMask(), extent: 0 }, { ...makeLinearMask(), strength: 2 }, { ...makeLinearMask(), enabled: 1 }, { ...makeLinearMask(), x: Infinity }, { ...makeLinearMask(), css: 'opaque' }, { type: 'none', css: 'opaque' }];
for (const mask of invalid) assert.throws(() => validateDocument({ ...add, elements: [{ ...add.elements[0], mask }] }), /mask/);
assert.throws(() => validateDocument({ ...add, elements: [{ ...add.elements[0], kind: 'group' }] }), /unsupported element/);
const legacy = { ...original.elements[0], shapeAppearance: { ...original.elements[0].shapeAppearance!, maskImage: 'radial-gradient(#000, transparent)' } };
assert.throws(() => assertWebRenderSupported({ ...original, elements: [legacy] }), /unsupported/);
const removed = updateElement(edited, 'shape', e => ({ ...e, mask: { type: 'none' }, tracks: e.tracks.filter(track => !isMaskProperty(track.property)) }));
assert.equal(maskImageForElement({ ...legacy, mask: { type: 'none' } }, 0, 200,140), undefined);
assertWebRenderSupported({ ...original, elements: [{ ...legacy, mask: { type: 'none' } }] });
assert.equal(maskImageForElement({ ...add.elements[0], mask: { ...makeLinearMask(), enabled: false } }, 0, 200,140), undefined);
assert.throws(() => assertWebRenderSupported({ ...add, elements: [{ ...add.elements[0], base: { ...add.elements[0].base, rotationY: 10 } }] }), /perspective mask/);
assert.throws(() => assertWebRenderSupported({ ...add, elements: [...add.elements, { ...original.elements[0], id: 'unrelated-3d', base: { ...original.elements[0].base, rotationX: 10 } }] }), /perspective mask/);
for (const document of [original, add, edited, removed]) {
  validateDocument(document); assertWebRenderSupported(document);
  assert.deepEqual(document.elements[0].base, original.elements[0].base);
  const portable = JSON.parse(JSON.stringify(document)); validateDocument(portable); assert.deepEqual(portable, document);
  assert.deepEqual(JSON.parse(sourceForDocument(document)['baseline.json']), document);
}
const declarations = extractDocumentDeclarations(await readFile('src/editor/document.ts', 'utf8'));
const capability = queryCapabilities('masks', declarations).find(entry => entry.id === 'masks')!;
assert.ok(capability.declarations.some(text => text.includes('export type LinearMask')));
assert.ok(capability.declarations.some(text => text.includes('export const makeLinearMask')));
const contract = { status: 'PASS', schemaVersion: 1, types: ['none', 'linear'], targets: ['shape', 'polygon', 'filled-path', 'image', 'text'],
  coordinates: 'element-local pixels; angle 0 right, 90 down', fields: makeLinearMask(200,140), numericTracks: ['maskX', 'maskY', 'maskAngle', 'maskExtent', 'maskStrength'],
  checks: ['immutable add/edit/invert/remove', 'unchanged stored geometry', 'numeric easing/interpolation/hold', 'overshoot clamps', 'legacy override', 'old document admission', 'JSON and editable-source round trips', 'invalid field/type/value rejection', 'unsupported targets/perspective rejection', 'discoverable SDK declarations'],
  deferrals: ['radial/ellipse', 'Video/Group/Path', 'perspective', 'resource/layer masks'] };
if (output) { await mkdir(output, { recursive: true }); await writeFile(path.join(output, 'mask-contract.json'), JSON.stringify(contract,null,2)); }
console.log('PASS typed mask authoring, defaults, immutable SDK operations, validation, portability and ordinary numeric animation');
