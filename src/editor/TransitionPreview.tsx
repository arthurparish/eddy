import { useEffect, useMemo, useState } from 'react';
import { DocumentPreview } from './DocumentRenderer';
import type { AnimatableProperty, CompositionDocument, CompositionElement, SelectedTransition } from './document';
import { descendantIds, getElement, propertyMeta, effectProperties, resolveElementPosition, resolveProperty, setPropertyDefault, textAtFrame } from './document';

export type TransitionPreviewMode = 'isolated' | 'blended';

type PreviewProps = {
  composition: CompositionDocument;
  selection: SelectedTransition;
  mode: TransitionPreviewMode;
  rate: number;
};

type FocusedRendererProps = {
  composition: CompositionDocument;
  frame: number;
  scale: number;
  translateX: number;
  translateY: number;
};

const PREVIEW_WIDTH = 340;
const PREVIEW_HEIGHT = 150;
const properties = Object.keys(propertyMeta) as AnimatableProperty[];

const FocusedRenderer = ({ composition, frame, scale, translateX, translateY }: FocusedRendererProps) => (
  <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', background: 'transparent' }}>
    <div style={{
      position: 'absolute',
      width: composition.width,
      height: composition.height,
      transform: `translate(${translateX}px, ${translateY}px) scale(${scale})`,
      transformOrigin: '0 0',
    }}>
      <DocumentPreview composition={composition} frame={frame} />
    </div>
  </div>
);

const relatedElementIds = (composition: CompositionDocument, elementId: string) => {
  const ids = new Set<string>([elementId, ...descendantIds(composition, elementId)]);
  let current = getElement(composition, elementId);
  while (current?.parentId) {
    ids.add(current.parentId);
    current = getElement(composition, current.parentId);
  }
  return ids;
};

const shiftedComposition = (composition: CompositionDocument, selection: SelectedTransition, mode: TransitionPreviewMode) => {
  const selected = getElement(composition, selection.elementId);
  const selectedTrack = selected?.tracks.find((track) => track.property === selection.property);
  const selectedSegment = selectedTrack?.segments.find((segment) => segment.id === selection.segmentId);
  if (!selected || !selectedSegment) return null;

  const start = selectedSegment.start;
  const duration = Math.max(1, selectedSegment.end - selectedSegment.start);
  const related = relatedElementIds(composition, selected.id);

  const elements = composition.elements.map((element): CompositionElement => {
    const isRelated = related.has(element.id);
    if (!isRelated) return { ...element, visible: false };

    if (mode === 'isolated') {
      const frozen = [...properties, ...effectProperties(element)].reduce((result, property) => setPropertyDefault(result, property, resolveProperty(element, property, start)), element);
      const base = { ...frozen.base };
      if (selection.property !== 'opacity') {
        const visibleOpacity = Math.max(...Array.from({ length: duration + 1 }, (_, offset) => resolveProperty(element, 'opacity', start + offset)));
        base.opacity = visibleOpacity > 0.001 ? visibleOpacity : 1;
      }
      const selectedOnly = element.id === selected.id
        ? [{ property: selection.property, segments: [{ ...selectedSegment, start: 0, end: duration, curve: [...selectedSegment.curve] as typeof selectedSegment.curve }] }]
        : [];
      return { ...frozen, text: element.kind === 'text' ? textAtFrame(element,start) : element.text, textAnimation: undefined, textCues: undefined, inFrame: 0, outFrame: duration + 1, base, tracks: selectedOnly };
    }

    return {
      ...element,
      text: element.kind === 'text' ? textAtFrame({...element,textAnimation:undefined},start) : element.text,
      textAnimation: element.textAnimation ? {...element.textAnimation,start:element.textAnimation.start-start} : undefined,
      textCues: element.textCues?.filter(cue=>cue.frame>start).map(cue=>({...cue,frame:cue.frame-start})),
      inFrame: element.inFrame - start,
      outFrame: element.outFrame - start,
      tracks: element.tracks.map((track) => ({
        ...track,
        segments: track.segments.map((segment) => ({ ...segment, start: segment.start - start, end: segment.end - start, curve: [...segment.curve] as typeof segment.curve })),
      })),
    };
  });

  return {
    document: { ...composition, duration: duration + 1, frameOriginX: 0, frameOriginY: 0, background: 'transparent', elements },
    duration: duration + 1,
  };
};

