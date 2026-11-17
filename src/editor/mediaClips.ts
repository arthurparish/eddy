import { makeBase, type AudioAppearance, type AudioMix, type CompositionDocument, type CompositionElement } from './document';

export const isMediaClip = (element: CompositionElement) => element.kind === 'audio' || element.kind === 'video';
export const clipAudio = (element: CompositionElement): AudioAppearance | undefined => element.kind === 'audio' ? element.audioAppearance
  : element.kind === 'video' && element.videoAppearance?.audio ? { ...element.videoAppearance.audio, src: element.videoAppearance.src, sourceStartFrame: element.videoAppearance.sourceStartFrame } : undefined;
export const clipSourceStart = (element: CompositionElement) => element.audioAppearance?.sourceStartFrame ?? element.videoAppearance?.sourceStartFrame ?? 0;
export const clipSource = (element: CompositionElement) => element.audioAppearance?.src ?? element.videoAppearance?.src ?? '';

export function withClipAudio(element: CompositionElement, mix: AudioMix): CompositionElement {
  const settings: AudioMix = { muted: mix.muted, gain: mix.gain, fadeInFrames: mix.fadeInFrames, fadeOutFrames: mix.fadeOutFrames, fadeRange: mix.fadeRange };
  if (element.kind === 'audio' && element.audioAppearance) return { ...element, audioAppearance: { ...element.audioAppearance, ...settings } };
  if (element.kind === 'video' && element.videoAppearance) return { ...element, videoAppearance: { ...element.videoAppearance, audio: settings } };
  return element;
}

export function enableCompositionAudio(document: CompositionDocument): CompositionDocument {
  if (document.audioEnabled) return document;
  return { ...document, audioEnabled: true, elements: document.elements.map(element => {
    const audio = clipAudio(element);
    return audio ? withClipAudio(element, { ...audio, muted: true }) : element;
  }) };
}

export function audibleClips(document: CompositionDocument) {
  if (!document.audioEnabled) return [];
  const elements = new Map(document.elements.map(element => [element.id, element]));
  return document.elements.flatMap(element => {
    const audio = clipAudio(element);
    if (!audio?.src || audio.muted || audio.gain === 0) return [];
    let start = Math.max(0, element.inFrame), end = Math.min(document.duration, element.outFrame);
    let current: CompositionElement | undefined = element;
    const visited = new Set<string>();
    while (current) {
      if (!current.visible || visited.has(current.id)) return [];
      visited.add(current.id);
      start = Math.max(start, current.inFrame); end = Math.min(end, current.outFrame);
      if (current.parentId && !elements.has(current.parentId)) return [];
      current = current.parentId ? elements.get(current.parentId) : undefined;
    }
    return start < end ? [{ element, audio, start, end }] : [];
  });
}

export function clipGain(element: CompositionElement, frame: number) {
  const audio = clipAudio(element);
  if (!audio || audio.muted || frame < element.inFrame || frame >= element.outFrame) return 0;
  const range = audio.fadeRange ?? { start: element.inFrame, end: element.outFrame };
  const fadeIn = audio.fadeInFrames ? Math.max(0, Math.min(1, (frame - range.start) / audio.fadeInFrames)) : 1;
  const fadeOut = audio.fadeOutFrames ? Math.max(0, Math.min(1, (range.end - frame) / audio.fadeOutFrames)) : 1;
  return audio.gain * fadeIn * fadeOut;
}

function moveElement(element: CompositionElement, delta: number) {
  const next = { ...element, inFrame: element.inFrame + delta, outFrame: element.outFrame + delta,
    tracks: element.tracks.map(track => ({ ...track, segments: track.segments.map(segment => ({ ...segment, start: segment.start + delta, end: segment.end + delta })) })) };
  const audio = clipAudio(next);
  return audio?.fadeRange ? withClipAudio(next, { ...audio, fadeRange: { start: audio.fadeRange.start + delta, end: audio.fadeRange.end + delta } }) : next;
}

/** Move preserves source offsets; edge crops preserve sampled content and the existing fade envelope. */
export function editMediaClip(document: CompositionDocument, id: string, mode: 'move' | 'start' | 'end', requested: number) {
  const element = document.elements.find(item => item.id === id);
  if (!element || !isMediaClip(element) || element.locked) return document;
  const at = Math.round(requested);
  let next: CompositionElement;
  if (mode === 'move') {
    const delta = Math.max(0, Math.min(document.duration - (element.outFrame - element.inFrame), at)) - element.inFrame;
    next = moveElement(element, delta);
  } else {
    const sourceStart = clipSourceStart(element);
    const start = mode === 'start' ? Math.max(0, element.inFrame - sourceStart, Math.min(element.outFrame - 1, at)) : element.inFrame;
    const end = mode === 'end' ? Math.max(start + 1, Math.min(document.duration, at)) : element.outFrame;
    next = { ...element, inFrame: start, outFrame: end };
    const audio = clipAudio(element);
    if (audio) next = withClipAudio(next, { ...audio, fadeRange: audio.fadeRange ?? { start: element.inFrame, end: element.outFrame } });
    if (next.audioAppearance) next = { ...next, audioAppearance: { ...next.audioAppearance, sourceStartFrame: sourceStart + start - element.inFrame } };
    if (next.videoAppearance) next = { ...next, videoAppearance: { ...next.videoAppearance, sourceStartFrame: sourceStart + start - element.inFrame } };
  }
  return { ...document, elements: document.elements.map(item => item.id === id ? next : item) };
}

