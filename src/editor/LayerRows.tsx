import type { AudioMix, PropertyTrack } from './document';
import type { LayerRow } from './editorViewModel';
import type * as React from 'react';
import { ActionMenu } from './ActionMenu';
import { isMediaClip } from './mediaClips';
import { AudioMagnifier, type AudioMagnifierHandle } from './AudioMagnifier';
import { elementAncestry, elementDisplayName, elementIcon } from './editorViewModel';
import type { CSSProperties, MutableRefObject, HTMLAttributes } from 'react';
import { propertyMetadata, type SelectedTransition, transitionOutsideRange, activeRangeForElement, type CompositionDocument, type CompositionElement, type TransitionSegment, type AnimatableProperty } from './document';
import { animationLabel, AnimationBar, TimelineMagnifier, type AnimationHandlers, type TimelineMagnifierHandle } from './TimelineAnimation';
import { MediaClipBar } from './MediaClipBar';
import { ActiveRangeBar, type RangeBarActions } from './ActiveRangeBar';
import { useLayoutEffect, useRef, useState } from 'react';
import { Popover } from './Popover';
import type { EditorServerProps } from './editorTypes';
import type { HistoryUpdate } from './useEditorHistory';

// Return focus to a timeline tool after its panel closes: the tool itself when visible, else the ⋯ that holds it.
export const focusTimelineTool = (label: string) => {
  const tool = document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  (tool?.offsetParent ? tool : document.querySelector<HTMLButtonElement>('.timeline-more > button'))?.focus();
};

// Ruler ticks: a label at every major step and a minor tick halfway, with steps (0.5 s up to 60 s) wide enough that
// labels sit at least 56 px apart at the current width.
export const rulerTicks = (duration: number, fps: number, width: number) => {
  const seconds = duration / fps, steps = [1, 2, 5, 10, 15, 30, 60];
  const major = steps.find(step => width / (seconds / step) >= 56) ?? 60;
  const ticks: { frame: number; label: string | null }[] = [];
  for (let at = 0; at <= seconds + 1e-9; at += major / 2) {
    const frame = Math.round(at * fps); if (frame > duration) break;
    const isMajor = Math.abs(at / major - Math.round(at / major)) < 1e-6;
    ticks.push({ frame, label: isMajor ? `${Number(at.toFixed(2))}s` : null });
  }
  return ticks;
};

// The layer rows' height in the full-window layout, set by dragging the handle on their top edge (or ↑/↓ while it has focus),
// remembered per browser. CSS clamps it to 120 px – 65% of the workspace; without a stored value the rows take 30%.
const TIMELINE_HEIGHT_KEY = 'eddy.timelineHeight';
const workspaceOf = (element: Element | null) => element?.closest<HTMLElement>('.editor-workspace') ?? null;
const setTimelineHeight = (workspace: HTMLElement, height: number | null) => {
  if (height === null) workspace.style.removeProperty('--timeline-height');
  else workspace.style.setProperty('--timeline-height', `${Math.round(height)}px`);
  try { if (height === null) localStorage.removeItem(TIMELINE_HEIGHT_KEY); else localStorage.setItem(TIMELINE_HEIGHT_KEY, String(Math.round(height))); } catch { /* storage unavailable: the height lasts until reload */ }
};
const timelineRowHeight = (workspace: HTMLElement) => parseFloat(getComputedStyle(workspace).gridTemplateRows.split(' ')[1] ?? '') || 0;
const clampTimelineHeight = (workspace: HTMLElement, height: number) => Math.max(120, Math.min(height, workspace.clientHeight * 0.65));

