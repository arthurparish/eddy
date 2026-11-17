import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { PlayerRef } from '@remotion/player';
import type { CompositionDocument } from './document';

function PreviewFailure({error, onFailure}: {error: Error; onFailure: () => void}) {
  // A latched fallback rerenders on edits; record only the render that failed.
  useLayoutEffect(onFailure, [error]);
  return <div role="alert" data-media-error={error.message}>Preview failed: {error.message}</div>;
}

/** Remotion keeps its error boundary latched until its Player is remounted. */
export function usePreviewRecovery(player: RefObject<PlayerRef>, composition: CompositionDocument, frame: number) {
  const failed = useRef<{composition: CompositionDocument; frame: number} | null>(null);
  const [generation, setGeneration] = useState(0);
  const errorFallback = useCallback(({error}: {error: Error}) => <PreviewFailure error={error} onFailure={() => {
    failed.current = {composition, frame: player.current?.getCurrentFrame() ?? frame};
  }} />, [composition, frame, player]);
  useLayoutEffect(() => {
    if (failed.current && (failed.current.composition !== composition || failed.current.frame !== frame)) {
      failed.current = null;
      setGeneration(current => current + 1);
    }
  }, [composition, frame]);
  useLayoutEffect(() => {
    const current = player.current;
    const seek = () => {
      if (failed.current && failed.current.frame !== current?.getCurrentFrame()) {
        failed.current = null;
        setGeneration(value => value + 1);
      }
    };
    current?.addEventListener('seeked', seek);
    return () => current?.removeEventListener('seeked', seek);
  }, [player, generation, composition.id, composition.width, composition.height]);
  return {generation, errorFallback};
}
