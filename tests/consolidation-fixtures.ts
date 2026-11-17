import { makeBase, type CompositionDocument } from '../src/editor/document';
import { blankDocument } from '../src/shared/compositionSession';

export function scaleDocument(count: number, duration = 360): CompositionDocument {
  return { ...blankDocument('consolidation', 'Consolidation fixture'), duration,
    elements: Array.from({ length: count }, (_, i) => ({
      id: `text-${i}`, name: `Text ${i}`, kind: 'text', parentId: null, visible: true, locked: false,
      inFrame: 0, outFrame: duration, base: makeBase(), tracks: [], text: 'Synthetic',
      textAppearance: { fontFamily: 'Arial', fontWeight: 400, lineHeight: 1.2, textAlign: 'left', color: '#000000', italic: false },
    })),
  };
}

export const fixturePng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lxoAAAAASUVORK5CYII=';
export function imageFillDocument(): CompositionDocument {
  return { ...blankDocument('consolidation', 'Image fill fixture'), elements: [{
    id: 'image-fill', name: 'Image fill', kind: 'shape', parentId: null, visible: true, locked: false,
    inFrame: 0, outFrame: 300, base: makeBase(), tracks: [],
    shapeAppearance: { fill: 'url("/api/projects/consolidation/assets/image") center / 100% 100% no-repeat', borderColor: 'transparent', borderWidth: 0, radius: 0 },
  }] };
}
