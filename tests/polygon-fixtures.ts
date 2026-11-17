import { makeBase, type CompositionDocument } from '../src/editor/document';

export const polygonFixture: CompositionDocument = {
  version: 1, id: 'geometry', name: 'Polygon fixture', presetName: '', width: 320, height: 180, fps: 30, duration: 60,
  frameOriginX: 5, frameOriginY: 3, background: '#000000', elements: [
    { id: 'parent', name: 'Transformed parent', kind: 'group', parentId: null, zIndex: 1, visible: true, locked: false, inFrame: 0, outFrame: 60,
      base: makeBase({ x: 40, y: 10, width: 220, height: 140, rotation: 12, scaleX: 0.8, scaleY: 1.1, skewX: 8 }), tracks: [] },
    { id: 'polygon', name: 'Editable polygon', kind: 'polygon', parentId: 'parent', zIndex: 2, visible: true, locked: false, inFrame: 0, outFrame: 60,
      base: makeBase({ x: 60, y: 30, width: 100, height: 80 }), tracks: [], closed: true,
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }],
      geometryAppearance: { fill: '#ff0000', stroke: '#ffffff', strokeWidth: 2, lineJoin: 'round', lineCap: 'round' } },
  ],
};
