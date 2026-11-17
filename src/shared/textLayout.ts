import { resolveElementPosition, resolveProperty, resolvedPerspective, textAtFrame, type CompositionDocument, type CompositionElement } from '../editor/document';

export const textLayoutLimits = { elements: 8, lines: 128, bytes: 160_000 };
export const textLayoutProperties = {
  frame: { type: 'integer', minimum: 0 },
  elementIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: textLayoutLimits.elements, uniqueItems: true },
};
export const textLayoutDescription = 'Read browser-measured typography for 1–8 Text IDs at a current-build frame: element-local layout rectangles, alphabetic lineBaselines, glyphBounds/lineGlyphBounds from shaped glyph metrics, alignmentOffset, typography, resolved box and ancestors with build provenance. Includes explicit baseline/visual alignment before choreography, transforms, clipping and effects. Glyph bounds exclude whitespace, effects and antialias fringes; they are not optical/design judgments. No source, document, preview position or editor UI changes. Requires a responsive browser executor.';

export type TextRect = { x: number; y: number; width: number; height: number };
export type TextMeasurement = { elementId: string; textBounds: TextRect | null; lineRects: TextRect[]; lineCount: number; truncated: boolean;
  glyphBounds: TextRect | null; lineGlyphBounds: (TextRect | null)[]; lineBaselines: number[]; alignmentOffset: { x: number; y: number } };

export function textLayoutElements(document: CompositionDocument, frame: number, ids: unknown): CompositionElement[] {
  if (!Number.isInteger(frame) || frame < 0 || frame >= document.duration) throw new Error('Choose a frame inside the current build.');
  if (!Array.isArray(ids) || !ids.length || ids.length > textLayoutLimits.elements || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) throw new Error('Choose 1–8 unique Text element IDs.');
  return ids.map(id => {
    const element = document.elements.find(element => element.id === id);
    if (!element || element.kind !== 'text') throw new Error(`Text element not found: ${id}`);
    return element;
  });
}

export function validateTextMeasurements(value: unknown, ids: string[]): TextMeasurement[] {
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const rect = (v: any): v is TextRect => v && ['x', 'y', 'width', 'height'].every(key => finite(v[key])) && v.width >= 0 && v.height >= 0;
  if (!Array.isArray(value) || value.length !== ids.length || value.some((v, i) => v?.elementId !== ids[i]
    || !Array.isArray(v.lineRects) || v.lineRects.length > textLayoutLimits.lines || v.lineRects.some((r: unknown) => !rect(r))
    || !Number.isSafeInteger(v.lineCount) || v.lineCount < 0 || v.lineRects.length !== Math.min(v.lineCount, textLayoutLimits.lines) || v.truncated !== (v.lineCount > v.lineRects.length)
    || !Array.isArray(v.lineBaselines) || v.lineBaselines.length !== v.lineRects.length || v.lineBaselines.some((n: unknown) => !finite(n))
    || !Array.isArray(v.lineGlyphBounds) || v.lineGlyphBounds.length !== v.lineRects.length || v.lineGlyphBounds.some((r: unknown) => r !== null && !rect(r))
    || (v.glyphBounds !== null && !rect(v.glyphBounds)) || !finite(v.alignmentOffset?.x) || !finite(v.alignmentOffset?.y)
    || (v.lineCount === 0 ? v.textBounds !== null : !rect(v.textBounds)))
    || new TextEncoder().encode(JSON.stringify(value)).length > textLayoutLimits.bytes) throw new Error('Browser returned invalid or oversized text layout metadata.');
  const copy = (r: TextRect): TextRect => ({ x: r.x, y: r.y, width: r.width, height: r.height });
  return value.map(v => ({ elementId: v.elementId, textBounds: v.textBounds === null ? null : copy(v.textBounds), lineRects: v.lineRects.map(copy), lineCount: v.lineCount, truncated: v.truncated,
    glyphBounds: v.glyphBounds === null ? null : copy(v.glyphBounds), lineGlyphBounds: v.lineGlyphBounds.map((r: TextRect | null) => r === null ? null : copy(r)), lineBaselines: [...v.lineBaselines], alignmentOffset: { x: v.alignmentOffset.x, y: v.alignmentOffset.y } }));
}

export function textLayoutResult(document: CompositionDocument, frame: number, ids: string[], measurements: unknown) {
  const elements = textLayoutElements(document, frame, ids), measured = validateTextMeasurements(measurements, ids);
  const positioning = (element: CompositionElement) => ({
    elementId: element.id, parentId: element.parentId,
    box: { ...resolveElementPosition(document, element, frame), width: resolveProperty(element, 'width', frame), height: resolveProperty(element, 'height', frame) },
    transform: Object.fromEntries((['scaleX', 'scaleY', 'rotation', 'rotationX', 'rotationY', 'skewX', 'skewY', 'opacity', 'reveal'] as const).map(key => [key, resolveProperty(element, key, frame)])),
    transformOrigin: 'box-center',
    ...(element.motionPathId ? { motionPathId: element.motionPathId } : {}),
    ...(element.perspective?.enabled ? { perspective: resolvedPerspective(element, frame) } : {}),
  });
  const result = {
    frame,
    composition: { width: document.width, height: document.height, frameOriginX: document.frameOriginX, frameOriginY: document.frameOriginY },
    coordinates: { textRects: 'element-local pixels from the box top-left, after text alignment and before transforms', boxes: 'parent-local pixels; root boxes use composition coordinates', frameOrigin: 'subtracted from root composition coordinates for the output frame', parentChain: 'root-first', bounds: 'textBounds/lineRects are browser layout; glyphBounds/lineGlyphBounds are shaped glyph outlines excluding whitespace, effects and antialias fringes; before choreography, transforms, masks and clipping', baselines: 'alphabetic baseline Y per reported line; baseline alignment anchors the first line', alignmentOffset: 'translation from legacy line-box layout applied to text and all reported geometry' },
    elements: elements.map((element, i) => {
      const parents: CompositionElement[] = [], seen = new Set([element.id]);
      let parentId = element.parentId;
      while (parentId) {
        const parent = document.elements.find(item => item.id === parentId);
        if (!parent || seen.has(parent.id)) throw new Error('Invalid Text parent hierarchy.');
        seen.add(parent.id); parents.unshift(parent); parentId = parent.parentId;
      }
      const chain = [...parents, element], inFrame = Math.max(0, ...chain.map(e => e.inFrame)), outFrame = Math.min(document.duration, ...chain.map(e => e.outFrame));
      return {
        ...positioning(element), parentChain: parents.map(positioning),
        activeRange: { inFrame, outFrame }, active: chain.every(e => e.visible) && frame >= inFrame && frame < outFrame,
        typography: { ...element.textAppearance, alignment: element.textAppearance?.alignment ?? 'layout', fontSize: resolveProperty(element, 'fontSize', frame), letterSpacing: resolveProperty(element, 'letterSpacing', frame), verticalAlign: element.textAppearance?.alignment === 'baseline' ? 'baseline' : 'center', whiteSpace: 'pre-wrap' },
        textLength: textAtFrame(element, frame).length,
        ...(element.textAnimation?.enabled ? { presentation: { mode: element.textAnimation.mode, unit: element.textAnimation.unit, layoutBasis: 'full text at this frame before presentation animation' } } : {}),
        ...measured[i],
      };
    }),
  };
  if (new TextEncoder().encode(JSON.stringify(result)).length > textLayoutLimits.bytes) throw new Error('Text layout context exceeds 160 KB. Request fewer elements.');
  return result;
}
