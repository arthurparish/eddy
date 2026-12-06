// Entrance / In / Out is a shorthand over ordinary tracks: each style writes plain segments, reads back from them,
// survives hand edits, and follows the layer's Start and End.
import assert from 'node:assert/strict';
import { authorTransition, makeBase, makeTransition, resolveProperty, type CompositionDocument, type CompositionElement } from '../src/editor/document';
import { ENTRANCE_STYLES, readEntrance, refitEntrance, setEntranceStyle, setEntranceTiming } from '../src/editor/entrance';
import { validateDocument } from '../src/shared/documentValidation';

const layer = { id: 'card', name: 'Card', kind: 'shape', parentId: null, visible: true, locked: false, inFrame: 30, outFrame: 150,
  base: makeBase({ x: 200, y: 300, width: 160, height: 90, opacity: 0.8 }), tracks: [], shapeAppearance: { fill: '#ff0000', borderColor: 'transparent', borderWidth: 0, radius: 0 } } as CompositionElement;
const start: CompositionDocument = { version: 1, id: 'entrance', name: 'Entrance', presetName: '', width: 1280, height: 720, frameOriginX: 0, frameOriginY: 0, duration: 180, fps: 30, background: '#000000', elements: [layer] };
const card = (doc: CompositionDocument) => doc.elements.find(element => element.id === 'card')!;

assert.deepEqual(readEntrance(layer), { style: 'none', inFrames: 0, outFrames: 0 }, 'A layer without the shorthand reads None.');
for (const { value } of ENTRANCE_STYLES.slice(1)) {
  let doc = setEntranceStyle(start, 'card', value);
  doc = setEntranceTiming(doc, 'card', { outFrames: 9 });
  assert.deepEqual(readEntrance(card(doc)), { style: value, inFrames: 12, outFrames: 9 }, `${value} reads back from its tracks (0.4 s default In).`);
  const element = card(doc);
  assert.ok(Math.abs(resolveProperty(element, 'opacity', 30)) < 1e-6, `${value} starts invisible at Start.`);
  assert.ok(Math.abs(resolveProperty(element, 'opacity', 42) - 0.8) < 1e-6, `${value} settles on the layer's own opacity.`);
  assert.ok(Math.abs(resolveProperty(element, 'opacity', 149)) < 1e-6, `${value} is gone by the last frame.`);
  for (const property of ['x', 'y', 'scaleX'] as const) assert.ok(Math.abs(resolveProperty(element, property, 80) - resolveProperty(layer, property, 80)) < 1e-9, `${value} leaves ${property} at rest mid-layer.`);
  assert.equal(element.inFrame, 30); assert.equal(element.outFrame, 150);
  validateDocument(doc);
}
// Fade up rises into place and keeps rising out.
let doc = setEntranceTiming(setEntranceStyle(start, 'card', 'fade-up'), 'card', { outFrames: 10 });
assert.ok(Math.abs(resolveProperty(card(doc), 'y', 30) - 340) < 1e-6); assert.ok(Math.abs(resolveProperty(card(doc), 'y', 149) - 260) < 1e-6);

// Retiming In keeps the style; Out cannot overlap In.
doc = setEntranceTiming(doc, 'card', { inFrames: 200 });
assert.deepEqual(readEntrance(card(doc)), { style: 'fade-up', inFrames: 119, outFrames: 0 }, 'In and Out share the layer range, leaving a frame at rest.');
doc = setEntranceTiming(doc, 'card', { inFrames: 15, outFrames: 10 });

// A segment of the layer's own on the same property is kept, and the entrance settles on it.
doc = authorTransition(doc, 'card', 'y', makeTransition('own-y', 90, 110, 300, 400), 'preserve');
doc = setEntranceStyle(doc, 'card', 'fade-down');
assert.ok(card(doc).tracks.find(track => track.property === 'y')!.segments.some(segment => segment.id === 'own-y'), 'Hand-made segments survive restyling.');
assert.ok(Math.abs(resolveProperty(card(doc), 'y', 149) - 440) < 1e-6, 'The exit leaves from where the layer actually is.');

// Hand-edited shorthand reads Custom; retiming moves its ends without touching its values.
const edited = { ...card(doc), tracks: card(doc).tracks.map(track => track.property === 'y' ? { ...track, segments: track.segments.map(segment => segment.id === 'entrance-y' ? { ...segment, from: 250 } : segment) } : track) };
doc = { ...doc, elements: [edited] };
assert.equal(readEntrance(card(doc)).style, 'custom');
doc = setEntranceTiming(doc, 'card', { inFrames: 20 });
const custom = card(doc).tracks.find(track => track.property === 'y')!.segments.find(segment => segment.id === 'entrance-y')!;
assert.deepEqual([custom.start, custom.end, custom.from], [30, 50, 250], 'Custom keeps its values and only changes length.');

// Start/End moves carry a known entrance with them; None removes only the shorthand.
doc = setEntranceStyle(doc, 'card', 'pop');
doc = refitEntrance({ ...doc, elements: [{ ...card(doc), inFrame: 60, outFrame: 120 }] }, 'card');
assert.ok(Math.abs(resolveProperty(card(doc), 'opacity', 60)) < 1e-6); assert.ok(Math.abs(resolveProperty(card(doc), 'opacity', 119)) < 1e-6);
assert.deepEqual(readEntrance(card(doc)), { style: 'pop', inFrames: 20, outFrames: 10 });
doc = setEntranceStyle(doc, 'card', 'none');
assert.deepEqual(card(doc).tracks.map(track => track.segments.map(segment => segment.id)), [['own-y']], 'None leaves the layer’s own segments.');
console.log('PASS: every entrance style writes plain tracks and reads back; In/Out fit the layer; own segments survive; Custom keeps hand edits; Start/End carry the entrance.');
