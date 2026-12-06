import { resolveProperty, updateElement, type AnimatableProperty, type CompositionDocument, type CompositionElement, type Curve, type TransitionSegment } from './document';

/**
 * Entrance / In / Out: a shorthand over ordinary property tracks, not a separate kind of animation.
 *
 * Choosing an entrance writes plain transition segments whose ids start with `entrance-` (at the layer's Start) and,
 * when Out is above zero, `exit-` (ending at the layer's End). The exit continues the entrance's motion: a layer that
 * fades up into view fades up out of it. Everything is read back from those segments, so retiming one on the timeline
 * changes In/Out, and editing them by hand is never overwritten unless the style is chosen again. Other segments on the
 * same properties are left alone; the shorthand animates to and from the value the layer has without it.
 */
export type EntranceStyle = 'none' | 'fade' | 'fade-up' | 'fade-down' | 'slide-left' | 'slide-right' | 'pop';
export const ENTRANCE_STYLES: { value: EntranceStyle; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'fade', label: 'Fade' },
  { value: 'fade-up', label: 'Fade up' },
  { value: 'fade-down', label: 'Fade down' },
  { value: 'slide-left', label: 'Slide left' },
  { value: 'slide-right', label: 'Slide right' },
  { value: 'pop', label: 'Pop' },
];
export type EntranceState = { style: EntranceStyle | 'custom'; inFrames: number; outFrames: number };

const RISE = 40, SLIDE = 80, POP = 0.85;
const EASE_OUT: Curve = [0, 0, 0.58, 1], EASE_IN: Curve = [0.42, 0, 1, 1];
// How far from its resting value each property starts (entrance) or ends (exit). Opacity scales the resting value.
const OFFSETS: Record<Exclude<EntranceStyle, 'none'>, Partial<Record<AnimatableProperty, number>>> = {
  'fade': { opacity: 0 },
  'fade-up': { opacity: 0, y: RISE },
  'fade-down': { opacity: 0, y: -RISE },
  'slide-left': { opacity: 0, x: SLIDE },
  'slide-right': { opacity: 0, x: -SLIDE },
  'pop': { opacity: 0, scaleX: POP, scaleY: POP },
};
const isShorthand = (segment: TransitionSegment, kind?: 'entrance' | 'exit') => kind ? segment.id.startsWith(`${kind}-`) : /^(entrance|exit)-/.test(segment.id);
const shorthandSegments = (element: CompositionElement, kind: 'entrance' | 'exit') =>
  element.tracks.flatMap(track => track.segments.filter(segment => isShorthand(segment, kind)).map(segment => ({ property: track.property, segment })));
const withoutShorthand = (element: CompositionElement): CompositionElement => ({
  ...element, tracks: element.tracks.map(track => ({ ...track, segments: track.segments.filter(segment => !isShorthand(segment)) })).filter(track => track.segments.length),
});

/** Which style a set of entrance (or exit) segments is, judged from where they start relative to where they settle. */
const styleOf = (parts: { property: AnimatableProperty; segment: TransitionSegment }[], kind: 'entrance' | 'exit'): EntranceStyle | 'custom' => {
  if (!parts.length) return 'none';
  const away = (part: { segment: TransitionSegment }) => kind === 'entrance' ? part.segment.from - part.segment.to : part.segment.to - part.segment.from;
  const signature = parts.map(part => part.property === 'opacity' ? 'opacity' : `${part.property}${kind === 'exit' && part.property !== 'scaleX' && part.property !== 'scaleY' ? -Math.sign(away(part)) : Math.sign(away(part))}`).sort().join(',');
  const known: Record<string, EntranceStyle> = {
    'opacity': 'fade', 'opacity,y1': 'fade-up', 'opacity,y-1': 'fade-down', 'opacity,x1': 'slide-left', 'opacity,x-1': 'slide-right', 'opacity,scaleX-1,scaleY-1': 'pop',
  };
  const style = known[signature] as Exclude<EntranceStyle, 'none'> | undefined;
  if (!style) return 'custom';
  // Same properties and directions but different distances means the segments were edited by hand.
  const exact = parts.every(({ property, segment }) => {
    const [settled, moved] = kind === 'entrance' ? [segment.to, segment.from] : [segment.from, segment.to];
    const offset = OFFSETS[style][property]!;
    const expected = property === 'opacity' || property === 'scaleX' || property === 'scaleY' ? settled * offset : settled + offset * (kind === 'entrance' ? 1 : -1);
    return Math.abs(moved - expected) < 1e-6;
  });
  return exact ? style : 'custom';
};
const span = (parts: { segment: TransitionSegment }[]) => parts.length ? Math.max(...parts.map(part => part.segment.end - part.segment.start)) : 0;

