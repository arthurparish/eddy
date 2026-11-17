import type { AnimatableProperty, CompositionDocument, CompositionElement } from './document';
import {
  descendantIds,
  getElement,
  resolveElementPosition,
  resolveProperty,
  stackedChildElements,
  perspectivePropertyFields, resolvedPerspective, perspectiveHomography, projectPoint,
} from './document';
import { resolveEffectiveVisibility } from './visibility';

export type LayerRow = { element: CompositionElement; depth: number; position: number };
export type VisibilityProfile = { points: string; start: number; end: number; maximum: number };

export const layerRows = (composition: CompositionDocument, collapsed?: ReadonlySet<string>) => {
  const rows: LayerRow[] = [];
  const walk = (parentId: string | null, depth: number) => {
    const siblings = stackedChildElements(composition, parentId);
    [...siblings].reverse().forEach((element, index) => {
      rows.push({ element, depth, position: siblings.length - index });
      if (element.kind === 'group' && !collapsed?.has(element.id)) walk(element.id, depth + 1);
    });
  };
  walk(null, 0);
  return rows;
};

/** Timeline presence is lifecycle + Hide/Show, independent of animated opacity. */
export const timelineVisibleRange = (composition: CompositionDocument, element: CompositionElement) => {
  let start = 0, end = composition.duration;
  const visited = new Set<string>();
  let current: CompositionElement | undefined = element;
  while (current && !visited.has(current.id)) {
    if (!current.visible) return null;
    visited.add(current.id);
    start = Math.max(start, current.inFrame);
    end = Math.min(end, current.outFrame);
    current = current.parentId ? getElement(composition, current.parentId) : undefined;
  }
  return start < end ? { start, end } : null;
};

/** One object per stack position: 1 is the back, sibling count is the front. */
export const setLayerPosition = (composition: CompositionDocument, id: string, position: number) => {
  const element = getElement(composition, id);
  if (!element || !Number.isFinite(position)) return composition;
  const slots = stackedChildElements(composition, element.parentId);
  const from = slots.findIndex(item => item.id === id);
  const to = Math.max(0, Math.min(slots.length - 1, Math.round(position) - 1));
  if (from === to) return composition;
  const ordered = [...slots];
  ordered.splice(from, 1); ordered.splice(to, 0, element);
  let index = 0;
  return { ...composition, elements: composition.elements.map(item => {
    if (item.parentId !== element.parentId) return item;
    const moved = ordered[index];
    // Keep the existing depth bands for render parity, including negative and
    // implicit depths. Source order resolves ties; the UI exposes unique slots.
    const depth = slots[index++].zIndex;
    // Retain an explicit group's containment when it moves to an implicit slot.
    const zIndex = depth ?? (moved.kind === 'group' && moved.zIndex !== undefined ? 0 : undefined);
    return moved.zIndex === zIndex ? moved : { ...moved, zIndex };
  }) };
};

export const reorderLayer = (composition: CompositionDocument, sourceId: string, targetId: string, placement: 'before' | 'after') => {
  const source = getElement(composition, sourceId), target = getElement(composition, targetId);
  if (!source || !target || sourceId === targetId || source.parentId !== target.parentId) return composition;
  const siblings = stackedChildElements(composition, source.parentId).filter(item => item.id !== sourceId);
  const targetIndex = siblings.findIndex(item => item.id === targetId);
  return setLayerPosition(composition, sourceId, targetIndex + (placement === 'before' ? 2 : 1));
};

export const elementIcon = (kind: CompositionElement['kind']) => kind === 'text' ? 'T' : kind === 'shape' ? '○' : kind === 'polygon' ? '△' : kind === 'filled-path' ? '●' : kind === 'image' ? '▧' : kind === 'audio' ? '♪' : kind === 'video' ? '▶' : kind === 'path' ? '⌁' : '▱';

export const elementDisplayName = (name: string) =>
  name === 'Persistent preset title' ? 'Persistent project title' : name;

export const summaryLabel = (property: AnimatableProperty) => {
  if (property === 'x' || property === 'y') return 'MOVE';
  if (property === 'scaleX' || property === 'scaleY') return 'SCALE';
  if (property === 'opacity') return 'FADE';
  if (property === 'width' || property === 'height') return 'SIZE';
  if (property === 'fontSize' || property === 'letterSpacing') return 'TYPE';
  if (property === 'pathProgress') return 'PATH';
  if (property === 'colorMix') return 'COLOUR';
  if (property === 'glow' || property === 'blur') return 'FX';
  if (property.startsWith('effect:')) return 'FX';
  if (property === 'reveal') return 'REVEAL';
  return 'ROTATE';
};

