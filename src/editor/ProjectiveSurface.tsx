import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDelayRender } from 'remotion';
import { perspectiveHomography, type CompositionDocument, type CompositionElement, type ElementPerspective } from './document';
import { assertPerspectiveSurface, projectiveBounds, rasterPerspective, reservePerspectiveFrame, type PerspectiveBounds } from './perspectiveRaster';
type Capture = (element:HTMLElement,onBounds:(bounds:PerspectiveBounds)=>void,onAllocation:(bytes:number)=>void,viewport?:PerspectiveBounds)=>Promise<{canvas:OffscreenCanvas;bounds:PerspectiveBounds}>;
let captureQueue:Promise<unknown>=Promise.resolve();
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
    const waiting=()=>[...local.querySelectorAll<HTMLCanvasElement>('canvas[data-projective-ready]')].some(child=>child.dataset.projectiveReady!=='true'||child.dataset.projectiveFrame!==String(frame)||child.dataset.projectiveDocument!==version) || [...local.querySelectorAll<HTMLElement>('[data-text-ready]')].some(child=>child.dataset.textReady!=='true'||child.dataset.textFrame!==String(frame)) || !!local.querySelector('[data-text-alignment-ready="false"]') || !!local.querySelector('[data-media-seeking]') || [...local.querySelectorAll<HTMLElement>('[data-media-target]')].some(child=>child.dataset.mediaFrame!==child.dataset.mediaTarget);
    // Keep the last completed pixels visible while seeking; readiness still requires this exact frame.
    target.dataset.projectiveReady='false';
    const job=async()=>{
      abort.signal.throwIfAborted();
      // Loaded on first use, so the page bundle does not carry the web renderer.
      const capture=((await import('@remotion/web-renderer')) as unknown as {eddyCapturePerspectiveLocalLayer?:Capture}).eddyCapturePerspectiveLocalLayer;
      if(!capture)throw new Error('The qualified perspective compositor is unavailable. Rebuild the Site.');
      const deadline=performance.now()+15_000;
      while(waiting()) {
        abort.signal.throwIfAborted();if(performance.now()>deadline)throw new Error('Nested perspective rendering timed out.');
        await new Promise<void>(resolve=>setTimeout(resolve,0));
      }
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
      const pixels=completed.canvas.getContext('2d')!.getImageData(0,0,completed.canvas.width,completed.canvas.height);
      const warped=passthrough?{bounds:completed.bounds,pixels}:await rasterPerspective(pixels,completed.bounds,matrix,abort.signal);
      abort.signal.throwIfAborted();
      target.width=warped.pixels.width;target.height=warped.pixels.height;
      const context=target.getContext('2d');if(!context)throw new Error('Perspective canvas context unavailable.');
      context.putImageData(warped.pixels,0,0);
      // Commit geometry before releasing Remotion readiness; React state can lag encoder capture.
      Object.assign(target.style,{left:warped.bounds.x+'px',top:warped.bounds.y+'px',width:warped.bounds.width+'px',height:warped.bounds.height+'px'});
      target.dataset.projectiveFrame=String(frame);target.dataset.projectiveDocument=version;target.dataset.projectiveReady='true';target.style.visibility='visible';
      } finally {snapshotHost.remove();}
    };
    // Waiting for nested children occurs before serializing capture; no parent/child queue deadlock.
    const prepare=async()=>{const deadline=performance.now()+15000;while(waiting()){abort.signal.throwIfAborted();if(performance.now()>deadline)throw new Error('Nested perspective frame readiness timed out.');await new Promise<void>(resolve=>setTimeout(resolve,0));}abort.signal.throwIfAborted();const pending=captureQueue.catch(()=>{}).then(job);captureQueue=pending;await pending;};
    void prepare().then(()=>continueRender(handle),cause=>{continueRender(handle);if(!abort.signal.aborted){const failure=cause instanceof Error?cause:new Error(String(cause));setError(failure);cancelRender(failure);}});
    return()=>{abort.abort();continueRender(handle);};
  },[composition,element,frame,matrix,width,height,passthrough,delayRender,continueRender,cancelRender]);
  if(error)throw error;
  return <div data-composition-id={element.id} data-eddy-projective={element.kind} style={style} onClick={onSelect}>
    <canvas ref={canvas} data-projective-ready="false" style={{position:'absolute',left:0,top:0,width,height,pointerEvents:style.pointerEvents}} />
    {host&&createPortal(<div ref={source} data-structured-effects style={{position:'relative',width,height}}>{children}</div>,host)}
  </div>;
}
