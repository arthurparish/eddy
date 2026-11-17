type Sample = { close(): void };
type Decoder = {
  codec: string; customDecoder: unknown;
  decoder: { state: string } | null; alphaDecoder: unknown;
  decoderConfig: { hardwareAcceleration?: string };
  inputTimestamps: number[];
  onSample(sample: Sample): unknown; onError(error: unknown): unknown;
  decode(...args: unknown[]): void; flush(): Promise<void>; close(): void;
};

// Keep one fully drained native AVC decoder per source; cancelled iterators still close.
export function reusePreviewDecoder(sink: { _videoSampleSink: {
  _createDecoder(onSample: (sample: Sample) => unknown, onError: (error: unknown) => unknown): Promise<Decoder>;
} }) {
  const samples = sink._videoSampleSink, create = samples._createDecoder.bind(samples);
  let idle: Decoder | null = null, disposed = false;
  samples._createDecoder = async (onSample, onError) => {
    if (disposed) throw new Error('Preview source disposed');
    if (idle) {
      const decoder = idle;
      idle = null;
      if (decoder.decoder?.state === 'configured') {
        decoder.onSample = onSample;
        decoder.onError = onError;
        return decoder;
      }
      decoder.close();
    }
    const decoder = await create(onSample, onError);
    if (disposed) { decoder.close(); throw new Error('Preview source disposed'); }
    if (decoder.codec !== 'avc' || decoder.customDecoder || !decoder.decoder || decoder.decoderConfig.hardwareAcceleration === 'prefer-software') return decoder;
    const close = decoder.close.bind(decoder), flush = decoder.flush.bind(decoder), decode = decoder.decode.bind(decoder);
    let drained = false, released = false;
    const ownership = { release() {
      if (released) return;
      released = true;
      if (idle === decoder) idle = null;
      // Native errors/reclamation already close the codec before invoking onError.
      if (decoder.decoder?.state !== 'closed') close();
    } };
    decoder.decode = (...args) => {
      drained = false;
      try { decode(...args); } catch (error) { ownership.release(); throw error; }
    };
    decoder.flush = async () => {
      drained = false;
      try { await flush(); drained = true; } catch (error) { ownership.release(); throw error; }
    };
    decoder.close = () => {
      if (released) return;
      if (idle === decoder && !disposed) return;
      if (!disposed && drained && !idle && !decoder.alphaDecoder && decoder.inputTimestamps.length === 0 && decoder.decoder?.state === 'configured') {
        // Callbacks must not retain the completed iterator's queue or seek promise.
        decoder.onSample = sample => sample.close();
        decoder.onError = () => ownership.release();
        idle = decoder;
      } else ownership.release();
    };
    return decoder;
  };
  return () => {
    disposed = true;
    // Active leases finish through their normal close; keep their error/flush semantics intact.
    idle?.close();
    idle = null;
  };
}
