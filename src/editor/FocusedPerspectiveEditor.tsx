import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { DocumentPreview } from './DocumentRenderer';
import { descendantIds, isPerspectiveProperty, perspectiveCorners, perspectiveHomography, resolvedPerspective, resolveProperty, type CompositionDocument, type CompositionElement, type ElementPerspective, type PerspectiveCorner } from './document';
export function localPlaneDocument(composition:CompositionDocument,element:CompositionElement,projected:boolean):CompositionDocument {
  const ids=new Set([element.id,...descendantIds(composition,element.id)]);
  const spatial=['x','y','scaleX','scaleY','rotation','rotationX','rotationY','skewX','skewY','opacity','reveal','pathProgress'];
  return {...composition,width:element.base.width,height:element.base.height,frameOriginX:0,frameOriginY:0,background:'transparent',elements:composition.elements.filter(e=>ids.has(e.id)).map(e=>e.id!==element.id?e:{...e,parentId:null,motionPathId:undefined,perspective:projected?e.perspective:undefined,blendMode:undefined,
    base:{...e.base,x:0,y:0,scaleX:1,scaleY:1,rotation:0,rotationX:0,rotationY:0,skewX:0,skewY:0,opacity:1,reveal:1},tracks:e.tracks.filter(track=>!spatial.includes(track.property)&&(projected||!isPerspectiveProperty(track.property)))} )};
}
export function FocusedPerspectiveEditor({composition,element,frame,onChange,onEnd,onDone}: {
  composition:CompositionDocument;element:CompositionElement;frame:number;onChange:(perspective:ElementPerspective)=>void;onEnd:()=>void;onDone:()=>void;
}) {
  const current=resolvedPerspective(element,frame)!,width=resolveProperty(element,'width',frame),height=resolveProperty(element,'height',frame);
  const points=perspectiveCorners.map(corner=>current[corner]);
  const fit=()=>{const x=Math.min(0,...points.map(p=>p.x)),y=Math.min(0,...points.map(p=>p.y)),w=Math.max(width,...points.map(p=>p.x))-x,h=Math.max(height,...points.map(p=>p.y))-y,padding=Math.max(w,h)*0.18;return{x:x-padding,y:y-padding,width:w+padding*2,height:h+padding*2};};
  const [bounds,setBounds]=useState(fit),[radius,setRadius]=useState(6),[error,setError]=useState('');
  const svg=useRef<SVGSVGElement>(null),drag=useRef<PerspectiveCorner>();
  const animated=element.tracks.some(track=>isPerspectiveProperty(track.property)&&track.segments.length);
  useLayoutEffect(()=>{const measure=()=>{const matrix=svg.current?.getScreenCTM();if(matrix)setRadius(8/Math.max(0.001,Math.hypot(matrix.a,matrix.b)));};measure();const observer=new ResizeObserver(measure);if(svg.current)observer.observe(svg.current);return()=>observer.disconnect();},[bounds]);
  const edit=(corner:PerspectiveCorner,x:number,y:number)=>{if(animated)return;const next={...current,[corner]:{x,y}};try{perspectiveHomography(width,height,next);onChange(next);setError('');}catch(cause){setError(cause instanceof Error?cause.message:String(cause));}};
  const move=(event:PointerEvent<SVGCircleElement>)=>{if(!drag.current)return;const matrix=svg.current?.getScreenCTM();if(!matrix)return;const point=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());edit(drag.current,point.x,point.y);};
  const finish=()=>{drag.current=undefined;onEnd();};
  const local={...localPlaneDocument(composition,element,true),width:Math.ceil(bounds.width),height:Math.ceil(bounds.height),frameOriginX:bounds.x,frameOriginY:bounds.y};
  return <div className="focused-polygon focused-perspective" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();finish();onDone();}}}>
    <div className="geometry-mode-actions"><span>Drag a corner to reshape. Arrow keys move 1px; Shift moves 10px.</span><button onClick={()=>setBounds(fit())}>Fit corners</button><button onClick={()=>{finish();onDone();}}>Done · Esc</button></div>
    <svg ref={svg} viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`} aria-label="Focused perspective corners">
      <foreignObject x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height} style={{pointerEvents:'none'}}><DocumentPreview composition={local} frame={frame}/></foreignObject>
      <rect x={0} y={0} width={width} height={height} fill="none" stroke="#818893" strokeDasharray="4 4" vectorEffect="non-scaling-stroke"/>
      <polygon points={points.map(p=>`${p.x},${p.y}`).join(' ')} fill="none" stroke="#63e6d7" strokeWidth={2} vectorEffect="non-scaling-stroke"/>
      {perspectiveCorners.map((corner,index)=><circle key={corner} cx={points[index].x} cy={points[index].y} r={radius} fill="#fff" stroke="#15202b" strokeWidth={2} vectorEffect="non-scaling-stroke" role="button" tabIndex={animated?-1:0} aria-disabled={animated} aria-label={`${['Top left','Top right','Bottom right','Bottom left'][index]} corner`} data-perspective-handle={corner} style={{cursor:animated?'default':'grab',touchAction:'none'}}
        onPointerDown={event=>{if(event.button!==0||animated)return;event.preventDefault();event.stopPropagation();event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);drag.current=corner;}} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
        onKeyDown={event=>{const delta=({ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]} as Record<string,number[]>)[event.key];if(!delta||animated)return;event.preventDefault();event.stopPropagation();const step=event.shiftKey?10:1;edit(corner,points[index].x+delta[0]*step,points[index].y+delta[1]*step);}} onKeyUp={onEnd} onBlur={onEnd}/>) }
    </svg>
    {(error||animated)&&<small role={error?'alert':undefined}>{error||'Corner geometry is animated. Edit its numeric transitions.'}</small>}
  </div>;
}
