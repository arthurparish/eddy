import assert from 'node:assert/strict';
import { blankDocument } from '../src/shared/compositionSession';
import { validateDocument } from '../src/shared/documentValidation';
import { makeBase, makeEffect, addEffect, updateEffect, reorderEffect, removeEffect, effectProperty, authorTransition, makeTransition, resolveProperty, cloneElementEffects, effectMeta } from '../src/editor/document';
import { effectFilter } from '../src/editor/effects';

let document = { ...blankDocument('effects', 'Effects'), duration: 30, elements: [{ id: 's', name: 'Shape', kind: 'shape' as const, parentId: null, visible: true, locked: false, inFrame: 0, outFrame: 30, base: makeBase(), tracks: [], shapeAppearance: { fill: '#808080', borderColor: 'none', borderWidth: 0, radius: 0 } }] };
validateDocument(document);
let authored = addEffect(document, 's', { id: 'focus', type: 'blur', enabled: true, radius: 20 });
authored = addEffect(authored, 's', { id: 'colour', type: 'brightness', enabled: true, multiplier: 2 });
authored = authorTransition(authored, 's', effectProperty('focus', 'radius'), makeTransition('focus-animation', 0, 10, 20, 0, [0, 0, 1, 1]));
authored = authorTransition(authored, 's', effectProperty('colour', 'multiplier'), makeTransition('colour-animation', 0, 10, 2, 1, [0, 0, 1, 1]));
authored = authorTransition(authored, 's', 'x', makeTransition('move', 0, 10, 0, 10));
const original = structuredClone(authored);
const reordered = reorderEffect(authored, 's', 'colour', 0);
assert.deepEqual(reordered.elements[0].effects?.map(effect => effect.id), ['colour', 'focus']);
assert.deepEqual(reordered.elements[0].tracks, authored.elements[0].tracks);
assert.ok(Math.abs(resolveProperty(reordered.elements[0], effectProperty('focus', 'radius'), 5) - 10) < .01);
assert.match(effectFilter(reordered.elements[0], 5), /^brightness\(1\.5.*\) blur\(10/);
assert.deepEqual(authored, original, 'Undo snapshots remain immutable');
const disabled = updateEffect(reordered, 's', 'colour', effect => ({ ...effect, enabled: false }));
assert.ok(!effectFilter(disabled.elements[0], 5).includes('brightness'));
assert.equal(disabled.elements[0].tracks.length, 3);
const removed = removeEffect(disabled, 's', 'focus');
assert.deepEqual(removed.elements[0].tracks.map(track => track.property), [effectProperty('colour', 'multiplier'), 'x']);
validateDocument(removed);
const copy = cloneElementEffects(reordered.elements[0]);
copy.effects![0].enabled = false;
copy.tracks[0].segments[0].curve[0] = .5;
assert.equal(reordered.elements[0].effects![0].enabled, true);
assert.equal(reordered.elements[0].tracks[0].segments[0].curve[0], 0);
const reload = JSON.parse(JSON.stringify(reordered)); validateDocument(reload);
assert.deepEqual(reload, reordered, 'IDs and tracks survive persistence');
for (const type of Object.keys(effectMeta) as (keyof typeof effectMeta)[]) {
  validateDocument(addEffect(document, 's', makeEffect('neutral', type)));
}
for (const bad of [
  {id:'a', type:'unknown', enabled:true, radius:1}, {id:'a', type:'blur', enabled:true, radius:-1},
  {id:'a', type:'blur', enabled:true, radius:81}, {id:'a', type:'brightness', enabled:true, multiplier:Infinity},
  {id:'a', type:'contrast', enabled:true, multiplier:4.1}, {id:'a', type:'saturation', enabled:true, multiplier:-1},
  {id:'a', type:'hue-rotate', enabled:true, degrees:361}, {id:'a', type:'blur', radius:1},
  {id:'bad:id', type:'blur', enabled:true, radius:1}, {id:'a', type:'blur', enabled:true, radius:1, filter:'blur(1px)'},
]) assert.throws(() => validateDocument({ ...document, elements: [{ ...document.elements[0], effects: [bad] }] }));
assert.throws(() => addEffect(authored, 's', makeEffect('focus', 'blur')), /unique/);
assert.throws(() => validateDocument({ ...document, elements: [{ ...document.elements[0], effects: Array.from({length:9}, (_,i) => makeEffect('e'+i, 'blur')) }] }), /at most 8/);
assert.throws(() => authorTransition(authored, 's', effectProperty('focus', 'multiplier'), makeTransition('bad', 0, 10, 0, 1)), /typed parameter/);
assert.throws(() => authorTransition(authored, 's', effectProperty('focus', 'radius'), makeTransition('bad', 0, 10, 0, 81)), /bounds/);
assert.throws(() => validateDocument({ ...authored, elements: [{ ...authored.elements[0], effects: [] }] }), /orphan/);
assert.throws(() => updateEffect(authored, 's', 'focus', effect => ({ ...effect, id:'renamed' })), /stable/);
assert.throws(() => reorderEffect(authored, 's', 'focus', 5), /destination/);
assert.throws(() => validateDocument({ ...authored, width:4097 }), /4096/);
assert.throws(() => validateDocument({ ...authored, elements:[{ ...authored.elements[0], base:makeBase({rotationX:1}) }] }), /2D/);
assert.throws(() => validateDocument({ ...authored, elements:[{ ...authored.elements[0], kind:'video' }] }), /Video/);
assert.equal(document.elements[0].base.blur, 0);
assert.equal(document.elements[0].base.glow, 0);
assert.equal(document.elements[0].base.reveal, 1);
console.log('Effects contract: typed validation, animation identity, order, disable/remove, duplication and persistence PASS');
