import { blankDocument } from '../src/shared/compositionSession';
import { BLEND_MODES, makeBase, makeLinearMask, makeRadialMask, type BlendMode, type CompositionElement } from '../src/editor/document';

// Independent W3C separable blend / source-over expectations, in encoded RGB.
export function blendPixel(mode: BlendMode, backdrop: number[], source: number[], alpha = 1, backdropAlpha = 1) {
  const outAlpha = alpha + backdropAlpha * (1 - alpha);
  const rgb = backdrop.map((b, i) => {
    const s = source[i], product = b * s / 255;
    const mixed = mode === 'multiply' ? product : mode === 'screen' ? b + s - product
      : mode === 'overlay' ? b <= 127.5 ? 2 * product : 255 - 2 * (255 - b) * (255 - s) / 255
      : mode === 'darken' ? Math.min(b, s) : mode === 'lighten' ? Math.max(b, s)
      : mode === 'difference' ? Math.abs(b - s) : s;
    return ((1 - backdropAlpha) * alpha * s + backdropAlpha * (1 - alpha) * b + backdropAlpha * alpha * mixed) / outAlpha;
  });
  return [...rgb, outAlpha * 255];
}

export function blendFixtures() {
  const B = [96, 144, 192], S = [176, 112, 64], C = [56, 208, 128];
  const colour = (rgb: number[]) => '#' + rgb.map(n => n.toString(16).padStart(2, '0')).join('');
  const shape = (id: string, rgb = S, parentId: string | null = null, base = {}): CompositionElement => ({
    id, name: id, kind: 'shape', parentId, visible: true, locked: false, inFrame: 0, outFrame: 12,
    base: makeBase({ x: 80, y: 60, width: 160, height: 120, ...base }), tracks: [],
    shapeAppearance: { fill: colour(rgb), borderColor: 'none', borderWidth: 0, radius: 0 },
  });
  const background = () => shape('backdrop', B, null, { x: 30, y: 30, width: 260, height: 180 });
  const group = (id: string, mode: BlendMode = 'normal', parentId: string | null = null, base = {}): CompositionElement => ({
    ...shape(id, S, parentId, { x: 0, y: 0, width: 320, height: 240, ...base }), kind: 'group', shapeAppearance: undefined, blendMode: mode,
  });
  const fixtures: { id: string; expectation: string; document: ReturnType<typeof blankDocument>; frames: number[]; probes: { name: string; x: number; y: number; rgba?: number[] }[] }[] = [];
  const add = (id: string, expectation: string, elements: CompositionElement[], rgba?: number[], x = 140, y = 110) => fixtures.push({
    id, expectation, frames: [4], probes: rgba ? [{ name: 'analytic completed overlap', x, y, rgba }] : [],
    document: { ...blankDocument(id, id), width: 320, height: 240, duration: 12, fps: 30, background: '#000000', elements },
  });
  for (const mode of BLEND_MODES) {
    const front = () => ({ ...shape('foreground'), blendMode: mode });
    const pixel = (rgb = S, alpha = 1, backdropAlpha = 1) => blendPixel(mode, B, rgb, alpha, backdropAlpha);
    add(`${mode}-flat`, 'Two flat opaque editable Shapes; independent separable RGB formula.', [background(), front()], pixel());
    add(`${mode}-opacity`, 'Foreground .5 opacity is applied before blending into the opaque backdrop.', [background(), { ...front(), base: { ...front().base, opacity: .5 } }], pixel(S, .5));
    add(`${mode}-transparent-backdrop`, 'Both layers are partially transparent; unpremultiplied analytic RGB and independent alpha.', [{ ...background(), base: { ...background().base, opacity: .6 } }, { ...front(), base: { ...front().base, opacity: .5 } }], pixel(S, .5, .6));
    add(`${mode}-image`, 'White Image pixels complete before blend into Shape.', [background(), { ...front(), kind: 'image', shapeAppearance: undefined, imageAppearance: { src: '/image.png', fit: 'cover', radius: 0 } }], pixel([255, 255, 255]));
    add(`${mode}-effects`, 'Historical blur/glow then ordered Brightness/Blur stack, then blend.', [background(), { ...front(), base: { ...front().base, blur: 1, glow: 1 }, effects: [{ id: 'gain', type: 'brightness', enabled: true, multiplier: .5 }, { id: 'focus', type: 'blur', enabled: true, radius: 1 }] }], pixel(S.map(v => v / 2)));
    add(`${mode}-linear`, 'Completed effects precede local linear coverage; blend uses masked alpha.', [background(), { ...front(), effects: [{ id: 'gain', type: 'brightness', enabled: true, multiplier: .5 }], mask: makeLinearMask(160, 120) }], pixel(S.map(v => v / 2), 1 - 59.5 / 160));
    add(`${mode}-radial`, 'Completed source uses local radial alpha coverage before blend; analytic probe is in its opaque interior.', [background(), { ...front(), mask: makeRadialMask(160, 120) }], pixel(), 160, 120);
    const children = (parentId: string) => [shape('first', S, parentId), shape('second', C, parentId, { x: 120, y: 90, width: 100, height: 90 })];
    add(`${mode}-group`, 'Group mode applies once to the completed normal child result: top child is C.', [background(), group('g', mode), ...children('g')], pixel(C));
    add(`${mode}-child`, 'Child mode interacts with prior siblings inside the normal isolated Group, then Group composes normally.', [background(), group('g'), shape('first', S, 'g'), { ...shape('second', C, 'g', { x: 120, y: 90, width: 100, height: 90 }), blendMode: mode }], blendPixel(mode, S, C));
    add(`${mode}-nested`, 'Nested completed Group blends locally; outer normal Group merges once.', [background(), group('outer'), shape('local-backdrop', B, 'outer', { x: 30, y: 30, width: 260, height: 180 }), group('g', mode, 'outer'), ...children('g')], pixel(C));
    add(`${mode}-parent-opacity`, 'Completed Group opacity .5 then blend, never opacity per child.', [background(), group('g', mode, null, { opacity: .5 }), ...children('g')], pixel(C, .5));
    add(`${mode}-transformed-child`, 'Rotated child completes in parent space before Group blend; neutral RGB separates affine coverage from H.264 chroma subsampling.', [shape('backdrop', [128, 128, 128], null, { x: 30, y: 30, width: 260, height: 180 }), group('g', mode), { ...shape('first', [176, 176, 176], 'g', { rotation: 20 }) }], blendPixel(mode, [128, 128, 128], [176, 176, 176]), 160, 120);
    add(`${mode}-order-reversed`, 'Blending foreground below normal opaque backdrop changes the result; source order is retained.', [front(), background()], [...B, 255]);
    for (const kind of ['polygon', 'filled-path', 'text'] as const) {
      const target: CompositionElement = { ...front(), kind, shapeAppearance: undefined,
        geometryAppearance: { fill: colour(S), stroke: 'none', strokeWidth: 0, lineJoin: 'round', lineCap: 'round' },
        ...(kind === 'polygon' ? { closed: true, points: [{ x: 0, y: 0 }, { x: 160, y: 0 }, { x: 160, y: 120 }, { x: 0, y: 120 }] } : {}),
        ...(kind === 'filled-path' ? { fillRule: 'evenodd', segments: [{ type: 'move', x: 0, y: 0 }, { type: 'cubic', c1x: 50, c1y: 0, c2x: 110, c2y: 0, x: 160, y: 0 }, { type: 'line', x: 160, y: 120 }, { type: 'line', x: 0, y: 120 }, { type: 'close' }, { type: 'move', x: 20, y: 20 }, { type: 'line', x: 40, y: 20 }, { type: 'line', x: 40, y: 40 }, { type: 'line', x: 20, y: 40 }, { type: 'close' }] } : {}),
        ...(kind === 'text' ? { text: 'PARITY 42', base: makeBase({ x: 42, y: 65, width: 240, height: 65, fontSize: 36, opacity: .6 }), textAppearance: { fontFamily: 'Arial', fontWeight: 400, lineHeight: 1.2, textAlign: 'left', color: colour(S), italic: false } } : {}),
      };
      if (kind === 'text') target.textAppearance!.color = '#b0b0b0';
      add(`${mode}-${kind}`, `Native editable ${kind}; compound cubic FilledPath includes an evenodd hole. Text retains the canonical font metrics with neutral RGB to distinguish glyph coverage from codec chroma edges.`, [kind === 'text' ? shape('backdrop', [128, 128, 128], null, { x: 30, y: 30, width: 260, height: 180 }) : background(), target], kind === 'text' ? undefined : pixel());
    }
  }
  add('ordinary-layering-control', 'Opaque stacking satisfies the composition; no blendMode field authored.', [background(), shape('foreground')], [...S, 255]);
  // Same backdrop pixels on either side of the parent boundary must be invisible to a child mode.
  add('normal-parent-isolation', 'Normal parent isolates a blended child from external root backdrop.', [background(), group('g'), { ...shape('foreground', S, 'g'), blendMode: 'multiply' }], [...S, 255]);
  return fixtures;
}
