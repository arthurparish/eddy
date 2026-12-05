import { ALL_FORMATS, AudioSampleSink, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, UrlSource } from 'mediabunny';
import { AUDIO_BYTE_LIMIT } from '../shared/audio';

export type VideoImportMode = 'video-only' | 'with-audio' | 'audio-only';
const sourceInput = (source: Blob | string) => new Input({ source: typeof source === 'string' ? new UrlSource(source) : new BlobSource(source), formats: ALL_FORMATS });

export async function inspectMedia(source: Blob | string, signal?: AbortSignal) {
  const input = sourceInput(source), abort = () => input.dispose();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    const [video, audio, durationSeconds] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack(), input.computeDuration()]);
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new Error('Choose media with a positive duration.');
    return { durationSeconds, hasAudio: !!audio, width: video?.displayWidth, height: video?.displayHeight };
  } finally { signal?.removeEventListener('abort', abort); input.dispose(); }
}

/** Extract the complete primary program; preserve timestamps and channels, never modify the video. */
export async function extractVideoAudio(src: string, filename: string, signal: AbortSignal) {
  const input = sourceInput(src), target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  let conversion: Conversion | undefined;
  const abort = () => { void conversion?.cancel(); input.dispose(); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('This video has no audio stream to detach.');
    const duration = await input.computeDuration();
    if (!Number.isFinite(duration) || duration <= 0 || duration > 3600) throw new Error('Audio extraction supports sources up to one hour.');
    // Copy packets the M4A container already supports (the usual AAC case) so extraction needs no audio encoder,
    // which some browsers lack; transcode to AAC only for other source codecs.
    const sourceCodec = await track.getCodec(), copy = !!sourceCodec && output.format.getSupportedAudioCodecs().includes(sourceCodec);
    conversion = await Conversion.init({ input, output, tracks: 'primary', video: { discard: true }, audio: copy ? {} : { codec: 'aac', bitrate: 192_000 }, trim: { start: 0 }, showWarnings: false });
    if (!conversion.isValid || conversion.discardedTracks.some(item => item.track.type === 'audio')) throw new Error('The browser cannot extract this audio codec.');
    conversion.onProgress = () => { signal.throwIfAborted(); if ((target.buffer?.byteLength ?? 0) > AUDIO_BYTE_LIMIT) throw new Error('Extracted audio exceeds the 32 MB asset limit.'); };
    await conversion.execute(); signal.throwIfAborted();
    if (!target.buffer || target.buffer.byteLength > AUDIO_BYTE_LIMIT) throw new Error('Extracted audio exceeds the 32 MB asset limit.');
    return new File([target.buffer], filename.replace(/\.[^.]+$/, '') + '-audio.m4a', { type: 'audio/mp4' });
  } finally { signal.removeEventListener('abort', abort); if (signal.aborted) await conversion?.cancel().catch(() => {}); input.dispose(); }
}

export type Waveform = { duration: number; peaks: Float32Array };
/** Retain peak summaries only; release every decoded sample and input on completion/cancel. */
export async function readWaveform(src: string, signal: AbortSignal): Promise<Waveform> {
  const input = sourceInput(src), abort = () => input.dispose();
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('This source has no audio stream.');
    if (!await track.canDecode()) throw new Error('The browser cannot decode this audio codec.');
    const duration = await input.computeDuration();
    if (!Number.isFinite(duration) || duration <= 0 || duration > 3600) throw new Error('Waveforms support sources up to one hour.');
    const peaks = new Float32Array(4096);
    for await (const sample of new AudioSampleSink(track).samples()) {
      try {
        signal.throwIfAborted();
        for (let channel = 0; channel < sample.numberOfChannels; channel++) {
          const data = new Float32Array(sample.numberOfFrames); sample.copyTo(data, { planeIndex: channel, format: 'f32-planar' });
          for (let index = 0; index < data.length; index++) {
            const bin = Math.floor((sample.timestamp + index / sample.sampleRate) / duration * peaks.length);
            if (bin >= 0 && bin < peaks.length) peaks[bin] = Math.max(peaks[bin], Math.abs(data[index]));
          }
        }
      } finally { sample.close(); }
    }
    return { duration, peaks };
  } finally { signal.removeEventListener('abort', abort); input.dispose(); }
}
