import { useMemo } from 'react';
import { Audio } from '@remotion/media';
import { Sequence, useCurrentFrame } from 'remotion';
import type { CompositionDocument } from './document';
import { audibleClips, clipGain } from './mediaClips';

/** Keep sound outside captured visual surfaces so stills and feedback never duplicate it. */
export function CompositionAudio({ composition, auditionId }: { composition: CompositionDocument; auditionId?: string | null }) {
  const frame = useCurrentFrame();
  const clips = useMemo(() => audibleClips(composition), [composition]);
  return <>{clips.filter(({ element }) => !auditionId || element.id === auditionId).map(({ element, audio, start, end }) => (
    <Sequence key={element.id} from={start} durationInFrames={end - start} layout="none">
      <Audio src={audio.src} trimBefore={audio.sourceStartFrame + start - element.inFrame}
        volume={clipGain(element, frame)} preservePitch disallowFallbackToHtml5Audio />
    </Sequence>
  ))}</>;
}
