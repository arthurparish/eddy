import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDelayRender } from 'remotion';
import { perspectiveHomography, resolveProperty, type CompositionDocument, type CompositionElement, type ElementPerspective } from './document';
import { assertPerspectiveSurface, projectiveBounds, rasterPerspective, reservePerspectiveFrame, type PerspectiveBounds } from './perspectiveRaster';
type Capture = (element:HTMLElement,onBounds:(bounds:PerspectiveBounds)=>void,onAllocation:(bytes:number)=>void,viewport?:PerspectiveBounds)=>Promise<{canvas:OffscreenCanvas;bounds:PerspectiveBounds}>;
let captureQueue:Promise<unknown>=Promise.resolve();
// Only deterministic vector layers can reuse their mounted canvas. The document
// is immutable. Media, text, paths driven by other objects and external fills
// require independent readiness, even if the element has no property tracks.
function vectorInputs(doc:CompositionDocument,root:CompositionElement,scene:boolean) {
  const children=new Map<string|null,CompositionElement[]>();
  for(const item of doc.elements){
    if(!children.has(item.parentId))children.set(item.parentId,[]);
    children.get(item.parentId)!.push(item);
  }
  const nodes=scene?[...children.get(null)??[]]:[root];
  for(const item of nodes){
    if(!['group','shape','polygon','filled-path'].includes(item.kind)||item.motionPathId||
      item.shapeAppearance?.maskImage||/url\s*\(/i.test((item.shapeAppearance?.fill??'')+(item.shapeAppearance?.fillTo??'')))return null;
    if(item.kind==='group')nodes.push(...children.get(item.id)??[]);
  }
  return (frame:number)=>{
    const values:number[]=[];
    for(const item of nodes){
      if(item.inFrame>0||item.outFrame<doc.duration)values.push(Number(frame>=item.inFrame&&frame<item.outFrame));
      for(const track of item.tracks)values.push(resolveProperty(item,track.property,frame));
    }
    return values;
  };
}
let versionSequence=0;
const documentVersions=new WeakMap<CompositionDocument,number>();
const documentVersion=(document:CompositionDocument)=>{let version=documentVersions.get(document);if(version===undefined){version=++versionSequence;documentVersions.set(document,version);}return String(version);};
export function ProjectiveSurface({composition,element,frame,width,height,perspective,style,children,onSelect,passthrough=false}: {
  composition:CompositionDocument;element:CompositionElement;frame:number;width:number;height:number;perspective:ElementPerspective;style:CSSProperties;children:ReactNode;onSelect:(event:React.MouseEvent<Element>)=>void;passthrough?:boolean;
}) {
  const canvas=useRef<HTMLCanvasElement>(null),source=useRef<HTMLDivElement>(null);
  const [host]=useState(()=>typeof document==='undefined'?null:document.createElement('div'));
  const [error,setError]=useState<Error>();
  const matrix=useMemo(()=>perspectiveHomography(width,height,perspective),[width,height,perspective]);
  const inputs=useMemo(()=>vectorInputs(composition,element,passthrough),[composition,element,passthrough]);
  const painted=useRef<{inputs:typeof inputs;values:number[];bytes:number}|null>(null);
  const {delayRender,continueRender,cancelRender}=useDelayRender();
  useLayoutEffect(()=>{
    if(!host)return;
    Object.assign(host.style,{position:'fixed',left:'-16384px',top:'-16384px',width:width+'px',height:height+'px',pointerEvents:'none'});
    host.setAttribute('aria-hidden','true');document.body.appendChild(host);
    return()=>host.remove();
  },[host,width,height]);
  useLayoutEffect(()=>{
    if(!source.current||!canvas.current)return;
    const target=canvas.current,local=source.current,abort=new AbortController(),handle=delayRender('Complete perspective surface');
    const version=documentVersion(composition);
    const values=inputs?.(frame);
    const previous=painted.current;
    if(values&&previous&&previous.inputs===inputs&&values.length===previous.values.length&&
      values.every((value,i)=>previous.values[i]===value)){
      try{
        reservePerspectiveFrame(composition,frame,element.id,previous.bytes);
        target.dataset.projectiveFrame=String(frame);
        target.dataset.projectiveReady='true';
      }finally{continueRender(handle);}
      return;
    }
    painted.current=null;
    const waiting=()=>[...local.querySelectorAll<HTMLCanvasElement>('canvas[data-projective-ready]')].some(child=>child.dataset.projectiveReady!=='true'||child.dataset.projectiveFrame!==String(frame)||child.dataset.projectiveDocument!==version) || [...local.querySelectorAll<HTMLElement>('[data-text-ready]')].some(child=>child.dataset.textReady!=='true'||child.dataset.textFrame!==String(frame)) || !!local.querySelector('[data-text-alignment-ready="false"]') || !!local.querySelector('[data-media-seeking]') || [...local.querySelectorAll<HTMLElement>('[data-media-target]')].some(child=>child.dataset.mediaFrame!==child.dataset.mediaTarget);
    // React and nested surfaces mark readiness on their DOM nodes. Observe the
    // actual changes instead of polling a background window with chained timers.
    const waitForChildren=async()=>{
      abort.signal.throwIfAborted();
      if(!waiting())return;
      await new Promise<void>((resolve,reject)=>{
        const observer=new MutationObserver(()=>{if(!waiting())finish();});
        const stop=()=>finish(abort.signal.reason);
        const timer=setTimeout(()=>finish(waiting()?new Error('Perspective layer '+element.id+' timed out waiting for children at frame '+frame+'.'):undefined),15000);
        function finish(error?:unknown){
          observer.disconnect();
          clearTimeout(timer);
          abort.signal.removeEventListener('abort',stop);
          if(error)reject(error);else resolve();
        }
        observer.observe(local,{subtree:true,attributes:true,childList:true,attributeFilter:[
          'data-projective-ready','data-projective-frame','data-projective-document','data-text-ready','data-text-frame',
          'data-text-alignment-ready','data-media-seeking','data-media-target','data-media-frame'
        ]});
        abort.signal.addEventListener('abort',stop,{once:true});
        if(!waiting())finish();
      });
    };
    // Keep the last completed pixels visible while seeking; readiness still requires this exact frame.
    target.dataset.projectiveReady='false';
    const job=async()=>{
      abort.signal.throwIfAborted();
      // Loaded on first use, so the page bundle does not carry the web renderer.
      const capture=((await import('@remotion/web-renderer')) as unknown as {eddyCapturePerspectiveLocalLayer?:Capture}).eddyCapturePerspectiveLocalLayer;
      if(!capture)throw new Error('The qualified perspective compositor is unavailable. Rebuild the Site.');
      await waitForChildren();
      await document.fonts.ready;
      abort.signal.throwIfAborted();
      for(const image of local.querySelectorAll('img')) {await image.decode();abort.signal.throwIfAborted();}
      // The compositor temporarily changes styles; capture an immutable DOM snapshot so frame updates cannot be restored over newer React styles.
      const originalCanvases=[...local.querySelectorAll('canvas')];
      const cloneBytes=originalCanvases.reduce((sum,child)=>sum+child.width*child.height*4,0);
      reservePerspectiveFrame(composition,frame,element.id,cloneBytes);
      const snapshot=local.cloneNode(true) as HTMLElement,snapshotHost=document.createElement('div');
      snapshotHost.style.cssText=host!.style.cssText;snapshotHost.setAttribute('aria-hidden','true');snapshotHost.appendChild(snapshot);document.body.appendChild(snapshotHost);
      try {
      for(const [index,child] of [...snapshot.querySelectorAll('canvas')].entries())child.getContext('2d')!.drawImage(originalCanvases[index],0,0);
      for(const image of snapshot.querySelectorAll('img'))await image.decode();
      let reserved=cloneBytes,allocated=0;
      const completed=await capture(snapshot,box=>{
        assertPerspectiveSurface(box.width,box.height);
        const projected=projectiveBounds(matrix,box);
        reserved=cloneBytes+box.width*box.height*4+projected.width*projected.height*12;
        reservePerspectiveFrame(composition,frame,element.id,reserved);
      },bytes=>{allocated+=bytes;reservePerspectiveFrame(composition,frame,element.id,reserved+allocated);},passthrough?{x:0,y:0,width,height}:undefined);
      abort.signal.throwIfAborted();
      // The final scene already has the correct geometry. Keep it on canvas
      // instead of reading a full RGBA frame back into JavaScript.
      const warped=passthrough?null:await rasterPerspective(
        completed.canvas.getContext('2d')!.getImageData(0,0,completed.canvas.width,completed.canvas.height),
        completed.bounds,matrix,abort.signal);
      abort.signal.throwIfAborted();
      const bounds=warped?.bounds??completed.bounds;
      target.width=bounds.width;target.height=bounds.height;
      const context=target.getContext('2d');if(!context)throw new Error('Perspective canvas context unavailable.');
      if(warped)context.putImageData(warped.pixels,0,0);
      else context.drawImage(completed.canvas,0,0);
      // Commit geometry before releasing Remotion readiness; React state can lag encoder capture.
      Object.assign(target.style,{left:bounds.x+'px',top:bounds.y+'px',width:bounds.width+'px',height:bounds.height+'px'});
      if(values)painted.current={inputs,values,bytes:target.width*target.height*4};
      target.dataset.projectiveFrame=String(frame);target.dataset.projectiveDocument=version;target.dataset.projectiveReady='true';target.style.visibility='visible';
      } finally {snapshotHost.remove();}
    };
    // Waiting for nested children occurs before serializing capture; no parent/child queue deadlock.
    const prepare=async()=>{
      await waitForChildren();
      abort.signal.throwIfAborted();
      const pending=captureQueue.catch(()=>{}).then(job);
      captureQueue=pending;
      await pending;
    };
    void prepare().then(()=>continueRender(handle),cause=>{continueRender(handle);if(!abort.signal.aborted){const failure=cause instanceof Error?cause:new Error(String(cause));setError(failure);cancelRender(failure);}});
    return()=>{abort.abort();continueRender(handle);};
  },[composition,element,frame,matrix,width,height,passthrough,inputs,delayRender,continueRender,cancelRender]);
  if(error)throw error;
  return <div data-composition-id={element.id} data-eddy-projective={element.kind} style={style} onClick={onSelect}>
    <canvas ref={canvas} data-projective-ready="false" style={{position:'absolute',left:0,top:0,width,height,pointerEvents:style.pointerEvents}} />
    {host&&createPortal(<div ref={source} data-structured-effects style={{position:'relative',width,height}}>{children}</div>,host)}
  </div>;
}
