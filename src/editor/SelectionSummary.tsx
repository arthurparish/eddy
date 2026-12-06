import type { MouseEvent } from 'react';
import { editorValue, documentValue, updateElement, propertyMetadata, defaultProperty, type AnimatableProperty, type CompositionDocument, type CompositionElement } from './document';
import { elementDisplayName } from './editorViewModel';
import { NumberField, TextContentField } from './InspectorFields';
import { DraftInput } from './DraftInput';
import type { HistoryUpdate } from './useEditorHistory';
import { isMediaClip, editMediaClip } from './mediaClips';
import { hasMotionPath } from './motionTrail';
import { ENTRANCE_STYLES, readEntrance, refitEntrance, setEntranceStyle, setEntranceTiming, type EntranceStyle } from './entrance';

// The element's main colour, where it has one: the property the Colour section edits.
type ColourTarget = { get: (element: CompositionElement) => string; set: (element: CompositionElement, value: string) => CompositionElement };
export const mainColour = (element: CompositionElement): ColourTarget | null => {
  if (element.kind === 'text' && element.textAppearance) return { get: e => e.textAppearance!.color, set: (e, value) => ({ ...e, textAppearance: { ...e.textAppearance!, color: value } }) };
  if (element.kind === 'shape' && element.shapeAppearance) return { get: e => e.shapeAppearance!.fill, set: (e, value) => ({ ...e, shapeAppearance: { ...e.shapeAppearance!, fill: value } }) };
  if (element.kind === 'path' && element.pathAppearance) return { get: e => e.pathAppearance!.stroke, set: (e, value) => ({ ...e, pathAppearance: { ...e.pathAppearance!, stroke: value } }) };
  if ((element.kind === 'polygon' || element.kind === 'filled-path') && element.geometryAppearance) return { get: e => e.geometryAppearance!.fill, set: (e, value) => ({ ...e, geometryAppearance: { ...e.geometryAppearance!, fill: value } }) };
  return null;
};

