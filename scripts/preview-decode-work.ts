type Packet = { timestamp: number; type: string; data: Uint8Array; sideData: { alpha?: unknown } };
type Decoder = {
  codec: string; customDecoder: unknown;
  decoderConfig: { description?: ArrayBuffer | ArrayBufferView; hardwareAcceleration?: string };
  decode(packet: Packet): void;
};
type Samples = {
  _track?: { _backing?: { internalTrack?: { sampleTable?: { sampleCompositionTimeOffsets?: unknown[] } } } };
  _createDecoder(...args: unknown[]): Promise<Decoder>;
  _createPacketSink(): { getPacket(time: number, options: { metadataOnly: boolean }): Promise<{ timestamp: number } | null> };
  getSample(time: number, options?: unknown): Promise<unknown>;
  samples(start?: number, end?: number, options?: unknown): AsyncIterable<unknown>;
};

// Discard AVC nonreference preroll only; keep every requested/reference picture.
export function reducePreviewDecodeWork(sink: { _videoSampleSink: Samples }) {
  const samples = sink._videoSampleSink, create = samples._createDecoder.bind(samples), getSample = samples.getSample.bind(samples);
  const iterate = samples.samples.bind(samples), packets = samples._createPacketSink();
  const decodes = new WeakMap<Decoder, (packet: Packet) => void>();
  let target: Promise<{ timestamp: number } | null> | null = null;
  samples.getSample = (time, options) => {
    target = packets.getPacket(time, { metadataOnly: true });
    try { return getSample(time, options); } finally { target = null; }
  };
  samples.samples = (start, end, options) => {
    target = start === undefined ? null : packets.getPacket(start, { metadataOnly: true });
    try { return iterate(start, end, options); } finally { target = null; }
  };
  samples._createDecoder = async (...args) => {
    const requested = target;
    const packet = await requested;
    const decoder = await create(...args);
    const decode = decodes.get(decoder) ?? decoder.decode.bind(decoder);
    decodes.set(decoder, decode);
    decoder.decode = decode;
    const description = decoder.decoderConfig.description;
    // Missing composition offsets can make the dependency reassign B-frame timestamps.
    // shortcut: indexed MP4 AVC only, qualify equivalent timestamp metadata before extending to other containers.
    if (!samples._track?._backing?.internalTrack?.sampleTable?.sampleCompositionTimeOffsets?.length ||
        decoder.codec !== 'avc' || decoder.customDecoder || decoder.decoderConfig.hardwareAcceleration === 'prefer-software' || !description || !packet) return decoder;
    const config = description instanceof ArrayBuffer ? new Uint8Array(description) : new Uint8Array(description.buffer, description.byteOffset, description.byteLength);
    if (config.length < 5 || config[0] !== 1) return decoder;
    const lengthSize = (config[4] & 3) + 1;
    decoder.decode = chunk => {
      if (chunk.type !== 'delta' || chunk.timestamp >= packet.timestamp || chunk.sideData.alpha) return decode(chunk);
      let slice = false, offset = 0;
      while (offset < chunk.data.length) {
        if (offset + lengthSize >= chunk.data.length) return decode(chunk);
        let length = 0;
        for (let i = 0; i < lengthSize; i++) length = length * 256 + chunk.data[offset++];
        if (!length || offset + length > chunk.data.length) return decode(chunk);
        const header = chunk.data[offset], type = header & 31;
        // Unknown NALs, parameter sets and SEI retain the dependency's decoding/validation.
        if (header & 0xe0 || ![1, 9, 12].includes(type)) return decode(chunk);
        slice ||= type === 1;
        offset += length;
      }
      if (!slice) decode(chunk);
    };
    return decoder;
  };
}
