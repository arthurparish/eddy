import type { MotionPathDefinition, PropertyTrack } from './document';
import type { PathNode } from './pathGeometry';
import type * as React from 'react';
import { NumberField, TextContentField, ImageSourceField, ShapeElementPreview, ColourField, ImageElementPreview } from './InspectorFields';
import { editorValue, getElement, documentValue, type AnimatableProperty, propertyMetadata, defaultProperty, canBlendElement, type BlendMode, BLEND_MODES, canPerspectiveElement, resetPerspective, canEffectElement, effectMeta, addEffect, makeEffect, effectProperty, reorderEffect, removeEffect, makeTransition, authorTransition, canMaskElement, makeLinearMask, resolveProperty, makeRadialMask, isMaskProperty, maskProperties, maskPropertyFields, formatProperty, propertyMeta, isPerspectiveProperty, effectProperties, isEffectProperty, transitionOutsideRange, type CompositionDocument, type CompositionElement, type SelectedTransition, type FilledPathSegment, type PolygonPoint, type TransitionSegment } from './document';
import { elementDisplayName, setLayerPosition } from './editorViewModel';
import { MenuSelect } from './MenuSelect';
import { canFitContentSize } from './contentSize';
import { PerspectiveControls } from './PerspectiveControls';
import { movePathNode } from './pathGeometry';
import { TypographyControls } from './TypographyControls';
import { validateDocument } from '../shared/documentValidation';
import { isMediaClip, editMediaClip } from './mediaClips';
import { EasingPreset, AnimationSpeedEditor, type AnimationSpeedHandle } from './TimelineAnimation';
import { TransitionPreview, type TransitionPreviewMode } from './TransitionPreview';
import type { HistoryUpdate } from './useEditorHistory';
import type { MutableRefObject } from 'react';
import { SelectionSummary } from './SelectionSummary';

export type SelectionPanelProps = {
  flashElement: (id: string) => void;
  rightPane: "inspector" | "layers";
  serverReadOnly: boolean;
  selectedIds: string[];
  alignSelection: (alignment: "left" | "center" | "right") => void;
  nudge: (x: number, y: number) => void;
  composition: CompositionDocument;
  setBase: (property: AnimatableProperty, value: number) => void;
  selectedElement: CompositionElement | undefined;
  updateSingle: (id: string, updater: (element: CompositionElement) => CompositionElement, historyKey?: string) => void;
  endContinuous: (key?: string) => void;
  animatedStatus: (property: AnimatableProperty) => string | undefined;
  fittingSize: boolean;
  fitSelectedContent: () => Promise<void>;
  selectedLayerCount: number;
  selectedLayerPosition: number;
  commitContinuous: (key: string, next: HistoryUpdate<CompositionDocument>) => void;
  perspectiveEditId: string | null;
  commit: (next: HistoryUpdate<CompositionDocument>) => void;
  setPerspectiveEditId: React.Dispatch<React.SetStateAction<string | null>>;
  pausePlayback: () => void;
  setReframeMode: React.Dispatch<React.SetStateAction<boolean>>;
  finishPolygon: () => void;
  maskEditId: string | null;
  setMaskEditId: React.Dispatch<React.SetStateAction<string | null>>;
  pathEditId: string | null;
  setPathEditId: React.Dispatch<React.SetStateAction<string | null>>;
  motionPath: { active: boolean; toggle: () => void };
  setPerspectiveContentsId: React.Dispatch<React.SetStateAction<string | null>>;
  motionProperty: AnimatableProperty;
  setMotionProperty: React.Dispatch<React.SetStateAction<AnimatableProperty>>;
  selectedTransition: SelectedTransition | null;
  setSelectedTransition: React.Dispatch<React.SetStateAction<SelectedTransition | null>>;
  frame: number;
  maskEditing: boolean | undefined;
  finishMask: () => void;
  hasNonUniformScaleAnimation: boolean;
  pathEditing: boolean;
  finishPath: () => void;
  setSelectedPathNode: React.Dispatch<React.SetStateAction<number>>;
  editablePathNodes: PathNode[];
  pathNodeIndex: number;
  changePathSegments: (segments: FilledPathSegment[]) => void;
  polygonEditId: string | null;
  setPolygonError: React.Dispatch<React.SetStateAction<string>>;
  setSelectedPolygonPoint: React.Dispatch<React.SetStateAction<number>>;
  setPolygonEditId: React.Dispatch<React.SetStateAction<string | null>>;
  setSvgInput: React.Dispatch<React.SetStateAction<{ elementId?: string; } | null>>;
  polygonPointIndex: number;
  changePolygonPoints: (points: PolygonPoint[]) => void;
  reorderPolygonPoint: (direction: number) => void;
  polygonError: string;
  openAudioMagnifier: () => void;
  selectedPath: MotionPathDefinition | undefined;
  updatePathPoint: (point: "start" | "control1" | "control2" | "end", axis: "x" | "y", value: number) => void;
  compositionRef: MutableRefObject<CompositionDocument>;
  dormantTransitions: number;
  selectedActiveRange: { start: number; end: number; } | undefined;
  transitionContext: { element: CompositionElement; track: PropertyTrack; segment: TransitionSegment; } | undefined;
  addTransition: () => void;
  setMagnifierOpen: React.Dispatch<React.SetStateAction<boolean>>;
  seek: (next: number) => void;
  deleteTransition: () => void;
  editTransition: (key: string, selection: SelectedTransition, updater: (segment: TransitionSegment) => TransitionSegment) => void;
  transitionError: string;
  inspectorSpeedRef: React.RefObject<AnimationSpeedHandle>;
  transitionPreviewMode: TransitionPreviewMode;
  setTransitionPreviewMode: React.Dispatch<React.SetStateAction<TransitionPreviewMode>>;
  transitionPreviewRate: number;
  setTransitionPreviewRate: React.Dispatch<React.SetStateAction<number>>;
};