// Brand presets: the solid colours this composition already uses, most used first, then black and white.
export const compositionColours = (composition: CompositionDocument, limit = 8) => {
  const counts = new Map<string, number>();
  const add = (value?: string) => { if (value && /^#[0-9a-f]{6}$/i.test(value)) counts.set(value.toLowerCase(), (counts.get(value.toLowerCase()) ?? 0) + 1); };
  add(composition.background);
  for (const element of composition.elements) { const target = mainColour(element); if (target) add(target.get(element)); }
  const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([value]) => value);
  for (const fallback of ['#ffffff', '#000000']) if (!ordered.includes(fallback)) ordered.push(fallback);
  return ordered.slice(0, limit);
};

const POSITION: AnimatableProperty[] = ['x', 'y', 'rotation', 'opacity'];

export type SelectionSummaryProps = {
  element: CompositionElement;
  composition: CompositionDocument;
  selectedIds: string[];
  readOnly: boolean;
  setBase: (property: AnimatableProperty, value: number) => void;
  updateSingle: (id: string, update: (element: CompositionElement) => CompositionElement, continuousKey?: string) => void;
  commitContinuous: (key: string, next: HistoryUpdate<CompositionDocument>) => void;
  endContinuous: (key?: string) => void;
  animatedStatus: (property: AnimatableProperty) => string | undefined;
  flashElement: (id: string) => void;
  motionPath?: { active: boolean; toggle: () => void };
};

// The selection panel's fixed sections: Position, Timing, Animation, Text and Colour, always in this order and at the
// same place, greyed out when they don't apply, so selecting another layer never moves a field. Every other control
// is under More… below.
export const SelectionSummary = ({ motionPath, element, composition, selectedIds, readOnly, setBase, updateSingle, commitContinuous, endContinuous, animatedStatus, flashElement }: SelectionSummaryProps) => {
  const locked = readOnly || element.locked;
  const colour = mainColour(element), presets = compositionColours(composition);
  const currentColour = colour?.get(element) ?? '#000000';
  const setColour = (value: string, end = false) => {
    if (!colour) return;
    const key = `summary-colour:${element.id}`;
    updateSingle(element.id, item => colour.set(item, value), key);
    if (end) endContinuous(key);
  };
  const entrance = readEntrance(element);
  const transitions = element.tracks.reduce((count, track) => count + track.segments.length, 0);
  const openMotion = (event: MouseEvent<HTMLButtonElement>) => {
    const scroll = event.currentTarget.closest('.inspector-scroll');
    const more = scroll?.querySelector<HTMLDetailsElement>('details.inspector-more'), motion = scroll?.querySelector<HTMLDetailsElement>('details.inspector-motion');
    if (more) more.open = true; if (motion) { motion.open = true; motion.scrollIntoView({ block: 'start' }); }
  };
  const isText = element.kind === 'text' && Boolean(element.textAppearance);
  return <div className="selection-summary" data-kind={element.kind}>
    <div className="selection-summary-head">
      <button type="button" className={`selection-eye ${element.visible ? '' : 'is-muted'}`} disabled={readOnly} aria-label={`${element.visible ? 'Hide' : 'Show'} ${elementDisplayName(element.name)} in preview`} title={`${element.visible ? 'Hide' : 'Show'} in preview (H)`} onClick={() => updateSingle(element.id, item => ({ ...item, visible: !item.visible }))}><svg viewBox="0 0 20 16" aria-hidden="true"><path d="M1 8s3-6 9-6 9 6 9 6-3 6-9 6-9-6-9-6Z" /><circle cx="10" cy="8" r="2.5" />{!element.visible && <path d="m2 1 16 14" />}</svg></button>
      <b title={elementDisplayName(element.name)}>{elementDisplayName(element.name)}</b>
      <small>{element.locked ? 'Locked' : element.kind}</small>
      <button type="button" className="selection-flash" aria-label={`Flash ${elementDisplayName(element.name)} in preview`} title="Flash in preview" onClick={() => flashElement(element.id)}><svg viewBox="0 0 16 20" aria-hidden="true"><path d="M9 1 2 11h5l-1 8 8-11H9z" /></svg></button>
      <button type="button" className={`selection-lock ${element.locked ? 'is-active' : ''}`} disabled={readOnly} aria-label={`${element.locked ? 'Unlock' : 'Lock'} ${elementDisplayName(element.name)}`} title={element.locked ? 'Unlock' : 'Lock'} onClick={() => updateSingle(element.id, item => ({ ...item, locked: !item.locked }))}><svg viewBox="0 0 16 20" aria-hidden="true"><rect x="3" y="9" width="10" height="9" rx="1" /><path d={element.locked ? 'M5 9V6a3 3 0 0 1 6 0v3' : 'M5 9V6a3 3 0 0 1 6 0'} /></svg></button>
    </div>
    <fieldset className="summary-section" data-section="position" disabled={locked || element.kind === 'audio'} aria-label="Position">
      <legend>Position</legend>
      <div className="summary-grid">{POSITION.map(property => <NumberField key={property} label={propertyMetadata(property).label.replace('Position ', '')} status={animatedStatus(property)} unit={propertyMetadata(property).unit} step={propertyMetadata(property).step} disabled={locked || element.kind === 'audio'} value={editorValue(property, defaultProperty(element, property))} onChange={value => setBase(property, documentValue(property, value))} onEditEnd={() => endContinuous(`base:${selectedIds.join(',')}:${property}`)} />)}</div>
    </fieldset>
    <fieldset className="summary-section" data-section="timing" disabled={locked} aria-label="Timing">
      <legend>Timing</legend>
      <div className="summary-grid">
        <NumberField label="Start" unit="s" step={0.01} disabled={locked} value={element.inFrame / composition.fps} onChange={value => isMediaClip(element) ? commitContinuous(`active-range:${element.id}:in`, current => refitEntrance(editMediaClip(current, element.id, 'start', value * current.fps), element.id)) : commitContinuous(`active-range:${element.id}:in`, current => refitEntrance(updateElement(current, element.id, item => ({ ...item, inFrame: Math.max(0, Math.min(item.outFrame - 1, Math.round(value * composition.fps))) })), element.id))} onEditEnd={() => endContinuous(`active-range:${element.id}:in`)} />
        <NumberField label="End" unit="s" step={0.01} disabled={locked} value={element.outFrame / composition.fps} onChange={value => isMediaClip(element) ? commitContinuous(`active-range:${element.id}:out`, current => refitEntrance(editMediaClip(current, element.id, 'end', value * current.fps), element.id)) : commitContinuous(`active-range:${element.id}:out`, current => refitEntrance(updateElement(current, element.id, item => ({ ...item, outFrame: Math.min(composition.duration, Math.max(item.inFrame + 1, Math.round(value * composition.fps))) })), element.id))} onEditEnd={() => endContinuous(`active-range:${element.id}:out`)} />
      </div>
    </fieldset>
    <fieldset className="summary-section" data-section="animation" disabled={element.kind === 'audio'} aria-label="Animation">
      <legend>Animation</legend>
      <div className="summary-grid summary-entrance">
        <label className="summary-select"><span>Entrance</span><select aria-label="Entrance" disabled={locked || element.kind === 'audio'} value={entrance.style} onChange={event => { const key = `entrance:${element.id}`; commitContinuous(key, current => setEntranceStyle(current, element.id, event.target.value as EntranceStyle)); endContinuous(key); }}>
          {ENTRANCE_STYLES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          {entrance.style === 'custom' && <option value="custom" disabled>Custom</option>}
        </select></label>
        <NumberField label="In" unit="s" step={0.05} min={0} disabled={locked || element.kind === 'audio'} value={entrance.inFrames / composition.fps} onChange={value => commitContinuous(`entrance:${element.id}:in`, current => setEntranceTiming(current, element.id, { inFrames: value * composition.fps }))} onEditEnd={() => endContinuous(`entrance:${element.id}:in`)} />
        <NumberField label="Out" unit="s" step={0.05} min={0} disabled={locked || element.kind === 'audio'} value={entrance.outFrames / composition.fps} onChange={value => commitContinuous(`entrance:${element.id}:out`, current => setEntranceTiming(current, element.id, { outFrames: value * composition.fps }))} onEditEnd={() => endContinuous(`entrance:${element.id}:out`)} />
      </div>
      <div className="summary-row"><span>{transitions === 0 ? 'No transitions' : `${transitions} transition${transitions === 1 ? '' : 's'}`}</span><span className="summary-row-actions">{motionPath && <button type="button" aria-label="Edit motion path" aria-pressed={motionPath.active} disabled={locked || !hasMotionPath(element)} title={hasMotionPath(element) ? 'Edit X and Y animation as one path on the canvas' : 'Animate X or Y (an Entrance, or a transition) to edit its path'} onClick={motionPath.toggle}>{motionPath.active ? 'Done' : 'Path…'}</button>}<button type="button" onClick={openMotion}>{transitions ? 'Edit…' : 'Add…'}</button></span></div>
    </fieldset>
    <fieldset className={`summary-section ${isText ? '' : 'is-not-applicable'}`} data-section="text" disabled={locked || !isText} aria-label="Text">
      <legend>Text</legend>
      <div className="summary-text">
        {isText ? <TextContentField key={element.id} value={element.text ?? ''} onCommit={value => updateSingle(element.id, item => ({ ...item, text: value }), `element:${element.id}:text`)} onEditEnd={() => endContinuous(`element:${element.id}:text`)} />
          : <label className="text-field"><span>Text</span><textarea rows={2} disabled placeholder="Not a text layer" value="" readOnly /></label>}
        <NumberField label="Size" unit="px" disabled={locked || !isText} status={isText ? animatedStatus('fontSize') : undefined} value={isText ? element.base.fontSize : 0} onChange={value => setBase('fontSize', value)} onEditEnd={() => endContinuous(`base:${selectedIds.join(',')}:fontSize`)} />
      </div>
    </fieldset>
    <fieldset className={`summary-section ${colour ? '' : 'is-not-applicable'}`} data-section="colour" disabled={locked || !colour} aria-label="Colour">
      <legend><span>Colour</span><DraftInput className="summary-hex" aria-label="Hex colour" maxLength={7} key={element.id} value={colour ? currentColour : ''} placeholder="—" onApply={draft => { const value = '#' + draft.trim().replace(/^#/, ''); if (!/^#[0-9a-f]{6}$/i.test(value)) return null; setColour(value.toLowerCase()); return value.toLowerCase(); }} onEditEnd={() => endContinuous(`summary-colour:${element.id}`)} /></legend>
      <div className="summary-swatches">
        {presets.map(value => <button type="button" key={value} className="summary-swatch" style={{ background: value }} aria-label={`Use ${value}`} aria-pressed={Boolean(colour) && value === currentColour.toLowerCase()} onClick={() => setColour(value, true)} />)}
        <label className={`summary-picker ${colour && !presets.includes(currentColour.toLowerCase()) ? 'is-active' : ''}`} title="Any colour"><input type="color" aria-label="Pick any colour" value={colour ? currentColour : '#000000'} onChange={event => setColour(event.target.value)} onBlur={() => endContinuous(`summary-colour:${element.id}`)} /></label>
      </div>
    </fieldset>
  </div>;
};
