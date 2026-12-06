import { resolveProperty, type CompositionElement, type TransitionSegment } from './document';

/**
 * A layer's motion path, read from its X and Y tracks: the route its centre takes, with a key wherever an X or Y
 * segment starts or ends. Moving a key moves X and Y together at that frame, so the path is edited as one curve while
 * the document keeps its ordinary per-property tracks.
 */
export type MotionKey = { frame: number; x: number; y: number };
type Axis = 'x' | 'y';
const EPSILON = 1e-6;

const segmentsOf = (element: CompositionElement, axis: Axis) => element.tracks.find(track => track.property === axis)?.segments ?? [];
export const hasMotionPath = (element: CompositionElement) => !element.motionPathId && element.kind !== 'path' && (['x', 'y'] as Axis[]).some(axis => segmentsOf(element, axis).length > 0);

// At a segment boundary the value is the segment's own endpoint (the curve solver only approximates it there).
const valueAt = (element: CompositionElement, property: Axis | 'width' | 'height', frame: number) => {
  const segments = element.tracks.find(track => track.property === property)?.segments ?? [];
  const ending = segments.find(segment => segment.end === frame), starting = segments.find(segment => segment.start === frame);
  return ending ? ending.to : starting ? starting.from : resolveProperty(element, property, frame);
};
export const centreAt = (element: CompositionElement, frame: number) => ({
  x: valueAt(element, 'x', frame) + valueAt(element, 'width', frame) / 2,
  y: valueAt(element, 'y', frame) + valueAt(element, 'height', frame) / 2,
});

export const motionKeys = (element: CompositionElement): MotionKey[] => {
  const frames = [...new Set((['x', 'y'] as Axis[]).flatMap(axis => segmentsOf(element, axis).flatMap(segment => [segment.start, segment.end])))].sort((a, b) => a - b);
  return frames.map(frame => ({ frame, ...centreAt(element, frame) }));
};

/** The route between the first and last key, one point per frame (thinned past 1200 frames). */
export const motionTrail = (element: CompositionElement) => {
  const keys = motionKeys(element);
  if (keys.length < 2) return keys.map(({ x, y, frame }) => ({ frame, x, y }));
  const first = keys[0].frame, last = keys.at(-1)!.frame, stride = Math.max(1, Math.ceil((last - first) / 1200));
  const points: MotionKey[] = [];
  for (let frame = first; frame < last; frame += stride) points.push({ frame, ...centreAt(element, frame) });
  points.push({ frame: last, ...centreAt(element, last) });
  return points;
};

const withSegments = (element: CompositionElement, axis: Axis, segments: TransitionSegment[]): CompositionElement => {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  return element.tracks.some(track => track.property === axis)
    ? { ...element, tracks: element.tracks.map(track => track.property === axis ? { ...track, segments: sorted } : track) }
    : { ...element, tracks: [...element.tracks, { property: axis, segments: sorted }] };
};

/** Move one axis by `delta` at `frame`. Returns null when that axis can't take a key there (a segment spans it). */
const shiftAxis = (element: CompositionElement, axis: Axis, frame: number, delta: number): CompositionElement | null => {
  let segments = segmentsOf(element, axis);
  if (!segments.some(segment => segment.start === frame || segment.end === frame)) {
    // No key on this axis here: give it the other axis's timing around this frame, so both move together.
    const other: Axis = axis === 'x' ? 'y' : 'x';
    const partners = segmentsOf(element, other).filter(segment => segment.start === frame || segment.end === frame);
    if (!partners.length || partners.some(partner => segments.some(segment => segment.start < partner.end && partner.start < segment.end))) return null;
    const mirrored = partners.map(partner => ({ ...partner, id: `motion-${axis}-${partner.start}-${partner.end}`, curve: [...partner.curve] as TransitionSegment['curve'], easing: partner.easing ? { ...partner.easing } : undefined,
      from: valueAt(element, axis, partner.start), to: valueAt(element, axis, partner.end) }));
    segments = [...segments, ...mirrored];
  }
  const firstStart = Math.min(...segments.map(segment => segment.start));
  const firstFrom = segments.find(segment => segment.start === firstStart)!.from;
  let next = withSegments(element, axis, segments.map(segment => ({
    ...segment, from: segment.start === frame ? segment.from + delta : segment.from, to: segment.end === frame ? segment.to + delta : segment.to,
  })));
  // The value before the first key is the layer's own; keep it joined to the path when it was.
  if (frame === firstStart && Math.abs(next.base[axis] - firstFrom) < EPSILON) next = { ...next, base: { ...next.base, [axis]: next.base[axis] + delta } };
  return next;
};

/** Move the key at `frame` by (dx, dy). An axis that can't take a key at that frame stays put. */
export const moveMotionKey = (element: CompositionElement, frame: number, dx: number, dy: number): CompositionElement => {
  let next = element;
  for (const [axis, delta] of [['x', dx], ['y', dy]] as [Axis, number][]) {
    if (Math.abs(delta) < EPSILON) continue;
    next = shiftAxis(next, axis, frame, delta) ?? next;
  }
  return next;
};
