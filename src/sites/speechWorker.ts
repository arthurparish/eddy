import { pipeline, env } from '@huggingface/transformers';
import { AudioSampleSink } from 'mediabunny';
import { loadAnalysisMedia, type AnalysisAsset } from './mediaAnalysis';
import { speechEngine, groupSpeech, normalizeSpeech, timedSpeech, type SpeechSpan, type Silence, type SpeechStatus, type TranscriptionParameters } from '../shared/speechTranscription';

// One worker per request; termination releases models, PCM and decoders on completion or cancellation.
env.allowLocalModels = false;
env.useBrowserCache = false; // Avoid an unbounded persistent model cache; summary caching lives in the workspace.
env.backends.onnx.wasm!.numThreads = 1;
env.backends.onnx.wasm!.proxy = false;

async function transcribe(asset: AnalysisAsset, parameters: TranscriptionParameters) {
  const started = performance.now(), { input, sha256 } = await loadAnalysisMedia(asset, new AbortController().signal);
  let durationSeconds = 0, end = parameters.startSeconds, status: SpeechStatus = 'ok', extractionMilliseconds = 0, transcriptionMilliseconds = 0, modelLoadMilliseconds = 0, pcmBytes = 0;
  const words: SpeechSpan[] = [], texts: string[] = [], silences: Silence[] = [], completedRanges: Silence[] = [], limitations = ['English only; language is configured, not detected.', 'Word timestamps are estimated cross-attention/DTW alignment at 20 ms resolution, not exact forced alignment.', 'No confidence values are available. Whisper can hallucinate on music/noise; transcript is advisory language evidence.', '30-second processing boundaries may clip speech; choose a narrower source range if needed.', 'Pinned model weights and WASM are downloaded from public hosts; audio and inference stay in the browser.'];
  let failure: string | null = null;
  try {
    durationSeconds = await input.computeDuration();
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new Error('Invalid media duration.');
    end = Math.min(parameters.endSeconds ?? durationSeconds, durationSeconds);
    if (parameters.startSeconds >= end || end - parameters.startSeconds > 120) throw new Error('Choose a range inside this media, at most 120 seconds.');
    const audio = await input.getPrimaryAudioTrack();
    if (!audio) status = 'no-audio';
    else if (!await audio.canDecode() || await audio.getSampleRate() < 16000) status = 'unsupported-codec';
    else if (!['en', 'en-us', 'en-gb', 'en-au'].includes(parameters.language)) status = 'unsupported-language';
    else {
      const length = Math.ceil((end - parameters.startSeconds) * 16000), pcm = new Float32Array(length), counts = new Uint16Array(length);
      pcmBytes = pcm.byteLength + counts.byteLength;
      try {
        for await (const sample of new AudioSampleSink(audio).samples(parameters.startSeconds, end)) {
          try {
            const channel = new Float32Array(sample.numberOfFrames);
            // Box-filter downsampling and channel averaging preserve original presentation timestamps.
            for (let c = 0; c < sample.numberOfChannels; c++) {
              sample.copyTo(channel, { planeIndex: c, format: 'f32-planar' });
              for (let i = 0; i < channel.length; i++) {
                const target = Math.floor((sample.timestamp + i / sample.sampleRate - parameters.startSeconds) * 16000);
                if (target >= 0 && target < length) { pcm[target] += channel[i]; counts[target]++; }
              }
            }
          } finally { sample.close(); }
        }
        for (let i = 0; i < length; i++) pcm[i] /= counts[i] || 1;
        let quietStart: number | null = null, audible = false;
        for (let i = 0; i < length; i += 160) {
          let energy = 0; for (let j = i; j < Math.min(i + 160, length); j++) energy += pcm[j] ** 2;
          const quiet = Math.sqrt(energy / Math.min(160, length - i)) < .001;
          if (!quiet) audible = true;
          if (quiet && quietStart === null) quietStart = parameters.startSeconds + i / 16000;
          if (!quiet && quietStart !== null) {
            const silenceEnd = parameters.startSeconds + i / 16000;
            if (silenceEnd - quietStart >= .12) silences.push({ startSeconds: quietStart, endSeconds: silenceEnd });
            quietStart = null;
          }
        }
        if (quietStart !== null && end - quietStart >= .12) silences.push({ startSeconds: quietStart, endSeconds: end });
        extractionMilliseconds = performance.now() - started;
        if (!audible) status = 'no-speech';
        else {
          let recognizer;
          const loading = performance.now();
          try { recognizer = await pipeline('automatic-speech-recognition', speechEngine.model, { revision: speechEngine.revision, dtype: 'q8', device: 'wasm' }); }
          catch (error) { status = 'provider-unavailable'; failure = String(error); }
          modelLoadMilliseconds = performance.now() - loading;
          if (recognizer) {
            const inference = performance.now();
            try {
              for (let offset = 0; offset < length; offset += 30 * 16000) {
                const chunkEnd = Math.min(offset + 30 * 16000, length), chunkStartSeconds = parameters.startSeconds + offset / 16000;
                const output = await recognizer(pcm.subarray(offset, chunkEnd), { return_timestamps: 'word' });
                if (Array.isArray(output)) throw new Error('Unexpected batched transcript.');
                const timed = timedSpeech(output, chunkStartSeconds, Math.min(end, parameters.startSeconds + chunkEnd / 16000));
                texts.push(timed.transcript); words.push(...timed.words);
                if (timed.incompleteTiming) { limitations.push('Provider returned incomplete/out-of-range word timing; full text is retained, but affected timed words are omitted.'); status = 'partial'; }
                completedRanges.push({ startSeconds: chunkStartSeconds, endSeconds: Math.min(end, parameters.startSeconds + chunkEnd / 16000) });
              }
              if (!texts.some(Boolean)) status = 'no-speech';
            } catch (error) { status = texts.some(Boolean) ? 'partial' : 'failed'; failure = String(error); }
            finally {
              transcriptionMilliseconds = performance.now() - inference;
              await recognizer.dispose().catch(error => { status = texts.some(Boolean) ? 'partial' : 'failed'; failure = String(error); });
            }
          }
        }
      } finally { pcm.fill(0); counts.fill(0); }
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Choose a range')) throw error;
    status = 'corrupt-media'; failure = String(error);
  }
  finally { input.dispose(); }
  return {
    status, transcript: normalizeSpeech(texts.join(' ')), ...groupSpeech(words, silences),
    words: parameters.detail === 'words' ? words : [], silenceRegions: silences,
    asset: { ...asset, sha256 }, durationSeconds, language: { code: 'en', basis: 'configured English-only model', detected: false },
    provenance: { engine: speechEngine, parameters, sourceRange: { startSeconds: parameters.startSeconds, endSeconds: end }, completedRanges, wordTiming: 'estimated-attention-alignment', resolutionSeconds: .02, decoder: 'mediabunny 1.50.8 / browser WebCodecs', mediaUploadedToProvider: false },
    limitations: [...new Set(limitations)], failure,
    resources: { extractionMilliseconds, modelLoadMilliseconds, transcriptionMilliseconds, totalMilliseconds: performance.now() - started, peakPcmBytes: pcmBytes, retainedPcmBytes: 0, inputDisposed: true },
  };
}
self.onmessage = async (event: MessageEvent<{ asset: AnalysisAsset; parameters: TranscriptionParameters }>) => {
  try { self.postMessage({ result: await transcribe(event.data.asset, event.data.parameters) }); }
  catch (error) { self.postMessage({ error: String(error) }); }
};