const worldBounds = (composition: CompositionDocument, elementId: string, frame: number) => {
  const path: CompositionElement[] = [];
  let current = getElement(composition, elementId);
  while (current) {
    path.unshift(current);
    current = current.parentId ? getElement(composition, current.parentId) : undefined;
  }
  if (!path.length) return null;

  let x = 0;
  let y = 0;
  let scaleX = 1;
  let scaleY = 1;
  path.forEach((element) => {
    const position = resolveElementPosition(composition, element, frame);
    x += position.x * scaleX;
    y += position.y * scaleY;
    scaleX *= Math.abs(resolveProperty(element, 'scaleX', frame));
    scaleY *= Math.abs(resolveProperty(element, 'scaleY', frame));
  });
  const selected = path[path.length - 1];
  const width = Math.max(1, resolveProperty(selected, 'width', frame) * scaleX);
  const height = Math.max(1, resolveProperty(selected, 'height', frame) * scaleY);
  return { left: x, top: y, right: x + width, bottom: y + height };
};

const focusTransform = (composition: CompositionDocument, elementId: string, duration: number) => {
  const bounds = Array.from({ length: duration }, (_, frame) => worldBounds(composition, elementId, frame)).filter((item): item is NonNullable<ReturnType<typeof worldBounds>> => Boolean(item));
  if (!bounds.length) return { scale: 1, translateX: 0, translateY: 0 };
  const left = Math.min(...bounds.map((item) => item.left));
  const top = Math.min(...bounds.map((item) => item.top));
  const right = Math.max(...bounds.map((item) => item.right));
  const bottom = Math.max(...bounds.map((item) => item.bottom));
  const regionWidth = Math.max(120, right - left + 54);
  const regionHeight = Math.max(80, bottom - top + 44);
  const scale = Math.max(0.08, Math.min(4, (PREVIEW_WIDTH - 36) / regionWidth, (PREVIEW_HEIGHT - 30) / regionHeight));
  const centerX = (left + right) / 2;
  const centerY = (top + bottom) / 2;
  return {
    scale,
    translateX: PREVIEW_WIDTH / 2 - centerX * scale,
    translateY: PREVIEW_HEIGHT / 2 - centerY * scale,
  };
};

export const TransitionPreview = ({ composition, selection, mode, rate }: PreviewProps) => {
  const [frame, setFrame] = useState(0);
  const preview = useMemo(() => shiftedComposition(composition, selection, mode), [composition, mode, selection]);
  const focus = useMemo(() => preview ? focusTransform(preview.document, selection.elementId, preview.duration) : null, [preview, selection.elementId]);

  useEffect(() => {
    if (!preview) return;
    let request = 0;
    const startedAt = performance.now();
    const loopFrames = Math.max(1, preview.duration - 1);
    const loopDuration = Math.max(1, loopFrames / composition.fps * 1000);
    const animate = (now: number) => {
      const elapsed = ((now - startedAt) * rate) % loopDuration;
      setFrame(Math.min(loopFrames, Math.floor(elapsed / 1000 * composition.fps)));
      request = requestAnimationFrame(animate);
    };
    setFrame(0);
    request = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(request);
  }, [composition.fps, mode, preview, rate, selection.segmentId]);

  if (!preview || !focus) return null;

  return (
    <div className="transition-preview-stage">
      <FocusedRenderer composition={preview.document} frame={frame} {...focus} />
    </div>
  );
};
