import { useLayoutEffect, useRef, useState } from 'react';
import type { FilledPathSegment, PolygonPoint } from './document';
import { movePathNode, pathData, pathNodes, type PathNode } from './pathGeometry';

export type PathEditing = { selected: number; onSelect:(index:number)=>void; onChange:(segments:FilledPathSegment[])=>void; onEnd:()=>void };
export function FocusedPathEditor({segments,fillRule,editing,onDone}:{segments:FilledPathSegment[];fillRule:'nonzero'|'evenodd';editing:PathEditing;onDone:()=>void}){
  const nodes=pathNodes(segments),group=useRef<SVGGElement>(null),drag=useRef<{node:PathNode;offset:PolygonPoint}|null>(null);
  const fit=()=>{
    const xs=nodes.map(n=>n.point.x),ys=nodes.map(n=>n.point.y),left=Math.min(...xs),top=Math.min(...ys),width=Math.max(...xs)-left,height=Math.max(...ys)-top,pad=Math.max(4,Math.max(width,height)*.2);
    return `${left-pad} ${top-pad} ${Math.max(1,width)+pad*2} ${Math.max(1,height)+pad*2}`;
  };
  const [bounds,setBounds]=useState(fit),[unit,setUnit]=useState(1);
  useLayoutEffect(()=>{
    const measure=()=>{const m=group.current?.getScreenCTM();if(m){const scale=Math.min(Math.hypot(m.a,m.b),Math.hypot(m.c,m.d));if(scale>1e-8)setUnit(v=>Math.abs(v-1/scale)<1e-6?v:1/scale);}};
    measure();const observer=new ResizeObserver(measure),svg=group.current?.ownerSVGElement;
    if(svg)observer.observe(svg);return()=>observer.disconnect();
  },[bounds]);
  const local=(x:number,y:number)=>{const m=group.current?.getScreenCTM();return m?new DOMPoint(x,y).matrixTransform(m.inverse()):null;};
  const finish=()=>{drag.current=null;editing.onEnd();};
  const chosen=nodes[editing.selected]??nodes[0];
  return <div className="focused-polygon focused-path" onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finish();onDone();}}}>
    <div className="geometry-mode-actions"><span>Path nodes · local coordinates</span><button onClick={()=>setBounds(fit())}>Focus</button><button onClick={onDone}>Done · Esc</button></div>
    <svg viewBox={bounds} aria-label="Focused path geometry" preserveAspectRatio="xMidYMid meet">
      <path d={pathData(segments)} fill="#63e6d715" fillRule={fillRule} stroke="#63e6d7" strokeWidth={1.5} vectorEffect="non-scaling-stroke"/>
      <g ref={group} data-path-editor>
        {nodes.map((node,index)=>{
          if(node.handle!=='end'&&node.segment!==chosen.segment&&!(chosen.handle==='end'&&node.handle==='c1'&&node.segment===chosen.segment+1))return null;
          const p=node.point,a=node.anchor;
          let display=p;
          if(a){const dx=p.x-a.x,dy=p.y-a.y,d=Math.hypot(dx,dy),minimum=22*unit;if(d<minimum){const angle=d>1e-9?Math.atan2(dy,dx):node.handle==='c1'?-Math.PI/4:Math.PI/4;display={x:a.x+Math.cos(angle)*minimum,y:a.y+Math.sin(angle)*minimum};}}
          return <g key={index}>
            {a&&<><line x1={a.x} y1={a.y} x2={p.x} y2={p.y} stroke="#ffd166" strokeWidth={1} vectorEffect="non-scaling-stroke"/>{display!==p&&<line x1={p.x} y1={p.y} x2={display.x} y2={display.y} stroke="#ffd166" strokeDasharray="3 3" strokeWidth={1} vectorEffect="non-scaling-stroke"/>}</>}
            <circle data-path-node={index} data-path-handle={node.handle} cx={display.x} cy={display.y} r={(node.handle==='end'?6:5)*unit} fill={index===editing.selected?'#fff':a?'#ffd166':'#17d8ca'} stroke="#17212a" strokeWidth={1.5} vectorEffect="non-scaling-stroke"
              tabIndex={0} role="button" aria-label={`Path segment ${node.segment+1} ${node.handle==='end'?'endpoint':node.handle==='c1'?'control 1':'control 2'}`} aria-pressed={index===editing.selected} onFocus={()=>editing.onSelect(index)}
              style={{pointerEvents:'all',cursor:'grab',touchAction:'none'}}
              onPointerDown={e=>{if(e.button!==0)return;e.preventDefault();e.stopPropagation();editing.onSelect(index);e.currentTarget.focus();const q=local(e.clientX,e.clientY);if(q){drag.current={node,offset:{x:q.x-p.x,y:q.y-p.y}};e.currentTarget.setPointerCapture(e.pointerId);}}}
              onPointerMove={e=>{const active=drag.current;if(!active)return;const q=local(e.clientX,e.clientY);if(q)editing.onChange(movePathNode(segments,active.node,{x:q.x-active.offset.x,y:q.y-active.offset.y}));}}
              onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
              onKeyDown={e=>{const d=({ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]} as Record<string,number[]>)[e.key];if(!d)return;e.preventDefault();e.stopPropagation();const step=e.shiftKey?10:1;editing.onChange(movePathNode(segments,node,{x:p.x+d[0]*step,y:p.y+d[1]*step}));}}
              onKeyUp={e=>{if(e.key.startsWith('Arrow')){e.stopPropagation();editing.onEnd();}}} onBlur={editing.onEnd}/>
          </g>;
        })}
      </g>
    </svg>
  </div>;
}