const TimelineResizeHandle = () => {
  const handle = useRef<HTMLDivElement>(null), drag = useRef<{ y: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const workspace = workspaceOf(handle.current); if (!workspace) return;
    let stored: string | null = null; try { stored = localStorage.getItem(TIMELINE_HEIGHT_KEY); } catch { /* none */ }
    if (stored && /^\d+$/.test(stored)) workspace.style.setProperty('--timeline-height', `${stored}px`);
  }, []);
  const resizeTo = (height: number) => { const workspace = workspaceOf(handle.current); if (workspace) setTimelineHeight(workspace, clampTimelineHeight(workspace, height)); };
  return <div ref={handle} className="timeline-resize" role="separator" aria-orientation="horizontal" aria-label="Resize layers" title="Drag to resize the layers; double-click to reset" tabIndex={0}
    onPointerDown={event => { const workspace = workspaceOf(handle.current); if (event.button !== 0 || !workspace) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); drag.current = { y: event.clientY, height: timelineRowHeight(workspace) }; }}
    onPointerMove={event => { if (drag.current) resizeTo(drag.current.height + drag.current.y - event.clientY); }}
    onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
    onDoubleClick={() => { const workspace = workspaceOf(handle.current); if (workspace) setTimelineHeight(workspace, null); }}
    onKeyDown={event => { const workspace = workspaceOf(handle.current); if (!workspace || !['ArrowUp', 'ArrowDown'].includes(event.key)) return; event.preventDefault(); resizeTo(timelineRowHeight(workspace) + (event.key === 'ArrowUp' ? 24 : -24)); }} />;
};

export type LayerRowsProps = {
  composition: CompositionDocument;
  timelineSearch: string;
  setTimelineSearch: React.Dispatch<React.SetStateAction<string>>;
  jumpToTimelineMatch: () => void;
  timelineMatches: CompositionElement[];
  serverReadOnly: boolean;
  addElement: (kind: "text" | "shape" | "polygon" | "filled-path" | "image" | "video" | "audio" | "path", source?: { url: string; name: string; audio?: boolean; durationSeconds?: number; }) => void;
  setSvgInput: React.Dispatch<React.SetStateAction<{ elementId?: string; } | null>>;
  openMedia: () => void;
  selectedElement: CompositionElement | undefined;
  selectElementFromCanvas: (id: string, additive?: boolean) => void;
  groupSelection: () => void;
  selectedIds: string[];
  ungroupSelection: () => void;
  canUngroup: boolean;
  moveLayer: (id: string, direction: "front" | "back") => void;
  setRightPane: React.Dispatch<React.SetStateAction<"inspector" | "layers">>;
  setConvertOpen: React.Dispatch<React.SetStateAction<boolean>>;
  duplicateElement: () => void;
  duplicateTransition: () => void;
  selectedTransition: SelectedTransition | null;
  transitionContext: { element: CompositionElement; track: PropertyTrack; segment: TransitionSegment; } | undefined;
  splitSelectedMedia: () => void;
  frame: number;
  detachSelectedAudio: () => Promise<void>;
  audioBusy: boolean;
  flashElement: (id: string) => void;
  deleteSelection: () => void;
  audioMagnifierOpen: boolean;
  closeAudioMagnifier: () => void;
  openAudioMagnifier: () => void;
  magnifierOpen: boolean;
  toggleMagnifier: () => void;
  timelineSnap: boolean;
  setTimelineSnap: React.Dispatch<React.SetStateAction<boolean>>;
  setTimelineZoom: React.Dispatch<React.SetStateAction<number>>;
  timelineZoom: number;
  timelineBase: number;
  audioMagnifierRef: React.RefObject<AudioMagnifierHandle>;
  server: EditorServerProps;
  playing: boolean;
  audioAuditionId: string | null;
  seek: (next: number) => void;
  changeAudioMix: (mix: AudioMix) => void;
  updateSingle: (id: string, updater: (element: CompositionElement) => CompositionElement, historyKey?: string) => void;
  setAudioAuditionId: React.Dispatch<React.SetStateAction<string | null>>;
  enableSelectedAudio: () => Promise<void>;
  timelineScrollRef: MutableRefObject<HTMLDivElement | null>;
  timelinePlayheadClipRef: MutableRefObject<HTMLDivElement | null>;
  seekFromTrack: (event: React.MouseEvent<HTMLElement>) => void;
  rulerPlayheadRef: MutableRefObject<HTMLElement | null>;
  timelineRows: LayerRow[];
  collapsedTimeline: Set<string>;
  visibleRanges: Map<string, { start: number; end: number; } | null>;
  rows: LayerRow[];
  replacementPreviewIds: string[];
  transitionDropTargetId: string | null;
  layerDrop: { id: string; position: "before" | "after"; } | null;
  layerDragHandlers: (element: CompositionElement) => HTMLAttributes<HTMLElement>;
  setCollapsedTimeline: React.Dispatch<React.SetStateAction<Set<string>>>;
  selectElement: (id: string, additive?: boolean) => void;
  setSelectedTransition: React.Dispatch<React.SetStateAction<SelectedTransition | null>>;
  setMotionProperty: React.Dispatch<React.SetStateAction<AnimatableProperty>>;
  commitContinuous: (key: string, next: HistoryUpdate<CompositionDocument>) => void;
  endContinuous: (key?: string) => void;
  setMagnifierOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setAudioMagnifierOpen: React.Dispatch<React.SetStateAction<boolean>>;
  animationHandlers: (selection: SelectedTransition) => AnimationHandlers;
  timelinePlayheadRef: MutableRefObject<HTMLElement | null>;
  magnifierRef: React.RefObject<TimelineMagnifierHandle>;
  editTransition: (key: string, selection: SelectedTransition, updater: (segment: TransitionSegment) => TransitionSegment) => void;
  showAnimationInInspector: () => void;
};

