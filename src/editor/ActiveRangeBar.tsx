import { memo, useRef, useState, type MutableRefObject } from 'react';
import type { CompositionElement } from './document';

// Handlers live behind a ref so a selection change, which re-renders the timeline, does not re-render every row's bar.
export type RangeBarActions = { select: (id: string) => void; change: (id: string, update: (element: CompositionElement) => CompositionElement) => void; end: (id: string) => void };
import { elementDisplayName } from './editorViewModel';

type Drag = { mode: 'move' | 'start' | 'end'; x: number; width: number; inFrame: number; outFrame: number; tracks: CompositionElement['tracks'] };

const seconds = (frame: number, fps: number) => `${(frame / fps).toFixed(2)}s`;

// A layer row's active range as a solid bar: drag the middle to move the layer in time (its transitions move with it),
// drag an end to trim. ◆—◆ marks show its transitions. The timing shows on hover and while dragging.
export const ActiveRangeBar = memo(function ActiveRangeBar({ element, duration, fps, range, disabled, actions }: {
  element: CompositionElement; duration: number; fps: number; range: { start: number; end: number }; disabled: boolean; actions: MutableRefObject<RangeBarActions>;
}) {
  const drag = useRef<Drag | null>(null), [dragging, setDragging] = useState(false), [hover, setHover] = useState(false);
  const onSelect = () => actions.current.select(element.id), onChange = (update: (item: CompositionElement) => CompositionElement) => actions.current.change(element.id, update), onEnd = () => actions.current.end(element.id);
  const marks = element.tracks.flatMap(track => track.segments.map(segment => ({ id: segment.id, start: segment.start, end: segment.end })));
  const update = (clientX: number) => {
    const current = drag.current; if (!current) return;
    const delta = Math.round((clientX - current.x) / current.width * duration);
    if (current.mode === 'start') onChange(item => ({ ...item, inFrame: Math.max(0, Math.min(current.outFrame - 1, current.inFrame + delta)) }));
    else if (current.mode === 'end') onChange(item => ({ ...item, outFrame: Math.min(duration, Math.max(current.inFrame + 1, current.outFrame + delta)) }));
    else {
      // Keep the range and every transition inside the composition.
      const starts = [current.inFrame, ...current.tracks.flatMap(track => track.segments.map(segment => segment.start))];
      const ends = [current.outFrame, ...current.tracks.flatMap(track => track.segments.map(segment => segment.end))];
      const shift = Math.max(-Math.min(...starts), Math.min(duration - Math.max(...ends), delta));
      onChange(item => ({ ...item, inFrame: current.inFrame + shift, outFrame: current.outFrame + shift,
        tracks: current.tracks.map(track => ({ ...track, segments: track.segments.map(segment => ({ ...segment, start: segment.start + shift, end: segment.end + shift })) })) }));
    }
  };
  return <>
    <span className={`timeline-visibility-fill ${dragging ? 'is-dragging' : ''} ${disabled ? '' : 'is-draggable'}`} data-kind={element.kind} aria-label={'Active range for ' + elementDisplayName(element.name)}
      title={`Active: frames ${range.start}–${range.end} (end exclusive, including parent timing)`}
      style={{ left: range.start / duration * 100 + '%', width: (range.end - range.start) / duration * 100 + '%' }}
      onPointerDown={event => {
        if (disabled || event.button !== 0) return;
        const track = event.currentTarget.parentElement!.getBoundingClientRect(), bar = event.currentTarget.getBoundingClientRect();
        const edge = Math.min(8, bar.width / 4), offset = event.clientX - bar.left;
        const mode = offset <= edge ? 'start' : offset >= bar.width - edge ? 'end' : element.kind === 'group' ? null : 'move';
        if (!mode) { onSelect(); return; }
        event.preventDefault(); event.stopPropagation(); onSelect();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { mode, x: event.clientX, width: track.width, inFrame: element.inFrame, outFrame: element.outFrame, tracks: element.tracks }; setDragging(true);
      }}
      onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}
      onPointerMove={event => update(event.clientX)}
      onPointerUp={event => { if (!drag.current) return; drag.current = null; setDragging(false); event.currentTarget.releasePointerCapture(event.pointerId); onEnd(); }}
      onPointerCancel={() => { if (!drag.current) return; drag.current = null; setDragging(false); onEnd(); }} />
    {(hover || dragging) && <span className="timeline-range-tip" aria-hidden="true" style={{ left: `calc(${range.end / duration * 100}% + 6px)` }}>{seconds(range.start, fps)} – {seconds(range.end, fps)}</span>}
    {marks.map(mark => <span key={mark.id} className="timeline-segment-mark" aria-hidden="true" style={{ left: mark.start / duration * 100 + '%', width: Math.max(0, mark.end - mark.start) / duration * 100 + '%' }} />)}
  </>;
});
