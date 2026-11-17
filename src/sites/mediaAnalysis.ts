import { Input, BlobSource, MP4, AudioSampleSink, CanvasSink } from 'mediabunny';
import { audioCues, frameDifference, visualCues, selectCues, mediaAnalysisVersion, type AnalysisParameters, type MediaCue } from '../shared/mediaCues';

export type AnalysisAsset = { id: string; url: string; identity: string; size: number };
export type MediaAnalysis = Awaited<ReturnType<typeof decode>>;
const hash = async (bytes: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');

export async function loadAnalysisMedia(asset: AnalysisAsset, signal: AbortSignal) {
  const response = await fetch(asset.url, { signal });
  if (!response.ok) throw new Error('Project media unavailable or access revoked.');
  const reader = response.body!.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.length;
      if (size > 100_000_000 || size > asset.size) throw new Error('Media exceeds the project asset analysis limit.');
      chunks.push(next.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (size !== asset.size) throw new Error('Media content changed during analysis. Retry.');
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  chunks.length = 0;
  return { sha256: await hash(bytes.buffer), input: new Input({ source: new BlobSource(new Blob([bytes])), formats: [MP4] }) };
}

async function decode(asset: AnalysisAsset, parameters: AnalysisParameters, signal: AbortSignal) {
  const started = performance.now(), { sha256, input } = await loadAnalysisMedia(asset, signal);
  const abort = () => input.dispose(); signal.addEventListener('abort', abort, { once: true });
  let audioSamples = 0, coarseFrames = 0, refinedFrames = 0;
  try {
    signal.throwIfAborted();
    const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack();
    if (!video) throw new Error('MP4 has no video stream.');
    const duration = await input.computeDuration();
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('Media duration is invalid.');
    const start = parameters.startSeconds, end = Math.min(parameters.endSeconds ?? duration, duration);
    if (start >= end || end - start > 120) throw new Error('Choose a source range inside this media, at most 120 seconds.');
    const stats = await video.computePacketStats(200), fps = stats.averagePacketRate;
    const metadata = { durationSeconds: duration, width: video.displayWidth, height: video.displayHeight, frameRate: Number.isFinite(fps) && fps > 0 ? fps : null,
      timingBase: 'original presentation timestamps in seconds; frameRate is a packet-rate estimate, including variable-rate media', audioPresent: !!audio,
      video: { codec: await video.getCodecParameterString(), firstTimestamp: await video.getFirstTimestamp(), rotation: video.rotation },
      audio: audio ? { codec: await audio.getCodecParameterString(), sampleRate: await audio.getSampleRate(), channels: await audio.getNumberOfChannels(), firstTimestamp: await audio.getFirstTimestamp() } : null };
    const candidates: MediaCue[] = [], messages: string[] = [];
    if (parameters.families.includes('audio')) {
      if (!audio) messages.push('NO AUDIO STREAM');
      else if (!await audio.canDecode()) messages.push('UNSUPPORTED AUDIO CODEC: audio cues unavailable');
      else {
        const length = Math.ceil((end - start) * 100), sums = new Float64Array(length), counts = new Uint32Array(length);
        for await (const sample of new AudioSampleSink(audio).samples(start, end)) {
          try {
            signal.throwIfAborted(); audioSamples++;
            // Pool channel energy to avoid cancelling opposite-phase channels in a mono mix.
            const channel = new Float32Array(sample.numberOfFrames);
            for (let c = 0; c < sample.numberOfChannels; c++) {
              sample.copyTo(channel, { planeIndex: c, format: 'f32-planar' });
              for (let i = 0; i < channel.length; i++) {
                const bin = Math.floor((sample.timestamp + i / sample.sampleRate - start) * 100);
                if (bin >= 0 && bin < length) { sums[bin] += channel[i] ** 2; counts[bin]++; }
              }
            }
          } finally { sample.close(); }
        }
        const cues = audioCues(Array.from(sums, (sum, i) => Math.sqrt(sum / (counts[i] || 1))), start);
        candidates.push(...cues);
        if (!cues.some(c => c.type === 'audio-onset' && c.strength >= .3 && c.confidence >= .5)) messages.push('NO STRONG AUDIO CUES');
      }
    }
    if (parameters.families.includes('video')) {
      if (!await video.canDecode()) messages.push('UNSUPPORTED VIDEO CODEC: visual cues unavailable');
      else {
        const sink = new CanvasSink(video, { width: 64, height: 36, fit: 'fill', poolSize: 2 });
        const pixels = (canvas: HTMLCanvasElement | OffscreenCanvas) => (canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D).getImageData(0, 0, 64, 36).data;
        const changes: { time: number; difference: number; step: number; previousTime: number }[] = [];
        let previous: Uint8ClampedArray | undefined, previousTime = start;
        const times = Array.from({ length: Math.ceil((end - start) * 8) }, (_, i) => start + i / 8);
        for await (const frame of sink.canvasesAtTimestamps(times)) {
          signal.throwIfAborted(); if (!frame) continue;
          coarseFrames++; const current = pixels(frame.canvas);
          if (previous && frame.timestamp > previousTime) changes.push({ time: frame.timestamp, previousTime, difference: frameDifference(previous, current), step: frame.timestamp - previousTime });
          previous = current; previousTime = frame.timestamp;
        }
        // shortcut: sparse sampling can miss events shorter than 125 ms; use a denser sampler when short flashes matter.
        const strong = [...changes].filter(c => c.difference >= .12).sort((a, b) => b.difference - a.difference || a.time - b.time).slice(0, 64).sort((a, b) => a.time - b.time);
        const refined: typeof changes = [];
        for (const candidate of strong) {
          previous = undefined; previousTime = candidate.previousTime;
          for await (const frame of sink.canvases(candidate.previousTime, Math.min(end, candidate.time + .000001))) {
            signal.throwIfAborted(); refinedFrames++; const current = pixels(frame.canvas);
            if (previous) refined.push({ time: frame.timestamp, previousTime, difference: frameDifference(previous, current), step: frame.timestamp - previousTime });
            previous = current; previousTime = frame.timestamp;
          }
        }
        const peaks = visualCues([...changes.filter(c => !strong.includes(c)), ...refined].sort((a, b) => a.time - b.time)).filter(c => c.type !== 'visual-change-region');
        const regions = visualCues(changes).filter(c => c.type === 'visual-change-region');
        candidates.push(...peaks, ...regions);
        if (!peaks.some(c => c.strength >= .3) && !regions.length) messages.push('NO STRONG VISUAL CUES');
        if (changes.filter(c => c.difference >= .12).length > 64) messages.push('Refinement capped at 64 strongest sampled intervals; other candidates retain coarse timestamp resolution.');
      }
    }
    const selected = selectCues(candidates, { ...parameters, endSeconds: end });
    if (!selected.cues.length) messages.push('NO USEFUL CUES AT REQUESTED SENSITIVITY');
    return { asset: { ...asset, sha256 }, metadata, ...selected, messages,
      cueTypes: { 'audio-onset': 'Positive short-time RMS jump; transient candidate', 'amplitude-change': 'Large energy rise/fall', 'silence-start': 'Near-silence begins', 'silence-end': 'Near-silence ends', beat: 'Regular detected onsets with interval agreement >=85%; no invented grid', 'scene-cut': 'Strong adjacent frame pixel difference; flashes/motion can resemble cuts', 'frame-change': 'Local pixel-change peak', 'visual-change-region': 'Sustained sampled visual change interval' },
      provenance: { version: mediaAnalysisVersion, parameters, analyzedRange: { startSeconds: start, endSeconds: end }, decoder: 'mediabunny 1.50.8 / browser WebCodecs', signalOnly: true },
      resources: { audioSamples, coarseFrames, refinedFrames, analysisMilliseconds: performance.now() - started, retainedDecodedFrames: 0, inputDisposed: true } };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw new Error(`Media analysis failed: invalid/corrupt MP4 or unsupported codec. ${error instanceof Error ? error.message : String(error)}`);
  } finally { signal.removeEventListener('abort', abort); input.dispose(); }
}

// A workspace owns only bounded summaries, never playback decoders, blobs or decoded frames.
export class MediaAnalysisCache {
  private entries = new Map<string, MediaAnalysis>();
  private disposed = false;
  dispose() { this.disposed = true; this.entries.clear(); }
  summary() { return { entries: this.entries.size, bytes: [...this.entries.values()].reduce((n, value) => n + new TextEncoder().encode(JSON.stringify(value)).length, 0), maximumEntries: 4, maximumBytes: 512_000, disposed: this.disposed }; }
  async analyze(asset: AnalysisAsset, parameters: AnalysisParameters, signal: AbortSignal) {
    signal.throwIfAborted(); if (this.disposed) throw new Error('Analysis workspace disposed.');
    const key = JSON.stringify([asset.url, asset.identity, mediaAnalysisVersion, parameters]);
    const cached = this.entries.get(key);
    if (cached) { this.entries.delete(key); this.entries.set(key, cached); return { ...cached, cache: { hit: true, ...this.summary() } }; }
    const value = await decode(asset, parameters, signal); signal.throwIfAborted();
    if (this.disposed) throw new Error('Analysis workspace disposed.');
    for (const [old, result] of this.entries) if (result.asset.url === asset.url && result.asset.identity !== asset.identity) this.entries.delete(old);
    this.entries.set(key, value);
    while (this.entries.size > 4 || this.summary().bytes > 512_000) this.entries.delete(this.entries.keys().next().value!);
    return { ...value, cache: { hit: false, ...this.summary() } };
  }
}
