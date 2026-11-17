import type { CompositionDocument, CompositionElement, ElementBase, FilledPathSegment, GeometryAppearance, PolygonPoint } from './document';
import { makeBase, updateElement } from './document';
import { polygonPointsError } from './polygonGeometry';

type Matrix = [number, number, number, number, number, number];
export type SvgGeometry = {
  width: number; height: number; points?: PolygonPoint[]; segments?: FilledPathSegment[];
  closed: boolean; appearance: GeometryAppearance; fillRule: 'nonzero' | 'evenodd';
  name?: string; opacity?: number; matrix?: Matrix; children?: SvgGeometry[];
  shape?: { x: number; y: number; width: number; height: number; ellipse: boolean };
};
const identity: Matrix = [1,0,0,1,0,0];
function fail(message: string): never { throw new Error(message); }
const numbers = (value: string) => {
  const pattern = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;
  const matches = value.match(pattern) ?? [];
  if (value.replace(pattern, '').replace(/[\s,]/g, '') || matches.some(v => !Number.isFinite(Number(v)))) fail('Invalid SVG coordinates.');
  return matches.map(Number);
};
const multiply = (a: Matrix, b: Matrix): Matrix => [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];
const project = ([a,b,c,d,e,f]: Matrix, p: PolygonPoint) => ({x:a*p.x+c*p.y+e,y:b*p.x+d*p.y+f});
function transform(value: string): Matrix {
  let matrix = identity;
  const pattern = /([a-z]+)\s*\(([^()]*)\)/gi;
  if (value.replace(pattern,'').replace(/[\s,]/g,'')) fail('Malformed SVG transform.');
  for (const match of value.matchAll(pattern)) {
    const v=numbers(match[2]); let next: Matrix;
    if (match[1]==='translate' && [1,2].includes(v.length)) next=[1,0,0,1,v[0],v[1]??0];
    else if (match[1]==='scale' && [1,2].includes(v.length)) next=[v[0],0,0,v[1]??v[0],0,0];
    else if (match[1]==='rotate' && [1,3].includes(v.length)) {
      const angle=v[0]*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
      next=[c,s,-s,c,0,0];
      if(v.length===3) next=multiply(multiply([1,0,0,1,v[1],v[2]],next),[1,0,0,1,-v[1],-v[2]]);
    } else if(match[1]==='matrix' && v.length===6) next=v as Matrix;
    else fail('Supported transforms: translate, scale, rotate and nonsingular matrix.');
    matrix=multiply(matrix,next);
  }
  if(matrix.some(v=>!Number.isFinite(v)) || Math.abs(matrix[0]*matrix[3]-matrix[1]*matrix[2])<1e-12) fail('SVG transform is singular or cannot be represented safely.');
  return matrix;
}
function pathSegments(data: string): { segments: FilledPathSegment[]; closed: boolean } {
  const pattern=/[a-z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi,tokens=data.match(pattern)??[];
  if(data.replace(pattern,'').replace(/[\s,]/g,'') || tokens.length>8000) fail('Invalid or oversized SVG path.');
  const segments: FilledPathSegment[]=[];
  let i=0,command='',x=0,y=0,startX=0,startY=0,open=false,allClosed=true;
  const take=()=>{const v=tokens[i++];if(v===undefined||/^[a-z]$/i.test(v)||!Number.isFinite(Number(v)))fail('Malformed SVG path coordinates.');return Number(v);};
  while(i<tokens.length){
    if(/^[a-z]$/i.test(tokens[i]))command=tokens[i++];
    const upper=command.toUpperCase(),relative=command!==upper;
    if(!['M','L','H','V','C','Q','Z'].includes(upper)) fail('Supported path commands: M, L, H, V, C, Q and Z (absolute or relative). Arcs and smooth commands are unsupported.');
    if(!segments.length&&upper!=='M')fail('Path must start with M.');
    if(upper==='Z'){
      if(!open)fail('Close needs an active subpath.');
      segments.push({type:'close'});x=startX;y=startY;open=false;command='';continue;
    }
    if(upper!=='M'&&!open)fail('Start a new subpath with M after Z.');
    const ox=x,oy=y;
    const pair=()=>({x:take()+(relative?ox:0),y:take()+(relative?oy:0)});
    if(upper==='H'){x=take()+(relative?x:0);segments.push({type:'line',x,y});}
    else if(upper==='V'){y=take()+(relative?y:0);segments.push({type:'line',x,y});}
    else if(upper==='C'||upper==='Q'){
      const c1=pair(),c2=upper==='C'?pair():c1,end=pair();
      const a=upper==='Q'?{x:ox+2/3*(c1.x-ox),y:oy+2/3*(c1.y-oy)}:c1;
      const b=upper==='Q'?{x:end.x+2/3*(c2.x-end.x),y:end.y+2/3*(c2.y-end.y)}:c2;
      segments.push({type:'cubic',c1x:a.x,c1y:a.y,c2x:b.x,c2y:b.y,...end});x=end.x;y=end.y;
    }else{
      const end=pair();x=end.x;y=end.y;
      if(upper==='M'){if(open)allClosed=false;startX=x;startY=y;open=true;}
      segments.push({type:upper==='M'?'move':'line',x,y});
      if(upper==='M')command=relative?'l':'L';
    }
  }
  if(!segments.some(s=>s.type==='line'||s.type==='cubic'))fail('Path needs drawable geometry.');
  return {segments,closed:allClosed&&!open};
}

/** Bounded native conversion: reject the entire asset before creating document objects. */
export function parseSvgGeometry(markup: string): SvgGeometry {
  if(!markup.trim()||markup.length>100_000||/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(markup))fail('Paste SVG markup up to 100 KB, without a DTD or entities.');
  const xml=new DOMParser().parseFromString(markup,'image/svg+xml'),root=xml.documentElement;
  if(xml.querySelector('parsererror')||root.localName!=='svg'||root.namespaceURI!=='http://www.w3.org/2000/svg')fail('Malformed SVG. Use an <svg xmlns="http://www.w3.org/2000/svg"> root.');
  if([...root.querySelectorAll('title,desc')].some(node=>node.children.length))fail('SVG title and description must contain only text.');
  const length=(value:string|null)=>{if(value===null)return undefined;if(!/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:px)?$/i.test(value.trim()))fail('SVG dimensions require positive numeric pixels.');return Number(value.replace(/px$/i,''));};
  const w=length(root.getAttribute('width')),h=length(root.getAttribute('height'));
  const box=root.hasAttribute('viewBox')?numbers(root.getAttribute('viewBox')!):[0,0,w??0,h??0];
  if(box.length!==4||box.some(v=>!Number.isFinite(v))||box[2]<=0||box[3]<=0)fail('Provide a finite viewBox with positive width and height, or numeric SVG width and height.');
  const [left,top,bw,bh]=box,width=w??(h===undefined?bw:h*bw/bh),height=h??(w===undefined?bh:w*bh/bw);
  const scale=Math.min(width/bw,height/bh),dx=(width-bw*scale)/2,dy=(height-bh*scale)/2;
  if(!Number.isFinite(scale)||scale<=0||width<=0||height<=0)fail('SVG coordinate range cannot be scaled safely into this composition.');
  const viewport:Matrix=[scale,0,0,scale,dx-left*scale,dy-top*scale];
  const inverse:Matrix=[1/scale,0,0,1/scale,left-dx/scale,top-dy/scale];
  const paintKeys=['fill','stroke','stroke-width','stroke-linejoin','stroke-linecap','fill-rule'];
  const defaults={fill:'#000000',stroke:'none','stroke-width':'1','stroke-linejoin':'miter','stroke-linecap':'butt','fill-rule':'nonzero'};
  let count=0;
  const read=(node:Element,parentMatrix:Matrix,inherited:Record<string,string>,depth:number):SvgGeometry=>{
    if(++count>500||depth>32)fail('SVG supports at most 500 objects and 32 group levels.');
    const tag=node.localName,isGroup=tag==='g'||node===root;
    const fields:Record<string,string[]>={g:[],svg:['xmlns','viewBox','width','height','preserveAspectRatio'],path:['d'],polygon:['points'],polyline:['points'],rect:['x','y','width','height'],circle:['cx','cy','r'],ellipse:['cx','cy','rx','ry'],line:['x1','y1','x2','y2']};
    if(node.namespaceURI!==root.namespaceURI||!fields[tag])fail('Unsupported SVG element: '+tag+'. Use groups, path, polygon, polyline, rect, circle, ellipse or line.');
    for(const attribute of [...node.attributes])if(!['id','transform','opacity',...paintKeys,...fields[tag]].includes(attribute.name))fail('Unsupported SVG attribute: '+attribute.name+'. Styles, filters, masks, gradients, clipping and external resources are unsupported.');
    if(node.hasAttribute('preserveAspectRatio')&&!['xMidYMid meet','xMidYMid'].includes(node.getAttribute('preserveAspectRatio')!.trim()))fail('Only default xMidYMid meet aspect-ratio placement is supported.');
    const paint={...inherited};for(const key of paintKeys)if(node.hasAttribute(key))paint[key]=node.getAttribute(key)!;
    for(const key of ['fill','stroke'])if(paint[key]!=='none'&&(!CSS.supports('color',paint[key])||/currentcolor|var\(|url\(/i.test(paint[key])))fail('Unsupported SVG '+key+'. Use a plain colour or none.');
    const appearance:GeometryAppearance={fill:paint.fill,stroke:paint.stroke,strokeWidth:(numbers(paint['stroke-width']).length===1?Number(paint['stroke-width']):NaN)*scale,lineJoin:paint['stroke-linejoin'] as GeometryAppearance['lineJoin'],lineCap:paint['stroke-linecap'] as GeometryAppearance['lineCap']};
    const opacity=node.hasAttribute('opacity')?(numbers(node.getAttribute('opacity')!).length===1?Number(node.getAttribute('opacity')):NaN):1,fillRule=paint['fill-rule'] as SvgGeometry['fillRule'];
    if(!Number.isFinite(appearance.strokeWidth)||appearance.strokeWidth<0||!['miter','round','bevel'].includes(appearance.lineJoin)||!['butt','round','square'].includes(appearance.lineCap)||!['nonzero','evenodd'].includes(fillRule)||!Number.isFinite(opacity)||opacity<0||opacity>1)fail('Unsupported SVG paint, stroke or opacity.');
    const cumulative=multiply(parentMatrix,transform(node.getAttribute('transform')??''));
    const geometry:SvgGeometry={width,height,closed:true,appearance,fillRule,opacity,name:node.getAttribute('id')??'SVG '+(isGroup?'group':tag)};
    if(isGroup){
      geometry.children=[...node.children].filter(child=>!['title','desc'].includes(child.localName)).map(child=>read(child,cumulative,paint,depth+1));
      if(!geometry.children.length)fail('SVG group needs supported vector children.');return geometry;
    }
    if(node.children.length)fail('Nested content inside an SVG primitive is unsupported.');
    geometry.matrix=multiply(multiply(viewport,cumulative),inverse);
    const numeric=(key:string,fallback=0)=>{const values=node.hasAttribute(key)?numbers(node.getAttribute(key)!):[fallback],value=values[0];if(values.length!==1||!Number.isFinite(value))fail('Invalid SVG '+key+'.');return value;};
    if(tag==='rect'||tag==='circle'||tag==='ellipse'){
      const ellipse=tag!=='rect',rx=tag==='circle'?numeric('r'):numeric('rx'),ry=tag==='circle'?rx:numeric('ry');
      const x=ellipse?numeric('cx')-rx:numeric('x'),y=ellipse?numeric('cy')-ry:numeric('y');
      const sw=ellipse?rx*2:numeric('width'),sh=ellipse?ry*2:numeric('height');
      if(sw<=0||sh<=0)fail('SVG primitives require positive dimensions.');
      const p=project(viewport,{x,y});geometry.shape={...p,width:sw*scale,height:sh*scale,ellipse};
      // Centred strokes and fractional rectangle edges need a vector viewport rather than CSS box painting.
      if(!ellipse&&((appearance.stroke!=='none'&&appearance.strokeWidth>0)||[p.x,p.y,sw*scale,sh*scale].some(v=>Math.abs(v-Math.round(v))>1e-8))){geometry.points=[p,{x:p.x+sw*scale,y:p.y},{x:p.x+sw*scale,y:p.y+sh*scale},{x:p.x,y:p.y+sh*scale}];geometry.shape=undefined;}
    }else if(tag==='polygon'||tag==='polyline'||tag==='line'){
      const values=tag==='line'?[numeric('x1'),numeric('y1'),numeric('x2'),numeric('y2')]:numbers(node.getAttribute('points')??'');
      const closed=tag==='polygon';if(values.length%2||values.length<(closed?6:4)||values.length>2000)fail('Provide 3–1000 polygon points or 2–1000 polyline points.');
      const points=Array.from({length:values.length/2},(_,i)=>project(viewport,{x:values[i*2],y:values[i*2+1]}));
      if(closed){const error=polygonPointsError(points);if(error)fail(error);geometry.points=points;}
      else{geometry.segments=points.map((p,i)=>({type:i?'line':'move',...p}));geometry.closed=false;if(tag==='line')geometry.appearance.fill='none';}
    }else{
      Object.assign(geometry,pathSegments(node.getAttribute('d')??''));
      geometry.segments=mapSegments(geometry.segments!,p=>project(viewport,p));
    }
    if(!geometry.closed&&appearance.fill!=='none')fail('Open polylines and paths require fill="none". Close every filled subpath with Z.');
    const coords=geometry.shape?[
      {x:geometry.shape.x,y:geometry.shape.y},{x:geometry.shape.x+geometry.shape.width,y:geometry.shape.y},
      {x:geometry.shape.x,y:geometry.shape.y+geometry.shape.height},{x:geometry.shape.x+geometry.shape.width,y:geometry.shape.y+geometry.shape.height},
    ]:geometry.points??geometry.segments!.flatMap(s=>s.type==='close'?[]:s.type==='cubic'?[{x:s.c1x,y:s.c1y},{x:s.c2x,y:s.c2y},s]:[s]);
    if(coords.map(p=>project(geometry.matrix!,p)).some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<-1e-8||p.y<-1e-8||p.x>width+1e-8||p.y>height+1e-8))fail('Transformed geometry and controls must stay inside the SVG viewport. Viewport clipping is unsupported.');
    return geometry;
  };
  const result=read(root,identity,defaults,0);
  if(result.children!.length===1){const child=result.children![0];return {...child,opacity:result.opacity!*child.opacity!};}
  return result;
}
function mapSegments(segments:FilledPathSegment[],point:(p:PolygonPoint)=>PolygonPoint):FilledPathSegment[]{
  return segments.map(s=>s.type==='close'?s:s.type==='cubic'?{...s,...point(s),c1x:point({x:s.c1x,y:s.c1y}).x,c1y:point({x:s.c1x,y:s.c1y}).y,c2x:point({x:s.c2x,y:s.c2y}).x,c2y:point({x:s.c2x,y:s.c2y}).y}:{...s,...point(s)});
}
export function scaleSvgGeometry(geometry:SvgGeometry,scale:number,offsetX=0,offsetY=0){
  if(!Number.isFinite(scale)||scale<=0||!Number.isFinite(geometry.appearance.strokeWidth*scale))fail('SVG coordinate range cannot be scaled safely into this composition.');
  const point=(p:PolygonPoint)=>({x:p.x*scale+offsetX,y:p.y*scale+offsetY});
  return {points:geometry.points?.map(point),segments:geometry.segments?mapSegments(geometry.segments,point):undefined};
}
/** Decompose affine SVG placement into the renderer's rotate · skewX · scale, around box centre. */
function affineBase(matrix:Matrix,width:number,height:number,x=0,y=0):ElementBase{
  const [a,b,c,d]=matrix,sx=Math.hypot(a,b),sy=(a*d-b*c)/sx,centre=project(matrix,{x:x+width/2,y:y+height/2});
  const skew=Math.atan((a*c+b*d)/(sx*sy))*180/Math.PI;
  if(![sx,sy,skew,centre.x,centre.y].every(Number.isFinite)||Math.abs(sy)<1e-12)fail('SVG transform cannot be represented safely.');
  return makeBase({x:centre.x-width/2,y:centre.y-height/2,width,height,rotation:Math.atan2(b,a)*180/Math.PI,skewX:skew,scaleX:sx,scaleY:sy});
}
export function elementsFromSvg(geometry:SvgGeometry,document:CompositionDocument,frame:number):CompositionElement[]{
  const elements:CompositionElement[]=[];
  const visit=(g:SvgGeometry,parentId:string|null)=>{
    const id='svg-'+crypto.randomUUID(),shape=g.shape;
    const base=g.children?makeBase({width:g.width,height:g.height}):affineBase(g.matrix??identity,shape?.width??g.width,shape?.height??g.height,shape?.x??0,shape?.y??0);
    const element:CompositionElement={id,name:g.name??(g.points?'SVG polygon':g.closed?'SVG path':'SVG open path'),kind:g.children?'group':shape?'shape':g.points?'polygon':'filled-path',parentId,visible:true,locked:false,inFrame:frame,outFrame:document.duration,tracks:[],base:{...base,opacity:g.opacity??1}};
    if(shape)element.shapeAppearance={fill:g.appearance.fill,borderColor:g.appearance.stroke,borderWidth:g.appearance.strokeWidth,radius:0,...(shape.ellipse?{ellipse:true}:{})};
    else if(!g.children)Object.assign(element,{points:g.points,segments:g.segments,closed:g.closed,fillRule:g.fillRule,geometryAppearance:{...g.appearance}});
    if(!parentId){element.base.x+=(document.width-g.width)/2+(document.frameOriginX??0);element.base.y+=(document.height-g.height)/2+(document.frameOriginY??0);}
    elements.push(element);g.children?.forEach(child=>visit(child,id));
  };
  visit(geometry,null);return elements;
}
export function elementFromSvg(geometry:SvgGeometry,document:CompositionDocument,frame:number):CompositionElement{
  if(geometry.children)fail('Compound SVG needs elementsFromSvg to preserve every editable child.');
  return elementsFromSvg(geometry,document,frame)[0];
}
export function replacePolygonFromSvg(document:CompositionDocument,id:string,geometry:SvgGeometry){
  const element=document.elements.find(e=>e.id===id);
  if(!element||element.kind!=='polygon'||element.locked)fail('Select an unlocked polygon.');
  let points=geometry.points;
  if(!points&&geometry.closed&&geometry.segments?.every(s=>s.type!=='cubic')&&geometry.segments.filter(s=>s.type==='move').length===1)points=geometry.segments.flatMap(s=>s.type==='close'?[]:[{x:s.x,y:s.y}]);
  if(!points||!geometry.closed||geometry.children)fail('Polygon replacement needs one closed polygon or one closed straight-line subpath.');
  if(points.length>3&&points[0].x===points.at(-1)!.x&&points[0].y===points.at(-1)!.y)points=points.slice(0,-1);
  const scale=Math.min(element.base.width/geometry.width,element.base.height/geometry.height);
  const next=points.map(p=>project(geometry.matrix??identity,p)).map(p=>({x:p.x*scale+(element.base.width-geometry.width*scale)/2,y:p.y*scale+(element.base.height-geometry.height*scale)/2}));
  const error=polygonPointsError(next);if(error)fail(error);
  return updateElement(document,id,item=>({...item,points:next}));
}
