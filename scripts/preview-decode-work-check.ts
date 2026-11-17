import assert from 'node:assert/strict';
import { reducePreviewDecodeWork } from './preview-decode-work';

const packet = (timestamp: number, headers: number[], lengthSize = 4) => ({
  timestamp, type: 'delta', sideData: {},
  data: Uint8Array.from(headers.flatMap(header => [...Array(lengthSize - 1).fill(0), 2, header, 0])),
});
let decoded: number[] = [], decoder: any, creations = 0, failLookup = false;
let customDecoder: unknown = null, hardwareAcceleration: string | undefined;
let codec = 'avc', description: Uint8Array | undefined = new Uint8Array([1, 100, 0, 31, 255]);
const offsets = [1];
const samples = {
  _track: { _backing: { internalTrack: { sampleTable: { sampleCompositionTimeOffsets: offsets } } } },
  async _createDecoder() { creations++; return { codec, customDecoder, decoderConfig: { description, hardwareAcceleration }, decode(p: { timestamp: number }) { decoded.push(p.timestamp); } }; },
  _createPacketSink() { return { async getPacket(time: number) { if (failLookup) throw new Error('Packet lookup failed'); return { timestamp: Math.floor(time) }; } }; },
  async getSample(_time: number) { decoder = await samples._createDecoder(); return decoder; },
  samples(_start?: number) { const ready = samples._createDecoder(); return { async *[Symbol.asyncIterator]() { decoder = await ready; } }; },
};
reducePreviewDecodeWork({ _videoSampleSink: samples });
await samples.getSample(10.5);
decoder.decode(packet(9, [1]));
decoder.decode(packet(9, [0x41]));
decoder.decode(packet(10, [1]));
decoder.decode(packet(11, [1]));
assert.deepEqual(decoded, [9, 10, 11], 'Skip only nonreference preroll, keeping the exact packet selected by PTS and later output');
console.log('PASS discardable preroll selection');


for (const lengthSize of [1, 2, 3, 4]) {
  description = new Uint8Array([1, 100, 0, 31, 252 + lengthSize - 1]);
  decoded = [];
  await samples.getSample(10.5);
  for (const headers of [[1], [9, 1], [1, 1], [12, 1]]) decoder.decode(packet(9, headers, lengthSize));
  for (const headers of [[0x41], [0x65], [1, 0x41], [6, 1], [7, 1], [8, 1], [20, 1], [0x81], [9], [12]]) decoder.decode(packet(9, headers, lengthSize));
  assert.equal(decoded.length, 10, 'Retain references, mixed slices, metadata/parameter sets, unknown NALs, forbidden-bit and nonslice packets');
  decoded = [];
  decoder.decode(packet(9, [1], lengthSize));
  decoder.decode({ ...packet(9, [1], lengthSize), sideData: { alpha: new Uint8Array([1]) } });
  decoder.decode({ ...packet(9, [1], lengthSize), type: 'key' });
  for (const data of [new Uint8Array(), new Uint8Array([0]), new Uint8Array(lengthSize + 1), new Uint8Array(lengthSize).fill(255), new Uint8Array([...packet(9, [1], lengthSize).data, 0])]) decoder.decode({ ...packet(9, [1], lengthSize), data });
  assert.equal(decoded.length, 7, 'Malformed, alpha and key packets retain the original decoder validation');
}
for (const config of [{ codec: 'hevc', description }, { codec: 'avc', description: undefined }, { codec: 'avc', description: new Uint8Array([1]) }, { codec: 'avc', description: new Uint8Array([0, 100, 0, 31, 255]) }]) {
  codec = config.codec; description = config.description; decoded = [];
  await samples.getSample(10);
  decoder.decode(packet(9, [1]));
  assert.deepEqual(decoded, [9], 'Unsupported codec/packet framing keeps the original path');
}
codec = 'avc'; description = new Uint8Array([1, 100, 0, 31, 255]);
decoded = [];
for await (const _ of samples.samples(10)) {}
decoder.decode(packet(9, [1])); decoder.decode(packet(10, [1])); decoder.decode(packet(11, [1]));
assert.deepEqual(decoded, [10, 11], 'Initial streaming preroll is filtered; target and playback output remain intact');
decoded = [];
for await (const _ of samples.samples()) {}
decoder.decode(packet(9, [1]));
assert.deepEqual(decoded, [9], 'Unbounded iteration cannot inherit a completed seek target');
assert.ok(!reducePreviewDecodeWork.toString().includes('__name'), 'Serialized helper is self-contained');
console.log('PASS AVC length sizes, multislice/reference/alpha/metadata guards, malformed fallback, unsupported codecs, streaming and target lifetime');


offsets.length = 0; decoded = [];
await samples.getSample(10);
decoder.decode(packet(9, [1]));
assert.deepEqual(decoded, [9], 'Missing composition offsets must keep the original B-frame timestamp normalization');
offsets.push(1);
for (const setting of ['custom', 'software']) {
  customDecoder = setting === 'custom' ? {} : null;
  hardwareAcceleration = setting === 'software' ? 'prefer-software' : undefined;
  decoded = []; await samples.getSample(10); decoder.decode(packet(9, [1]));
  assert.deepEqual(decoded, [9], 'Custom/software-interlaced decoder paths retain their original behavior');
}
customDecoder = null; hardwareAcceleration = undefined;
const first = samples.getSample(10), second = samples.getSample(20);
const earlier = await first, later = await second;
decoded = [];
earlier.decode(packet(15, [1])); later.decode(packet(15, [1]));
assert.deepEqual(decoded, [15], 'Concurrent decoder creation captures each request target before awaiting metadata');
failLookup = true; const createdBeforeError = creations;
await assert.rejects(samples.getSample(10), /Packet lookup failed/);
assert.equal(creations, createdBeforeError, 'A failed metadata lookup cannot leave a newly created decoder unowned');
console.log('PASS missing composition offsets, custom/software paths, concurrent target capture and lookup-error ownership');