export const SelectionPanel = ({ motionPath, flashElement, rightPane, serverReadOnly, selectedIds, alignSelection, nudge, composition, setBase, selectedElement, updateSingle, endContinuous, animatedStatus, fittingSize, fitSelectedContent, selectedLayerCount, selectedLayerPosition, commitContinuous, perspectiveEditId, commit, setPerspectiveEditId, pausePlayback, setReframeMode, finishPolygon, maskEditId, setMaskEditId, pathEditId, setPathEditId, setPerspectiveContentsId, motionProperty, setMotionProperty, selectedTransition, setSelectedTransition, frame, maskEditing, finishMask, hasNonUniformScaleAnimation, pathEditing, finishPath, setSelectedPathNode, editablePathNodes, pathNodeIndex, changePathSegments, polygonEditId, setPolygonError, setSelectedPolygonPoint, setPolygonEditId, setSvgInput, polygonPointIndex, changePolygonPoints, reorderPolygonPoint, polygonError, openAudioMagnifier, selectedPath, updatePathPoint, compositionRef, dormantTransitions, selectedActiveRange, transitionContext, addTransition, setMagnifierOpen, seek, deleteTransition, editTransition, transitionError, inspectorSpeedRef, transitionPreviewMode, setTransitionPreviewMode, transitionPreviewRate, setTransitionPreviewRate }: SelectionPanelProps) => (
  <fieldset id="object-inspector" className="inspector-readonly" role="tabpanel" aria-labelledby="inspector-tab" hidden={rightPane !== 'inspector'} disabled={serverReadOnly}>
  {!selectedIds.length && <div className="empty-inspector"><b>Select an object</b><p>Edit its content, layout, appearance and individual property transitions.</p></div>}
  {selectedIds.length > 1 && <div className="inspector-scroll"><section><h3>Batch layout</h3><p className="section-note">Changes apply directly to every selected object.</p><div className="button-grid"><button onClick={() => alignSelection('left')}>Align left</button><button onClick={() => alignSelection('center')}>Align centre</button><button onClick={() => alignSelection('right')}>Align right</button></div><div className="nudge-grid"><button onClick={() => nudge(-10, 0)}>← 10</button><button onClick={() => nudge(0, -10)}>↑ 10</button><button onClick={() => nudge(0, 10)}>↓ 10</button><button onClick={() => nudge(10, 0)}>10 →</button></div><NumberField label="Opacity" unit="%" value={editorValue('opacity', selectedIds.reduce((sum, id) => sum + (getElement(composition, id)?.base.opacity ?? 0), 0) / selectedIds.length)} onChange={(value) => setBase('opacity', documentValue('opacity', value))} /></section></div>}
  {selectedElement && <div className="inspector-scroll">
    <SelectionSummary motionPath={motionPath} element={selectedElement} composition={composition} selectedIds={selectedIds} readOnly={serverReadOnly} setBase={setBase} updateSingle={updateSingle} commitContinuous={commitContinuous} endContinuous={endContinuous} animatedStatus={animatedStatus} flashElement={flashElement} />
    <details className="inspector-more" open={Boolean(transitionContext && selectedTransition?.elementId === selectedElement.id) || [perspectiveEditId, polygonEditId, maskEditId, pathEditId].includes(selectedElement.id)}><summary>More…</summary>
    <section>
      <h3>Object</h3>
      <label className="text-field"><span>Name</span><input value={elementDisplayName(selectedElement.name)} onChange={(event) => updateSingle(selectedElement.id, (element) => ({ ...element, name: event.target.value }), `element:${selectedElement.id}:name`)} onBlur={() => endContinuous(`element:${selectedElement.id}:name`)} /></label>
      {selectedElement.kind === 'text' && <TextContentField key={selectedElement.id} value={selectedElement.text ?? ''} onCommit={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, text: value }), `element:${selectedElement.id}:text`)} onEditEnd={() => endContinuous(`element:${selectedElement.id}:text`)} />}
      {selectedElement.kind === 'image' && selectedElement.imageAppearance && <><ImageSourceField value={selectedElement.imageAppearance.src} onCommit={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, imageAppearance: { ...element.imageAppearance!, src: value } }))} /><label className="text-field"><span>Fit</span><MenuSelect value={selectedElement.imageAppearance.fit} onChange={(event) => updateSingle(selectedElement.id, (element) => ({ ...element, imageAppearance: { ...element.imageAppearance!, fit: event.target.value as 'contain' | 'cover' } }))}><option value="contain">Contain</option><option value="cover">Cover</option></MenuSelect></label></>}
    </section>
    {selectedElement.kind !== 'audio' && <section>
      <h3>Layout</h3>
      {selectedElement.tracks.length > 0 && <p className="section-note animated-value-note"><b>Default value and canvas value</b>The input sets the saved default value. The label shows the canvas value at the current frame. Edit the transition to change an animated value.</p>}
      <div className="two-column-fields">{(['x', 'y', 'width', 'height', 'rotation', 'opacity'] as AnimatableProperty[]).map((property) => <NumberField key={property} label={propertyMetadata(property).label.replace('Position ', '')} status={animatedStatus(property)} unit={propertyMetadata(property).unit} step={propertyMetadata(property).step} value={editorValue(property, defaultProperty(selectedElement, property))} onChange={(value) => setBase(property, documentValue(property, value))} onEditEnd={() => endContinuous(`base:${selectedIds.join(',')}:${property}`)} />)}
      <button className="fit-content-size" aria-label="Fit element size to content" disabled={serverReadOnly || selectedElement.locked || fittingSize || !canFitContentSize(selectedElement)} title={canFitContentSize(selectedElement) ? 'Fit size to content over its full time range. The box moves with the object.' : 'Fit size needs fixed dimensions, a fixed 2D text transform, no Reveal animation, and no rounded contained media.'} onClick={() => void fitSelectedContent()}><svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M7 3H3v4m10-4h4v4M3 13v4h4m10-4v4h-4M7 7h6v6H7z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg><span>{fittingSize ? 'Fitting…' : 'Fit size to content'}</span></button></div>
      <NumberField label="Layer position" min={1} max={selectedLayerCount} step={1} unit={`of ${selectedLayerCount}`} value={selectedLayerPosition} onChange={value => commitContinuous(`layer:${selectedElement.id}`, current => setLayerPosition(current, selectedElement.id, value))} onEditEnd={() => endContinuous(`layer:${selectedElement.id}`)} />
      {canBlendElement(selectedElement.kind) && <label className="text-field"><span>Blend / Composite</span><MenuSelect aria-label="Blend / Composite" disabled={selectedElement.locked} value={selectedElement.blendMode ?? 'normal'} onChange={event => updateSingle(selectedElement.id, element => ({ ...element, blendMode: event.target.value === 'normal' ? undefined : event.target.value as BlendMode }))}>{BLEND_MODES.map(mode => <option key={mode} value={mode}>{mode[0].toUpperCase() + mode.slice(1)}</option>)}</MenuSelect></label>}
    </section>}


    {canPerspectiveElement(selectedElement.kind)&&<PerspectiveControls key={selectedElement.id} element={selectedElement} disabled={serverReadOnly||selectedElement.locked} focused={perspectiveEditId===selectedElement.id}
      onChange={(perspective,continuous)=>updateSingle(selectedElement.id,element=>({...element,perspective}),continuous?`perspective:${selectedElement.id}:fields`:undefined)} onEnd={()=>endContinuous(`perspective:${selectedElement.id}:fields`)} onReset={()=>commit(current=>resetPerspective(current,selectedElement.id))}
      onFocus={()=>{if(perspectiveEditId){endContinuous(`perspective:${perspectiveEditId}:geometry`);setPerspectiveEditId(null);return;}pausePlayback();setReframeMode(false);finishPolygon();if(maskEditId)endContinuous(`mask:${maskEditId}:geometry`);setMaskEditId(null);if(pathEditId)endContinuous(`path:${pathEditId}:nodes`);setPathEditId(null);setPerspectiveContentsId(null);setPerspectiveEditId(selectedElement.id);}}
      onContents={()=>{pausePlayback();setReframeMode(false);finishPolygon();if(maskEditId)endContinuous(`mask:${maskEditId}:geometry`);setMaskEditId(null);setPathEditId(null);if(perspectiveEditId)endContinuous(`perspective:${perspectiveEditId}:geometry`);setPerspectiveEditId(null);setPerspectiveContentsId(selectedElement.id);}}/>}
    {canEffectElement(selectedElement.kind) && <section className="effects-controls" aria-label="Effects controls">
      <h3>Effects</h3>
      <fieldset disabled={selectedElement.locked || serverReadOnly}>
        <MenuSelect aria-label="Add Effect" value="" disabled={(selectedElement.effects?.length ?? 0) >= 8} onChange={event => {
          const type = event.target.value as keyof typeof effectMeta;
          commit(current => addEffect(current, selectedElement.id, makeEffect(`fx-${crypto.randomUUID()}`, type)));
        }}><option value="" disabled>+ Add Effect</option>{Object.entries(effectMeta).map(([type, meta]) => <option key={type} value={type}>{meta.label}</option>)}</MenuSelect>
        {(selectedElement.effects ?? []).map((effect, index, effects) => {
          const meta = effectMeta[effect.type], property = effectProperty(effect.id, meta.parameter);
          return <details className="effect-row" key={effect.id} data-effect-id={effect.id}>
            <summary>{index + 1}. {meta.label}{!effect.enabled && ' (disabled)'}</summary>
            <div className="effect-actions"><label><input type="checkbox" aria-label={`Enable ${meta.label} ${index + 1}`} checked={effect.enabled} onChange={event => updateSingle(selectedElement.id, element => ({ ...element, effects: element.effects?.map(item => item.id === effect.id ? { ...item, enabled: event.target.checked } : item) }))} />Enabled</label>
              <button aria-label={`Move ${meta.label} ${index + 1} up`} disabled={index === 0} onClick={() => commit(current => reorderEffect(current, selectedElement.id, effect.id, index - 1))}>↑</button>
              <button aria-label={`Move ${meta.label} ${index + 1} down`} disabled={index === effects.length - 1} onClick={() => commit(current => reorderEffect(current, selectedElement.id, effect.id, index + 1))}>↓</button>
              <button aria-label={`Remove ${meta.label} ${index + 1}`} onClick={() => {
                commit(current => removeEffect(current, selectedElement.id, effect.id));
                if (motionProperty === property) setMotionProperty('opacity');
                if (selectedTransition?.property === property) setSelectedTransition(null);
              }}>Remove</button>
            </div>
            <NumberField label={`${meta.label} ${meta.parameter}`} status={animatedStatus(property)} unit={meta.unit} step={meta.step} min={meta.min} max={meta.max} value={defaultProperty(selectedElement, property)} onChange={value => setBase(property, Math.min(meta.max, Math.max(meta.min, value)))} onEditEnd={() => endContinuous(`base:${selectedIds.join(',')}:${property}`)} />
            <button onClick={() => { setMotionProperty(property); const segment = makeTransition(`fx-track-${crypto.randomUUID()}`, frame, Math.min(composition.duration - 1, frame + 18), defaultProperty(selectedElement, property), meta.neutral); if (segment.end <= segment.start) return; commit(current => authorTransition(current, selectedElement.id, property, segment)); setSelectedTransition({ elementId: selectedElement.id, property, segmentId: segment.id }); }}>Animate</button>
          </details>;
        })}
      </fieldset>
    </section>}
    {canMaskElement(selectedElement.kind) && <section className="mask-controls" data-mask-type={selectedElement.mask?.type} aria-label="Mask controls">
      <h3>Mask</h3>
      <MenuSelect aria-label="Mask type" disabled={selectedElement.locked} value={selectedElement.mask?.type ?? (selectedElement.shapeAppearance?.maskImage && selectedElement.shapeAppearance.maskImage !== 'none' ? 'legacy' : 'none')} onChange={event => {
        const type = event.target.value;
        updateSingle(selectedElement.id, element => ({ ...element, mask: type === 'linear' ? makeLinearMask(resolveProperty(element, 'width', frame), resolveProperty(element, 'height', frame)) : type === 'radial' ? makeRadialMask(resolveProperty(element, 'width', frame), resolveProperty(element, 'height', frame)) : { type: 'none' }, tracks: element.tracks.filter(track => !isMaskProperty(track.property)) }));
        setMaskEditId(null); if (isMaskProperty(motionProperty)) setMotionProperty('opacity'); if (selectedTransition && isMaskProperty(selectedTransition.property)) setSelectedTransition(null);
      }}><option value="none">None</option><option value="linear">Linear fade</option><option value="radial">Radial</option>{!selectedElement.mask && selectedElement.shapeAppearance?.maskImage && <option value="legacy" disabled>Custom (legacy)</option>}</MenuSelect>
      {selectedElement.mask && selectedElement.mask.type !== 'none' && <fieldset disabled={selectedElement.locked}>
        <div className="mask-switches"><label><input type="checkbox" aria-label="Enable mask" checked={selectedElement.mask.enabled} onChange={event => updateSingle(selectedElement.id, element => element.mask && element.mask.type !== 'none' ? { ...element, mask: { ...element.mask, enabled: event.target.checked } } : element)} />Enabled</label>
          <label><input type="checkbox" aria-label="Invert mask" checked={selectedElement.mask.inverted} onChange={event => updateSingle(selectedElement.id, element => element.mask && element.mask.type !== 'none' ? { ...element, mask: { ...element.mask, inverted: event.target.checked } } : element)} />Invert</label></div>
        <div className="two-column-fields">{maskProperties(selectedElement).map(key => {
          const property = key as keyof typeof maskPropertyFields, meta = propertyMetadata(property);
          const label = property === 'maskX' ? selectedElement.mask?.type === 'radial' ? 'Centre X' : 'Position X' : property === 'maskY' ? selectedElement.mask?.type === 'radial' ? 'Centre Y' : 'Position Y' : meta.label.replace('Mask ', '').replace(/^./, character => character.toUpperCase());
          return <NumberField key={property} label={label} status={animatedStatus(property)} unit={meta.unit} step={meta.step} min={['maskExtent','maskRadiusX','maskRadiusY'].includes(property) ? 0.01 : ['maskStrength','maskSoftness'].includes(property) ? 0 : undefined} max={['maskStrength','maskSoftness'].includes(property) ? 100 : undefined}
            value={editorValue(property, defaultProperty(selectedElement, property))} onChange={value => setBase(property, documentValue(property, value))} onEditEnd={() => endContinuous(`base:${selectedIds.join(',')}:${property}`)} />;
        })}
        <button aria-label="Edit mask on canvas" onClick={() => { if (maskEditing) { finishMask(); return; } pausePlayback(); setReframeMode(false); finishPolygon(); if (pathEditId) { endContinuous(`path:${pathEditId}:nodes`); setPathEditId(null); } setMaskEditId(selectedElement.id); }}>{maskEditing ? 'Done editing' : 'Edit on canvas'}</button>
        </div>
      </fieldset>}
    </section>}
    {selectedElement.kind === 'shape' && selectedElement.shapeAppearance && <section>
      <h3>Shape appearance</h3>
      <ShapeElementPreview element={selectedElement} frame={frame} />
      {hasNonUniformScaleAnimation && <p className="shape-transform-note"><b>Independent scale animation</b><span>At this frame: X {formatProperty('scaleX', resolveProperty(selectedElement, 'scaleX', frame))}, Y {formatProperty('scaleY', resolveProperty(selectedElement, 'scaleY', frame))}. Corner radius changes the silhouette only; edit the Scale X/Y transitions below to change the stretch.</span></p>}
      <ColourField label="Fill" value={selectedElement.shapeAppearance.fill} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, shapeAppearance: { ...element.shapeAppearance!, fill: value } }), `shape:${selectedElement.id}:fill`)} onEditEnd={() => endContinuous(`shape:${selectedElement.id}:fill`)} />
      <ColourField label="Mix fill" value={selectedElement.shapeAppearance.fillTo ?? selectedElement.shapeAppearance.fill} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, shapeAppearance: { ...element.shapeAppearance!, fillTo: value } }), `shape:${selectedElement.id}:fillTo`)} onEditEnd={() => endContinuous(`shape:${selectedElement.id}:fillTo`)} />
      <ColourField label="Border" value={selectedElement.shapeAppearance.borderColor} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, shapeAppearance: { ...element.shapeAppearance!, borderColor: value } }), `shape:${selectedElement.id}:border`)} onEditEnd={() => endContinuous(`shape:${selectedElement.id}:border`)} />
      <ColourField label="Mix border" value={selectedElement.shapeAppearance.borderColorTo ?? selectedElement.shapeAppearance.borderColor} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, shapeAppearance: { ...element.shapeAppearance!, borderColorTo: value } }), `shape:${selectedElement.id}:borderTo`)} onEditEnd={() => endContinuous(`shape:${selectedElement.id}:borderTo`)} />
      <ColourField label="Glow colour" value={selectedElement.shapeAppearance.glowColor ?? '#63e6d7'} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, shapeAppearance: { ...element.shapeAppearance!, glowColor: value } }), `shape:${selectedElement.id}:glow`)} onEditEnd={() => endContinuous(`shape:${selectedElement.id}:glow`)} />
      <div className="two-column-fields shape-fields"><NumberField label="Border width" unit="px" value={selectedElement.shapeAppearance.borderWidth} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, shapeAppearance: { ...element.shapeAppearance!, borderWidth: Math.max(0, value) } }), `shape:${selectedElement.id}:borderWidth`)} onEditEnd={() => endContinuous(`shape:${selectedElement.id}:borderWidth`)} />{!selectedElement.shapeAppearance.ellipse && <NumberField label="Corner radius" unit="px" value={selectedElement.shapeAppearance.radius} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, shapeAppearance: { ...element.shapeAppearance!, radius: Math.max(0, value) } }), `shape:${selectedElement.id}:radius`)} onEditEnd={() => endContinuous(`shape:${selectedElement.id}:radius`)} />}</div>
    </section>}
    {(selectedElement.kind === 'polygon' || selectedElement.kind === 'filled-path') && selectedElement.geometryAppearance && <section>
      <h3>{selectedElement.kind === 'polygon' ? 'Polygon' : selectedElement.closed === false ? 'Open path' : 'Filled path'} appearance</h3>
      {selectedElement.kind === 'filled-path' && <div className="polygon-point-controls path-node-controls">
        <div className="button-grid"><button aria-label="Edit path nodes" disabled={selectedElement.locked||serverReadOnly} aria-pressed={pathEditing} onClick={()=>{if(pathEditing)finishPath();else{pausePlayback();setReframeMode(false);finishPolygon();if(maskEditId){endContinuous(`mask:${maskEditId}:geometry`);setMaskEditId(null);}setPathEditId(selectedElement.id);setSelectedPathNode(0);}}}>{pathEditing?'Done editing nodes':'Edit nodes'}</button></div>
        {pathEditing && editablePathNodes[pathNodeIndex] && <>
          <label className="text-field"><span>Path node</span><MenuSelect aria-label="Path node" value={pathNodeIndex} onChange={e=>{endContinuous(`path:${selectedElement.id}:nodes`);setSelectedPathNode(Number(e.target.value));}}>{editablePathNodes.map((n,i)=><option key={i} value={i}>Segment {n.segment+1} · {n.handle==='end'?'endpoint':n.handle==='c1'?'control 1':'control 2'}</option>)}</MenuSelect></label>
          <div className="two-column-fields">{(['x','y'] as const).map(axis=><NumberField key={axis} label={`Node ${axis.toUpperCase()}`} unit="px" value={editablePathNodes[pathNodeIndex].point[axis]} onChange={v=>changePathSegments(movePathNode(selectedElement.segments!,editablePathNodes[pathNodeIndex],{...editablePathNodes[pathNodeIndex].point,[axis]:v}))} onEditEnd={()=>endContinuous(`path:${selectedElement.id}:nodes`)}/>)}</div>
          <p className="section-note">Drag nodes or use arrows (Shift: 10 px). Short controls have offset grips; coordinates stay exact. Handles move independently.</p>
        </>}
      </div>}
      {selectedElement.kind === 'polygon' && <div className="polygon-point-controls">
        <div className="button-grid"><button disabled={selectedElement.locked} aria-pressed={polygonEditId === selectedElement.id} onClick={() => {
          pausePlayback(); setReframeMode(false); setPolygonError(''); setSelectedPolygonPoint(0);
          if (maskEditId) endContinuous(`mask:${maskEditId}:geometry`); setMaskEditId(null);
          endContinuous(`polygon:${selectedElement.id}:points`);
          setPolygonEditId(current => current === selectedElement.id ? null : selectedElement.id);
        }}>{polygonEditId === selectedElement.id ? 'Done editing points' : 'Edit points'}</button><button disabled={selectedElement.locked||serverReadOnly} onClick={()=>{endContinuous(`polygon:${selectedElement.id}:points`);setSvgInput({elementId:selectedElement.id});}}>Replace from SVG</button></div>
        {polygonEditId === selectedElement.id && <>
          <p className="section-note">Drag a handle or use arrow keys (Shift: 10 px). Double-click an edge to add a point. Coordinates are local to the polygon.</p>
          <table className="polygon-point-table"><thead><tr><th>Point</th><th>X</th><th>Y</th></tr></thead><tbody>{selectedElement.points?.map((point,index) => <tr key={index} className={polygonPointIndex === index ? 'is-selected' : ''}><th><button aria-label={`Select point ${index+1}`} aria-pressed={polygonPointIndex === index} onClick={() => {endContinuous(`polygon:${selectedElement.id}:points`);setSelectedPolygonPoint(index);}}>{index+1}</button></th>{(['x','y'] as const).map(axis => <td key={axis}><NumberField label={`Point ${index+1} ${axis.toUpperCase()}`} unit="px" step={0.01} value={point[axis]} onChange={value => {setSelectedPolygonPoint(index);changePolygonPoints(selectedElement.points!.map((p,i) => i === index ? {...p,[axis]:value} : p));}} onEditEnd={() => endContinuous(`polygon:${selectedElement.id}:points`)} /></td>)}</tr>)}</tbody></table>
          <div className="button-grid"><button disabled={polygonPointIndex === 0} onClick={() => reorderPolygonPoint(-1)}>Move earlier</button><button disabled={polygonPointIndex === selectedElement.points!.length-1} onClick={() => reorderPolygonPoint(1)}>Move later</button></div>
          <div className="button-grid"><button onClick={() => {
            const points = [...selectedElement.points!], a = points[polygonPointIndex], b = points[(polygonPointIndex+1)%points.length];
            endContinuous(`polygon:${selectedElement.id}:points`); points.splice(polygonPointIndex+1,0,{ x:(a.x+b.x)/2, y:(a.y+b.y)/2 });
            changePolygonPoints(points); setSelectedPolygonPoint(polygonPointIndex+1); endContinuous(`polygon:${selectedElement.id}:points`);
          }} aria-label="Add point after selected">Add after</button><button aria-label="Delete point" disabled={(selectedElement.points?.length ?? 0) <= 3} onClick={() => {
            endContinuous(`polygon:${selectedElement.id}:points`); changePolygonPoints(selectedElement.points!.filter((_,i) => i !== polygonPointIndex)); endContinuous(`polygon:${selectedElement.id}:points`);
          }}>Remove</button></div>
          {polygonError && <p className="section-note" role="alert">{polygonError} Edit was not applied.</p>}
        </>}
      </div>}
      {selectedElement.closed !== false ? <>
      <ColourField label="Fill" value={selectedElement.geometryAppearance.fill} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, geometryAppearance: { ...element.geometryAppearance!, fill: value } }), `geometry:${selectedElement.id}:fill`)} onEditEnd={() => endContinuous(`geometry:${selectedElement.id}:fill`)} />
      <ColourField label="Mix fill" value={selectedElement.geometryAppearance.fillTo ?? selectedElement.geometryAppearance.fill} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, geometryAppearance: { ...element.geometryAppearance!, fillTo: value } }), `geometry:${selectedElement.id}:fillTo`)} onEditEnd={() => endContinuous(`geometry:${selectedElement.id}:fillTo`)} />
      </> : <p className="section-note">Open paths use a stroke with no fill.</p>}
      <ColourField label="Stroke" value={selectedElement.geometryAppearance.stroke} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, geometryAppearance: { ...element.geometryAppearance!, stroke: value } }), `geometry:${selectedElement.id}:stroke`)} onEditEnd={() => endContinuous(`geometry:${selectedElement.id}:stroke`)} />
      <ColourField label="Mix stroke" value={selectedElement.geometryAppearance.strokeTo ?? selectedElement.geometryAppearance.stroke} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, geometryAppearance: { ...element.geometryAppearance!, strokeTo: value } }), `geometry:${selectedElement.id}:strokeTo`)} onEditEnd={() => endContinuous(`geometry:${selectedElement.id}:strokeTo`)} />
      <ColourField label="Glow colour" value={selectedElement.geometryAppearance.glowColor ?? '#63e6d7'} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, geometryAppearance: { ...element.geometryAppearance!, glowColor: value } }), `geometry:${selectedElement.id}:glow`)} onEditEnd={() => endContinuous(`geometry:${selectedElement.id}:glow`)} />
      <NumberField label="Stroke width" unit="px" value={selectedElement.geometryAppearance.strokeWidth} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, geometryAppearance: { ...element.geometryAppearance!, strokeWidth: Math.max(0, value) } }), `geometry:${selectedElement.id}:strokeWidth`)} onEditEnd={() => endContinuous(`geometry:${selectedElement.id}:strokeWidth`)} />
      <div className="two-column-fields">
        <label className="text-field"><span>Line join</span><MenuSelect value={selectedElement.geometryAppearance.lineJoin} onChange={(event) => updateSingle(selectedElement.id, (element) => ({ ...element, geometryAppearance: { ...element.geometryAppearance!, lineJoin: event.target.value as 'miter' | 'round' | 'bevel' } }))}><option value="miter">Miter</option><option value="round">Round</option><option value="bevel">Bevel</option></MenuSelect></label>
        <label className="text-field"><span>Line cap</span><MenuSelect value={selectedElement.geometryAppearance.lineCap} onChange={(event) => updateSingle(selectedElement.id, (element) => ({ ...element, geometryAppearance: { ...element.geometryAppearance!, lineCap: event.target.value as 'butt' | 'round' | 'square' } }))}><option value="butt">Butt</option><option value="round">Round</option><option value="square">Square</option></MenuSelect></label>
      </div>
      {selectedElement.kind === 'filled-path' && <label className="text-field"><span>Fill rule</span><MenuSelect value={selectedElement.fillRule ?? 'nonzero'} onChange={(event) => updateSingle(selectedElement.id, (element) => ({ ...element, fillRule: event.target.value as 'nonzero' | 'evenodd' }))}><option value="nonzero">Nonzero</option><option value="evenodd">Even-odd</option></MenuSelect></label>}
    </section>}
    {selectedElement.kind === 'audio' && selectedElement.audioAppearance && <section aria-label="Audio controls"><h3>Audio</h3>
      <p className="section-note">Trim, volume and fades are edited in Audio Magnify. Choose replacements in Media.</p>
      <div className="button-grid"><button onClick={openAudioMagnifier}>Magnify audio</button></div>
      {!composition.audioEnabled && <p className="section-note">Sound is off for this older composition. Turn it on in Audio &amp; speech… (project menu).</p>}
    </section>}
    {selectedElement.kind === 'video' && selectedElement.videoAppearance && <section><h3>Video</h3>
      <div className="button-grid"><button onClick={openAudioMagnifier}>Magnify audio</button></div>
      <ImageSourceField video value={selectedElement.videoAppearance.src} onCommit={src => updateSingle(selectedElement.id, element => ({ ...element, videoAppearance: { ...element.videoAppearance!, src } }))} />
      <label className="text-field"><span>Fit</span><MenuSelect value={selectedElement.videoAppearance.fit} onChange={event => updateSingle(selectedElement.id, element => ({ ...element, videoAppearance: { ...element.videoAppearance!, fit: event.target.value as 'contain' | 'cover' } }))}><option value="contain">Contain</option><option value="cover">Cover</option></MenuSelect></label>
      <NumberField label="Source start" unit="frames" value={selectedElement.videoAppearance.sourceStartFrame} onChange={value => updateSingle(selectedElement.id, element => ({ ...element, videoAppearance: { ...element.videoAppearance!, sourceStartFrame: Math.max(0, Math.round(value)) } }))} />
      <NumberField label="Corner radius" unit="px" value={selectedElement.videoAppearance.radius} onChange={value => updateSingle(selectedElement.id, element => ({ ...element, videoAppearance: { ...element.videoAppearance!, radius: Math.max(0, value) } }))} />
      <small>Source trim uses this composition’s frame rate. Manage sound in audio Magnify.</small>
    </section>}
    {selectedElement.kind === 'image' && selectedElement.imageAppearance && <section><h3>Image appearance</h3><ImageElementPreview element={selectedElement} /><NumberField label="Corner radius" unit="px" value={selectedElement.imageAppearance.radius} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, imageAppearance: { ...element.imageAppearance!, radius: Math.max(0, value) } }), `image:${selectedElement.id}:radius`)} onEditEnd={() => endContinuous(`image:${selectedElement.id}:radius`)} /><ColourField label="Glow colour" value={selectedElement.imageAppearance.glowColor ?? '#63e6d7'} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, imageAppearance: { ...element.imageAppearance!, glowColor: value } }), `image:${selectedElement.id}:glow`)} onEditEnd={() => endContinuous(`image:${selectedElement.id}:glow`)} /></section>}
    {selectedElement.kind === 'path' && selectedElement.pathAppearance && <section>
      <h3>Path appearance</h3>
      <ColourField label="Stroke" value={selectedElement.pathAppearance.stroke} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, pathAppearance: { ...element.pathAppearance!, stroke: value } }), `path:${selectedElement.id}:stroke`)} onEditEnd={() => endContinuous(`path:${selectedElement.id}:stroke`)} />
      <ColourField label="Mix stroke" value={selectedElement.pathAppearance.strokeTo ?? selectedElement.pathAppearance.stroke} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, pathAppearance: { ...element.pathAppearance!, strokeTo: value } }), `path:${selectedElement.id}:strokeTo`)} onEditEnd={() => endContinuous(`path:${selectedElement.id}:strokeTo`)} />
      <ColourField label="Glow colour" value={selectedElement.pathAppearance.glowColor ?? '#63e6d7'} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, pathAppearance: { ...element.pathAppearance!, glowColor: value } }), `path:${selectedElement.id}:glow`)} onEditEnd={() => endContinuous(`path:${selectedElement.id}:glow`)} />
      <NumberField label="Stroke width" unit="px" value={selectedElement.pathAppearance.strokeWidth} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, pathAppearance: { ...element.pathAppearance!, strokeWidth: Math.max(0, value) } }), `path:${selectedElement.id}:strokeWidth`)} onEditEnd={() => endContinuous(`path:${selectedElement.id}:strokeWidth`)} />
    </section>}
    {selectedPath && <section>
      <h3>Motion path</h3>
      <p className="section-note">The path geometry is shared by its visible route and any attached travelling elements.</p>
      {(['start', 'control1', 'control2', 'end'] as const).map((point) => <div className="two-column-fields" key={point}><NumberField label={`${point} X`} unit="px" value={selectedPath[point].x} onChange={(value) => updatePathPoint(point, 'x', value)} /><NumberField label={`${point} Y`} unit="px" value={selectedPath[point].y} onChange={(value) => updatePathPoint(point, 'y', value)} /></div>)}
    </section>}
    {selectedElement.kind !== 'path' && (composition.paths?.length ?? 0) > 0 && <section>
      <h3>Path attachment</h3>
      <label className="text-field"><span>Follow path</span><MenuSelect value={selectedElement.motionPathId ?? ''} onChange={(event) => updateSingle(selectedElement.id, (element) => ({ ...element, motionPathId: event.target.value || undefined, base: { ...element.base, pathProgress: event.target.value ? 1 : 0 } }))}><option value="">None</option>{composition.paths?.map((path) => <option key={path.id} value={path.id}>{path.name}</option>)}</MenuSelect></label>
      <p className="section-note">Animate Path progress to move this element along the selected route.</p>
    </section>}


    {selectedElement.kind === 'text' && <TypographyControls key={selectedElement.id} element={selectedElement} frame={frame} disabled={serverReadOnly || selectedElement.locked} onChange={next => { const current=compositionRef.current; validateDocument({...current,elements:current.elements.map(element=>element.id===next.id?next:element)}); updateSingle(selectedElement.id, () => next, `typography:${selectedElement.id}`); }} onEditEnd={() => endContinuous(`typography:${selectedElement.id}`)} />}
    {selectedElement.kind === 'text' && selectedElement.textAppearance && <section>
      <h3>Typography</h3>
      <label className="text-field"><span>Font</span><MenuSelect value={selectedElement.textAppearance.fontFamily} onChange={(event) => updateSingle(selectedElement.id, (element) => ({ ...element, textAppearance: { ...element.textAppearance!, fontFamily: event.target.value } }))}><option>Timeless Sans</option><option>Timeless Serif</option><option>Hanken Grotesk</option><option>Roboto</option><option>Newsreader</option><option>Plus Jakarta Sans</option><option>Arial</option><option>Georgia</option></MenuSelect></label>
      <label className="text-field"><span>Alignment</span><MenuSelect aria-label="Text alignment basis" value={selectedElement.textAppearance.alignment ?? 'layout'} onChange={(event) => updateSingle(selectedElement.id, element => ({ ...element, textAppearance: { ...element.textAppearance!, alignment: event.target.value as 'layout' | 'baseline' | 'visual', ...(event.target.value === 'baseline' ? { baseline: element.textAppearance!.baseline ?? element.base.height / 2 } : {}) } }))}><option value="layout">Line box (default)</option><option value="baseline">First baseline</option><option value="visual">Visible glyphs</option></MenuSelect></label>
      {selectedElement.textAppearance.alignment === 'baseline' && <NumberField label="Baseline Y" unit="px" value={selectedElement.textAppearance.baseline!} onChange={value => updateSingle(selectedElement.id, element => ({ ...element, textAppearance: { ...element.textAppearance!, baseline: value } }), `text:${selectedElement.id}:baseline`)} onEditEnd={() => endContinuous(`text:${selectedElement.id}:baseline`)} />}
      <label className="text-field"><span>Horizontal</span><MenuSelect aria-label="Text horizontal alignment" value={selectedElement.textAppearance.textAlign} onChange={event => updateSingle(selectedElement.id, element => ({ ...element, textAppearance: { ...element.textAppearance!, textAlign: event.target.value as 'left' | 'center' | 'right' } }))}><option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option></MenuSelect></label>
      <div className="two-column-fields"><NumberField label="Size" status={animatedStatus('fontSize')} unit="px" value={selectedElement.base.fontSize} onChange={(value) => setBase('fontSize', value)} onEditEnd={() => endContinuous(`base:${selectedIds.join(',')}:fontSize`)} /><NumberField label="Weight" value={selectedElement.textAppearance.fontWeight} step={100} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, textAppearance: { ...element.textAppearance!, fontWeight: value } }), `text:${selectedElement.id}:weight`)} onEditEnd={() => endContinuous(`text:${selectedElement.id}:weight`)} /><NumberField label="Line height" value={selectedElement.textAppearance.lineHeight} step={0.05} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, textAppearance: { ...element.textAppearance!, lineHeight: value } }), `text:${selectedElement.id}:lineHeight`)} onEditEnd={() => endContinuous(`text:${selectedElement.id}:lineHeight`)} /><NumberField label="Letter spacing" status={animatedStatus('letterSpacing')} unit="px" value={selectedElement.base.letterSpacing} step={0.1} onChange={(value) => setBase('letterSpacing', value)} onEditEnd={() => endContinuous(`base:${selectedIds.join(',')}:letterSpacing`)} /></div>
      <ColourField label="Base colour" value={selectedElement.textAppearance.color} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, textAppearance: { ...element.textAppearance!, color: value } }), `text:${selectedElement.id}:colour`)} onEditEnd={() => endContinuous(`text:${selectedElement.id}:colour`)} />
      <ColourField label="Mix colour" value={selectedElement.textAppearance.colorTo ?? selectedElement.textAppearance.color} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, textAppearance: { ...element.textAppearance!, colorTo: value } }), `text:${selectedElement.id}:colourTo`)} onEditEnd={() => endContinuous(`text:${selectedElement.id}:colourTo`)} />
      <ColourField label="Glow colour" value={selectedElement.textAppearance.glowColor ?? '#63e6d7'} onChange={(value) => updateSingle(selectedElement.id, (element) => ({ ...element, textAppearance: { ...element.textAppearance!, glowColor: value } }), `text:${selectedElement.id}:glow`)} onEditEnd={() => endContinuous(`text:${selectedElement.id}:glow`)} />
    </section>}

    {selectedElement.kind !== 'image' && selectedElement.kind !== 'video' && selectedElement.kind !== 'group' && selectedElement.kind !== 'audio' && <section className="colour-mix-control">
      <h3>Colour mix</h3>
      <NumberField label="Colour mix" status={animatedStatus('colorMix')} unit="%" value={editorValue('colorMix', selectedElement.base.colorMix ?? 0)} onChange={value => setBase('colorMix', documentValue('colorMix', value))} onEditEnd={() => endContinuous(`base:${selectedIds.join(',')}:colorMix`)} />
      <p className="section-note">0% uses the base colour. 100% uses the mix colour. Add a Colour mix transition to animate the change.</p>
    </section>}

    <details className="inspector-disclosure"><summary>Timing</summary>            <section>
      <h3>Active range</h3>
      {dormantTransitions > 0 && <p className="section-note" role="status">{dormantTransitions} transition{dormantTransitions === 1 ? '' : 's'} partly or wholly dormant outside the active range{selectedActiveRange!.start > selectedElement.inFrame || selectedActiveRange!.end < selectedElement.outFrame ? ' (including parent range)' : ''}.</p>}
      <div className="two-column-fields"><NumberField label="From" unit="s" step={0.01} value={selectedElement.inFrame / composition.fps} onChange={value => isMediaClip(selectedElement) ? commitContinuous(`active-range:${selectedElement.id}:in`, current=>editMediaClip(current,selectedElement.id,'start',value*current.fps)) : updateSingle(selectedElement.id, element=>({...element,inFrame:Math.max(0,Math.min(element.outFrame-1,Math.round(value*composition.fps)))}),`active-range:${selectedElement.id}:in`)} onEditEnd={() => endContinuous(`active-range:${selectedElement.id}:in`)} /><NumberField label="Until" unit="s" step={0.01} value={selectedElement.outFrame / composition.fps} onChange={value => isMediaClip(selectedElement) ? commitContinuous(`active-range:${selectedElement.id}:out`, current=>editMediaClip(current,selectedElement.id,'end',value*current.fps)) : updateSingle(selectedElement.id, element=>({...element,outFrame:Math.min(composition.duration,Math.max(element.inFrame+1,Math.round(value*composition.fps)))}),`active-range:${selectedElement.id}:out`)} onEditEnd={() => endContinuous(`active-range:${selectedElement.id}:out`)} /></div>
    </section></details>
    {selectedElement.kind !== 'audio' && <><details className="inspector-disclosure inspector-motion" open={Boolean(transitionContext && selectedTransition?.elementId === selectedElement.id)}><summary>Motion & easing</summary>            <section>
      <div className="add-transition"><MenuSelect value={motionProperty} onChange={(event) => setMotionProperty(event.target.value as AnimatableProperty)}>{Object.entries(propertyMeta).filter(([property]) => (!isPerspectiveProperty(property)||!!selectedElement.perspective)&&(!isMaskProperty(property as AnimatableProperty) || maskProperties(selectedElement).includes(property as keyof typeof maskPropertyFields))).map(([property, meta]) => <option key={property} value={property}>{meta.label}</option>)}{effectProperties(selectedElement).map(property => <option key={property} value={property}>{propertyMetadata(property, selectedElement).label}</option>)}</MenuSelect><button onClick={addTransition}>Add transition</button></div>
      <div className="motion-facts">{selectedElement.tracks.map((track) => track.segments.map((segment) => <button key={segment.id} className={selectedTransition?.segmentId === segment.id ? 'is-selected' : ''} onClick={() => { setMagnifierOpen(false); setSelectedTransition({ elementId: selectedElement.id, property: track.property, segmentId: segment.id }); setMotionProperty(track.property); seek(segment.start); }}><i style={{ background: propertyMetadata(track.property, selectedElement).colour }} /><span><b>{propertyMetadata(track.property, selectedElement).label}</b><small>{formatProperty(track.property, segment.from)} → {formatProperty(track.property, segment.to)} · {((segment.end - segment.start) / composition.fps).toFixed(2)}s</small></span></button>))}</div>
    </section>            {transitionContext && selectedTransition?.elementId === selectedElement.id && <section className="transition-editor">
      <div className="transition-heading"><div><span>Selected transition</span><b>{propertyMetadata(selectedTransition.property, selectedElement).label}</b></div><button className="is-destructive" onClick={deleteTransition}>Delete</button></div>
      <div className="animation-speed-controls"><span className="magnifier-frame-range">Frames <b>{transitionContext.segment.start} → {transitionContext.segment.end}</b></span><EasingPreset easing={transitionContext.segment.easing} onEasingChange={easing => editTransition(`transition:${selectedTransition.segmentId}:curve`, selectedTransition, segment => ({ ...segment, easing }))} curve={transitionContext.segment.curve} disabled={serverReadOnly || selectedElement.locked} onChange={curve => editTransition(`transition:${selectedTransition.segmentId}:curve`, selectedTransition, segment => ({ ...segment, curve, easing: undefined }))} onChangeEnd={() => endContinuous(`transition:${selectedTransition.segmentId}:curve`)} /></div>
      <div className="two-column-fields">{([
        ['Start frame', 'start'], ['End frame', 'end'], ['From', 'from'], ['To', 'to'],
      ] as const).map(([label, field]) => {
        const key = `transition:${selectedTransition.segmentId}:${field}`;
        const isTime = field === 'start' || field === 'end';
        const raw = transitionContext.segment[field];
        const meta = propertyMetadata(selectedTransition.property, selectedElement), effectValue = !isTime && isEffectProperty(selectedTransition.property);
        return <NumberField key={field} label={label} min={effectValue ? meta.min : undefined} max={effectValue ? meta.max : undefined} unit={isTime ? '' : meta.unit} step={isTime ? 1 : meta.step} value={isTime ? raw : editorValue(selectedTransition.property, raw)} onChange={(value) => editTransition(key, selectedTransition, (segment) => {
          if (field === 'start') return { ...segment, start: Math.max(0, Math.min(segment.end - 1, Math.round(value))) };
          if (field === 'end') return { ...segment, end: Math.min(composition.duration, Math.max(segment.start + 1, Math.round(value))) };
          return { ...segment, [field]: effectValue ? Math.min(meta.max, Math.max(meta.min, value)) : documentValue(selectedTransition.property, value) };
        })} onEditEnd={() => endContinuous(key)} />;
      })}</div>
      {transitionError && <p className="section-note" role="alert">{transitionError}</p>}
      {transitionOutsideRange(selectedActiveRange!, transitionContext.segment, composition.duration) && <p className="section-note" role="status">Dormant outside the active range. Isolated preview shows the transition independently of lifespan.</p>}
      <AnimationSpeedEditor ref={inspectorSpeedRef} element={selectedElement} property={selectedTransition.property} segment={transitionContext.segment} frame={frame} onEasingChange={easing => editTransition(`transition:${selectedTransition.segmentId}:curve`, selectedTransition, segment => ({ ...segment, easing }))} disabled={serverReadOnly || selectedElement.locked} onChange={curve => editTransition(`transition:${selectedTransition.segmentId}:curve`, selectedTransition, segment => ({ ...segment, curve, easing: undefined }))} onChangeEnd={() => endContinuous(`transition:${selectedTransition.segmentId}:curve`)} />
      <div className="transition-preview-heading"><span>Loop preview</span><div className="preview-mode-toggle"><button className={transitionPreviewMode === 'isolated' ? 'is-active' : ''} aria-pressed={transitionPreviewMode === 'isolated'} title="Hold other tracks at a visible value while this transition loops" onClick={() => setTransitionPreviewMode('isolated')}>Isolate</button><button className={transitionPreviewMode === 'blended' ? 'is-active' : ''} aria-pressed={transitionPreviewMode === 'blended'} title="Preview this interval with the object’s other animations included" onClick={() => setTransitionPreviewMode('blended')}>Blend</button></div></div>
      <div className="transition-preview-speed"><span>Speed</span><input aria-label="Loop preview speed" type="range" min="0.2" max="4" step="0.1" value={transitionPreviewRate} onChange={(event) => setTransitionPreviewRate(Number(event.target.value))} /><output>{transitionPreviewRate.toFixed(1)}×</output></div>
      <TransitionPreview composition={composition} selection={selectedTransition} mode={transitionPreviewMode} rate={transitionPreviewRate} />
    </section>}
    </details>
    <details className="inspector-disclosure"><summary>Advanced transform</summary><section><div className="two-column-fields">

      {(['scaleX','scaleY','rotationX','rotationY','skewX','skewY'] as AnimatableProperty[]).map(property => <NumberField key={property} label={propertyMetadata(property).label} status={animatedStatus(property)} unit={propertyMetadata(property).unit} step={propertyMetadata(property).step} value={editorValue(property,defaultProperty(selectedElement, property))} onChange={value => setBase(property,documentValue(property,value))} onEditEnd={() => endContinuous(`base:${selectedIds.join(',')}:${property}`)} />)}
    </div></section>            <section>
      <h3>Expressive state</h3>
      <div className="two-column-fields">{(['pathProgress', 'glow', 'blur', 'reveal'] as AnimatableProperty[]).map((property) => <NumberField key={property} label={propertyMetadata(property).label} status={animatedStatus(property)} unit={propertyMetadata(property).unit} step={propertyMetadata(property).step} value={editorValue(property, defaultProperty(selectedElement, property))} onChange={(value) => setBase(property, documentValue(property, value))} onEditEnd={() => endContinuous(`base:${selectedIds.join(',')}:${property}`)} />)}</div>
    </section></details></>}
    </details>
  </div>}
  </fieldset>
);
