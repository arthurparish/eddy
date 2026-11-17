import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cachePreviewFrames } from './preview-frame-cache';
import { fenceMediaPreviewSeeks } from './media-preview-source';

type Sample = Parameters<Parameters<typeof cachePreviewFrames>[0]['_videoSampleSink']['_createDecoder']>[0] extends (sample: infer S) => unknown ? S : never;
let output: (sample: Sample) => unknown = () => {}, copies = 0, closed = 0, reads = 0;
const sample = (timestamp: number, bytes = 4 * 1024 * 1024): Sample => ({ timestamp, codedWidth: 1024, codedHeight: 1024, format: 'RGBA',
  allocationSize: () => bytes, clone() { copies++; let released = false; return { ...this, close() { assert.equal(released, false); released = true; closed++; } }; }, close() {} });
const samples: Parameters<typeof cachePreviewFrames>[0]['_videoSampleSink'] = {
  async _createDecoder(onSample: (sample: Sample) => unknown) { output = onSample; return {}; },
  _createPacketSink() { return { async getPacket(time: number) { return { timestamp: time }; } }; },
  async getSample() { reads++; return null; },
};
const dispose = cachePreviewFrames({ _videoSampleSink: samples });
let forwarded = 0;
await samples._createDecoder(() => forwarded++, () => {});
await samples.getSample(1);
output(sample(0.90)); output(sample(0.95)); output(sample(1));
assert.equal(forwarded, 3);
assert.equal(copies - closed, 2, 'At most two decoder surfaces may be retained');
assert.equal(await samples.getSample(0.90), null, 'Evicted frame must decode again');
const before = reads;
const hit = await samples.getSample(0.9500000001);
assert.equal(hit?.timestamp, 0.95, 'Packet timestamp selects a cached frame despite floating point noise');
assert.equal(reads, before, 'Nearby reverse seek skips GOP decoding');
hit?.close();
await samples.getSample(2); output(sample(2, 9 * 1024 * 1024));
assert.equal(await samples.getSample(2), null, 'Over-budget frames use the existing path');
dispose(); dispose();
assert.equal(copies, closed, 'Dispose closes every retained and returned clone once');
output(sample(2)); assert.equal(copies, closed, 'Late decode output cannot repopulate disposed cache');

const source = await readFile(new URL(import.meta.resolve('@remotion/media')), 'utf8');
const repaired = fenceMediaPreviewSeeks(source);
assert.throws(() => fenceMediaPreviewSeeks(''), /seam changed/);
assert.throws(() => fenceMediaPreviewSeeks(repaired), /seam changed/);
const rendering = source.slice(source.indexOf('// src/video-extraction/get-frames-since-keyframe.ts'));
assert.equal(repaired.slice(repaired.indexOf('// src/video-extraction/get-frames-since-keyframe.ts')), rendering, 'Rendering/export path remains byte-identical');
assert.ok(!cachePreviewFrames.toString().includes('__name'), 'Serialized helper is self-contained');
console.log('PASS seek-cache hit/eviction, byte/surface limits, float timestamps, disposal/late output, pinned seams and unchanged export path');

// A cancelled far seek may consume pending iterator entries before it notices cancellation.
const clearStart = repaired.indexOf('  const clearLastDrawnFrame = () => {');
const clearEnd = repaired.indexOf('  const displayWidth =', clearStart);
const seekStart = repaired.indexOf('  const seek = async ({\n    newTime,');
const seekEnd = repaired.indexOf('  return {\n    startVideoIterator,', seekStart);
assert.ok(clearStart >= 0 && clearEnd > clearStart && seekStart >= 0 && seekEnd > seekStart);
for (const type of ['satisfied', 'not-satisfied']) {
  let finish!: (result: unknown) => void, stale = false, destroyed = false;
  const pending = new Promise(resolve => { finish = resolve; });
  const iterator = { tryToSatisfySeek: () => pending, isDestroyed: () => destroyed, destroy: () => { destroyed = true; } };
  const draws: number[] = [], starts: number[] = [];
  const manager = new Function('iterator', 'draws', 'starts', `
    let videoFrameIterator = iterator, currentSeek = 1, lastDrawnFrame = {}, currentDelayHandle = null;
    const canvas = null, HTMLCanvasElement = class {};
    const getIsLooping = () => false;
    const isSequentialMediaTimeAdvance = () => true;
    const roundTo4Digits = time => Math.round(time * 1000) / 1000;
    const drawFrame = async frame => draws.push(frame.timestamp);
    const startVideoIterator = async time => { starts.push(time); currentSeek = time; draws.push(time); };
    ${repaired.slice(clearStart, clearEnd)}
    ${repaired.slice(seekStart, seekEnd)}
    return {seek, state: () => ({videoFrameIterator, currentSeek, lastDrawnFrame})};
  `)(iterator, draws, starts);
  const cancelled = manager.seek({newTime: 6.8, nonce: {isStale: () => stale}});
  stale = true;
  finish({type, frame: {timestamp: 1.1666666667}});
  await cancelled;
  assert.equal(destroyed, true, 'Cancelled seek must discard the iterator whose entries it consumed');
  assert.deepEqual(manager.state(), {videoFrameIterator: null, currentSeek: null, lastDrawnFrame: null});
  await manager.seek({newTime: 1.2, nonce: {isStale: () => false}});
  assert.deepEqual(starts, [1.2], 'Latest seek restarts at its exact timestamp');
  assert.deepEqual(draws, [1.2], 'Cancelled iterator cannot paint or satisfy a later seek');
}
console.log('PASS cancelled satisfied/unfinished seeks discard consumed iterators before the latest exact seek');