const visibilityProperties = new Set<AnimatableProperty>(['opacity', 'reveal']);
const cameraProperties = new Set<AnimatableProperty>(['x', 'y', 'width', 'height', 'scaleX', 'scaleY', 'pathProgress','rotation','skewX','skewY',...Object.keys(perspectivePropertyFields) as AnimatableProperty[]]);
const DERIVED_CACHE_LIMIT = 4;

const trackSignature = (element: CompositionElement, properties: Set<AnimatableProperty>) => element.tracks
  .filter((track) => properties.has(track.property))
  .map((track) => [track.property, track.segments.map((segment) => [segment.start, segment.end, segment.from, segment.to, ...segment.curve, segment.easing])]);

const visibilitySignature = (composition: CompositionDocument, resolution: number) => JSON.stringify([
  composition.duration,
  resolution,
  composition.elements.map((element) => [
    element.id,
    element.kind,
    element.parentId,
    element.visible,
    element.inFrame,
    element.outFrame,
    element.base.opacity,
    element.base.reveal,
    trackSignature(element, visibilityProperties),
  ]),
]);

const cameraGuideSignature = (composition: CompositionDocument) => JSON.stringify([
  composition.duration,
  composition.elements.some(element => element.visible && element.kind !== 'group' && element.kind !== 'audio' && Math.max(0, element.inFrame) <= Math.min(composition.duration - 1, element.outFrame - 1))
    ? null : [composition.width, composition.height, composition.frameOriginX, composition.frameOriginY],
  composition.paths,
  composition.elements.map((element) => [
    element.id,
    element.name,
    element.kind,
    element.parentId,
    element.visible,
    element.inFrame,
    element.outFrame,
    element.motionPathId,
    element.base.x,
    element.base.y,
    element.base.width,
    element.base.height,
    element.base.scaleX,
    element.base.scaleY,
    element.base.pathProgress,
    element.perspective,element.base.rotation,element.base.skewX,element.base.skewY,
    trackSignature(element, cameraProperties),
  ]),
]);

const visibilityProfileCache = new Map<string, Map<string, VisibilityProfile>>();
type VisualBounds = { left: number; right: number; top: number; bottom: number };
const cameraGuideCache = new Map<string, VisualBounds>();

