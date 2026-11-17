import { useState } from 'react';
import { makeTextAnimation, validateTextAnimation, type CompositionElement, type TextAnimation } from './document';
import { NumericInput } from './NumericInput';
import { MenuSelect } from './MenuSelect';
import { EasingPreset, SpringControls } from './TimelineAnimation';

export function TypographyControls({element,frame,disabled,onChange,onEditEnd}: {
  element:CompositionElement;frame:number;disabled:boolean;onChange:(next:CompositionElement)=>void;onEditEnd:()=>void;
}) {
  const [error,setError]=useState(''), a=element.textAnimation;
  const apply=(next:CompositionElement)=>{try{validateTextAnimation(next);setError('');onChange(next);}catch(error){setError(error instanceof Error?error.message:String(error));}};
  const patch=(changes:Partial<TextAnimation>)=>{if(a)apply({...element,textAnimation:{...a,...changes}});};
  const field=(label:string,key:'start'|'duration'|'stagger'|'fromX'|'fromY'|'fromScale'|'fromRotation'|'fromOpacity',min:number,max:number,step=1)=><label className="number-field"><span>{label}</span><div><NumericInput aria-label={'Text '+label} disabled={disabled} value={a![key]} min={min} max={max} step={step} onCommit={value=>patch({[key]:value})} onEditEnd={onEditEnd}/></div></label>;
  return <section className="typography-animation">
    <h3>Text animation</h3>
    <label className="text-field"><span>Style</span><MenuSelect aria-label="Text animation style" disabled={disabled} value={a?.enabled?a.mode:'none'} onChange={event=>{
      const mode=event.target.value;
      apply({...element,textAnimation:mode==='none'?(a?{...a,enabled:false}:undefined):{...(a??makeTextAnimation(mode as TextAnimation['mode'],frame)),enabled:true,mode:mode as TextAnimation['mode']}});onEditEnd();
    }}><option value="none">None</option><option value="stagger">Stagger</option><option value="typewriter">Typewriter</option><option value="counter">Counter</option></MenuSelect></label>
    {a?.enabled && <>
      {a.mode!=='counter' && <label className="text-field"><span>Animate by</span><MenuSelect aria-label="Text animation unit" disabled={disabled} value={a.unit} onChange={event=>{patch({unit:event.target.value as TextAnimation['unit']});onEditEnd();}}><option value="character">Character</option><option value="word">Word</option><option value="line">Line</option></MenuSelect></label>}
      <div className="two-column-fields">{field('Start frame','start',0,1000000)}{field('Duration frames','duration',1,1000000)}{a.mode==='stagger' && field('Stagger frames','stagger',0,1000000)}</div>
      {a.mode==='stagger' && <div className="two-column-fields">{field('Offset X','fromX',-10000,10000)}{field('Offset Y','fromY',-10000,10000)}{field('Start scale','fromScale',0,10,0.01)}{field('Start rotation','fromRotation',-3600,3600)}{field('Start opacity','fromOpacity',0,1,0.01)}</div>}
      {a.mode==='counter' && <>
        <div className="two-column-fields">{(['from','to','decimals'] as const).map(key=><label key={key} className="number-field"><span>{key==='from'?'From':key==='to'?'To':'Decimals'}</span><div><NumericInput aria-label={'Counter '+key} disabled={disabled} value={a.counter[key]} min={key==='decimals'?0:-1e12} max={key==='decimals'?6:1e12} step={key==='decimals'?1:0.01} onCommit={value=>patch({counter:{...a.counter,[key]:value}})} onEditEnd={onEditEnd}/></div></label>)}</div>
        {(['prefix','suffix'] as const).map(key=><label key={key} className="text-field"><span>{key==='prefix'?'Prefix':'Suffix'}</span><input aria-label={'Counter '+key} disabled={disabled} maxLength={100} value={a.counter[key]} onChange={event=>patch({counter:{...a.counter,[key]:event.target.value}})} onBlur={onEditEnd}/></label>)}
      </>}
      {a.mode!=='typewriter' && <><label className="text-field"><span>Easing</span><EasingPreset curve={a.curve} easing={a.easing} disabled={disabled} onChange={curve=>patch({curve,easing:undefined})} onEasingChange={easing=>patch({easing})} onChangeEnd={onEditEnd}/></label><SpringControls easing={a.easing} disabled={disabled} onChange={easing=>patch({easing})} onChangeEnd={onEditEnd}/></>}
      <p className="section-note">The original text stays editable. Timing uses composition frames; the element and parent active ranges still apply.</p>
    </>}
    <details className="text-cues"><summary>Text changes</summary>
      <button disabled={disabled || (element.textCues?.length??0)>=200} onClick={()=>{apply({...element,textCues:[...(element.textCues??[]).filter(cue=>cue.frame!==frame),{frame,text:element.text??''}].sort((a,b)=>a.frame-b.frame)});onEditEnd();}}>Set text at frame {frame}</button>
      {(element.textCues??[]).map(cue=><div key={cue.frame} className="text-cue"><label className="text-field"><span>Frame {cue.frame}</span><textarea aria-label={'Text at frame '+cue.frame} disabled={disabled} value={cue.text} onChange={event=>apply({...element,textCues:element.textCues!.map(item=>item.frame===cue.frame?{...item,text:event.target.value}:item)})} onBlur={onEditEnd}/></label><button aria-label={'Remove text at frame '+cue.frame} disabled={disabled} onClick={()=>{apply({...element,textCues:element.textCues!.filter(item=>item.frame!==cue.frame)});onEditEnd();}}>Remove</button></div>)}
    </details>
    {error && <p className="section-note" role="alert">{error}</p>}
  </section>;
}
