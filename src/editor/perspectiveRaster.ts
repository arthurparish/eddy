import { EFFECT_FRAME_BYTES, EFFECT_SURFACE_DIMENSION, EFFECT_SURFACE_PIXELS, PERSPECTIVE_EPSILON, inverseHomography, perspectiveHomography, resolvedPerspective, resolveProperty, projectPoint, type CompositionDocument, type Homography } from './document';
import { resolveEffectiveVisibility } from './visibility';
export type PerspectiveBounds = { x: number; y: number; width: number; height: number };
export function projectiveBounds(matrix: Homography, source: PerspectiveBounds): PerspectiveBounds {
  const corners=[{x:source.x,y:source.y},{x:source.x+source.width,y:source.y},{x:source.x+source.width,y:source.y+source.height},{x:source.x,y:source.y+source.height}];
  const weights=corners.map(p=>matrix[6]*p.x+matrix[7]*p.y+matrix[8]);
  if (Math.min(...weights) <= PERSPECTIVE_EPSILON*Math.max(...weights)) throw new Error('Perspective paint bounds cross or approach the projective horizon. Reduce overflow/effects or the corner warp.');
  const points=corners.map(p=>projectPoint(matrix,p));
  const x=Math.floor(Math.min(...points.map(p=>p.x))),y=Math.floor(Math.min(...points.map(p=>p.y)));
  const bounds={x,y,width:Math.ceil(Math.max(...points.map(p=>p.x)))-x,height:Math.ceil(Math.max(...points.map(p=>p.y)))-y};
  assertPerspectiveSurface(bounds.width,bounds.height);return bounds;
}
export function assertPerspectiveSurface(width:number,height:number) {
  if (![width,height].every(Number.isFinite) || width<=0 || height<=0 || width>EFFECT_SURFACE_DIMENSION || height>EFFECT_SURFACE_DIMENSION || width*height>EFFECT_SURFACE_PIXELS) throw new Error('Perspective surface exceeds positive 4096px / 16777216 pixel limits.');
}
const budgets=new WeakMap<CompositionDocument,{frame:number;bytes:Map<string,number>}>();
export function assertPerspectiveFrameResources(document:CompositionDocument,frame:number) {
  const planes=document.elements.filter(element=>element.perspective?.enabled&&resolveEffectiveVisibility(document,element,frame).visible);
  if(!planes.length)return;
  assertPerspectiveSurface(document.width,document.height);
  let bytes=document.width*document.height*16;
  for(const element of planes) {
    const width=resolveProperty(element,'width',frame),height=resolveProperty(element,'height',frame);
    assertPerspectiveSurface(width,height);
    const matrix=perspectiveHomography(width,height,resolvedPerspective(element,frame)!);
    const bounds=projectiveBounds(matrix,{x:0,y:0,width,height});
    bytes+=width*height*8+bounds.width*bounds.height*16;
    if(bytes>EFFECT_FRAME_BYTES)throw new Error('Perspective transient frame allocation exceeds 256 MiB before rendering. Reduce surface sizes or nested planes.');
  }
}
export function reservePerspectiveFrame(document:CompositionDocument,frame:number,id:string,bytes:number) {
  let state=budgets.get(document);
  if (!state || state.frame!==frame) {state={frame,bytes:new Map()};budgets.set(document,state);}
  state.bytes.set(id,bytes);
  if ([...state.bytes.values()].reduce((a,b)=>a+b,0)>EFFECT_FRAME_BYTES) throw new Error('Perspective transient frame allocation exceeds 256 MiB. Reduce surface sizes or nested planes.');
}
/** Inverse homography; bilinear interpolation in premultiplied alpha. No triangle split. */
export async function rasterPerspective(source:ImageData,sourceBounds:PerspectiveBounds,matrix:Homography,signal?:AbortSignal) {
  const bounds=projectiveBounds(matrix,sourceBounds), inverse=inverseHomography(matrix);
  const output=new ImageData(bounds.width,bounds.height), input=source.data;
  const sample=(x:number,y:number,weight:number,sum:Float64Array)=>{
    x-=sourceBounds.x+0.5;y-=sourceBounds.y+0.5;
    const ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy;
    for (let j=0;j<2;j++) for(let i=0;i<2;i++) {
      const px=ix+i,py=iy+j;
      if(px<0||py<0||px>=source.width||py>=source.height)continue;
      const index=(py*source.width+px)*4,w=weight*(i?fx:1-fx)*(j?fy:1-fy),alpha=input[index+3]*w;
      sum[3]+=alpha;for(let c=0;c<3;c++)sum[c]+=input[index+c]*alpha;
    }
  };
  const [a,b,c,d,e,f,g,h,i]=inverse,sum=new Float64Array(4);
  let started=performance.now();
  for(let y=0;y<bounds.height;y++) {
    signal?.throwIfAborted();
    for(let x=0;x<bounds.width;x++) {
      const px=bounds.x+x+0.5,py=bounds.y+y+0.5;
      const w=g*px+h*py+i;
      // The inverse horizon can lie in empty corners of the destination bounding rectangle.
      if(w<=PERSPECTIVE_EPSILON)continue;
      const sx=(a*px+b*py+c)/w,sy=(d*px+e*py+f)/w;
      if(sx<sourceBounds.x-1||sy<sourceBounds.y-1||sx>sourceBounds.x+source.width+1||sy>sourceBounds.y+source.height+1)continue;
      const nx=a*px+b*py+c,ny=d*px+e*py+f;
      const minifying=w+g<=PERSPECTIVE_EPSILON||w+h<=PERSPECTIVE_EPSILON||Math.max(Math.hypot((nx+a)/(w+g)-sx,(ny+d)/(w+g)-sy),Math.hypot((nx+b)/(w+h)-sx,(ny+e)/(w+h)-sy))>1.5;
      sum.fill(0);
      if(minifying)for(let yy=0;yy<2;yy++)for(let xx=0;xx<2;xx++){const ox=xx?0.25:-0.25,oy=yy?0.25:-0.25,ww=w+g*ox+h*oy;if(ww>PERSPECTIVE_EPSILON)sample((nx+a*ox+b*oy)/ww,(ny+d*ox+e*oy)/ww,0.25,sum);}
      else sample(sx,sy,1,sum);
      const index=(y*bounds.width+x)*4;
      if(sum[3]>0)for(let c=0;c<3;c++)output.data[index+c]=sum[c]/sum[3];
      output.data[index+3]=sum[3];
    }
    if(performance.now()-started>8) {await new Promise<void>(resolve=>setTimeout(resolve,0));started=performance.now();}
  }
  return {bounds,pixels:output};
}