const cacheDerivedValue = <T,>(cache: Map<string, T>, key: string, create: () => T) => {
  const cached = cache.get(key);
  if (cached) return cached;
  const value = create();
  cache.set(key, value);
  if (cache.size > DERIVED_CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  return value;
};

export const elementAncestry = (composition: CompositionDocument, element: CompositionElement) => {
  const path: CompositionElement[] = [];
  let current: CompositionElement | undefined = element;
  while (current) {
    path.unshift(current);
    current = current.parentId ? getElement(composition, current.parentId) : undefined;
  }
  return path;
};

export const canvasSelectionTarget = (composition: CompositionDocument, hit: CompositionElement, direct = false) => {
  if (direct) return hit;
  const path = elementAncestry(composition, hit).reverse().filter(element => !element.locked);
  // Scene-wide fades should not turn every canvas click into a slide selection.
  return path.find(element => element.perspective?.enabled)
    ?? path.find(element => element.mask && element.mask.type !== 'none' && element.mask.enabled)
    ?? path.find(element => element.tracks.some(track => track.segments.length > 0 && !['opacity', 'reveal'].includes(track.property)))
    ?? hit;
};

const visibilityProfile = (composition: CompositionDocument, element: CompositionElement, resolution: number): VisibilityProfile => {
  const targets = element.kind === 'group'
    ? descendantIds(composition, element.id).map((id) => getElement(composition, id)).filter((item): item is CompositionElement => Boolean(item && item.kind !== 'group'))
    : [element];
  const frames = new Set([0, composition.duration]);
  const add = (frame: number) => frames.add(Math.max(0, Math.min(composition.duration, frame)));
  // Keep authored boundaries even when a one-frame pulse occupies less than a
  // screen pixel. Only changing curves need regular display-resolution samples.
  const boundary = (frame: number) => { add(Math.floor(frame) - 1); add(Math.floor(frame)); add(Math.ceil(frame)); add(Math.ceil(frame) + 1); };
  const step = Math.max(1, Math.ceil(composition.duration / resolution));
  for (const item of new Set(targets.flatMap(target => elementAncestry(composition, target)))) {
    boundary(item.inFrame); boundary(item.outFrame);
    for (const track of item.tracks.filter(track => visibilityProperties.has(track.property))) {
      for (const segment of track.segments) {
        boundary(segment.start); boundary(segment.end);
        if (segment.from === segment.to) continue;
        for (let frame = Math.ceil(Math.max(0, segment.start) / step) * step; frame <= Math.min(composition.duration, segment.end); frame += step) add(frame);
      }
    }
  }
  const samples = [...frames].sort((a, b) => a - b).map(frame => ({ frame, value: targets.reduce((maximum, target) => Math.max(maximum,
    resolveEffectiveVisibility(composition, target, Math.min(frame, composition.duration - 1)).effectiveOpacity), 0) }));
  const first = samples.findIndex(sample => sample.value > 0.000001);
  let last = samples.length - 1;
  while (last >= 0 && samples[last].value <= 0.000001) last--;
  const startIndex = first < 0 ? 0 : Math.max(0, first - 1);
  const endIndex = last < 0 ? samples.length - 1 : Math.min(samples.length - 1, last + 1);
  const start = samples[startIndex].frame, end = samples[endIndex].frame;
  const active = samples.slice(startIndex, endIndex + 1).filter((sample, index, values) =>
    index === 0 || index === values.length - 1 || sample.value !== values[index - 1].value || sample.value !== values[index + 1].value);
  const top = active.map(sample => `${sample.frame - start},${0.5 - sample.value * 0.28}`).join(' ');
  const bottom = [...active].reverse().map(sample => `${sample.frame - start},${0.5 + sample.value * 0.28}`).join(' ');
  return {
    points: `${top} ${bottom}`,
    start,
    end,
    maximum: samples.reduce((maximum, sample) => Math.max(maximum, sample.value), 0),
  };
};

export const getVisibilityProfiles = (composition: CompositionDocument, resolution = 1350) => cacheDerivedValue(
  visibilityProfileCache,
  visibilitySignature(composition, resolution),
  () => new Map(composition.elements.map((element) => [element.id, visibilityProfile(composition, element, resolution)])),
);

const elementWorldCenter = (composition: CompositionDocument, element: CompositionElement, frame: number, path = elementAncestry(composition, element)) => {
  let x = resolveProperty(element, 'width', frame) / 2;
  let y = resolveProperty(element, 'height', frame) / 2;
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const item = path[index];
    const width = resolveProperty(item, 'width', frame);
    const height = resolveProperty(item, 'height', frame);
    const position = resolveElementPosition(composition, item, frame);
    x = position.x + width / 2 + (x - width / 2) * resolveProperty(item, 'scaleX', frame);
    y = position.y + height / 2 + (y - height / 2) * resolveProperty(item, 'scaleY', frame);
  }
  return { x, y };
};

