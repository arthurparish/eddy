type Sample = {
  timestamp: number; codedWidth: number; codedHeight: number; format: unknown;
  allocationSize(): number; clone(): Sample; close(): void;
};
type Samples = {
  _createDecoder(onSample: (sample: Sample) => unknown, onError: (error: unknown) => unknown): Promise<unknown>;
  _createPacketSink(): { getPacket(time: number, options: { metadataOnly: boolean }): Promise<{ timestamp: number } | null> };
  getSample(time: number, options?: unknown): Promise<Sample | null>;
};

// Keep frames already decoded on the way to a seek; never decode/prefetch for this cache.
export function cachePreviewFrames(sink: { _videoSampleSink: Samples }) {
  const samples = sink._videoSampleSink;
  const create = samples._createDecoder.bind(samples);
  const getSample = samples.getSample.bind(samples);
  const packets = samples._createPacketSink();
  const frames = new Map<number, { sample: Sample; bytes: number }>();
  let bytes = 0, disposed = false, target: number | null = null;
  const eviction = {
    remove(timestamp: number) {
      const frame = frames.get(timestamp)!;
      bytes -= frame.bytes;
      frame.sample.close();
      frames.delete(timestamp);
    },
  };
  samples._createDecoder = (onSample, onError) => create(sample => {
    if (!disposed && target !== null && sample.timestamp <= target && sample.timestamp >= target - 0.25) {
      const size = sample.format === null ? sample.codedWidth * sample.codedHeight * 4 : sample.allocationSize();
      const timestamp = Math.round(sample.timestamp * 1e6);
      if (frames.has(timestamp)) eviction.remove(timestamp);
      if (size <= 8 * 1024 * 1024) {
        // Two surfaces leave room for the hardware decoder's reference/output pool.
        while (frames.size && (frames.size >= 2 || bytes + size > 8 * 1024 * 1024)) eviction.remove(frames.keys().next().value!);
        frames.set(timestamp, { sample: sample.clone(), bytes: size });
        bytes += size;
      }
    }
    return onSample(sample);
  }, onError);
  samples.getSample = async (time, options) => {
    // Packet timestamps preserve VFR/B-frame selection; sample.duration is not a seek index.
    const packet = await packets.getPacket(time, { metadataOnly: true });
    target = packet?.timestamp ?? null;
    const cached = packet && frames.get(Math.round(packet.timestamp * 1e6));
    return cached ? cached.sample.clone() : getSample(time, options);
  };
  return () => {
    disposed = true;
    for (const timestamp of frames.keys()) eviction.remove(timestamp);
  };
}
