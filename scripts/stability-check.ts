import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CompositionDocument, CompositionElement } from '../src/editor/document';
import { makeBase, makeTransition, resolveProperty, stackedChildElements } from '../src/editor/document';
import { DocumentFrameRenderer } from '../src/editor/DocumentRenderer';
import {
  resolveEffectiveVisibility,
  resolvePathPaintEligibility,
  resolveShapePaintEligibility,
  resolveVisibilityStep,
  ROOT_VISIBILITY,
} from '../src/editor/visibility';
import {
  getCompositionVisualCenter,
  getVisibilityProfiles,
  layerRows,
  reorderLayer,
  setLayerPosition,
  resizedComposition,
} from '../src/editor/editorViewModel';

const element = (values: Partial<CompositionElement> & Pick<CompositionElement, 'id' | 'kind'>): CompositionElement => ({
  id: values.id,
  name: values.name ?? values.id,
  kind: values.kind,
  parentId: values.parentId ?? null,
  visible: values.visible ?? true,
  locked: values.locked ?? false,
  inFrame: values.inFrame ?? 0,
  outFrame: values.outFrame ?? 100,
  base: makeBase(values.base),
  tracks: values.tracks ?? [],
  text: values.text,
  textAppearance: values.textAppearance,
  shapeAppearance: values.shapeAppearance,
  imageAppearance: values.imageAppearance,
  pathAppearance: values.pathAppearance,
  motionPathId: values.motionPathId,
  zIndex: values.zIndex,
});

const nestedDocument: CompositionDocument = {
  version: 1,
  id: 'visibility-test',
  name: 'Visibility test',
  presetName: 'Visibility test',
  width: 100,
  height: 100,
  frameOriginX: 0,
  frameOriginY: 0,
  fps: 30,
  duration: 100,
  background: '#000000',
  elements: [
    element({ id: 'root', kind: 'group', base: { opacity: 0.5, reveal: 1 } }),
    element({ id: 'middle', kind: 'group', parentId: 'root', base: { opacity: 0.5, reveal: 0.5 } }),
    element({ id: 'leaf', kind: 'shape', parentId: 'middle', base: { opacity: 0.8, reveal: 1 } }),
  ],
};

const leaf = nestedDocument.elements[2];
const nested = resolveEffectiveVisibility(nestedDocument, leaf, 10);
assert.equal(nested.active, true);
assert.ok(Math.abs(nested.effectiveOpacity - 0.1) < 0.000001, `expected inherited opacity 0.1, received ${nested.effectiveOpacity}`);
assert.ok(Math.abs(nested.effectiveReveal - 0.5) < 0.000001);
assert.deepEqual(layerRows(nestedDocument).map(({ element: item, depth }) => [item.id, depth]), [['root', 0], ['middle', 1], ['leaf', 2]]);
assert.ok(Math.abs((getVisibilityProfiles(nestedDocument).get('leaf')?.maximum ?? 0) - 0.1) < 0.000001);

const stackDocument = { ...nestedDocument, elements: [
  element({ id: 'high', kind: 'shape', zIndex: 10 }),
  element({ id: 'low', kind: 'shape', zIndex: -3 }),
  element({ id: 'implicit', kind: 'shape' }),
  element({ id: 'equal', kind: 'shape', zIndex: 0 }),
  element({ id: 'group', kind: 'group', zIndex: 20 }),
  element({ id: 'child-a', kind: 'shape', parentId: 'group' }),
  element({ id: 'child-b', kind: 'shape', parentId: 'group' }),
] };
const stackIds = (document: CompositionDocument, parentId: string | null = null) => stackedChildElements(document, parentId).map(item => item.id);
assert.deepEqual(stackIds(stackDocument), ['low', 'implicit', 'equal', 'high', 'group']);
assert.deepEqual(layerRows(stackDocument).filter(row => row.depth === 0).map(row => row.position), [5, 4, 3, 2, 1], 'Legacy equal depths have distinct stack positions without rewriting the document.');
for (const position of [1, 2, 3, 4, 5]) {
  const moved = setLayerPosition(stackDocument, 'implicit', position);
  const expected = stackIds(stackDocument).filter(id => id !== 'implicit'); expected.splice(position - 1, 0, 'implicit');
  assert.deepEqual(stackIds(moved), expected);
  assert.deepEqual(stackIds(moved, 'group'), ['child-a', 'child-b']);
  assert.strictEqual(moved.elements.find(item => item.id === 'child-a'), stackDocument.elements[5], 'Moving the group or a root sibling must preserve child data.');
  assert.deepEqual(layerRows(moved).filter(row => row.depth === 0).map(row => row.position), [5, 4, 3, 2, 1]);
}
assert.deepEqual(stackIds(reorderLayer(stackDocument, 'low', 'high', 'before')), ['implicit', 'equal', 'high', 'low', 'group']);
assert.deepEqual(stackIds(reorderLayer(stackDocument, 'group', 'low', 'after')), ['group', 'low', 'implicit', 'equal', 'high']);
assert.deepEqual(stackIds(reorderLayer(stackDocument, 'child-a', 'child-b', 'before'), 'group'), ['child-b', 'child-a']);
assert.strictEqual(reorderLayer(stackDocument, 'low', 'child-a', 'before'), stackDocument, 'Row drops cannot change parents.');
assert.strictEqual(reorderLayer(stackDocument, 'low', 'low', 'before'), stackDocument);
assert.strictEqual(setLayerPosition(stackDocument, 'implicit', 2), stackDocument);
assert.strictEqual(setLayerPosition(stackDocument, 'missing', 1), stackDocument);
assert.strictEqual(setLayerPosition(stackDocument, 'low', NaN), stackDocument);
assert.strictEqual(setLayerPosition(stackDocument, 'low', -100), stackDocument);
assert.deepEqual(stackIds(setLayerPosition(stackDocument, 'low', 100)), ['implicit', 'equal', 'high', 'group', 'low']);
assert.deepEqual(stackIds(setLayerPosition(stackDocument, 'implicit', 3.2)), ['low', 'equal', 'implicit', 'high', 'group']);
const movedGroup = setLayerPosition(stackDocument, 'group', 2);
assert.equal(movedGroup.elements.find(item => item.id === 'group')?.zIndex, 0, 'Explicit group containment survives moving into an implicit depth band.');
assert.equal(stackDocument.elements[0].zIndex, 10, 'Order edits must not mutate the original document or its undo snapshot.');
console.log('PASS unique layer positions, tied/implicit/negative depths, numeric and relative moves, group boundaries and unchanged child data');

