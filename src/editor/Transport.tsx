import type * as React from 'react';
import { NumericInput } from './NumericInput';
import { MenuSelect } from './MenuSelect';
import { Popover } from './Popover';
import type { MutableRefObject } from 'react';
import type { CompositionDocument } from './document';

export type PreviewPlaybackRate = 0.5 | 1 | 1.5 | 2;
export const PREVIEW_PLAYBACK_RATES: PreviewPlaybackRate[] = [0.5, 1, 1.5, 2];

export type TransportProps = {
  playing: boolean;
  pausePlayback: () => void;
  startPlayback: () => void;
  seek: (next: number) => void;
  transportFrameRef: MutableRefObject<HTMLInputElement | null>;
  composition: CompositionDocument;
  frame: number;
  transportTimeRef: MutableRefObject<HTMLInputElement | null>;
  transportScrubberRef: MutableRefObject<HTMLInputElement | null>;
  beginScrubberDrag: () => void;
  scrubberDraggingRef: MutableRefObject<boolean>;
  previewScrubberFrame: (next: number) => void;
  finishScrubberDrag: (next: number) => void;
  previewPlaybackRate: PreviewPlaybackRate;
  setPreviewPlaybackRate: React.Dispatch<React.SetStateAction<PreviewPlaybackRate>>;
  detached: boolean;
  // Detach and dock live in the ☰ menu; kept here so callers need not change.
  closeDetachedPreview: () => void;
  detachPreview: () => void;
};

// One row under the canvas: play, scrub, time and frame. Restart and speed sit behind ⋯ (Detach preview is in ☰) (kept mounted, so the
// editor's direct DOM updates and keyboard focus still reach them).
export const Transport = ({ playing, pausePlayback, startPlayback, seek, transportFrameRef, composition, frame, transportTimeRef, transportScrubberRef, beginScrubberDrag, scrubberDraggingRef, previewScrubberFrame, finishScrubberDrag, previewPlaybackRate, setPreviewPlaybackRate, detached }: TransportProps) => (
  <div className="transport">
    <button className="play-button" aria-label={playing ? 'Pause preview' : 'Play preview'} onClick={() => playing ? pausePlayback() : startPlayback()}>{playing ? 'Pause' : 'Play'}</button>
    <input
      ref={transportScrubberRef}
      className="transport-scrubber"
      type="range"
      min="0"
      max={composition.duration - 1}
      defaultValue={frame}
      aria-label="Playback position"
      onPointerDown={beginScrubberDrag}
      onInput={(event) => {
        const next = Number(event.currentTarget.value);
        if (scrubberDraggingRef.current) previewScrubberFrame(next);
        else seek(next);
      }}
      onPointerUp={(event) => finishScrubberDrag(Number(event.currentTarget.value))}
      onPointerCancel={(event) => finishScrubberDrag(Number(event.currentTarget.value))}
      onBlur={(event) => finishScrubberDrag(Number(event.currentTarget.value))}
    />
    <label className="transport-number-control transport-time-control"><span>Time</span><NumericInput ref={transportTimeRef} aria-label="Current time" min="0" max={composition.duration / composition.fps} step="0.01" value={(frame / composition.fps).toFixed(2)} onFocus={pausePlayback} onCommit={value => seek(value * composition.fps)} /><i>/ {(composition.duration / composition.fps).toFixed(2)} s</i></label>
    <label className="transport-number-control transport-frame-control"><span>Frame</span><NumericInput ref={transportFrameRef} aria-label="Current frame" min="0" max={composition.duration - 1} value={frame} onFocus={pausePlayback} onCommit={seek} /></label>
    <Popover label="⋯" accessibleLabel="Playback options" className="transport-more" panelClassName="transport-more-panel">
      <button className="transport-restart" onClick={() => seek(0)}>Restart</button>
      <label className="preview-rate-control"><span>Speed</span><MenuSelect aria-label="Preview speed" value={previewPlaybackRate} onChange={(event) => setPreviewPlaybackRate(Number(event.target.value) as PreviewPlaybackRate)}>{PREVIEW_PLAYBACK_RATES.map((rate) => <option key={rate} value={rate}>{rate}×</option>)}</MenuSelect></label>
    </Popover>
    {detached && <b className="transport-connection is-connected">Detached</b>}
  </div>
);
