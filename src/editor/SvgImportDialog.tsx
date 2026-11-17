import { useEffect, useMemo, useRef, useState } from 'react';
import { parseSvgGeometry, elementsFromSvg, type SvgGeometry } from './svgGeometry';
import { DocumentFrameRenderer } from './DocumentRenderer';

export function SvgImportDialog({replace,onApply,onClose}:{replace:boolean;onApply:(geometry:SvgGeometry)=>void;onClose:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null),[markup,setMarkup]=useState(''),[submitError,setSubmitError]=useState('');
  const parsed=useMemo(()=>{try{
    const geometry=parseSvgGeometry(markup);
    const scaffold={version:1,id:'svg-preview',name:'SVG',presetName:'',width:geometry.width,height:geometry.height,frameOriginX:0,frameOriginY:0,fps:30,duration:1,background:'transparent',elements:[]};
    const composition={...scaffold,elements:elementsFromSvg(geometry,scaffold,0)};
    return {geometry,composition,error:''};
  }catch(error){return {geometry:undefined,composition:undefined,error:error instanceof Error?error.message:String(error)};}},[markup]);
  useEffect(()=>{const focus=document.activeElement as HTMLElement|null;dialog.current?.showModal();return()=>{dialog.current?.close();focus?.focus();};},[]);
  return <dialog ref={dialog} className="sites-dialog svg-import-dialog" aria-labelledby="svg-import-title" onCancel={e=>{e.preventDefault();onClose();}}>
    <form onSubmit={e=>{e.preventDefault();if(!parsed.geometry)return;try{onApply(parsed.geometry);onClose();}catch(error){setSubmitError(error instanceof Error?error.message:String(error));}}}>
      <h2 id="svg-import-title">{replace?'Replace polygon from SVG':'Insert SVG'}</h2>
      <p>Editable groups, paths, polygons, polylines, rectangles, circles, ellipses and lines. M/L/H/V/C/Q/Z; translate, scale, rotate and matrix. Multiple closed subpaths support nonzero/evenodd holes. Open geometry needs fill="none". Styles, arcs, filters, masks, gradients and clipping are unsupported.</p>
      {replace&&<p>Replacement requires one closed polygon or straight-line subpath.</p>}
      <label>SVG markup<textarea autoFocus spellCheck={false} aria-label="SVG markup" value={markup} maxLength={100_000} rows={8} onChange={e=>{setMarkup(e.target.value);setSubmitError('');}}/></label>
      {markup&&parsed.error&&<p role="alert">{parsed.error}</p>}{submitError&&<p role="alert">{submitError}</p>}
      {parsed.composition&&<div className="svg-import-preview" aria-label="Validated SVG preview" style={{position:'relative',overflow:'hidden'}}>
        <div style={{position:'absolute',left:'50%',top:'50%',width:parsed.composition.width,height:parsed.composition.height,transform:`translate(-50%,-50%) scale(${Math.min(340/parsed.composition.width,150/parsed.composition.height)})`,transformOrigin:'50% 50%'}}><DocumentFrameRenderer composition={parsed.composition} frame={0} loadAwareImages={false}/></div>
      </div>}
      <footer><button type="button" onClick={onClose}>Cancel</button><button className="sites-primary" disabled={!parsed.geometry}>{replace?'Replace geometry':'Insert SVG'}</button></footer>
    </form>
  </dialog>;
}
