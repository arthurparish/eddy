import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { scaleDocument } from '../tests/consolidation-fixtures';
import { makeBase, makeTransition, type CompositionDocument } from '../src/editor/document';
import { getCompositionVisualCenter, getVisibilityProfiles } from '../src/editor/editorViewModel';
import { resolveEffectiveVisibility } from '../src/editor/visibility';

// Exercise the production view-model seam, including duration and cold invalidation.
for (const [objects, frames] of [[73, 360], [200, 1800], [500, 3600], [1, 1_000_000]]) {
  const document = scaleDocument(objects, frames), started = performance.now();
  const profiles = getVisibilityProfiles(document);
  const characters = [...profiles.values()].reduce((total, profile) => total + profile.points.length, 0);
  assert.ok(characters < objects * 250, `Constant visibility must not materialize every frame: ${characters} characters`);
  const center = getCompositionVisualCenter(document);
  assert.ok(Number.isFinite(center.x) && Number.isFinite(center.y));
  assert.equal(getVisibilityProfiles({ ...document, name: 'Renamed' }), profiles, 'Unrelated edits reuse visibility');
  console.log(JSON.stringify({ objects, frames, characters, totalMs: performance.now() - started, center }));
}

for (const [objects, frames] of [[200, 1800], [500, 3600]]) {
  const document = scaleDocument(objects, frames);
  document.elements = document.elements.map(element => ({ ...element, tracks: [{ property: 'x', segments: [makeTransition('move', 1, frames - 2, 0, 100, [0.2, 0.8, 0.7, 0.1])] }] }));
  const started = performance.now(), center = getCompositionVisualCenter(document);
  assert.deepEqual(center, { x: 100, y: 50 });
  console.log(JSON.stringify({ animatedObjects: objects, frames, centreMs: performance.now() - started }));
}

const document: CompositionDocument = { ...scaleDocument(3, 91), elements: [
  { ...scaleDocument(1).elements[0], id: 'parent', kind: 'group', base: makeBase({ x: 15, y: 25, scaleX: 1.5, scaleY: 0.7 }),
    tracks: [{ property: 'opacity', segments: [makeTransition('parent-fade', 20, 45, 0, 1, [0.2, 0.8, 0.7, 0.1])] }] },
  { ...scaleDocument(1).elements[0], id: 'child', parentId: 'parent', inFrame: 7, outFrame: 80,
    base: makeBase({ width: 70, height: 50, x: 30, y: 10 }),
    tracks: [{ property: 'x', segments: [makeTransition('move', 10, 35, 30, 130, [0.2, 0.8, 0.7, 0.1])] },
      { property: 'opacity', segments: [makeTransition('fade', 50, 65, 1, 0, [0, 0, 1, 1])] }] },
  { ...scaleDocument(1).elements[0], id: 'pulse', inFrame: 53, outFrame: 54, base: makeBase({ x: 400, y: 50 }) },
] };
const profiles = getVisibilityProfiles(document);
for (const element of document.elements.filter(element => element.kind !== 'group')) {
  const profile = profiles.get(element.id)!;
  const points = profile.points.split(' ').map(point => point.split(',').map(Number));
  const top = points.slice(0, points.length / 2);
  for (let frame = profile.start; frame <= profile.end; frame++) {
    const x = frame - profile.start;
    const next = top.findIndex(point => point[0] >= x);
    const a = top[Math.max(0, next - 1)], b = top[next < 0 ? top.length - 1 : next];
    const y = a[0] === b[0] ? a[1] : a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]);
    const expected = resolveEffectiveVisibility(document, element, Math.min(frame, document.duration - 1)).effectiveOpacity;
    assert.ok(Math.abs((0.5 - y) / 0.28 - expected) < 0.00001, `${element.id} visibility at ${frame}`);
  }
}
const hidden = { ...document, elements: document.elements.map(element => element.id === 'parent' ? { ...element, visible: false } : element) };
assert.equal(getVisibilityProfiles(hidden).get('child')!.maximum, 0, 'Ancestor edits invalidate child visibility');
const longPulse = { ...scaleDocument(1, 1_000_000), elements: [{ ...scaleDocument(1).elements[0], inFrame: 123_456, outFrame: 123_457 }] };
assert.equal(getVisibilityProfiles(longPulse).get('text-0')!.maximum, 1, 'Sub-pixel pulses survive sampling');
const animated = { ...scaleDocument(1, 1_000_000), elements: [{ ...scaleDocument(1, 1_000_000).elements[0], tracks: [
  { property: 'opacity' as const, segments: [makeTransition('long-fade', 0, 999_999, 0, 1, [0, 0, 1, 1])] },
] }] };
assert.ok(getVisibilityProfiles(animated).get('text-0')!.points.length < 250_000, 'Animated geometry is bounded by display resolution');

// Expected centre includes exact animated samples and inherited transforms.
const moving = { ...scaleDocument(1, 40), elements: [{ ...scaleDocument(1, 40).elements[0], base: makeBase({ x: 10, y: 20, width: 100, height: 60 }),
  tracks: [{ property: 'x' as const, segments: [makeTransition('move', 5, 20, 10, 110, [0, 0, 1, 1])] }] }] };
assert.deepEqual(getCompositionVisualCenter(moving), { x: 110, y: 50 });
assert.deepEqual(getCompositionVisualCenter({ ...moving, elements: [] }), { x: 960, y: 540 });
console.log('PASS bounded timeline geometry, exact short visibility, ancestry invalidation, narrow pulses and centre');
