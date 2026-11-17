import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { AudioMix, CompositionDocument, CompositionElement } from './document';
import { clipAudio, clipSource, clipSourceStart } from './mediaClips';
import { AudioWaveform } from './AudioWaveform';
import { NumericInput } from './NumericInput';
import { MenuSelect } from './MenuSelect';

export type AudioMagnifierHandle = { paintFrame: (frame: number) => void };
export const AudioMagnifier = forwardRef<AudioMagnifierHandle, {
  document:CompositionDocument; element:CompositionElement; frame:number; disabled:boolean; busy:boolean; audition:boolean;
  onSeek:(frame:number)=>void; onMix:(mix:AudioMix)=>void; onSourceStart:(frame:number)=>void; onSplit:()=>void;
  onDetach:()=>void; onAudition:()=>void; onClose:()=>void; onEnable:()=>void;
}>(function AudioMagnifier({document,element,frame,disabled,busy,audition,onSeek,onMix,onSourceStart,onSplit,onDetach,onAudition,onClose,onEnable},ref) {
  const audio=clipAudio(element), playhead=useRef<HTMLElement>(null), [sourceInfo,setSourceInfo]=useState<{src:string;duration:number}|null>(null), [zoom,setZoom]=useState(1), [viewOffset,setViewOffset]=useState(0);
  const sourceDuration=sourceInfo?.src===clipSource(element)?sourceInfo.duration:0;
  const sourceStart=clipSourceStart(element), length=element.outFrame-element.inFrame;
  const windowLength=Math.max(1,length/zoom), offset=Math.min(viewOffset,Math.max(0,length-windowLength)), windowStart=sourceStart+offset;
  const paintFrame=(next:number)=>{if(playhead.current){const x=(next-element.inFrame-offset)/windowLength*100;playhead.current.style.left=x+'%';playhead.current.hidden=x<0||x>100;}};
  useImperativeHandle(ref,()=>({paintFrame})); useEffect(()=>paintFrame(frame),[frame,windowLength,offset,element.inFrame]);
  useEffect(()=>{setZoom(1);setViewOffset(0);},[element.id]);
  const mix:AudioMix=audio??{muted:false,gain:1,fadeInFrames:0,fadeOutFrames:0};
  const mixDisabled=disabled || !audio || !document.audioEnabled;
  const edit=(key:'gain'|'fadeInFrames'|'fadeOutFrames',value:number)=>{
    const next={...mix,[key]:value};
    if(key!=='gain'){delete next.fadeRange;next.fadeInFrames=Math.min(next.fadeInFrames,length);next.fadeOutFrames=Math.min(next.fadeOutFrames,length-next.fadeInFrames);}
    onMix(next);
  };
  return <section className="timeline-magnifier audio-magnifier" aria-label="Audio magnifier">
    <header className="magnifier-heading"><b>Magnify · Audio</b><span className="magnifier-selection">{element.name}</span>
      <label>Zoom<MenuSelect aria-label="Audio waveform zoom" value={zoom} onChange={event=>setZoom(Number(event.target.value))}>{[1,2,4,8,16].map(value=><option key={value} value={value}>{value}×</option>)}</MenuSelect></label>
      <button onClick={onClose}>Close audio magnifier</button></header>
    <div className="audio-source-waveform" onClick={event=>{const box=event.currentTarget.getBoundingClientRect();onSeek(Math.round(element.inFrame+offset+(event.clientX-box.left)/box.width*windowLength));}}>
      <AudioWaveform src={clipSource(element)} startSeconds={windowStart/document.fps} endSeconds={(windowStart+windowLength)/document.fps} onDuration={duration=>setSourceInfo({src:clipSource(element),duration})}/>
      <i ref={playhead} className="audio-playhead" />
    </div>
    {zoom>1 && <label className="audio-range-readout">Waveform position<input aria-label="Audio waveform position" type="range" min={0} max={Math.max(0,length-windowLength)} step={1} value={offset} onChange={event=>setViewOffset(Number(event.target.value))}/></label>}
    <p className="audio-range-readout">Clip {(element.inFrame/document.fps).toFixed(2)}–{(element.outFrame/document.fps).toFixed(2)} s · Source {(sourceStart/document.fps).toFixed(2)}–{((sourceStart+length)/document.fps).toFixed(2)} s{sourceDuration>0?` of ${sourceDuration.toFixed(2)} s`:''}</p>
    {sourceDuration>0 && (sourceStart+length)/document.fps>sourceDuration+1/document.fps && <p role="status">The source ends before this clip. The remaining portion has no sound.</p>}
    <div className="audio-detail-controls">
      <label>Source start (frames)<NumericInput aria-label="Audio source start" disabled={disabled} min={0} max={1_000_000} value={sourceStart} onCommit={value=>onSourceStart(Math.max(0,Math.round(value)))}/></label>
      <label>Gain<NumericInput aria-label="Audio gain" disabled={mixDisabled} min={0} max={4} step={.05} value={mix.gain} onCommit={value=>edit('gain',Math.max(0,Math.min(4,value)))}/></label>
      <label>Fade in (frames)<NumericInput aria-label="Audio fade in" disabled={mixDisabled} min={0} max={length} value={mix.fadeInFrames} onCommit={value=>edit('fadeInFrames',Math.max(0,Math.round(value)))}/></label>
      <label>Fade out (frames)<NumericInput aria-label="Audio fade out" disabled={mixDisabled} min={0} max={length} value={mix.fadeOutFrames} onCommit={value=>edit('fadeOutFrames',Math.max(0,Math.round(value)))}/></label>
      <label><input aria-label="Mute Audio" type="checkbox" disabled={mixDisabled} checked={mix.muted} onChange={event=>onMix({...mix,muted:event.target.checked})}/>Muted</label>
    </div>
    {mix.fadeRange && <p className="audio-range-readout">Fades retain their original timing after cropping or splitting. Editing a fade applies it to this clip.</p>}
    <footer className="audio-actions">
      {(!document.audioEnabled || !audio) && <button disabled={disabled || busy} onClick={onEnable}>{busy?'Reading audio…':'Enable sound'}</button>}
      <button aria-pressed={audition} disabled={!audio || audio.muted || !document.audioEnabled} title={audio?.muted?'Unmute this clip to listen to it':undefined} onClick={onAudition}>{audition?'Listen to mix':'Listen to this clip'}</button>
      <button disabled={disabled || frame<=element.inFrame || frame>=element.outFrame} onClick={onSplit}>Split at playhead</button>
      {element.kind==='video' && <button disabled={disabled || busy} onClick={onDetach}>{busy?'Extracting audio…':'Detach Audio'}</button>}
      {audition && <span role="status">Listening to this clip only. Export includes all unmuted clips.</span>}
    </footer>
  </section>;
});
