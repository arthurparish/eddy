import type { AnalysisAsset } from './mediaAnalysis';
import { speechEngine, type TranscriptionParameters } from '../shared/speechTranscription';

export class TranscriptionCache {
  private entries = new Map<string, any>();
  private workers = new Map<Worker, () => void>();
  private disposed = false;
  summary() { return { entries: this.entries.size, bytes: [...this.entries.values()].reduce((n, v) => n + new TextEncoder().encode(JSON.stringify(v)).length, 0), maximumEntries: 4, maximumBytes: 512_000, retainedPcmBytes: 0, workers: this.workers.size }; }
  dispose() { this.disposed = true; this.entries.clear(); for (const [worker, cancel] of this.workers) { cancel(); worker.terminate(); } this.workers.clear(); }
  async transcribe(asset: AnalysisAsset, parameters: TranscriptionParameters, signal: AbortSignal) {
    signal.throwIfAborted(); if (this.disposed) throw new Error('Transcription workspace disposed.');
    const key = JSON.stringify([asset.url, asset.identity, speechEngine, parameters]), cached = this.entries.get(key);
    if (cached) { this.entries.delete(key); this.entries.set(key, cached); return { ...cached, cache: { hit: true, ...this.summary() } }; }
    const worker = new Worker(new URL('./speechWorker.ts', import.meta.url), { type: 'module' });
    let cancel: () => void = () => {};
    try {
      const result = await new Promise<any>((resolve, reject) => {
        cancel = () => reject(signal.reason ?? new Error('Transcription cancelled.'));
        this.workers.set(worker, cancel);
        signal.addEventListener('abort', cancel, { once: true });
        worker.onmessage = event => event.data.error ? reject(new Error(event.data.error)) : resolve(event.data.result);
        worker.onerror = event => reject(new Error('Transcription provider unavailable: ' + event.message));
        worker.postMessage({ asset, parameters });
      });
      signal.throwIfAborted(); if (this.disposed) throw new Error('Transcription workspace disposed.');
      for (const [old, value] of this.entries) if (value.asset.url === asset.url && value.asset.identity !== asset.identity) this.entries.delete(old);
      if (['ok', 'no-audio', 'no-speech', 'unsupported-language', 'unsupported-codec'].includes(result.status)) this.entries.set(key, result);
      while (this.entries.size > 4 || this.summary().bytes > 512_000) this.entries.delete(this.entries.keys().next().value!);
      return { ...result, cache: { hit: false, ...this.summary(), workers: 0 } };
    } finally { signal.removeEventListener('abort', cancel); worker.terminate(); this.workers.delete(worker); }
  }
}
