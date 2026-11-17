import type { FilledPathSegment, PolygonPoint } from './document';

export type PathNode = { segment: number; handle: 'end' | 'c1' | 'c2'; point: PolygonPoint; anchor?: PolygonPoint };
export function pathNodes(segments: FilledPathSegment[]): PathNode[] {
  const nodes: PathNode[]=[];let previous={x:0,y:0},start=previous;
  segments.forEach((s,segment)=>{
    if(s.type==='close'){previous=start;return;}
    nodes.push({segment,handle:'end',point:{x:s.x,y:s.y}});
    if(s.type==='cubic'){
      nodes.push({segment,handle:'c1',point:{x:s.c1x,y:s.c1y},anchor:previous});
      nodes.push({segment,handle:'c2',point:{x:s.c2x,y:s.c2y},anchor:{x:s.x,y:s.y}});
    }
    previous={x:s.x,y:s.y};if(s.type==='move')start=previous;
  });return nodes;
}
export function movePathNode(segments:FilledPathSegment[],node:Pick<PathNode,'segment'|'handle'>,point:PolygonPoint):FilledPathSegment[]{
  if(!Number.isFinite(point.x)||!Number.isFinite(point.y))throw Error('Path coordinates must be finite.');
  return segments.map((s,i)=>i!==node.segment||s.type==='close'?s:node.handle==='end'?{...s,...point}:s.type==='cubic'?{...s,[node.handle+'x']:point.x,[node.handle+'y']:point.y}:s);
}
export const pathData=(segments:FilledPathSegment[])=>segments.map(s=>s.type==='close'?'Z':s.type==='cubic'?`C ${s.c1x} ${s.c1y}, ${s.c2x} ${s.c2y}, ${s.x} ${s.y}`:`${s.type==='move'?'M':'L'} ${s.x} ${s.y}`).join(' ');
