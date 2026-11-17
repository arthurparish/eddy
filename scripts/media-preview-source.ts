import { readFile } from 'node:fs/promises';
import type { Plugin } from 'esbuild';
import { webRendererPlugin } from './web-renderer-source';
import { cachePreviewFrames } from './preview-frame-cache';
import { reducePreviewDecodeWork } from './preview-decode-work';
import { reusePreviewDecoder } from './preview-decoder-reuse';

export const mediaPreviewEntry = /@remotion[\\/]media[\\/]dist[\\/]esm[\\/]index\.mjs$/;

// Guard the 4.0.538 media integration and expose queued work to still inspection.
// Expose pending work on the preview canvas for waitForMedia's paint fence.
export function fenceMediaPreviewSeeks(source: string) {
  const patch = (before: string, after: string) => {
    if (source.split(before).length !== 2) throw new Error('Remotion preview seek seam changed; requalify seek latency: '+before.slice(0,120));
    source = source.replace(before, after);
  };
  const sink = `const canvasSink = new CanvasSink(videoTrack, {
    poolSize: 3,
    fit: "contain",
    alpha: true,
    ...frameSize
  });`;
  if (!source.includes(sink)) throw new Error('Remotion preview decoder seam changed; requalify seek latency.');
  patch(sink, sink.replace('alpha: true', 'alpha: true, decoderOptions: { optimizeForLatency: true }') + `
  const disposePreviewDecoder = (${reusePreviewDecoder.toString()})(canvasSink);
  (${reducePreviewDecodeWork.toString()})(canvasSink);
  const disposePreviewFrames = (${cachePreviewFrames.toString()})(canvasSink);`);
  patch('      prewarmedVideoIteratorCache.destroy();', '      prewarmedVideoIteratorCache.destroy();\n      disposePreviewFrames();\n      disposePreviewDecoder();');
  patch(`  const clearLastDrawnFrame = () => {
    lastDrawnFrame = null;
  };`, `  const clearLastDrawnFrame = () => {
    lastDrawnFrame = null;
  };
  const discardCancelledIterator = () => {
    // Cancelled far seeks can consume entries needed by the next nearby seek.
    currentSeek = null;
    clearLastDrawnFrame();
    videoFrameIterator?.destroy();
    videoFrameIterator = null;
  };`);
  const managerSeek = `  const seek = async ({
    newTime,
    nonce,
    fps,
    playbackRate,
    isPlaying,
    continuousPlayback
  }) => {`;
  patch(managerSeek, managerSeek + `
    // Flushing a single frame pays off under concurrent decode load; 1/2 videos favor streaming.
    const concurrentVideos = canvas instanceof HTMLCanvasElement ? canvas.ownerDocument.querySelectorAll('[data-media-target]').length : 0;
    if (concurrentVideos >= 4 && !isPlaying && !(currentSeek !== null && newTime > currentSeek && newTime - currentSeek <= 0.1)) {
      if (currentSeek !== null && roundTo4Digits(currentSeek) === roundTo4Digits(newTime)) return;
      currentSeek = newTime;
      clearLastDrawnFrame();
      videoFrameIterator?.destroy();
      videoFrameIterator = null;
      const handle = delayPlaybackHandleIfNotPremounting();
      try {
        const frame = await canvasSink.getCanvas(newTime);
        if (nonce.isStale()) currentSeek = null;
        else if (frame) await drawFrame(frame);
      } finally { handle.unblock(); }
      return;
    }`);
  patch('    if (!videoFrameIterator) {\n      return;\n    }\n    if (currentSeek', '    if (!videoFrameIterator) {\n      await startVideoIterator(newTime, nonce);\n      return;\n    }\n    if (currentSeek');
  patch(`      if (nonce.isStale()) {
        if (!videoFrameIterator.isDestroyed() && iterator.initialFrame) {
          await drawFrame(iterator.initialFrame);
        }
        return;
      }`, `      if (nonce.isStale()) { discardCancelledIterator(); return; }`);
  patch('      if (nonce.isStale() || iterator.isDestroyed()) {\n        return;\n      }', '      if (nonce.isStale() || iterator.isDestroyed()) {\n        if (nonce.isStale()) discardCancelledIterator();\n        return;\n      }');
  const seek = `seekToWithQueue = async (newTime, unloopedNewTime, intent) => {
    const nonce = this.nonceManager.createAsyncOperation();
    await this.seekPromiseChain;
    this.seekPromiseChain = this.seekToDoNotCallDirectly(newTime, unloopedNewTime, nonce, intent);
    await this.seekPromiseChain;
  };`;
  if (!source.includes(seek)) throw new Error('Remotion media seek seam changed; requalify the preview fence.');
  return source.replace(seek, `seekToWithQueue = async (newTime, unloopedNewTime, intent) => {
    const canvas = this.canvas instanceof HTMLCanvasElement ? this.canvas : null;
    if (canvas) canvas.dataset.mediaSeeking = String(Number(canvas.dataset.mediaSeeking ?? 0) + 1);
    try {
      const nonce = this.nonceManager.createAsyncOperation();
      await this.seekPromiseChain;
      this.seekPromiseChain = this.seekToDoNotCallDirectly(newTime, unloopedNewTime, nonce, intent);
      await this.seekPromiseChain;
    } finally {
      if (canvas) {
        const pending = Number(canvas.dataset.mediaSeeking) - 1;
        if (pending) canvas.dataset.mediaSeeking = String(pending);
        else delete canvas.dataset.mediaSeeking;
      }
    }
  };`);
}

export const mediaPreviewPlugin: Plugin = {
  name: 'media-preview-seek-fence',
  setup(build) {
    webRendererPlugin.setup(build);
    build.onLoad({ filter: mediaPreviewEntry }, async ({ path }) => ({
      contents: fenceMediaPreviewSeeks(await readFile(path, 'utf8')), loader: 'js',
    }));
  },
};