export const readEntrance = (element: CompositionElement): EntranceState => {
  const entrance = shorthandSegments(element, 'entrance'), exit = shorthandSegments(element, 'exit');
  const style = entrance.length ? styleOf(entrance, 'entrance') : styleOf(exit, 'exit');
  return { style, inFrames: span(entrance), outFrames: span(exit) };
};

/** The longest In and Out that fit the layer's active range together, leaving a frame at rest. */
const fit = (element: CompositionElement, inFrames: number, outFrames: number) => {
  const room = Math.max(0, element.outFrame - element.inFrame - 1);
  const into = Math.max(0, Math.min(Math.round(inFrames), room));
  return { inFrames: into, outFrames: Math.max(0, Math.min(Math.round(outFrames), room - into)) };
};

const build = (composition: CompositionDocument, element: CompositionElement, style: EntranceStyle, inFrames: number, outFrames: number): CompositionElement => {
  const rest = withoutShorthand(element);
  if (style === 'none') return rest;
  const timing = fit(rest, inFrames, outFrames);
  const lastFrame = Math.min(rest.outFrame, composition.duration) - 1;
  const add = new Map<AnimatableProperty, TransitionSegment[]>();
  for (const [key, offset] of Object.entries(OFFSETS[style]) as [AnimatableProperty, number][]) {
    const away = (settled: number, direction: 1 | -1) => key === 'opacity' ? settled * offset : key === 'scaleX' || key === 'scaleY' ? settled * offset : settled + offset * direction;
    const segments: TransitionSegment[] = [];
    if (timing.inFrames > 0) {
      const start = rest.inFrame, end = start + timing.inFrames, settled = resolveProperty(rest, key, end);
      segments.push({ id: `entrance-${key}`, start, end, from: away(settled, 1), to: settled, curve: [...EASE_OUT] as Curve });
    }
    if (timing.outFrames > 0) {
      const end = lastFrame, start = end - timing.outFrames, settled = resolveProperty(rest, key, start);
      // The exit carries on the way the entrance moved: risen into view, it rises out of it.
      segments.push({ id: `exit-${key}`, start, end, from: settled, to: away(settled, -1), curve: [...EASE_IN] as Curve });
    }
    if (segments.length) add.set(key, segments);
  }
  const tracks = rest.tracks.map(track => add.has(track.property) ? { ...track, segments: [...track.segments, ...add.get(track.property)!].sort((a, b) => a.start - b.start) } : track);
  for (const [property, segments] of add) if (!rest.tracks.some(track => track.property === property)) tracks.push({ property, segments });
  return { ...rest, tracks };
};

/** Choose an entrance style. In/Out keep their current lengths, or default to 0.4 s in and nothing out. */
export const setEntranceStyle = (composition: CompositionDocument, id: string, style: EntranceStyle) => updateElement(composition, id, element => {
  const current = readEntrance(element);
  const inFrames = current.inFrames || Math.round(composition.fps * 0.4);
  return build(composition, element, style, inFrames, current.outFrames);
});

/**
 * Change In or Out (in frames). A known style is rebuilt with the new lengths; a custom one (segments edited by hand)
 * keeps its values and only moves the segment ends, so nothing typed on the timeline is lost.
 */
export const setEntranceTiming = (composition: CompositionDocument, id: string, timing: { inFrames?: number; outFrames?: number }) => updateElement(composition, id, element => {
  const current = readEntrance(element);
  const next = fit(element, timing.inFrames ?? current.inFrames, timing.outFrames ?? current.outFrames);
  if (current.style !== 'custom') {
    const style = current.style === 'none' ? (next.inFrames || next.outFrames ? 'fade' : 'none') : current.style;
    return build(composition, element, style, next.inFrames, next.outFrames);
  }
  const lastFrame = Math.min(element.outFrame, composition.duration) - 1;
  return { ...element, tracks: element.tracks.map(track => ({ ...track, segments: track.segments.flatMap(segment => {
    if (isShorthand(segment, 'entrance')) return next.inFrames ? [{ ...segment, end: segment.start + next.inFrames }] : [];
    if (isShorthand(segment, 'exit')) return next.outFrames ? [{ ...segment, start: lastFrame - next.outFrames, end: lastFrame }] : [];
    return [segment];
  }).sort((a, b) => a.start - b.start) })).filter(track => track.segments.length) };
});

/** After Start or End moves, keep a known entrance at the new Start and the exit at the new End. */
export const refitEntrance = (composition: CompositionDocument, id: string) => updateElement(composition, id, element => {
  const current = readEntrance(element);
  return current.style === 'none' || current.style === 'custom' ? element : build(composition, element, current.style, current.inFrames, current.outFrames);
});