const backgroundDocument = {
  ...nestedDocument,
  elements: [element({ id: 'background', kind: 'shape', base: { x: 10, y: 20, width: 40, height: 20 } })],
};
assert.deepEqual(getCompositionVisualCenter(backgroundDocument), { x: 30, y: 30 });
assert.deepEqual(
  resizedComposition({ ...backgroundDocument, width: 100, height: 100, frameOriginX: 10, frameOriginY: 20 }, 80, 60),
  { ...backgroundDocument, width: 80, height: 60, frameOriginX: 20, frameOriginY: 40 },
);

const lifecycleDocument = { ...nestedDocument, elements: nestedDocument.elements.map((item) => item.id === 'root' ? { ...item, outFrame: 10 } : item) };
assert.equal(resolveEffectiveVisibility(lifecycleDocument, lifecycleDocument.elements[2], 10).visible, false);

const opacityDocument = { ...nestedDocument, elements: nestedDocument.elements.map((item) => item.id === 'root' ? { ...item, base: makeBase({ opacity: 0 }) } : item) };
assert.equal(resolveEffectiveVisibility(opacityDocument, opacityDocument.elements[2], 5).visible, false);

assert.deepEqual(resolveShapePaintEligibility('transparent', 'transparent', 0), { fill: false, border: false });
assert.deepEqual(resolveShapePaintEligibility('rgba(255, 0, 0, 0)', '#ffffff', 2), { fill: false, border: true });
assert.deepEqual(resolvePathPaintEligibility('none', '#ffffff', 2, 1), { fill: false, stroke: true });
assert.deepEqual(resolvePathPaintEligibility('none', '#ffffff', 2, 0), { fill: false, stroke: false });

const propertyElement = element({
  id: 'property',
  kind: 'shape',
  base: { x: 10 },
  tracks: [{ property: 'x', segments: [makeTransition('move', 10, 20, 10, 30, [0, 0, 1, 1])] }],
});
const resolvedBeforeVisibility = resolveProperty(propertyElement, 'x', 15);
const propertyDocument = { ...nestedDocument, elements: [propertyElement] };
assert.equal(resolveEffectiveVisibility(propertyDocument, propertyElement, 15).visible, true);
assert.equal(resolveProperty(propertyElement, 'x', 15), resolvedBeforeVisibility);

const imageSource = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lYkAAAAASUVORK5CYII=';
const imageDocument = {
  ...nestedDocument,
  elements: [
    element({ id: 'image', kind: 'image', imageAppearance: { src: imageSource, fit: 'contain', radius: 0 } }),
    element({ id: 'image-fill', kind: 'shape', shapeAppearance: { fill: `url("${imageSource}") center / 100% 100% no-repeat`, borderColor: 'transparent', borderWidth: 0, radius: 0 } }),
  ],
};
const staticPreview = renderToStaticMarkup(createElement(DocumentFrameRenderer, { composition: imageDocument, frame: 0, loadAwareImages: false }));
assert.equal((staticPreview.match(/<img /g) ?? []).length, 2, 'Static previews render images without a Remotion Player context.');

console.log('Stability checks passed: inherited visibility, lifecycle, paint eligibility, reframing and property evaluation.');
