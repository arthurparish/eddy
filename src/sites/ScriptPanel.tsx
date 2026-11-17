import { useEffect, useRef, useState } from 'react';
import { addScriptSegment, updateScriptSegment, removeScriptSegment, splitScriptSegment, mergeScriptSegments, reorderScriptSegment, duplicateScriptSegment, linkScriptAudio, SCRIPT_SEGMENT_TEXT_LIMIT, type CompositionDocument } from '../editor/document';
import type { MediaAsset } from '../editor/mediaActions';
import { MenuSelect } from '../editor/MenuSelect';
import { NumericInput } from '../editor/NumericInput';

type Provider = { id: string; model: string; voices: {id:string;name:string}[]; textLimit:number };
export function ScriptPanel({document,readOnly,open,onChange,onInsert}:{document:CompositionDocument;readOnly:boolean;open:boolean;onChange:(document:CompositionDocument)=>void;onInsert:(asset:MediaAsset,url:string)=>void}) {
  const [providers,setProviders]=useState<Provider[]>([]), [providerId,setProviderId]=useState(''), [voiceId,setVoiceId]=useState('');
  const [assets,setAssets]=useState<MediaAsset[]>([]), [busy,setBusy]=useState(''), [error,setError]=useState(''), [notice,setNotice]=useState('');
  const offsets=useRef(new Map<string,number>()), authority=useRef({id:document.id,readOnly,document});authority.current={id:document.id,readOnly,document};
  const projectId=document.id, base=`/api/projects/${encodeURIComponent(projectId)}`;
  const provider=providers.find(item=>item.id===providerId);
  const edit=(change:(document:CompositionDocument)=>CompositionDocument)=>{try{setError('');const next=change(authority.current.document);onChange(next);authority.current.document=next;}catch(error){setError(error instanceof Error?error.message:String(error));}};
  useEffect(()=>{
    if(!open)return;
    const controller=new AbortController();
    void (async()=>{try{
      setError('');
      const read=async(path:string)=>{const response=await fetch(path,{signal:controller.signal}),value=await response.json();if(!response.ok)throw new Error(value.error || 'Could not load speech configuration.');return value;};
      const results=await Promise.allSettled([
        read('/api/speech/providers').then(value=>{if(controller.signal.aborted)return;setProviders(value);setProviderId(current=>value.some((item:Provider)=>item.id===current)?current:value[0]?.id??'');}),
        read(base+'/assets').then(value=>{if(!controller.signal.aborted)setAssets(value);}),
      ]);
      const failed=results.find(result=>result.status==='rejected');
      if(failed?.status==='rejected'){setProviders([]);throw failed.reason;}
    }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:String(error));}})();
    return ()=>controller.abort();
  },[open,projectId]);
  useEffect(()=>setVoiceId(current=>provider?.voices.some(voice=>voice.id===current)?current:provider?.voices[0]?.id??''),[provider]);
  const generate=async(id:string,text:string)=>{
    setBusy(id);setError('');setNotice('');
    try {
      const response=await fetch(base+'/speech',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider:providerId,voiceId,text})});
      const asset=await response.json();if(!response.ok)throw new Error(asset.error || 'Speech generation failed.');
      if(authority.current.id!==projectId || authority.current.readOnly)throw new Error('Workspace changed during generation. Audio remains in Media.');
      setAssets(current=>[asset,...current]);
      onChange(linkScriptAudio(authority.current.document,id,text,asset.url));
      setNotice('Audio saved and linked. Timeline timing is unchanged.');
    }catch(error){setError(error instanceof Error?error.message:String(error));}finally{setBusy('');}
  };
  return <section className="script-panel" aria-label="Script workspace">
    <h2>Script</h2><p className="section-note">Optional segments for text and notes.</p>
    <div className="script-provider-controls">
      <label>Speech provider<MenuSelect aria-label="Speech provider" value={providerId} disabled={!providers.length || !!busy || readOnly} onChange={event=>setProviderId(event.target.value)}>{!providers.length&&<option value="">No configured provider</option>}{providers.map(item=><option key={item.id} value={item.id}>{item.id}</option>)}</MenuSelect></label>
      <label>Voice<MenuSelect aria-label="Speech voice" value={voiceId} disabled={!provider || !!busy || readOnly} onChange={event=>setVoiceId(event.target.value)}>{provider?.voices.map(voice=><option key={voice.id} value={voice.id}>{voice.name}</option>)}</MenuSelect></label>
    </div>
    <button disabled={readOnly || (document.script?.segments.length??0)>=200} onClick={()=>edit(current=>addScriptSegment(current,{id:crypto.randomUUID(),text:''}))}>Add segment</button>
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
    {(document.script?.segments??[]).map((segment,index,segments)=>{
      const asset=assets.find(asset=>asset.id===segment.audioSrc?.split('/').pop()), generation=asset?.metadata?.generation;
      return <article className="script-segment" key={segment.id} data-script-id={segment.id}>
        <label>Label<input aria-label={`Segment ${index+1} label`} value={segment.label??''} maxLength={200} disabled={readOnly} onChange={event=>edit(current=>updateScriptSegment(current,segment.id,{label:event.target.value}))}/></label>
        <label>Text<textarea aria-label={`Segment ${index+1} text`} value={segment.text} maxLength={SCRIPT_SEGMENT_TEXT_LIMIT} disabled={readOnly} onSelect={event=>offsets.current.set(segment.id,event.currentTarget.selectionStart)} onChange={event=>edit(current=>updateScriptSegment(current,segment.id,{text:event.target.value}))}/></label>
        <details><summary>Notes and optional timing</summary>
          <label>Notes<textarea aria-label={`Segment ${index+1} notes`} value={segment.notes??''} maxLength={2000} disabled={readOnly} onChange={event=>edit(current=>updateScriptSegment(current,segment.id,{notes:event.target.value}))}/></label>
          <label><input type="checkbox" aria-label={`Segment ${index+1} has timing`} checked={!!segment.range} disabled={readOnly} onChange={event=>edit(current=>updateScriptSegment(current,segment.id,{range:event.target.checked?{inFrame:0,outFrame:current.duration}:undefined}))}/> Associate frame range</label>
          {segment.range&&<div className="two-column-fields">{(['inFrame','outFrame'] as const).map(key=><label key={key}>{key}<NumericInput aria-label={`Segment ${index+1} ${key}`} value={segment.range![key]} min={0} max={1000000} disabled={readOnly} onCommit={value=>edit(current=>updateScriptSegment(current,segment.id,{range:{...segment.range!,[key]:value}}))}/></label>)}</div>}
        </details>
        <div className="script-actions">
          <button disabled={readOnly || segment.text.length<2} onClick={()=>edit(current=>splitScriptSegment(current,segment.id,offsets.current.get(segment.id)??Math.floor(segment.text.length/2),crypto.randomUUID()))}>Split at cursor</button>
          <button disabled={readOnly || index===segments.length-1} onClick={()=>edit(current=>mergeScriptSegments(current,segment.id))}>Merge next</button>
          <button aria-label={`Move segment ${index+1} up`} disabled={readOnly || index===0} onClick={()=>edit(current=>reorderScriptSegment(current,segment.id,index-1))}>↑</button>
          <button aria-label={`Move segment ${index+1} down`} disabled={readOnly || index===segments.length-1} onClick={()=>edit(current=>reorderScriptSegment(current,segment.id,index+1))}>↓</button>
          <button disabled={readOnly || segments.length>=200} onClick={()=>edit(current=>duplicateScriptSegment(current,segment.id,crypto.randomUUID()))}>Duplicate</button>
          <button disabled={readOnly || busy===segment.id} onClick={()=>edit(current=>removeScriptSegment(current,segment.id))}>Remove</button>
        </div>
        {segment.audioSrc&&<div className="script-audio"><a href={segment.audioSrc} title={asset?.filename??segment.audioSrc} target="_blank" rel="noreferrer">{asset?`Audio ${asset.id.slice(0,8)}`:'Linked audio'}</a><audio src={segment.audioSrc} controls preload="metadata"/>
          {typeof asset?.metadata?.durationSeconds==='number'&&<small>{asset.metadata.durationSeconds.toFixed(2)} s{generation&&` · ${generation.provider} / ${generation.voiceName} (${generation.voiceId})`}</small>}
          <small>Text edits keep this audio until generation succeeds.</small>
          {asset&&!readOnly&&<button onClick={()=>onInsert(asset,segment.audioSrc!)}>Insert Audio element</button>}
          {!readOnly&&<button onClick={()=>edit(current=>updateScriptSegment(current,segment.id,{audioSrc:undefined}))}>Unlink audio</button>}
        </div>}
        <button disabled={readOnly || !!busy || !voiceId || !segment.text.trim() || segment.text.length>(provider?.textLimit??0)} onClick={()=>void generate(segment.id,segment.text)}>{busy===segment.id?'Generating…':segment.audioSrc?'Regenerate this segment':'Generate speech'}</button>
      </article>;
    })}
  </section>;
}
