import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import type { CompositionDocument, CompositionElement } from './document';
import { clipAudio, clipSource, clipSourceStart, editMediaClip } from './mediaClips';
import { AudioWaveform } from './AudioWaveform';

export function MediaClipBar({ document, element, disabled, onSelect, onChange, onEnd, onMagnify }: {
  document: CompositionDocument; element: CompositionElement; disabled: boolean;
  onSelect: () => void; onChange: (document: CompositionDocument) => void; onEnd: () => void; onMagnify: () => void;
}) {
  const drag = useRef<{seed:CompositionDocument;pointer:number;x:number;width:number;mode:'move'|'start'|'end'} | null>(null);
  const start = (event: PointerEvent<HTMLElement>, mode: 'move'|'start'|'end') => {
    if (disabled || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation(); onSelect();
    const track = event.currentTarget.closest('[data-time-track]')!.getBoundingClientRect();
    drag.current={seed:document,pointer:event.pointerId,x:event.clientX,width:track.width,mode}; event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const state=drag.current; if(!state || event.pointerId!==state.pointer)return;
    const seed=state.seed.elements.find(item=>item.id===element.id)!;
    const origin=state.mode==='end'?seed.outFrame:seed.inFrame;
    onChange(editMediaClip(state.seed,element.id,state.mode,origin+(event.clientX-state.x)/state.width*state.seed.duration));
  };
  const finish = () => { if(drag.current){drag.current=null;onEnd();} };
  const key = (event: KeyboardEvent<HTMLElement>, mode:'move'|'start'|'end') => {
    if(disabled || !['ArrowLeft','ArrowRight'].includes(event.key))return;
    event.preventDefault();event.stopPropagation();onSelect();
    const delta=(event.key==='ArrowLeft'?-1:1)*(event.shiftKey?10:1);
    onChange(editMediaClip(document,element.id,mode,(mode==='end'?element.outFrame:element.inFrame)+delta));
  };
  const source=clipSourceStart(element)/document.fps, length=(element.outFrame-element.inFrame)/document.fps;
  return <div className={'media-clip-bar '+(clipAudio(element)?.muted?'is-muted':'')} style={{left:element.inFrame/document.duration*100+'%',width:(element.outFrame-element.inFrame)/document.duration*100+'%'}}>
    <button className="media-clip-body" aria-label={`Move ${element.name} clip`} disabled={disabled}
      onPointerDown={event=>start(event,'move')} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onKeyDown={event=>key(event,'move')} onKeyUp={onEnd} onClick={event=>{event.stopPropagation();onSelect();}} onDoubleClick={onMagnify}>
      {clipAudio(element) && <AudioWaveform src={clipSource(element)} startSeconds={source} endSeconds={source+length} />}
      <span>{element.name}</span>
    </button>
    {(['start','end'] as const).map(edge=><button key={edge} className={`media-clip-grip ${edge}`} aria-label={`Trim ${element.name} ${edge}`} disabled={disabled}
      onPointerDown={event=>start(event,edge)} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onKeyDown={event=>key(event,edge)} onKeyUp={onEnd} onClick={event=>event.stopPropagation()} />)}
  </div>;
}