function* compositionVisualBounds(composition: CompositionDocument, includeAll = false): Generator<void, VisualBounds> {
  const authoredBackground = !includeAll && composition.elements.find((element) => element.visible && element.kind === 'shape' && (element.id.toLowerCase() === 'background' || element.name.trim().toLowerCase() === 'background'));
  if (authoredBackground) {
    const { x, y } = elementWorldCenter(composition, authoredBackground, 0);
    return { left: x, right: x, top: y, bottom: y };
  }

  const elements = composition.elements.filter((element) => element.kind !== 'group' && element.kind !== 'audio' && element.visible);
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const element of elements) {
    const first = Math.max(0, element.inFrame);
    const last = Math.min(composition.duration - 1, element.outFrame - 1);
    const path = elementAncestry(composition, element);
    const scaleX = (frame: number) => path.reduce((value, item) => value * Math.abs(resolveProperty(item, 'scaleX', frame)), 1);
    const scaleY = (frame: number) => path.reduce((value, item) => value * Math.abs(resolveProperty(item, 'scaleY', frame)), 1);
    const animated = path.some(item => item.tracks.some(track => cameraProperties.has(track.property) && track.segments.length));
    // Exact frame bounds for animation, one sample for a constant transform.
    // Accumulate directly: never materialize objects*duration samples or spread
    // them as arguments to Math.min/max.
    for (let frame = first; frame <= (animated ? last : Math.min(first, last)); frame += 1) {
      const center = elementWorldCenter(composition, element, frame, path);
      if(path.some(item=>item.perspective?.enabled)) {
        const width=resolveProperty(element,'width',frame),height=resolveProperty(element,'height',frame);
        let points=[{x:0,y:0},{x:width,y:0},{x:width,y:height},{x:0,y:height}];
        for(const item of [...path].reverse()) {
          const w=resolveProperty(item,'width',frame),h=resolveProperty(item,'height',frame),perspective=resolvedPerspective(item,frame);
          if(perspective?.enabled){const matrix=perspectiveHomography(w,h,perspective);points=points.map(p=>projectPoint(matrix,p));}
          const position=resolveElementPosition(composition,item,frame),rotation=resolveProperty(item,'rotation',frame)*Math.PI/180,c=Math.cos(rotation),s=Math.sin(rotation);
          const sx=resolveProperty(item,'scaleX',frame),sy=resolveProperty(item,'scaleY',frame),kx=Math.tan(resolveProperty(item,'skewX',frame)*Math.PI/180),ky=Math.tan(resolveProperty(item,'skewY',frame)*Math.PI/180);
          points=points.map(p=>{const x=(p.x-w/2)*sx,y=(p.y-h/2)*sy,u=x+kx*y,v=y+ky*x;return{x:position.x+w/2+u*c-v*s,y:position.y+h/2+u*s+v*c};});
        }
        for(const p of points){left=Math.min(left,p.x);right=Math.max(right,p.x);top=Math.min(top,p.y);bottom=Math.max(bottom,p.y);}
        if((frame-first)%64===63)yield;
        continue;
      }
      const halfWidth = resolveProperty(element, 'width', frame) * scaleX(frame) / 2;
      const halfHeight = resolveProperty(element, 'height', frame) * scaleY(frame) / 2;
      left = Math.min(left, center.x - halfWidth); right = Math.max(right, center.x + halfWidth);
      top = Math.min(top, center.y - halfHeight); bottom = Math.max(bottom, center.y + halfHeight);
      if ((frame - first) % 64 === 63) yield;
    }
  }
  if (left === Infinity) {
    const x = composition.frameOriginX + composition.width / 2, y = composition.frameOriginY + composition.height / 2;
    return { left: x, right: x, top: y, bottom: y };
  }
  return { left, right, top, bottom };
}

export const getCompositionVisualBoundsKey = (composition: CompositionDocument, includeAll = false) => `${includeAll}:${cameraGuideSignature(composition)}`;

export const getCompositionVisualBounds = (composition: CompositionDocument, includeAll = false) => cacheDerivedValue(
  cameraGuideCache, getCompositionVisualBoundsKey(composition, includeAll), () => {
    const scan = compositionVisualBounds(composition, includeAll);
    let step = scan.next();
    while (!step.done) step = scan.next();
    return step.value;
  },
);

export async function getCompositionVisualBoundsAsync(composition: CompositionDocument, signal: AbortSignal, includeAll = false): Promise<VisualBounds | null> {
  const key = getCompositionVisualBoundsKey(composition, includeAll);
  const cached = cameraGuideCache.get(key);
  if (cached) return signal.aborted ? null : cached;
  const scan = compositionVisualBounds(composition, includeAll);
  while (!signal.aborted) {
    const started = performance.now();
    do {
      const step = scan.next();
      if (step.done) return signal.aborted ? null : cacheDerivedValue(cameraGuideCache, key, () => step.value);
    } while (performance.now() - started < 8 && !signal.aborted);
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  return null;
}

export const getCompositionVisualCenter = (composition: CompositionDocument) => {
  const { left, right, top, bottom } = getCompositionVisualBounds(composition);
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
};

export const resizedComposition = (composition: CompositionDocument, width: number, height: number): CompositionDocument => ({
  ...composition,
  frameOriginX: composition.frameOriginX + (composition.width - width) / 2,
  frameOriginY: composition.frameOriginY + (composition.height - height) / 2,
  width,
  height,
});
