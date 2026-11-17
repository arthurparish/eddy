import { useEffect, useState } from 'react';
import { readWaveform, type Waveform } from './audioMedia';

const summaries = new Map<string, Waveform>();
type Request = { promise: Promise<Waveform>; controller: AbortController; users: number; settled: boolean };
const pending = new Map<string, Request>(), queue: (() => void)[] = [];
let decoding = 0;
const pump = () => { while (decoding < 2 && queue.length) queue.shift()!(); };
function requestWaveform(src: string) {
  let request = pending.get(src);
  if (!request) {
    const controller = new AbortController();
    const promise = new Promise<Waveform>((resolve,reject) => {
      queue.push(() => {
        if (controller.signal.aborted) { reject(controller.signal.reason); return; }
        decoding++;
        void readWaveform(src,controller.signal).then(resolve,reject).finally(() => { decoding--; pump(); });
      });
    });
    request = { promise, controller, users: 0, settled: false }; pending.set(src,request);
    const entry=request;
    const finish=() => { entry.settled=true; if(pending.get(src)===entry)pending.delete(src); };
    void promise.then(value => {
      if (!controller.signal.aborted) { if(summaries.size>=8)summaries.delete(summaries.keys().next().value!);summaries.set(src,value); }
      finish();
    },finish);
  }
  const entry=request;entry.users++;pump();
  return {promise:entry.promise,release:()=>{if(--entry.users===0&&!entry.settled){entry.controller.abort();if(pending.get(src)===entry)pending.delete(src);}}};
}
export function AudioWaveform({ src, startSeconds = 0, endSeconds, onDuration }: { src: string; startSeconds?: number; endSeconds?: number; onDuration?: (duration: number) => void }) {
  const [data, setData] = useState<Waveform | undefined>(() => summaries.get(src));
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled=false;const cached = summaries.get(src);
    setData(cached); setError('');
    if (cached) { onDuration?.(cached.duration); return; }
    if (!src) return;
    const request=requestWaveform(src);
    void request.promise.then(value => { if(!cancelled){setData(value);onDuration?.(value.duration);} }).catch(error => { if(!cancelled)setError(error instanceof Error?error.message:String(error)); });
    return () => {cancelled=true;request.release();};
  }, [src]);
  if (error) return <span className="audio-waveform-error" role="status" title={error}>Waveform unavailable</span>;
  if (!data) return <span className="audio-waveform-loading" role="status">Loading waveform…</span>;
  const end = endSeconds ?? data.duration, span = Math.max(.001,end-startSeconds);
  const samples = 640, points: string[] = [];
  for (let x=0; x<samples; x++) {
    const from = Math.floor((startSeconds + x/samples*span) / data.duration * data.peaks.length);
    const until = Math.max(from+1,Math.ceil((startSeconds+(x+1)/samples*span) / data.duration*data.peaks.length));
    let peak = 0; for (let bin=Math.max(0,from); bin<Math.min(data.peaks.length,until); bin++) peak=Math.max(peak,data.peaks[bin]);
    points.push(`M${x} ${25-peak*24}v${peak*48}`);
  }
  return <svg className="audio-waveform" viewBox={`0 0 ${samples} 50`} preserveAspectRatio="none" role="img" aria-label="Audio waveform"><path d={points.join('')} fill="none" stroke="currentColor" strokeWidth="1" /></svg>;
}
