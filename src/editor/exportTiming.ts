export function exportFrameCount(sourceFrames: number, timescale: number) {
  const frames = Math.ceil(sourceFrames / timescale);
  if (!Number.isSafeInteger(sourceFrames) || sourceFrames < 1 || !Number.isFinite(timescale) || timescale <= 0 || !Number.isSafeInteger(frames) || frames < 1 || frames > 2_147_483_647) {
    throw new Error('Enter a positive timescale that produces a supported output duration.');
  }
  return frames;
}

export const exportSourceFrame = (outputFrame: number, sourceFrames: number, timescale: number) => Math.min(sourceFrames - 1, outputFrame * timescale);
