import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { PolygonPoint } from './document';
import { pointInProjectedQuad } from './polygonGeometry';

export type PolygonEditing = {
  elementId: string;
  selectedPoint: number;
  onSelectPoint: (index: number) => void;
  onChangePoints: (points: PolygonPoint[]) => void;
  onChangeEnd: () => void;
  onError: (message: string) => void;
};

export const PolygonPointEditor = ({ points, editing }: { points: PolygonPoint[]; editing: PolygonEditing }) => {
  const dragging = useRef<{ index: number; offset: PolygonPoint } | null>(null);
  const group = useRef<SVGGElement>(null);
  const [radius, setRadius] = useState(5);
  useLayoutEffect(() => {
    const matrix = group.current?.getScreenCTM();
    if (!matrix) return;
    const scale = Math.min(Math.hypot(matrix.a,matrix.b),Math.hypot(matrix.c,matrix.d));
    if (scale > 1e-5) setRadius(current => Math.abs(current-6/scale) < 0.01 ? current : 6/scale);
  });
  const localPoint = (x: number, y: number) => {
    // getScreenCTM flattens CSS perspective. Tiny unpainted probes measure the actual projected plane.
    const quad = [...(group.current?.querySelectorAll('[data-polygon-probe]') ?? [])].map(probe => {
      const r=probe.getBoundingClientRect(); return { x:r.x+r.width/2, y:r.y+r.height/2 };
    });
    const point = quad.length === 4 ? pointInProjectedQuad(quad,{x,y}) : null;
    if (!point) {
      editing.onError('This transform is edge-on or has zero scale. Use numeric point coordinates.');return null;
    }
    return point;
  };
  const finish = () => { dragging.current = null; editing.onChangeEnd(); };
  const move = (event: PointerEvent<SVGCircleElement>) => {
    if (dragging.current === null) return;
    const point = localPoint(event.clientX,event.clientY), drag=dragging.current;
    if (point) editing.onChangePoints(points.map((p,i) => i === drag.index ? { x:point.x-drag.offset.x, y:point.y-drag.offset.y } : p));
  };
  return <g ref={group} data-polygon-editor onClick={e=>e.stopPropagation()}>
    {[[0,0],[100,0],[100,100],[0,100]].map(([x,y],i)=><circle key={`probe-${i}`} data-polygon-probe cx={x} cy={y} r={0.001} opacity={0} style={{pointerEvents:'none'}} />)}
    {points.map((a,i) => {
      const b=points[(i+1)%points.length];
      return <line key={`edge-${i}`} data-polygon-edge={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={14} vectorEffect="non-scaling-stroke"
        style={{pointerEvents:'stroke',cursor:'copy'}} onDoubleClick={event=>{
          event.preventDefault();event.stopPropagation();
          const point=localPoint(event.clientX,event.clientY);
          if(point){const next=[...points];next.splice(i+1,0,point);editing.onChangePoints(next);editing.onSelectPoint(i+1);editing.onChangeEnd();}
        }}><title>Double-click to add a point on this edge</title></line>;
    })}
    {points.map((p,i)=><circle key={i} data-polygon-point={i} cx={p.x} cy={p.y} r={radius} fill={editing.selectedPoint===i?'#ffffff':'#17d8ca'} stroke="#17212a" strokeWidth={1.5} vectorEffect="non-scaling-stroke"
      role="button" tabIndex={0} aria-label={`Polygon point ${i+1}`} aria-pressed={editing.selectedPoint===i}
      style={{pointerEvents:'all',cursor:'grab',touchAction:'none'}} onFocus={()=>editing.onSelectPoint(i)}
      onPointerDown={event=>{if(event.button!==0)return;event.preventDefault();event.stopPropagation();event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);const local=localPoint(event.clientX,event.clientY);dragging.current=local?{index:i,offset:{x:local.x-p.x,y:local.y-p.y}}:null;editing.onSelectPoint(i);}}
      onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onKeyDown={event=>{
        if(event.key==='Delete'||event.key==='Backspace'){event.preventDefault();event.stopPropagation();editing.onChangePoints(points.filter((_,index)=>index!==i));editing.onChangeEnd();return;}
        const delta=({ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]} as Record<string,number[]>)[event.key];
        if(!delta)return;event.preventDefault();event.stopPropagation();const step=event.shiftKey?10:1;
        editing.onChangePoints(points.map((point,index)=>index===i?{x:point.x+delta[0]*step,y:point.y+delta[1]*step}:point));
      }} onKeyUp={editing.onChangeEnd} onBlur={editing.onChangeEnd}><title>Drag or use arrow keys; Shift moves 10 px; Delete removes point</title></circle>)}
  </g>;
};
