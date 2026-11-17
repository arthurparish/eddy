import { MenuSelect } from './MenuSelect';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { DocumentRenderer } from './DocumentRenderer';
import { NumericInput } from './NumericInput';
import { usePreviewRecovery } from './usePreviewRecovery';
import {
  previewChannelName,
  readPreviewState,
  type PreviewMessage,
  type PreviewState,
} from './previewChannel';
import { PreviewFit } from './PreviewFit';
import { blankDocument } from '../shared/compositionSession';
import { diagnosticsEnabled, markDiagnostic, readDiagnosticCounters } from './diagnostics';

const formatTime = (frame: number, fps: number) => {
  const seconds = Math.max(0, frame) / fps;
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;
};

const transportedFrame = (frame: number, sentAt: number, fps: number, rate: number) =>
  frame + Math.max(0, Date.now() - sentAt) / 1000 * fps * rate;

export const DetachedPreview = () => {
  const params = new URLSearchParams(window.location.search);
  const sessionId = params.get('session') ?? '';
  const projectId = params.get('project') ?? '';
  const [state, setState] = useState<PreviewState>(() => {
    const stored = readPreviewState(projectId, sessionId);
    return stored
      ? { ...stored, playing: stored.playing ?? false, playbackRate: stored.playbackRate ?? 1 }
      : { composition: blankDocument('preview', 'Waiting for editor'), frame: 0, playing: false, playbackRate: 1 };
  });
  const playerRef = useRef<PlayerRef>(null);
  const recovery = usePreviewRecovery(playerRef, state.composition, state.frame);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const frameRef = useRef(state.frame);
  const stateRef = useRef(state);
  const transportFrameRef = useRef<HTMLInputElement | null>(null);
  const transportTimeRef = useRef<HTMLInputElement | null>(null);
  const transportScrubberRef = useRef<HTMLInputElement | null>(null);
  const timeDisplayRef = useRef<HTMLSpanElement | null>(null);
  const scrubberDraggingRef = useRef(false);
  const pendingScrubberFrameRef = useRef<number | null>(null);
  const scrubberSeekAnimationFrameRef = useRef<number | null>(null);
  const lastUiUpdateRef = useRef(0);
  stateRef.current = state;

  const paintTransportFrame = (frame: number) => {
    if (transportFrameRef.current && document.activeElement !== transportFrameRef.current) transportFrameRef.current.value = String(frame);
    if (transportTimeRef.current && document.activeElement !== transportTimeRef.current) transportTimeRef.current.value = (frame / stateRef.current.composition.fps).toFixed(2);
    if (transportScrubberRef.current) transportScrubberRef.current.value = String(frame);
    if (timeDisplayRef.current) timeDisplayRef.current.textContent = formatTime(frame, stateRef.current.composition.fps);
  };

  const setExactFrame = (frame: number, playing: boolean) => {
    const exact = Math.max(0, Math.min(stateRef.current.composition.duration - 1, Math.round(frame)));
    frameRef.current = exact;
    paintTransportFrame(exact);
    markDiagnostic('detachedPlayerSeekRequests');
    playerRef.current?.seekTo(exact);
    setState((current) => ({ ...current, frame: exact, playing }));
  };

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    const onFrameUpdate = (event: { detail: { frame: number } }) => {
      markDiagnostic('detachedPlayerFrameUpdates');
      if (scrubberDraggingRef.current) return;
      frameRef.current = event.detail.frame;
      paintTransportFrame(event.detail.frame);
      const now = performance.now();
      if (now - lastUiUpdateRef.current < 100) return;
      lastUiUpdateRef.current = now;
      setState((current) => current.frame === event.detail.frame ? current : { ...current, frame: event.detail.frame });
    };
    const onEnded = () => {
      const exact = stateRef.current.composition.duration - 1;
      frameRef.current = exact;
      paintTransportFrame(exact);
      setState((current) => ({ ...current, frame: exact, playing: false }));
    };
    player.addEventListener('frameupdate', onFrameUpdate);
    player.addEventListener('ended', onEnded);
    const onError = () => {
      const exact = player.getCurrentFrame();
      frameRef.current = exact;
      paintTransportFrame(exact);
      setState(current => ({...current, frame: exact, playing: false}));
    };
    player.addEventListener('error', onError);
    return () => {
      player.removeEventListener('frameupdate', onFrameUpdate);
      player.removeEventListener('ended', onEnded);
      player.removeEventListener('error', onError);
    };
  }, [state.composition.id, state.composition.width, state.composition.height, state.composition.duration, recovery.generation]);

  useEffect(() => {
    const channel = new BroadcastChannel(previewChannelName(sessionId));
    channelRef.current = channel;
    channel.onmessage = (event: MessageEvent<PreviewMessage>) => {
      const message = event.data;
      if (message.type === 'composition') {
        const playbackRate = message.payload.playbackRate ?? 1;
        const target = message.payload.playing
          ? transportedFrame(message.payload.frame, message.sentAt, message.payload.composition.fps, playbackRate)
          : message.payload.frame;
        const next = { ...message.payload, frame: Math.round(target), playbackRate };
        frameRef.current = next.frame;
        paintTransportFrame(next.frame);
        setState(next);
        window.setTimeout(() => {
          markDiagnostic('detachedPlayerSeekRequests');
          playerRef.current?.seekTo(Math.max(0, Math.min(next.composition.duration - 1, next.frame)));
          if (next.playing) playerRef.current?.play();
          else playerRef.current?.pause();
        }, 0);
      }
      if (message.type === 'play') {
        const target = transportedFrame(message.frame, message.sentAt, stateRef.current.composition.fps, message.rate);
        setState((current) => ({ ...current, playing: true, playbackRate: message.rate }));
        frameRef.current = target;
        paintTransportFrame(Math.round(target));
        markDiagnostic('detachedPlayerSeekRequests');
        playerRef.current?.seekTo(Math.round(target));
        playerRef.current?.play();
      }
      if (message.type === 'pause') {
        scrubberDraggingRef.current = false;
        playerRef.current?.pause();
        setExactFrame(message.frame, false);
      }
      if (message.type === 'seek') {
        scrubberDraggingRef.current = false;
        playerRef.current?.pause();
        setExactFrame(message.frame, false);
      }
      if (message.type === 'scrubStart') {
        const exact = Math.max(0, Math.min(stateRef.current.composition.duration - 1, Math.round(message.frame)));
        scrubberDraggingRef.current = true;
        playerRef.current?.pause();
        frameRef.current = exact;
        paintTransportFrame(exact);
        setState((current) => ({ ...current, playing: false }));
      }
      if (message.type === 'scrub') {
        const exact = Math.max(0, Math.min(stateRef.current.composition.duration - 1, Math.round(message.frame)));
        frameRef.current = exact;
        paintTransportFrame(exact);
        markDiagnostic('detachedPlayerSeekRequests');
        playerRef.current?.seekTo(exact);
      }
      if (message.type === 'scrubEnd') {
        scrubberDraggingRef.current = false;
        setExactFrame(message.frame, false);
      }
      if (message.type === 'rate') {
        const target = message.playing
          ? transportedFrame(message.frame, message.sentAt, stateRef.current.composition.fps, message.rate)
          : message.frame;
        playerRef.current?.pause();
        setState((current) => ({ ...current, frame: Math.round(target), playing: message.playing, playbackRate: message.rate }));
        frameRef.current = target;
        paintTransportFrame(Math.round(target));
        markDiagnostic('detachedPlayerSeekRequests');
        playerRef.current?.seekTo(Math.round(target));
        if (message.playing) playerRef.current?.play();
      }
      if (message.type === 'sync') {
        const expected = message.playing
          ? transportedFrame(message.frame, message.sentAt, stateRef.current.composition.fps, message.rate)
          : message.frame;
        const current = playerRef.current?.getCurrentFrame() ?? frameRef.current;
        // A slower background editor must not rewind this Player; explicit seeks still can.
        if (Math.abs(current - expected) > 2 && (!message.playing || expected > current)) {
          markDiagnostic('detachedDriftCorrections');
          frameRef.current = expected;
          paintTransportFrame(Math.round(expected));
          markDiagnostic('detachedPlayerSeekRequests');
          playerRef.current?.seekTo(Math.round(expected));
        }
      }
      if (message.type === 'close') window.close();
      if (message.type !== 'close' && message.type !== 'scrub' && diagnosticsEnabled) {
        window.setTimeout(() => channel.postMessage({
          type: 'telemetry',
          frame: playerRef.current?.getCurrentFrame() ?? frameRef.current,
          playing: playerRef.current?.isPlaying() ?? stateRef.current.playing,
          rate: stateRef.current.playbackRate ?? 1,
          projectId: stateRef.current.composition.id,
          counters: readDiagnosticCounters(),
        } satisfies PreviewMessage), 0);
      }
    };
    channel.postMessage({ type: 'ready' } satisfies PreviewMessage);
    return () => {
      channel.close();
      channelRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!diagnosticsEnabled) return;
    const timer = window.setInterval(() => channelRef.current?.postMessage({
      type: 'telemetry',
      frame: playerRef.current?.getCurrentFrame() ?? frameRef.current,
      playing: playerRef.current?.isPlaying() ?? stateRef.current.playing,
      rate: stateRef.current.playbackRate ?? 1,
      projectId: stateRef.current.composition.id,
      counters: readDiagnosticCounters(),
    } satisfies PreviewMessage), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const documentRendererProps = useMemo(() => ({
    composition: state.composition,
    highlightedId: state.highlightedId,
    auditionId: state.auditionId,
  }), [state.composition, state.highlightedId, state.auditionId]);

  const closeDuplicate = () => {
    channelRef.current?.postMessage({ type: 'dock' } satisfies PreviewMessage);
    window.close();
  };

  const control = (action: Extract<PreviewMessage, { type: 'control' }>['action'], frame?: number, rate?: number) => {
    channelRef.current?.postMessage({ type: 'control', action, frame, rate } satisfies PreviewMessage);
  };

  const seekLocally = (frame: number) => {
    const exact = Math.max(0, Math.min(stateRef.current.composition.duration - 1, Math.round(frame)));
    playerRef.current?.pause();
    setExactFrame(exact, false);
    control('seek', exact);
  };

  const beginScrubberDrag = () => {
    if (scrubberDraggingRef.current) return;
    scrubberDraggingRef.current = true;
    playerRef.current?.pause();
    setState((current) => current.playing ? { ...current, playing: false } : current);
    control('scrubStart', frameRef.current);
  };

  const previewScrubberFrame = (frame: number) => {
    const exact = Math.max(0, Math.min(stateRef.current.composition.duration - 1, Math.round(frame)));
    markDiagnostic('detachedScrubberInputEvents');
    frameRef.current = exact;
    paintTransportFrame(exact);
    pendingScrubberFrameRef.current = exact;
    if (scrubberSeekAnimationFrameRef.current !== null) return;
    scrubberSeekAnimationFrameRef.current = requestAnimationFrame(() => {
      scrubberSeekAnimationFrameRef.current = null;
      const pending = pendingScrubberFrameRef.current;
      pendingScrubberFrameRef.current = null;
      if (pending === null) return;
      markDiagnostic('detachedScrubberPreviewSeeks');
      markDiagnostic('detachedPlayerSeekRequests');
      playerRef.current?.seekTo(pending);
      control('scrub', pending);
    });
  };

  const finishScrubberDrag = (frame: number) => {
    if (!scrubberDraggingRef.current) return;
    scrubberDraggingRef.current = false;
    markDiagnostic('detachedScrubberCommits');
    if (scrubberSeekAnimationFrameRef.current !== null) {
      cancelAnimationFrame(scrubberSeekAnimationFrameRef.current);
      scrubberSeekAnimationFrameRef.current = null;
    }
    pendingScrubberFrameRef.current = null;
    const exact = Math.max(0, Math.min(stateRef.current.composition.duration - 1, Math.round(frame)));
    setExactFrame(exact, false);
    control('scrubEnd', exact);
  };

  useEffect(() => () => {
    if (scrubberSeekAnimationFrameRef.current !== null) cancelAnimationFrame(scrubberSeekAnimationFrameRef.current);
  }, []);

  return (
    <main className="detached-preview-shell">
      <header className="detached-preview-header">
        <div><b>Live preview</b><span>{state.composition.name}</span></div>
        <div className="detached-preview-header-meta"><span>Preview connected</span><span>{state.composition.width} × {state.composition.height}</span><span ref={timeDisplayRef}>{formatTime(state.frame, state.composition.fps)}</span></div>
      </header>
      <div className="detached-preview-stage">
        <PreviewFit width={state.composition.width} height={state.composition.height}>
          <Player
            key={`${state.composition.id}-${state.composition.width}-${state.composition.height}-${recovery.generation}`}
            ref={playerRef}
            component={DocumentRenderer}
            errorFallback={recovery.errorFallback}
            inputProps={documentRendererProps}
            durationInFrames={state.composition.duration}
            initialFrame={Math.max(0, Math.min(state.composition.duration - 1, state.frame))}
            moveToBeginningWhenEnded={false}
            compositionWidth={state.composition.width}
            compositionHeight={state.composition.height}
            fps={state.composition.fps}
            playbackRate={state.playbackRate ?? 1}
            preservePitch
            controls={false}
            acknowledgeRemotionLicense
            style={{ width: '100%', height: '100%' }}
          />
        </PreviewFit>
      </div>
      <div className="transport detached-transport">
        <button className="play-button" onClick={() => control('toggle')}>{state.playing ? 'Pause' : 'Play'}</button>
        <button className="transport-restart" onClick={() => seekLocally(0)}>Restart</button>
        <label className="transport-number-control transport-frame-control"><span>Frame</span><NumericInput ref={transportFrameRef} aria-label="Current frame" min="0" max={state.composition.duration - 1} value={state.frame} onFocus={() => seekLocally(frameRef.current)} onCommit={seekLocally} /></label>
        <label className="transport-number-control transport-time-control"><span>Time</span><NumericInput ref={transportTimeRef} aria-label="Current time" min="0" max={state.composition.duration / state.composition.fps} step="0.01" value={(state.frame / state.composition.fps).toFixed(2)} onFocus={() => seekLocally(frameRef.current)} onCommit={value => seekLocally(value * state.composition.fps)} /><i>s</i></label>
        <input
          ref={transportScrubberRef}
          className="transport-scrubber"
          type="range"
          min="0"
          max={state.composition.duration - 1}
          defaultValue={state.frame}
          aria-label="Playback position"
          onPointerDown={beginScrubberDrag}
          onInput={(event) => {
            const next = Number(event.currentTarget.value);
            if (scrubberDraggingRef.current) previewScrubberFrame(next);
            else seekLocally(next);
          }}
          onPointerUp={(event) => finishScrubberDrag(Number(event.currentTarget.value))}
          onPointerCancel={(event) => finishScrubberDrag(Number(event.currentTarget.value))}
          onBlur={(event) => finishScrubberDrag(Number(event.currentTarget.value))}
        />
        <label className="preview-rate-control"><span>Speed</span><MenuSelect aria-label="Preview speed" value={state.playbackRate ?? 1} onChange={(event) => { const rate = Number(event.target.value); setState((current) => ({ ...current, playbackRate: rate })); control('rate', undefined, rate); }}><option value={0.5}>0.5×</option><option value={1}>1×</option><option value={1.5}>1.5×</option><option value={2}>2×</option></MenuSelect></label>
        <button className="transport-dock" onClick={closeDuplicate}>Dock</button>
        <b className="transport-connection is-connected">Connected</b>
      </div>
    </main>
  );
};
