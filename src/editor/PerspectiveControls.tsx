import { useId, useState } from 'react';
import { NumericInput } from './NumericInput';
import { isPerspectiveProperty, makePerspective, perspectiveCorners, perspectiveFromPlane, perspectiveHomography, type CompositionElement, type ElementPerspective, type PlaneParameters } from './document';

const cornerNames = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];
const initialPlane = {yaw:0, pitch:0, roll:0, scale:1};
const planeFields = [
  {key:'yaw', label:'Horizontal tilt', unit:'°', step:1, min:-89.9, max:89.9},
  {key:'pitch', label:'Vertical tilt', unit:'°', step:1, min:-89.9, max:89.9},
  {key:'roll', label:'Rotation', unit:'°', step:1},
  {key:'distance', label:'Perspective distance', unit:'px', step:1, min:0.1},
  {key:'scale', label:'Scale', unit:'×', step:0.05, min:0.01},
] as const;

export function PerspectiveControls({element,disabled,onChange,onEnd,onReset,onFocus,onContents,focused}: {
  element:CompositionElement;disabled:boolean;onChange:(value:ElementPerspective,continuous?:boolean)=>void;onEnd:()=>void;onReset:()=>void;onFocus:()=>void;onContents:()=>void;focused:boolean;
}) {
  const [error,setError] = useState('');
  const [plane,setPlane] = useState<PlaneParameters>(initialPlane);
  const helpId = useId(), planeHelpId = useId();
  const current = element.perspective ?? makePerspective(element.base.width,element.base.height);
  const animated = element.tracks.some(track => isPerspectiveProperty(track.property) && track.segments.length);
  const edit = (next:ElementPerspective,continuous=false) => {
    try {perspectiveHomography(element.base.width,element.base.height,next);onChange(next,continuous);setError('');}
    catch(cause) {setError(cause instanceof Error ? cause.message : String(cause));}
  };
  return <section className="perspective-controls" aria-label="Corner Pin controls">
    <h3>Corner Pin</h3>
    <fieldset disabled={disabled} onFocusCapture={()=>setError('')}>
      <label className="perspective-switch"><input type="checkbox" aria-label="Enable perspective" checked={!!element.perspective?.enabled} onChange={event=>edit({...current,enabled:event.target.checked})}/> Enable Corner Pin</label>
      {element.perspective?.enabled && <>
        <p id={helpId} className="section-note">Positions are measured from this layer’s original top-left corner. X moves right; Y moves down.</p>
        <table className="perspective-corners">
          <thead><tr><th scope="col">Corner</th><th scope="col">X <span>(px)</span></th><th scope="col">Y <span>(px)</span></th></tr></thead>
          <tbody>{perspectiveCorners.map((corner,index)=><tr key={corner}>
            <th scope="row">{cornerNames[index]}</th>
            {(['x','y'] as const).map(axis=><td key={axis}><label className="number-field"><div>
              <NumericInput step="0.1" aria-label={`${cornerNames[index]} ${axis.toUpperCase()}`} aria-describedby={helpId} value={current[corner][axis]} onCommit={value=>edit({...current,[corner]:{...current[corner],[axis]:value}},true)} onEditEnd={onEnd}/>
            </div></label></td>)}
          </tr>)}</tbody>
        </table>
        {animated && <p className="section-note">These are saved default positions. Corner animation overrides them; edit its values in Transitions.</p>}
        <div className="button-grid perspective-actions">
          <button aria-label="Edit perspective corners" aria-pressed={focused} onClick={onFocus}>{focused?'Done editing':'Edit corners'}</button>
          <button aria-label="Reset perspective" title="Restore the original rectangle and remove corner animation" onClick={()=>{onReset();setPlane(initialPlane);setError('');}}>Reset corners</button>
        </div>
        {element.kind==='group' && <button aria-label="Edit Group contents flat" onClick={onContents}>Edit group contents</button>}
        <details>
          <summary>Create corners from tilt</summary>
          <p id={planeHelpId} className="section-note">Set a tilt, then apply it to replace the four corner positions. These controls are a starting point; they do not change existing corner animation.</p>
          <div className="two-column-fields">{planeFields.map(field=><label className="number-field" key={field.key}>
            <span>{field.label}</span><div><NumericInput step={field.step} {...('min' in field ? {min:field.min} : {})} {...('max' in field ? {max:field.max} : {})} aria-label={field.label} aria-describedby={planeHelpId} value={plane[field.key]??Math.max(element.base.width,element.base.height)*3} onCommit={value=>setPlane({...plane,[field.key]:value})}/><i>{field.unit}</i></div>
          </label>)}</div>
          <button onClick={()=>{try{edit(perspectiveFromPlane(element.base.width,element.base.height,plane));}catch(cause){setError(cause instanceof Error?cause.message:String(cause));}}}>Apply tilt to corners</button>
        </details>
      </>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  </section>;
}
