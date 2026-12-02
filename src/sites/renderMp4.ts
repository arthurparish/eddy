import { ExportRenderer } from '../editor/ExportRenderer';
import { exportFrameCount } from '../editor/exportTiming';
import { audibleClips } from '../editor/mediaClips';
import type { CompositionDocument } from '../editor/document';
import { assertWebRenderSupported } from '../shared/webRenderSupport';
import { remotionLicenseKey } from './remotionLicense';

export type RenderProgress = { progress: number; renderedFrames: number };
// Video quality presets; 'medium' is what every export used before the setting existed.
export const exportQualities = ['low', 'medium', 'high', 'very-high'] as const;
export type ExportQuality = typeof exportQualities[number];

// True when the browser took its hardware video encoder back mid-render (a hidden or busy tab).
export const encoderReclaimed = (cause: unknown) => cause instanceof Error && cause.name === 'QuotaExceededError' && /codec.*reclaim/i.test(cause.message);

// Renders a composition to H.264 MP4 in this browser: the editor's Export and the artifact bridge both use it. It checks
// that the browser can encode first, honours `signal`, and restarts once on a software encoder if the hardware
// encoder is reclaimed.
export async function renderMp4(document: CompositionDocument, { timescale = 1, quality = 'medium', signal, onProgress, onRetry }: { timescale?: number; quality?: ExportQuality; signal?: AbortSignal; onProgress?: (value: RenderProgress) => void; onRetry?: () => void } = {}) {
  const durationInFrames = exportFrameCount(document.duration, timescale);
  assertWebRenderSupported(document);
  const muted = audibleClips(document).length === 0;
  const { canRenderMediaOnWeb, renderMediaOnWeb } = await import('@remotion/web-renderer');
  const capability = await canRenderMediaOnWeb({ width: document.width, height: document.height, container: 'mp4', videoCodec: 'h264', videoBitrate: quality, audioCodec: muted ? null : 'aac', muted });
  if (!capability.canRender) throw new Error(`This browser cannot export H.264 MP4: ${capability.issues.filter(issue => issue.severity === 'error').map(issue => issue.message).join(' ')}`);
  const render = (hardwareAcceleration: 'no-preference' | 'prefer-software') => renderMediaOnWeb({
    composition: { id: 'eddy-export', component: ExportRenderer, width: document.width, height: document.height, fps: document.fps, durationInFrames, defaultProps: { composition: document, timescale } },
    inputProps: { composition: document, timescale }, container: 'mp4', videoCodec: 'h264', audioCodec: muted ? null : 'aac', muted, signal,
    licenseKey: remotionLicenseKey, hardwareAcceleration, videoBitrate: quality,
    onProgress: value => { if (!signal?.aborted) onProgress?.({ progress: value.progress, renderedFrames: value.renderedFrames }); },
  });
  let result;
  try {
    result = await render('no-preference');
  } catch (cause) {
    if (signal?.aborted || !encoderReclaimed(cause)) throw cause;
    // Restart the same immutable export once, preferring an encoder outside the hardware pool.
    onRetry?.();
    result = await render('prefer-software');
  }
  return { blob: await result.getBlob(), durationInFrames, audio: !muted };
}
