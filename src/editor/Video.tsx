import { useRef, type CSSProperties } from 'react';
import { Internals, Sequence } from 'remotion';
import { Video as MediaVideo } from '@remotion/media';
import type { CompositionElement } from './document';
import { resolveImageSource } from './imageSource';

const paint = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/** Paused inspection waits for the requested media frame to be decoded and painted. */
export async function waitForMedia(root: HTMLElement) {
  await paint();
  const deadline = performance.now() + 15_000;
  while (true) {
    const media = [...root.querySelectorAll<HTMLElement>('[data-media-target]')];
    const error = root.querySelector<HTMLElement>('[data-media-error]')?.dataset.mediaError;
    if (error) throw new Error(error);
    const images = [...root.querySelectorAll<HTMLImageElement>('img')];
    if (images.some(image => image.complete && !image.naturalWidth)) throw new Error('An image failed to load. Reload the preview to retry.');
    if (!root.querySelector('[data-media-loading],[data-media-seeking]') && images.every(image => image.complete && image.naturalWidth > 0) && media.every(node => node.dataset.mediaFrame === node.dataset.mediaTarget)) break;
    if (performance.now() > deadline) throw new Error('Media loading timed out at the requested frame.');
    // Poll each display frame; the final paint fence still waits for visibility.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  }
  await paint();
}

export function Video({ element, frame, fps, style }: { element: CompositionElement; frame: number; fps: number; style: CSSProperties }) {
  const src = resolveImageSource(element.videoAppearance?.src ?? '');
  const ref = useRef<HTMLDivElement>(null);
  const buffering = Internals.useBuffering();
  if (!src) return null;
  return <div ref={ref} data-media-target={frame} data-media-loading={buffering?'':undefined} style={{ width: '100%', height: '100%' }}>
    {/* Combine offsets in frames: adding rounded seconds can select the previous source frame. */}
    <Sequence from={element.inFrame} durationInFrames={element.outFrame-element.inFrame} premountFor={fps} style={{width:'100%',height:'100%'}}>
      <Sequence from={-(element.videoAppearance?.sourceStartFrame ?? 0)} layout="none">
      <MediaVideo src={src} muted objectFit={element.videoAppearance?.fit ?? 'contain'}
        style={{ ...style, objectFit: undefined }}
        onVideoFrame={() => { if (ref.current) ref.current.dataset.mediaFrame = String(frame); }}
        onError={error => { if (ref.current) ref.current.dataset.mediaError = String(error); return 'fail'; }} />
      </Sequence>
    </Sequence>
  </div>;
}
