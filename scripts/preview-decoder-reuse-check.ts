import assert from 'node:assert/strict';
import { reusePreviewDecoder } from './preview-decoder-reuse';
import { reducePreviewDecodeWork } from './preview-decode-work';

let created = 0, closed = 0, failFlush = false;
let codec = 'avc', customDecoder: unknown = null, hardwareAcceleration: string | undefined;
const make = (onSample: (sample: any) => unknown, onError: (error: unknown) => unknown) => ({
  codec, customDecoder, decoder: { state: 'configured' }, alphaDecoder: null as unknown,
  decoderConfig: { hardwareAcceleration, description: new Uint8Array([1, 100, 0, 31, 255]) },
  inputTimestamps: [] as number[],
  onSample, onError, decoded: [] as number[],
  decode(packet: any) { this.decoded.push(packet.timestamp); },
  async flush() { if (failFlush) throw new Error('flush failed'); },
  close() { assert.notEqual(this.decoder.state, 'closed'); this.decoder.state = 'closed'; closed++; },
});
const samples = {
  _track: { _backing: { internalTrack: { sampleTable: { sampleCompositionTimeOffsets: [1] } } } },
  async _createDecoder(onSample: (sample: any) => unknown, onError: (error: unknown) => unknown) { created++; return make(onSample, onError); },
  _createPacketSink() { return { async getPacket(time: number) { return { timestamp: time }; } }; },
  async getSample(time: number) { return samples._createDecoder(() => {}, () => {}); },
  samples() { return { async *[Symbol.asyncIterator]() {} }; },
};
const dispose = reusePreviewDecoder({ _videoSampleSink: samples });
const first = await samples._createDecoder(() => {}, () => {});
first.decode({ timestamp: 1 }); await first.flush(); first.close();
const next = await samples._createDecoder(() => {}, () => {});
assert.equal(next, first, 'Fully flushed decoder must be reused');
assert.equal(created, 1);
next.decode({ timestamp: 2 }); next.close(); next.close();
assert.equal(closed, 1, 'Interrupted/unflushed decoder must close');
const failed = await samples._createDecoder(() => {}, () => {});
failFlush = true; await assert.rejects(failed.flush(), /flush failed/); failed.close(); failFlush = false;
assert.equal(closed, 2, 'Flush failures cannot enter the retained slot');
const a = await samples._createDecoder(() => {}, () => {}), b = await samples._createDecoder(() => {}, () => {});
await a.flush(); await b.flush(); a.close(); a.close(); b.close();
assert.equal(closed, 3, 'Only one idle decoder may survive overlapping work');
dispose(); dispose(); assert.equal(closed, created);
await assert.rejects(samples._createDecoder(() => {}, () => {}), /disposed/);

// Exercise both helpers at the real shared decoder factory seam: a lower target must
// replace the previous preroll filter rather than accumulate closures on reuse.
// Use a fresh factory because the previous source is disposed.
samples._createDecoder = async (onSample, onError) => { created++; return make(onSample, onError); };
const disposeFresh = reusePreviewDecoder({ _videoSampleSink: samples });
reducePreviewDecodeWork({ _videoSampleSink: samples });
const high = await samples.getSample(20);
const packet = (timestamp: number) => ({ timestamp, type: 'delta', data: new Uint8Array([0, 0, 0, 2, 1, 0]), sideData: {} });
high.decode(packet(20)); await high.flush(); high.close();
const low = await samples.getSample(10);
assert.equal(low, high); low.decode(packet(9)); low.decode(packet(10));
assert.deepEqual(low.decoded, [20, 10], 'Reused decoder keeps only the current target filter');
low.close(); disposeFresh();
for (const setting of ['codec', 'custom', 'software']) {
  codec = setting === 'codec' ? 'hevc' : 'avc'; customDecoder = setting === 'custom' ? {} : null;
  hardwareAcceleration = setting === 'software' ? 'prefer-software' : undefined;
  const source = { _videoSampleSink: { async _createDecoder(onSample: (s: any) => unknown, onError: (e: unknown) => unknown) { created++; return make(onSample, onError); } } };
  const release = reusePreviewDecoder(source), decoder = await source._videoSampleSink._createDecoder(() => {}, () => {});
  await decoder.flush(); decoder.close(); release(); assert.equal(decoder.decoder.state, 'closed', 'Unsupported path keeps original lifetime');
}
codec = 'avc'; customDecoder = null; hardwareAcceleration = undefined;
{
  const source = { _videoSampleSink: { async _createDecoder(onSample: (s: any) => unknown, onError: (e: unknown) => unknown) { created++; return make(onSample, onError); } } };
  const release = reusePreviewDecoder(source), decoder = await source._videoSampleSink._createDecoder(() => {}, () => {});
  await decoder.flush(); decoder.close();
  let framesClosed = 0; decoder.onSample({ close() { framesClosed++; } }); assert.equal(framesClosed, 1, 'Idle output closes without retaining a completed consumer');
  decoder.onError(new Error('native failure')); assert.equal(decoder.decoder.state, 'closed', 'Idle decoder errors evict the retained slot');
  const reclaimed = await source._videoSampleSink._createDecoder(() => {}, () => {});
  await reclaimed.flush(); reclaimed.close(); reclaimed.decoder.state = 'closed'; closed++;
  reclaimed.onError(new Error('native reclamation')); reclaimed.onError(new Error('duplicate notification'));
  reclaimed.close(); assert.equal(reclaimed.decoder.state, 'closed', 'Native reclamation cannot double-close a retained codec');
  const unmatched = await source._videoSampleSink._createDecoder(() => {}, () => {});
  unmatched.inputTimestamps.push(1); await unmatched.flush(); unmatched.close();
  assert.equal(unmatched.decoder.state, 'closed', 'Undrained timestamp normalization state cannot label a future seek');
  const active = await source._videoSampleSink._createDecoder(() => {}, () => {});
  release(); await active.flush(); active.close();
  assert.equal(active.decoder.state, 'closed', 'A lease completing after source disposal cannot repopulate retained state');
}
{
  let finish!: (decoder: ReturnType<typeof make>) => void;
  const source = { _videoSampleSink: { _createDecoder() { return new Promise<ReturnType<typeof make>>(resolve => { finish = resolve; }); } } };
  const release = reusePreviewDecoder(source), pending = source._videoSampleSink._createDecoder();
  release(); created++; finish(make(() => {}, () => {})); await assert.rejects(pending, /disposed/);
}
assert.equal(closed, created);
assert.ok(!reusePreviewDecoder.toString().includes('__name'), 'Injected helper remains self-contained');
console.log('PASS drained reuse, target filter replacement, cancelled/failed/unsupported close, one idle slot and source disposal');
