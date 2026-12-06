// The motion path is X and Y edited as one route: keys come from both tracks, moving a key moves both axes at that
// frame, a one-axis animation gains matching timing on the other, and the start stays joined to the layer.
import assert from 'node:assert/strict';
import { makeBase, makeTransition, resolveProperty, type CompositionElement } from '../src/editor/document';
import { centreAt, hasMotionPath, motionKeys, motionTrail, moveMotionKey } from '../src/editor/motionTrail';
import { validateDocument } from '../src/shared/documentValidation';

const layer = (tracks: CompositionElement['tracks']): CompositionElement => ({ id: 'dot', name: 'Dot', kind: 'shape', parentId: null, visible: true, locked: false, inFrame: 0, outFrame: 90,
  base: makeBase({ x: 100, y: 200, width: 40, height: 20 }), tracks, shapeAppearance: { fill: '#ffffff', borderColor: 'transparent', borderWidth: 0, radius: 0 } });
const near = (a: number, b: number, message?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${message ?? ''} ${a} ≠ ${b}`);

// Both axes animated over the same span, then X carries on alone.
let dot = layer([
  { property: 'x', segments: [makeTransition('x1', 0, 30, 100, 400), makeTransition('x2', 30, 60, 400, 600)] },
  { property: 'y', segments: [makeTransition('y1', 0, 30, 200, 50)] },
]);
assert.ok(hasMotionPath(dot)); assert.ok(!hasMotionPath(layer([])), 'A still layer has no motion path.');
assert.deepEqual(motionKeys(dot).map(key => [key.frame, key.x, key.y]), [[0, 120, 210], [30, 420, 60], [60, 620, 60]], 'Keys sit at every X/Y boundary, at the layer’s centre.');
const trail = motionTrail(dot);
assert.equal(trail.length, 61); assert.deepEqual([trail[0].frame, trail.at(-1)!.frame], [0, 60]);

// Moving the middle key moves both axes there and nothing else.
let moved = moveMotionKey(dot, 30, 10, -20);
near(centreAt(moved, 30).x, 430); near(centreAt(moved, 30).y, 40);
near(centreAt(moved, 0).x, 120, 'The first key stays.'); near(centreAt(moved, 60).x, 620, 'The last key stays.');
assert.deepEqual(moved.base, dot.base, 'Moving a middle key leaves the layer’s own position.');

// The last key only exists on X: Y gains a segment with X's timing and curve, so the key moves freely.
moved = moveMotionKey(dot, 60, 0, 30);
const y = moved.tracks.find(track => track.property === 'y')!.segments;
assert.deepEqual(y.map(segment => [segment.id, segment.start, segment.end, segment.from, segment.to]), [['y1', 0, 30, 200, 50], ['motion-y-30-60', 30, 60, 50, 80]]);
assert.deepEqual(y[1].curve, dot.tracks[0].segments[1].curve, 'The new Y segment eases like X.');
near(centreAt(moved, 60).y, 90); near(centreAt(moved, 45).x, centreAt(dot, 45).x, 'X is unchanged.');

// Moving the first key moves the layer's own position with it, so nothing jumps before the animation starts.
moved = moveMotionKey(dot, 0, -50, 0);
assert.equal(moved.base.x, 50); near(centreAt(moved, 0).x, 70); assert.equal(moved.tracks[0].segments[0].from, 50);

// An axis with a segment spanning the key's frame can't take a key there: it stays put, the other axis still moves.
dot = layer([{ property: 'x', segments: [makeTransition('x1', 0, 20, 100, 300)] }, { property: 'y', segments: [makeTransition('y1', 0, 40, 200, 100)] }]);
moved = moveMotionKey(dot, 20, 15, 15);
near(centreAt(moved, 20).x, centreAt(dot, 20).x + 15); assert.deepEqual(moved.tracks[1], dot.tracks[1], 'Y spans frame 20, so it is left alone.');

// Edits stay valid documents.
validateDocument({ version: 1, id: 'motion', name: 'Motion', presetName: '', width: 1280, height: 720, frameOriginX: 0, frameOriginY: 0, duration: 90, fps: 30, background: '#000000', elements: [moveMotionKey(layer([
  { property: 'x', segments: [makeTransition('x1', 0, 30, 100, 400), makeTransition('x2', 30, 60, 400, 600)] }]), 30, 5, 5)] });
console.log('PASS: keys at every X/Y boundary; a key moves both axes at its frame; a one-axis animation gains matching timing; the first key carries the layer’s position; a spanning segment is left alone; results validate.');