export function splitMediaClip(document: CompositionDocument, id: string, frame: number, newId: string) {
  const element = document.elements.find(item => item.id === id), at = Math.round(frame);
  if (!element || !isMediaClip(element) || element.locked || at <= element.inFrame || at >= element.outFrame || document.elements.some(item => item.id === newId)) return document;
  const audio = clipAudio(element), range = audio?.fadeRange ?? { start: element.inFrame, end: element.outFrame };
  let left = { ...element, outFrame: at }, right = structuredClone(element);
  right.id = newId; right.name += ' (split)'; right.inFrame = at;
  right.tracks = right.tracks.map(track => ({ ...track, segments: track.segments.map(segment => ({ ...segment, id: `${segment.id}-${newId}` })) }));
  if (audio) { left = withClipAudio(left, { ...audio, fadeRange: range }); right = withClipAudio(right, { ...audio, fadeRange: range }); }
  if (right.audioAppearance) right.audioAppearance.sourceStartFrame += at - element.inFrame;
  if (right.videoAppearance) right.videoAppearance.sourceStartFrame += at - element.inFrame;
  return { ...document, elements: document.elements.flatMap(item => item.id === id ? [left, right] : [item]) };
}

export function detachVideoAudio(document: CompositionDocument, id: string, src: string, newId: string) {
  const element = document.elements.find(item => item.id === id);
  if (!element?.videoAppearance || element.locked || document.elements.some(item => item.id === newId)) return document;
  const audio: AudioAppearance = { muted: false, gain: 1, fadeInFrames: 0, fadeOutFrames: 0, ...element.videoAppearance.audio, src, sourceStartFrame: element.videoAppearance.sourceStartFrame };
  const clip: CompositionElement = { id: newId, name: `${element.name} · audio`, kind: 'audio', parentId: element.parentId, visible: element.visible, locked: false,
    inFrame: element.inFrame, outFrame: element.outFrame, base: makeBase(), tracks: [], audioAppearance: audio };
  const enabled = enableCompositionAudio(document);
  return { ...enabled, elements: [...enabled.elements.map(item => item.id === id ? withClipAudio(item, { ...audio, muted: true }) : item), clip] };
}

export const followingClips = (document: CompositionDocument, element: CompositionElement) => document.elements.filter(item => item.id !== element.id && item.parentId === element.parentId && item.inFrame >= element.outFrame);

export function rippleReplacement(document: CompositionDocument, id: string, durationFrames: number) {
  const element = document.elements.find(item => item.id === id);
  if (!element || !isMediaClip(element)) return document;
  const outFrame = element.inFrame + Math.max(1, Math.ceil(durationFrames) - clipSourceStart(element));
  const delta = outFrame - element.outFrame, moved = new Set(followingClips(document, element).map(item => item.id));
  for (const item of document.elements) {
    let parent = item.parentId;
    while (parent) { if (moved.has(parent)) { moved.add(item.id); break; } parent = document.elements.find(candidate => candidate.id === parent)?.parentId ?? null; }
  }
  if ([...moved].some(key => document.elements.find(item => item.id === key)?.locked)) throw new Error('Unlock the affected clips before shifting following clips.');
  let replacement = { ...element, outFrame };
  const audio = clipAudio(element);
  if (audio) replacement = withClipAudio(replacement, { ...audio, fadeRange: audio.fadeRange ?? { start: element.inFrame, end: element.outFrame } });
  const elements = document.elements.map(item => item.id === id ? replacement : moved.has(item.id) ? moveElement(item, delta) : { ...item });
  let parent = element.parentId;
  while (parent) {
    const group = elements.find(item => item.id === parent)!;
    group.outFrame = Math.max(group.outFrame, ...elements.filter(item => item.parentId === group.id).map(item => item.outFrame));
    parent = group.parentId;
  }
  const duration = Math.max(document.duration, ...elements.map(item => item.outFrame));
  if (duration > 1_000_000 || elements.some(item => item.inFrame < 0 || item.outFrame > 1_000_000)) throw new Error('The replacement exceeds the supported timeline duration.');
  return { ...document, duration, elements };
}