// A layer's own row; each expanded property lane adds 22 px under it. editorShell.css sizes the row's parts to match.
const layerRowHeight = 28;
export const LayerRows = ({ composition, timelineSearch, setTimelineSearch, jumpToTimelineMatch, timelineMatches, serverReadOnly, addElement, setSvgInput, openMedia, selectedElement, selectElementFromCanvas, groupSelection, selectedIds, ungroupSelection, canUngroup, moveLayer, setRightPane, setConvertOpen, duplicateElement, duplicateTransition, selectedTransition, transitionContext, splitSelectedMedia, frame, detachSelectedAudio, audioBusy, flashElement, deleteSelection, audioMagnifierOpen, closeAudioMagnifier, openAudioMagnifier, magnifierOpen, toggleMagnifier, timelineSnap, setTimelineSnap, setTimelineZoom, timelineZoom, timelineBase, audioMagnifierRef, server, playing, audioAuditionId, seek, changeAudioMix, updateSingle, setAudioAuditionId, enableSelectedAudio, timelineScrollRef, timelinePlayheadClipRef, seekFromTrack, rulerPlayheadRef, timelineRows, collapsedTimeline, visibleRanges, rows, replacementPreviewIds, transitionDropTargetId, layerDrop, layerDragHandlers, setCollapsedTimeline, selectElement, setSelectedTransition, setMotionProperty, commitContinuous, endContinuous, setMagnifierOpen, setAudioMagnifierOpen, animationHandlers, timelinePlayheadRef, magnifierRef, editTransition, showAnimationInInspector }: LayerRowsProps) => {
  const rangeBarActions = useRef<RangeBarActions>(null!);
  // Property lanes open per layer from its disclosure (or Object actions), and for the layer whose transition is selected.
  const [openLanes, setOpenLanes] = useState<Set<string>>(() => new Set());
  const lanesShown = (element: CompositionElement | null | undefined) => Boolean(element && (openLanes.has(element.id) || selectedTransition?.elementId === element.id));
  const toggleLanes = (id: string) => {
    const shown = openLanes.has(id) || selectedTransition?.elementId === id;
    if (shown && selectedTransition?.elementId === id) setSelectedTransition(null);
    setOpenLanes(current => { const next = new Set(current); if (shown) next.delete(id); else next.add(id); return next; });
  };
  rangeBarActions.current = { select: id => selectElement(id), change: (id, update) => updateSingle(id, update, `active-range:${id}:bar`), end: id => endContinuous(`active-range:${id}:bar`) };
  return (
  <section className="timeline-panel">
    <TimelineResizeHandle />
    <div className="timeline-head">
      <div className="timeline-title" title={composition.elements.length + ' objects'}><b>Layers</b><span className="timeline-hint">Bars show when each layer is on screen; <i aria-hidden="true">◆—◆</i><span className="visually-hidden">a line between two diamonds</span> marks its entrance. Drag to move, drag ends to trim. Hover a row to flash or lock it.</span></div>
      <div className="timeline-object-actions">
        <span className="timeline-insert">
          <ActionMenu label="Insert" disabled={serverReadOnly} items={[
            {label:'Text',onSelect:()=>addElement('text')},{label:'Shape',onSelect:()=>addElement('shape')},{label:'Polygon',onSelect:()=>addElement('polygon')},{label:'Filled path',onSelect:()=>addElement('filled-path')},{label:'SVG…',onSelect:()=>setSvgInput({})},
            {label:'Image',onSelect:()=>addElement('image'),divider:true},{label:'Video',onSelect:()=>addElement('video')},{label:'Motion path',onSelect:()=>addElement('path'),divider:true},
            {label:'Media library…',onSelect:openMedia,divider:true},
          ]} />
        </span>
        <Popover label="⋯" accessibleLabel="Timeline options" className="timeline-more" panelClassName="timeline-more-panel">
        <label className={`timeline-search ${timelineSearch ? 'has-query' : ''}`}>
          <span aria-hidden="true">⌕</span>
          <input
            type="search"
            value={timelineSearch}
            placeholder="Find names or text"
            aria-label="Search timeline element names and text content"
            onChange={(event) => setTimelineSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              jumpToTimelineMatch();
            }}
          />
          {timelineSearch && <output aria-live="polite">{timelineMatches.length}</output>}
        </label>

        <ActionMenu label="Object actions" items={[
          {label:'Jump to parent',onSelect:()=>selectedElement?.parentId&&selectElementFromCanvas(selectedElement.parentId),disabled:!selectedElement?.parentId},
          {label:'Group',onSelect:groupSelection,disabled:serverReadOnly||selectedIds.length<2},{label:'Ungroup',onSelect:ungroupSelection,disabled:serverReadOnly||!canUngroup},
          {label:'Forward',onSelect:()=>selectedElement&&moveLayer(selectedElement.id,'front'),disabled:serverReadOnly||!selectedElement,divider:true},{label:'Back',onSelect:()=>selectedElement&&moveLayer(selectedElement.id,'back'),disabled:serverReadOnly||!selectedElement},
          {label:'Convert type…',onSelect:()=>{setRightPane('inspector');setConvertOpen(true);},disabled:serverReadOnly||!selectedElement||selectedElement.kind==='group'},
          {label:'Duplicate object',onSelect:duplicateElement,disabled:serverReadOnly||!selectedElement,divider:true},{label:'Duplicate motion',onSelect:duplicateTransition,disabled:serverReadOnly||!selectedTransition||!transitionContext},
          {label:'Split clip at playhead',onSelect:splitSelectedMedia,disabled:serverReadOnly||!selectedElement||!isMediaClip(selectedElement)||selectedElement.locked||frame<=selectedElement.inFrame||frame>=selectedElement.outFrame},
          {label:'Detach Audio',onSelect:()=>void detachSelectedAudio(),disabled:serverReadOnly||!selectedElement?.videoAppearance||selectedElement.locked||audioBusy},
          {label:lanesShown(selectedElement)?'Hide animation lanes':'Show animation lanes',onSelect:()=>selectedElement&&toggleLanes(selectedElement.id),disabled:!selectedElement?.tracks.some(track=>track.segments.length),divider:true},
          {label:'Flash in preview',onSelect:()=>selectedElement&&flashElement(selectedElement.id),disabled:!selectedElement},
          {label:'Delete object',onSelect:deleteSelection,disabled:serverReadOnly||!selectedIds.length,divider:true},
        ]} />
      <div className="timeline-tools">
        <button className={'timeline-magnify-toggle '+(audioMagnifierOpen?'is-active':'')} aria-label="Magnify selected audio" aria-pressed={audioMagnifierOpen} disabled={!selectedElement||!isMediaClip(selectedElement)} onClick={()=>audioMagnifierOpen?closeAudioMagnifier():openAudioMagnifier()}>Audio</button>
        <button className={'timeline-magnify-toggle ' + (magnifierOpen ? 'is-active' : '')} aria-label="Magnify selected animation" aria-pressed={magnifierOpen} disabled={!composition.elements.some(element => element.tracks.some(track => track.segments.length))} onClick={toggleMagnifier}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m15 15 6 6" /></svg>Magnify</button>
        <button disabled={serverReadOnly} className={`timeline-snap-toggle ${timelineSnap ? 'is-active' : ''}`} aria-pressed={timelineSnap} title="Soft-snap transition edges to nearby boundaries and row drops" onClick={() => setTimelineSnap((value) => !value)}>Snap</button>
        <div className="timeline-zoom"><span>Zoom</span><button aria-label="Zoom timeline out" onClick={() => setTimelineZoom((value) => Math.max(1, value - 0.25))}>−</button><b>{Math.round(timelineZoom * 100)}%</b><button aria-label="Zoom timeline in" onClick={() => setTimelineZoom((value) => Math.min(3, value + 0.25))}>+</button></div>
      </div>
        </Popover>
      </div>
    </div>
    {audioMagnifierOpen && selectedElement && isMediaClip(selectedElement) && <AudioMagnifier ref={audioMagnifierRef} document={composition} element={selectedElement} frame={frame} disabled={serverReadOnly||server.projectBusy||playing||elementAncestry(composition,selectedElement).some(item=>item.locked)} busy={audioBusy} audition={audioAuditionId===selectedElement.id}
      onSeek={seek} onMix={changeAudioMix} onSourceStart={value=>updateSingle(selectedElement.id,element=>element.audioAppearance?{...element,audioAppearance:{...element.audioAppearance,sourceStartFrame:value}}:{...element,videoAppearance:{...element.videoAppearance!,sourceStartFrame:value}})}
      onSplit={splitSelectedMedia} onDetach={()=>void detachSelectedAudio()} onAudition={()=>setAudioAuditionId(current=>current===selectedElement.id?null:selectedElement.id)} onClose={closeAudioMagnifier}
      onEnable={()=>void enableSelectedAudio()}/>}
    <div ref={timelineScrollRef} className="timeline-scroll" hidden={audioMagnifierOpen || magnifierOpen && Boolean(transitionContext)} style={{ '--timeline-width': `${Math.round(timelineBase * timelineZoom)}px` } as CSSProperties} onScroll={event => {
      if (timelinePlayheadClipRef.current) timelinePlayheadClipRef.current.style.clipPath = `inset(0 0 0 ${event.currentTarget.scrollLeft}px)`;
    }}>
      <div className="timeline-content">
      <div className="timeline-ruler"><span aria-hidden="true" /><div data-time-track onClick={seekFromTrack} onPointerDown={event => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={event => { if (event.buttons & 1) seekFromTrack(event); }}>{rulerTicks(composition.duration, composition.fps, timelineBase * timelineZoom).map(({ frame: tick, label }) => <i key={tick} className={label === null ? 'is-minor' : undefined} style={{ left: `${tick / composition.duration * 100}%` }}>{label !== null && <b>{label}</b>}</i>)}<em ref={rulerPlayheadRef} data-time={(frame / composition.fps).toFixed(2)} style={{ transform: `translateX(${frame / composition.duration * Math.round(timelineBase * timelineZoom)}px)` }} /></div></div>
      {timelineRows.map(({ element, depth, position }) => {
        const selected = selectedIds.includes(element.id), collapsed = collapsedTimeline.has(element.id), group = element.kind === 'group';
        const hasChildren = rows.some(row => row.element.parentId === element.id), hasLanes = element.tracks.some(track => track.segments.length);
        // Groups fold their children; any other layer folds its property lanes, which start folded.
        const open = group ? !collapsed : lanesShown(element);
        const lanes = !lanesShown(element) ? [] : element.tracks.flatMap(track => track.segments.map(segment => ({ property: track.property, segment })));
        const rowHeight = layerRowHeight + lanes.length * 22, visibleRange = visibleRanges.get(element.id);
        const expandable = group ? hasChildren : hasLanes;
        const searchMatch = timelineSearch.trim() !== '' && timelineMatches.some(match => match.id === element.id);
        return <div key={element.id} data-element-row data-element-id={element.id} className={`timeline-object ${replacementPreviewIds.includes(element.id)?'is-ripple-target':''} ${selected ? 'is-expanded' : ''} ${transitionDropTargetId === element.id ? 'is-transition-target' : ''} ${searchMatch ? 'is-search-match' : ''} ${timelineSearch.trim() && !searchMatch ? 'is-search-muted' : ''}`}>
          <div className="timeline-summary-row" style={{ height: rowHeight }}>
            <div className={`timeline-layer-cell ${layerDrop?.id === element.id ? `is-drop-${layerDrop.position}` : ''}`} {...layerDragHandlers(element)}>
              <div className="timeline-layer-header" style={{ paddingLeft: 10 + depth * 16 }}>
                <button className="timeline-disclosure" disabled={!expandable} aria-label={(open ? 'Collapse ' : 'Expand ') + elementDisplayName(element.name) + ' timeline rows'} aria-expanded={open} onClick={() => group ? setCollapsedTimeline(current => { const next = new Set(current); if (next.has(element.id)) next.delete(element.id); else next.add(element.id); return next; }) : toggleLanes(element.id)}><svg viewBox="0 0 12 12" aria-hidden="true"><path d={open ? 'm2 4 4 4 4-4' : 'm4 2 4 4-4 4'} /></svg></button>
                <button disabled={serverReadOnly} className={'timeline-eye ' + (element.visible ? '' : 'is-muted')} title={element.visible ? 'Hide in preview' : 'Show in preview'} aria-label={`${element.visible ? 'Hide' : 'Show'} ${elementDisplayName(element.name)} in preview`} onClick={() => updateSingle(element.id, item => ({ ...item, visible: !item.visible }))}><svg viewBox="0 0 20 16" aria-hidden="true"><path d="M1 8s3-6 9-6 9 6 9 6-3 6-9 6-9-6-9-6Z" /><circle cx="10" cy="8" r="2.5" />{!element.visible && <path d="m2 1 16 14" />}</svg></button>
                <button className="timeline-layer-select" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" onClick={event => selectElement(element.id, event.shiftKey || event.ctrlKey || event.metaKey)} onKeyDown={event => {
                  if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                  event.preventDefault(); moveLayer(element.id, event.key === 'ArrowUp' ? 'front' : 'back');
                }}><i>{elementIcon(element.kind)}</i><span>{elementDisplayName(element.name)}</span><small title={`Layer position ${position}`}>L{position}</small></button>
                <button className="timeline-flash" title="Flash this object in the preview" aria-label={`Flash ${elementDisplayName(element.name)} in preview`} onClick={() => flashElement(element.id)}><svg viewBox="0 0 16 20" aria-hidden="true"><path d="M9 1 2 11h5l-1 8 8-11H9z" /></svg></button>
                <button disabled={serverReadOnly} className={element.locked ? 'is-active' : ''} title={element.locked ? 'Unlock object' : 'Lock object'} aria-label={`${element.locked ? 'Unlock' : 'Lock'} ${elementDisplayName(element.name)}`} onClick={() => updateSingle(element.id, item => ({ ...item, locked: !item.locked }))}><svg viewBox="0 0 16 20" aria-hidden="true"><rect x="3" y="9" width="10" height="9" rx="1" /><path d={element.locked ? 'M5 9V6a3 3 0 0 1 6 0v3' : 'M5 9V6a3 3 0 0 1 6 0'} /></svg></button>
              </div>
              <div className="timeline-property-labels">{lanes.map(({ property, segment }) => <button key={segment.id} style={{ paddingLeft: 44 + depth * 16, "--branch-offset": 28 + depth * 16 + "px" } as CSSProperties} onClick={() => { selectElement(element.id); setSelectedTransition({ elementId: element.id, property, segmentId: segment.id }); setMotionProperty(property); }}><i style={{ background: propertyMetadata(property).colour }} /><span>{animationLabel(property, element)}</span></button>)}</div>
            </div>
            <div className="timeline-track object-track-sheet" data-time-track>
              {visibleRange && <ActiveRangeBar element={element} duration={composition.duration} fps={composition.fps} range={visibleRange} disabled={serverReadOnly || server.projectBusy || playing || isMediaClip(element) || elementAncestry(composition, element).some(item => item.locked)} actions={rangeBarActions} />}
              <div className="object-time-header" onClick={event => { selectElement(element.id); seekFromTrack(event); }} />
              {isMediaClip(element) && <MediaClipBar document={composition} element={element} disabled={serverReadOnly||server.projectBusy||playing||elementAncestry(composition,element).some(item=>item.locked)} onSelect={()=>selectElement(element.id)} onChange={next=>commitContinuous(`media:${element.id}:range`,next)} onEnd={()=>endContinuous(`media:${element.id}:range`)} onMagnify={()=>{selectElement(element.id);setMagnifierOpen(false);setSelectedTransition(null);setAudioMagnifierOpen(true);}}/>}
              {lanes.map(({ property, segment }, index) => {
                const selection: SelectedTransition = { elementId: element.id, property, segmentId: segment.id };
                return <div key={segment.id} className="property-lane" style={{ top: layerRowHeight + index * 22 }} onClick={seekFromTrack}><AnimationBar element={element} property={property} segment={segment} range={{ start: 0, end: composition.duration }} selected={selectedTransition?.elementId === element.id && selectedTransition.segmentId === segment.id} dormant={transitionOutsideRange(activeRangeForElement(composition, element), segment, composition.duration)} disabled={serverReadOnly || element.locked} handlers={animationHandlers(selection)} /></div>;
              })}
            </div>
          </div>
        </div>;
      })}
      <div ref={timelinePlayheadClipRef} className="timeline-playhead" aria-hidden="true"><em ref={timelinePlayheadRef} style={{ transform: `translateX(${frame / composition.duration * Math.round(timelineBase * timelineZoom)}px)` }} /></div>
      <div className="timeline-stack-end"><span>Back of stack</span></div>
      </div>
    </div>
    {magnifierOpen && transitionContext && selectedTransition && <TimelineMagnifier ref={magnifierRef} key={selectedTransition.elementId + ':' + selectedTransition.segmentId} element={transitionContext.element} property={selectedTransition.property} segment={transitionContext.segment} duration={composition.duration} fps={composition.fps} frame={frame} disabled={serverReadOnly || transitionContext.element.locked} handlers={animationHandlers(selectedTransition)} onSeek={seek} onEasingChange={easing => editTransition(`transition:${selectedTransition.segmentId}:curve`, selectedTransition, segment => ({ ...segment, easing }))} onCurveChange={curve => editTransition('transition:' + selectedTransition.segmentId + ':curve', selectedTransition, segment => ({ ...segment, curve, easing: undefined }))} onCurveEnd={() => endContinuous('transition:' + selectedTransition.segmentId + ':curve')} onShowInspector={showAnimationInInspector} onClose={() => { setMagnifierOpen(false); requestAnimationFrame(() => focusTimelineTool('Magnify selected animation')); }} />}
  </section>
  );
};
