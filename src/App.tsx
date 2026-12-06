import { lazy, Profiler, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type MutableRefObject, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { Player } from '@remotion/player';
import type { PlayerRef } from '@remotion/player';
import { AnimationBar, AnimationSpeedEditor, EasingPreset, TimelineMagnifier, animationLabel, type AnimationHandlers, type AnimationSpeedHandle, type TimelineMagnifierHandle } from './editor/TimelineAnimation';
import { DocumentRenderer, DocumentPreview } from './editor/DocumentRenderer';
import { NumericInput } from './editor/NumericInput';
import { TypographyControls } from './editor/TypographyControls';
import { validateDocument } from './shared/documentValidation';
import { usePreviewRecovery } from './editor/usePreviewRecovery';
import { PerspectiveControls } from './editor/PerspectiveControls';
import { FocusedPerspectiveEditor, localPlaneDocument } from './editor/FocusedPerspectiveEditor';
import { PreviewFit } from './editor/PreviewFit';
import { MenuSelect } from './editor/MenuSelect';
import { PREVIEW_PLAYBACK_RATES, Transport, type PreviewPlaybackRate } from './editor/Transport';
import { FocusedPathEditor } from './editor/FocusedPathEditor';
import { FocusedMotionEditor } from './editor/FocusedMotionEditor';
import { hasMotionPath } from './editor/motionTrail';
import { movePathNode, pathNodes } from './editor/pathGeometry';
import type { FilledPathSegment } from './editor/document';
import { FocusedPolygonEditor } from './editor/FocusedPolygonEditor';
import { DraftInput } from './editor/DraftInput';

const inArtifact = Boolean((globalThis as { __eddyArtifact?: boolean }).__eddyArtifact);
import { FocusedMaskEditor } from './editor/FocusedMaskEditor';
import { SvgImportDialog } from './editor/SvgImportDialog';
import { elementsFromSvg, replacePolygonFromSvg } from './editor/svgGeometry';
import { makeAudioAppearance } from './editor/document';
import { mediaKind, replaceElementMedia, type EditorMediaContext } from './editor/mediaActions';
import { clipAudio, detachVideoAudio, editMediaClip, enableCompositionAudio, isMediaClip, rippleReplacement, splitMediaClip, withClipAudio } from './editor/mediaClips';
import { extractVideoAudio, inspectMedia } from './editor/audioMedia';
import { AudioMagnifier, type AudioMagnifierHandle } from './editor/AudioMagnifier';
import { SoundList } from './editor/SoundList';
import { MediaClipBar } from './editor/MediaClipBar';
import { ActionMenu } from './editor/ActionMenu';
import { ReframeCanvas } from './editor/ReframeCanvas';
import { TransitionPreview, type TransitionPreviewMode } from './editor/TransitionPreview';
import { polygonPointsError } from './editor/polygonGeometry';
import { canFitContentSize, contentSize, fitContentToSize } from './editor/contentSize';
import type { PolygonEditing } from './editor/PolygonPointEditor';
import type {
  AnimatableProperty,
  CompositionDocument,
  CompositionElement,
  PolygonPoint,
  SelectedTransition,
  TransitionSegment,
} from './editor/document';
import {
  activeRangeForElement,
  authorTransition,
  transitionOutsideRange,
  descendantIds,
  duplicateElementTree,
  documentValue,
  editorValue,
  findSegment,
  formatProperty,
  getElement,
  makeBase,
  makeLinearMask, makeRadialMask, maskProperties,
  canPerspectiveElement, isPerspectiveProperty, resetPerspective,
  canMaskElement,
  defaultProperty,
  isMaskProperty,
  maskPropertyFields,
  setPropertyDefault,
  makeTransition,
  propertyMeta, propertyMetadata, effectMeta, effectProperty, effectProperties, effectForProperty, isEffectProperty, canEffectElement, makeEffect, addEffect, reorderEffect, removeEffect, cloneElementEffects, BLEND_MODES, canBlendElement, type BlendMode,
  resolveElementPosition,
  resolveProperty,
  updateElement,
  updateElements,
  updateSegment,
} from './editor/document';
import {
  previewChannelName,
  savePreviewState,
  type PreviewMessage,
  type PreviewState,
} from './editor/previewChannel';
import { isCanvasVisibilityEligible } from './editor/visibility';
import { markDiagnostic, setDiagnosticGauge } from './editor/diagnostics';
import { useEditorHistory } from './editor/useEditorHistory';
import { normaliseImageSourceInput, resolveImageSource } from './editor/imageSource';
import { packAssets, portableBlob } from './editor/portableAssets';
import { createProjectSnapshot, projectSnapshotFilename } from './editor/projectStorage';
import {
  elementDisplayName,
  elementIcon,
  elementAncestry,
  canvasSelectionTarget,
  getCompositionVisualBoundsAsync,
  getCompositionVisualBoundsKey,
  timelineVisibleRange,
  layerRows,
  reorderLayer as reorderDocumentLayer,
  setLayerPosition,
  resizedComposition,
} from './editor/editorViewModel';

const playbackRateStorageKey = 'eddy.preview-playback-rate.v1';
const DEFAULT_PREVIEW_PLAYBACK_RATE: PreviewPlaybackRate = 1;
const DETACHED_SYNC_INTERVAL_MS = 2000;

const detachedPreviewRuntime: { popup: Window | null; sessionId: string | null } = {
  popup: null,
  sessionId: null,
};

const readPreviewPlaybackRate = (): PreviewPlaybackRate => {
  try {
    const stored = localStorage.getItem(playbackRateStorageKey);
    const value = Number(stored);
    if (stored && PREVIEW_PLAYBACK_RATES.includes(value as PreviewPlaybackRate)) return value as PreviewPlaybackRate;
  } catch { /* Browser preferences are optional. */ }
  return DEFAULT_PREVIEW_PLAYBACK_RATE;
};

const recordTimelineRender = () => markDiagnostic('timelineRenders');


import type { ConvertibleKind, EditorPreviewHandle, EditorServerProps, SaveState, SaveStateKind, ServerWorkspace } from './editor/editorTypes';
import type { HistoryUpdate } from './editor/useEditorHistory';
import { ProjectSettings } from './editor/ProjectSettings';
import { SelectionPanel } from './editor/SelectionPanel';
import { LayerRows, focusTimelineTool } from './editor/LayerRows';
import { EditorShell } from './editor/EditorShell';
import { Popover } from './editor/Popover';
import { EditorDialog } from './editor/EditorDialog';
import { AppMenu, followLink } from './editor/AppMenu';
import { ColourField, ImageElementPreview, ImageSourceField, NumberField, ShapeElementPreview, TextContentField } from './editor/InspectorFields';
const ScriptPanel = lazy(() => import('./sites/ScriptPanel').then(module => ({ default: module.ScriptPanel })));
const Takes = lazy(() => import('./sites/Takes').then(module => ({ default: module.Takes })));
const ModelDefaults = lazy(() => import('./sites/ModelDefaults').then(module => ({ default: module.ModelDefaults })));

export type { EditorPreviewHandle, ServerWorkspace } from './editor/editorTypes';


export const App = ({ workspaceId, server, activity, previewHandle, viewKey }: { workspaceId: string; server: EditorServerProps; activity?: ReactNode; previewHandle?: MutableRefObject<EditorPreviewHandle | null>; viewKey?: string }) => {
  markDiagnostic('appRenders');
  const serverReadOnly = server.readOnly;
  const {
    value: composition,
    commit: historyCommit,
    commitContinuous: historyCommitContinuous,
    endContinuous: historyEndContinuous,
    undo: historyUndo,
    redo: historyRedo,
    reset: historyReset,
    canUndo: historyCanUndo,
    canRedo: historyCanRedo,
  } = useEditorHistory<CompositionDocument>(server.initialWorkspace.document);
  const canonicalProjectTitle = composition.name;
  const serverRevisionRef = useRef(server.initialWorkspace.workspaceRevision ?? 0);
  const savedDocumentRef = useRef(server.initialWorkspace.document);
  const hasPendingSaveRef = useRef(false);
  const blockedSavesRef = useRef(false);
  const saveSequenceRef = useRef(0);
  const [saveAttempt, setSaveAttempt] = useState(0);
  const [recoveryUnavailable, setRecoveryUnavailable] = useState(false);
  const saveQueueRef = useRef(Promise.resolve());
  const saveContextRef = useRef(0);
  useLayoutEffect(() => {
    saveContextRef.current++;
    return () => { saveContextRef.current++; };
  }, [workspaceId, viewKey]);
  const [saveState, setSaveState] = useState<SaveState>({ kind: 'saved', label: server.readOnly ? 'Read only' : 'Saved' });
  const [saveConflict, setSaveConflict] = useState<{ currentRevision: number; document: CompositionDocument } | null>(null);
  const serverUserId = server.userId;
  const displayedKey = useRef(viewKey);
  const changingView = displayedKey.current !== viewKey;
  useLayoutEffect(() => {
    if (displayedKey.current === viewKey) return;
    displayedKey.current = viewKey;
    historyReset(server.initialWorkspace.document);
    savedDocumentRef.current = server.initialWorkspace.document;
    serverRevisionRef.current = server.initialWorkspace.workspaceRevision;
    hasPendingSaveRef.current = false;
    blockedSavesRef.current = false;
    setSaveConflict(null);
    setSaveState({ kind: 'saved', label: serverReadOnly ? 'Read only' : 'Saved' });
    setSelectedIds([]); setSelectedTransition(null);
    setReframeMode(false);
  }, [viewKey]);
  const commit = useCallback<typeof historyCommit>((update) => {
    if (!serverReadOnly) historyCommit(update);
  }, [historyCommit, serverReadOnly]);
  const commitContinuous = useCallback<typeof historyCommitContinuous>((key, update) => {
    if (!serverReadOnly) historyCommitContinuous(key, update);
  }, [historyCommitContinuous, serverReadOnly]);
  const endContinuous = useCallback<typeof historyEndContinuous>((key) => {
    if (!serverReadOnly) historyEndContinuous(key);
  }, [historyEndContinuous, serverReadOnly]);
  const undo = useCallback(() => { if (!serverReadOnly) historyUndo(); }, [historyUndo, serverReadOnly]);
  const redo = useCallback(() => { if (!serverReadOnly) historyRedo(); }, [historyRedo, serverReadOnly]);
  const canUndo = !serverReadOnly && historyCanUndo;
  const canRedo = !serverReadOnly && historyCanRedo;
  const [projectDataNotice, setProjectDataNotice] = useState<{ tone: 'info' | 'success' | 'error'; message: string } | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedTransition, setSelectedTransition] = useState<SelectedTransition | null>(null);
  const [transitionError, setTransitionError] = useState('');
  const [pathEditId, setPathEditId] = useState<string | null>(null);
  const [motionEditId, setMotionEditId] = useState<string | null>(null), [motionKey, setMotionKey] = useState(0);
  const [selectedPathNode, setSelectedPathNode] = useState(0);
  const [polygonEditId, setPolygonEditId] = useState<string | null>(null);
  const [maskEditId, setMaskEditId] = useState<string | null>(null);
  const [perspectiveEditId,setPerspectiveEditId]=useState<string|null>(null);
  const [perspectiveContentsId,setPerspectiveContentsId]=useState<string|null>(null);
  const [selectedPolygonPoint, setSelectedPolygonPoint] = useState(0);
  const [polygonError, setPolygonError] = useState('');
  const [svgInput, setSvgInput] = useState<{elementId?:string}|null>(null);
  const [motionProperty, setMotionProperty] = useState<AnimatableProperty>('opacity');
  const [transitionPreviewMode, setTransitionPreviewMode] = useState<TransitionPreviewMode>('isolated');
  const [transitionPreviewRate, setTransitionPreviewRate] = useState(1);
  const [rightPane, setRightPane] = useState<'inspector' | 'layers'>('inspector');
  // Dialogs that replaced the left rail's panes. Their content stays mounted while closed.
  const [dialog, setDialog] = useState<'versions' | 'media' | 'audio' | 'models' | null>(null);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  // Takes (every take of the project's round) or Tweak (this editor). The editor stays mounted under Takes.
  const [view, setView] = useState<'takes' | 'tweak'>(server.initialView ?? 'tweak');
  // Audio & speech loads on first open and then stays mounted, as the Script pane did.
  const [audioLoaded, setAudioLoaded] = useState(false);
  const [canvasZoom, setCanvasZoom] = useState('fit');
  const [reframeMode, setReframeMode] = useState(false);
  const [centreWorking, setCentreWorking] = useState(false);
  const [fittingSize, setFittingSize] = useState(false);
  const centreControllerRef = useRef<AbortController | null>(null);
  const [reframeGeometry, setReframeGeometry] = useState<{
    key: string;
    bounds: { left: number; top: number; right: number; bottom: number };
    guide: { x: number; y: number };
  } | null>(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [previewPlaybackRate, setPreviewPlaybackRate] = useState<PreviewPlaybackRate>(readPreviewPlaybackRate);
  const [detached, setDetached] = useState(() => Boolean(detachedPreviewRuntime.popup && !detachedPreviewRuntime.popup.closed && detachedPreviewRuntime.sessionId));
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [timelineSnap, setTimelineSnap] = useState(false);
  const [magnifierOpen, setMagnifierOpen] = useState(false);
  const [audioMagnifierOpen, setAudioMagnifierOpen] = useState(false);
  const [audioAuditionId, setAudioAuditionId] = useState<string | null>(null);
  const [audioBusy, setAudioBusy] = useState(false);
  const [replacementPreviewIds, setReplacementPreviewIds] = useState<string[]>([]);
  const audioMagnifierRef = useRef<AudioMagnifierHandle>(null);
  const audioOperation = useRef<AbortController | null>(null);
  const audioAuditionIdRef = useRef(audioAuditionId); audioAuditionIdRef.current=audioAuditionId;
  const [collapsedTimeline, setCollapsedTimeline] = useState<Set<string>>(() => new Set());
  const magnifierRef = useRef<TimelineMagnifierHandle>(null);
  const inspectorSpeedRef = useRef<AnimationSpeedHandle>(null);
  const [timelineSearch, setTimelineSearch] = useState('');
  const [timelineSearchCursor, setTimelineSearchCursor] = useState(-1);
  const [convertOpen, setConvertOpen] = useState(false);
  const [transitionDropTargetId, setTransitionDropTargetId] = useState<string | null>(null);
  const [draggedLayerId, setDraggedLayerId] = useState<string | null>(null);
  const [layerDrop, setLayerDrop] = useState<{ id: string; position: 'before' | 'after' } | null>(null);
  const playerRef = useRef<PlayerRef>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<Window | null>(detachedPreviewRuntime.popup);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  // At zoom 1 the timeline fits its panel: the track's base width is the space beside the label column, measured.
  const [timelineBase, setTimelineBase] = useState(900);
  useLayoutEffect(() => {
    const scroll = timelineScrollRef.current; if (!scroll) return;
    const measure = () => {
      const style = getComputedStyle(scroll), label = parseFloat(style.getPropertyValue('--timeline-label-width')) || 0, end = parseFloat(style.getPropertyValue('--timeline-end-space')) || 0;
      const width = Math.floor(scroll.clientWidth - label - end); if (width > 0) setTimelineBase(Math.max(240, width));
    };
    measure(); const observer = new ResizeObserver(measure); observer.observe(scroll); return () => observer.disconnect();
  }, []);
  const timelinePlayheadRef = useRef<HTMLElement | null>(null);
  const timelinePlayheadClipRef = useRef<HTMLDivElement | null>(null);
  const rulerPlayheadRef = useRef<HTMLElement | null>(null);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const compositionRef = useRef(composition);
  const currentCommit = useRef(commit);
  currentCommit.current = commit;
  const highlightedIdRef = useRef(highlightedId);
  const frameRef = useRef(frame);
  const frameSampledAtRef = useRef(Date.now());
  const committedFrameRef = useRef(frame);
  const playingRef = useRef(playing);
  const previewPlaybackRateRef = useRef(previewPlaybackRate);
  const detachedSessionIdRef = useRef<string | null>(detachedPreviewRuntime.sessionId);
  const transportFrameRef = useRef<HTMLInputElement | null>(null);
  const transportTimeRef = useRef<HTMLInputElement | null>(null);
  const transportScrubberRef = useRef<HTMLInputElement | null>(null);
  const scrubberDraggingRef = useRef(false);
  const pendingScrubberFrameRef = useRef<number | null>(null);
  const scrubberSeekAnimationFrameRef = useRef<number | null>(null);
  const suppressNextDetachedPlayingMessageRef = useRef(false);
  const suppressNextDetachedSeekMessageRef = useRef(false);
  const timelineDragRef = useRef<{
    selection: SelectedTransition;
    mode: 'start' | 'end' | 'move';
    originX: number;
    originY: number;
    trackWidth: number;
    timeSpan: number;
    allowRowDrop: boolean;
    start: number;
    end: number;
    moved: boolean;
    targetElementId: string | null;
  } | null>(null);
  const suppressTimelineClick = useRef(false);
  committedFrameRef.current = frame;
  compositionRef.current = composition;
  const previewRecovery = usePreviewRecovery(playerRef, composition, frame);
  highlightedIdRef.current = highlightedId;
  const paintPlaybackFrame = useCallback((next: number) => {
    markDiagnostic('transportFramePaints');
    if (transportFrameRef.current && document.activeElement !== transportFrameRef.current) transportFrameRef.current.value = String(next);
    if (transportTimeRef.current && document.activeElement !== transportTimeRef.current) transportTimeRef.current.value = (next / composition.fps).toFixed(2);
    if (transportScrubberRef.current) transportScrubberRef.current.value = String(next);
    const transform = `translateX(${next / composition.duration * Math.round(timelineBase * timelineZoom)}px)`;
    if (timelinePlayheadRef.current) timelinePlayheadRef.current.style.transform = transform;
    if (rulerPlayheadRef.current) { rulerPlayheadRef.current.style.transform = transform; rulerPlayheadRef.current.dataset.time = (next / composition.fps).toFixed(2); }
    magnifierRef.current?.paintFrame(next);
    audioMagnifierRef.current?.paintFrame(next);
    inspectorSpeedRef.current?.paintFrame(next);
  }, [composition.duration, composition.fps, timelineZoom, timelineBase]);
  const updateFrame = useCallback((next: number) => {
    frameRef.current = next;
    markDiagnostic('playerSeekRequests');
    playerRef.current?.seekTo(next);
    setFrame(next);
    paintPlaybackFrame(next);
  }, [paintPlaybackFrame]);
  const startPlayback = useCallback(() => {
    if (reframeMode) return;
    let start = frameRef.current;
    if (start >= composition.duration - 1) {
      start = 0;
      updateFrame(0);
    }
    frameRef.current = start;
    frameSampledAtRef.current = Date.now();
    playingRef.current = true;
    setPlaying(true);
    playerRef.current?.play();
  }, [composition.duration, reframeMode, updateFrame]);
  const pausePlayback = useCallback(() => {
    playerRef.current?.pause();
    const exact = Math.max(0, Math.min(composition.duration - 1, playerRef.current?.getCurrentFrame() ?? frameRef.current));
    playingRef.current = false;
    setPlaying(false);
    frameRef.current = exact;
    setFrame(exact);
    paintPlaybackFrame(exact);
  }, [composition.duration, paintPlaybackFrame, reframeMode]);
  const detachedActionsRef = useRef({ pausePlayback, startPlayback, updateFrame, paintPlaybackFrame });
  detachedActionsRef.current = { pausePlayback, startPlayback, updateFrame, paintPlaybackFrame };
  const rows = useMemo(() => layerRows(composition), [composition]);
  const timelineMatches = useMemo(() => {
    const query = timelineSearch.trim().toLocaleLowerCase();
    if (!query) return [];
    return rows
      .map(({ element }) => element)
      .filter((element) => `${elementDisplayName(element.name)}\n${element.text ?? ''}`.toLocaleLowerCase().includes(query));
  }, [rows, timelineSearch]);
  const timelineRows = useMemo(() => layerRows(composition, collapsedTimeline), [composition, collapsedTimeline]);
  const visibleRanges = useMemo(() => new Map(composition.elements.map(element => [element.id, timelineVisibleRange(composition, element)])), [composition]);
  useEffect(() => { setMagnifierOpen(false); setAudioMagnifierOpen(false); setAudioAuditionId(null); setCollapsedTimeline(new Set()); return () => audioOperation.current?.abort(); }, [viewKey]);
  const reframeKey = reframeMode ? getCompositionVisualBoundsKey(composition, true) : '';
  useEffect(() => {
    if (!reframeMode) return;
    const controller = new AbortController();
    void (async () => {
      const bounds = await getCompositionVisualBoundsAsync(composition, controller.signal, true);
      const guideBounds = bounds && await getCompositionVisualBoundsAsync(composition, controller.signal);
      if (bounds && guideBounds && !controller.signal.aborted) setReframeGeometry({
        key: reframeKey, bounds,
        guide: { x: (guideBounds.left + guideBounds.right) / 2, y: (guideBounds.top + guideBounds.bottom) / 2 },
      });
    })().catch(error => {
      if (!controller.signal.aborted) { setProjectDataNotice({ tone: 'error', message: `Reframe bounds failed: ${String(error)}` }); setReframeMode(false); }
    });
    return () => controller.abort();
  }, [reframeMode, reframeKey]);
  useEffect(() => () => centreControllerRef.current?.abort(), [composition]);
  const selectedElement = selectedIds.length === 1 ? getElement(composition, selectedIds[0]) : undefined;
  const audioAuthority=useRef({document:composition,id:selectedElement?.id,readOnly:serverReadOnly,busy:server.projectBusy});audioAuthority.current={document:composition,id:selectedElement?.id,readOnly:serverReadOnly,busy:server.projectBusy};
  useEffect(() => { setAudioAuditionId(null); if (!selectedElement || !isMediaClip(selectedElement)) setAudioMagnifierOpen(false); }, [selectedElement?.id]);
  useEffect(() => { setMaskEditId(null); }, [selectedElement?.id, selectedElement?.kind, selectedElement?.locked, selectedElement?.mask?.type, viewKey, serverReadOnly]);
  useEffect(() => { if (isMaskProperty(motionProperty) && (!selectedElement || !maskProperties(selectedElement).includes(motionProperty))) setMotionProperty('opacity'); }, [selectedElement?.id, selectedElement?.mask?.type, motionProperty]);
  useEffect(()=>{if(isPerspectiveProperty(motionProperty)&&!selectedElement?.perspective)setMotionProperty('opacity');},[selectedElement?.id,selectedElement?.perspective,motionProperty]);
  useEffect(() => { if (isEffectProperty(motionProperty) && (!selectedElement || !effectForProperty(selectedElement, motionProperty))) setMotionProperty('opacity'); }, [selectedElement, motionProperty]);
  const maskEditing = maskEditId === selectedElement?.id && selectedElement?.mask && selectedElement.mask.type !== 'none' && !selectedElement.locked && !serverReadOnly;
  const finishMask = () => { if (maskEditId) endContinuous(`mask:${maskEditId}:geometry`); setMaskEditId(null); requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[aria-label="Edit mask on canvas"]')?.focus()); };
  useEffect(() => { setPathEditId(null); setSelectedPathNode(0); }, [selectedElement?.id, selectedElement?.kind, selectedElement?.locked, viewKey, serverReadOnly]);
  useEffect(() => { setMotionEditId(null); setMotionKey(0); }, [selectedElement?.id, selectedElement?.locked, viewKey, serverReadOnly]);
  // The motion path: X and Y animation edited as one route on the canvas.
  const motionEditing = motionEditId === selectedElement?.id && !!selectedElement && hasMotionPath(selectedElement) && !selectedElement.locked && !serverReadOnly;
  const finishMotion = () => { if (motionEditId) endContinuous(`motion:${motionEditId}:path`); setMotionEditId(null); requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[aria-label="Edit motion path"]')?.focus()); };
  useEffect(() => {
    if (!motionEditing) return;
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); finishMotion(); } };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [motionEditing, motionEditId]);
  const pathEditing = pathEditId === selectedElement?.id && selectedElement?.kind === 'filled-path' && !selectedElement.locked && !serverReadOnly;
  const editablePathNodes = selectedElement?.segments ? pathNodes(selectedElement.segments) : [];
  const pathNodeIndex = Math.min(selectedPathNode, Math.max(0, editablePathNodes.length-1));
  const changePathSegments = (segments:FilledPathSegment[]) => {
    if(!pathEditing || !selectedElement || !segments.every(s=>s.type==='close'||[s.x,s.y,...(s.type==='cubic'?[s.c1x,s.c1y,s.c2x,s.c2y]:[])].every(Number.isFinite)))return;
    commitContinuous(`path:${selectedElement.id}:nodes`,current=>updateElement(current,selectedElement.id,e=>({...e,segments})));
  };
  const finishPath = () => { if(pathEditId)endContinuous(`path:${pathEditId}:nodes`);setPathEditId(null);requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>('[aria-label="Edit path nodes"]')?.focus()); };
  useEffect(()=>{
    if(!pathEditing)return;
    const key=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();if(pathEditId)endContinuous(`path:${pathEditId}:nodes`);setPathEditId(null);}};
    window.addEventListener('keydown',key);
    requestAnimationFrame(()=>document.querySelector('.path-node-controls')?.scrollIntoView({block:'nearest'}));
    return()=>window.removeEventListener('keydown',key);
  },[pathEditing,pathEditId,endContinuous]);
  const selectedLayerPosition = rows.find(row => row.element.id === selectedElement?.id)?.position ?? 1;
  const selectedLayerCount = selectedElement ? composition.elements.filter(element => element.parentId === selectedElement.parentId).length : 0;
  useEffect(() => { setTransitionError(''); }, [selectedTransition?.elementId, selectedTransition?.segmentId, viewKey]);
  const editTransition = (key: string, selection: SelectedTransition, updater: (segment: TransitionSegment) => TransitionSegment) => {
    if (serverReadOnly || findSegment(compositionRef.current, selection)?.element.locked) return;
    try {
      const next = updateSegment(compositionRef.current, selection, updater);
      validateDocument(next);
      setTransitionError('');
      commitContinuous(key, next);
    } catch (error) {
      setTransitionError(`${error instanceof Error ? error.message : 'Invalid transition.'} Edit was not applied.`);
    }
  };
  useEffect(() => {
    if (polygonEditId === null) return;
    setPolygonEditId(null); setSelectedPolygonPoint(0); setPolygonError('');
  }, [selectedElement?.id, selectedElement?.kind, selectedElement?.locked, viewKey, serverReadOnly]);
  const polygonPointIndex = Math.min(selectedPolygonPoint, Math.max(0, (selectedElement?.points?.length ?? 1) - 1));
  const changePolygonPoints = useCallback((points: PolygonPoint[]) => {
    const element = getElement(compositionRef.current, polygonEditId ?? undefined);
    if (!element || element.kind !== 'polygon' || element.locked || serverReadOnly) return;
    const error = polygonPointsError(points);
    if (error) { setPolygonError(error); return; }
    setPolygonError('');
    if (points.length === element.points?.length && points.every((p,i) => p.x === element.points![i].x && p.y === element.points![i].y)) return;
    commitContinuous(`polygon:${element.id}:points`, current => updateElement(current, element.id, item => ({ ...item, points })));
  }, [polygonEditId, commitContinuous, serverReadOnly]);
  const polygonEditing = useMemo<PolygonEditing | undefined>(() => polygonEditId && selectedElement?.id === polygonEditId && !selectedElement.locked && !serverReadOnly ? {
    elementId: polygonEditId, selectedPoint: polygonPointIndex, onSelectPoint: setSelectedPolygonPoint,
    onChangePoints: changePolygonPoints, onChangeEnd: () => endContinuous(`polygon:${polygonEditId}:points`), onError: setPolygonError,
  } : undefined, [polygonEditId, selectedElement?.id, selectedElement?.locked, serverReadOnly, polygonPointIndex, changePolygonPoints, endContinuous]);
  useEffect(() => { if (polygonEditId) setRightPane('inspector'); }, [polygonEditId]);
  useEffect(()=>{if(perspectiveEditId && (serverReadOnly||selectedIds.length!==1||selectedIds[0]!==perspectiveEditId||getElement(composition,perspectiveEditId)?.locked||!getElement(composition,perspectiveEditId)?.perspective?.enabled)){endContinuous(`perspective:${perspectiveEditId}:geometry`);setPerspectiveEditId(null);}if(perspectiveContentsId&&!getElement(composition,perspectiveContentsId))setPerspectiveContentsId(null);},[selectedIds,perspectiveEditId,perspectiveContentsId,composition,serverReadOnly]);
  useEffect(()=>{if(!perspectiveEditId&&!perspectiveContentsId)return;const key=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();if(perspectiveEditId)endContinuous(`perspective:${perspectiveEditId}:geometry`);setPerspectiveEditId(null);setPerspectiveContentsId(null);}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[perspectiveEditId,perspectiveContentsId]);
  useEffect(()=>{if(maskEditId||pathEditId||polygonEditId||perspectiveEditId||perspectiveContentsId||reframeMode){setMotionEditId(null);}},[maskEditId,pathEditId,polygonEditId,perspectiveEditId,perspectiveContentsId,reframeMode]);
  useEffect(()=>{if(maskEditId||pathEditId||polygonEditId||motionEditId||reframeMode){if(perspectiveEditId)endContinuous(`perspective:${perspectiveEditId}:geometry`);setPerspectiveEditId(null);setPerspectiveContentsId(null);}},[maskEditId,pathEditId,polygonEditId,motionEditId,reframeMode]);
  useEffect(() => { if (selectedTransition) setRightPane('inspector'); }, [selectedTransition?.segmentId]);
  const finishPolygon = () => { if (polygonEditId) endContinuous(`polygon:${polygonEditId}:points`); setPolygonEditId(null); };
  const toggleMotionPath = () => {
    if (motionEditing) { finishMotion(); return; }
    if (!selectedElement) return;
    pausePlayback(); setReframeMode(false); finishPolygon();
    if (maskEditId) { endContinuous(`mask:${maskEditId}:geometry`); setMaskEditId(null); }
    if (pathEditId) { endContinuous(`path:${pathEditId}:nodes`); setPathEditId(null); }
    if (perspectiveEditId) endContinuous(`perspective:${perspectiveEditId}:geometry`);
    setPerspectiveEditId(null); setPerspectiveContentsId(null);
    setMotionEditId(selectedElement.id); setMotionKey(0);
  };
  useEffect(() => {
    if (!polygonEditing || !selectedElement?.points) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') { event.preventDefault(); endContinuous(`polygon:${polygonEditing.elementId}:points`); setPolygonEditId(null); return; }
      if (event.target instanceof Element && event.target.closest('input,textarea,select,button,[contenteditable],[data-polygon-editor]')) return;
      const delta = ({ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]} as Record<string,number[]>)[event.key];
      if (!delta) return;
      event.preventDefault(); const step = event.shiftKey ? 10 : 1;
      polygonEditing.onChangePoints(selectedElement.points!.map((point,i) => i === polygonPointIndex ? {x:point.x+delta[0]*step,y:point.y+delta[1]*step} : point));
    };
    const end = (event: KeyboardEvent) => { if (event.key.startsWith('Arrow') && !(event.target instanceof Element && event.target.closest('input,textarea,select,button,[contenteditable]'))) polygonEditing.onChangeEnd(); };
    window.addEventListener('keydown',key); window.addEventListener('keyup',end);
    return () => {window.removeEventListener('keydown',key);window.removeEventListener('keyup',end);};
  }, [polygonEditing, selectedElement?.points, polygonPointIndex, endContinuous]);
  const reorderPolygonPoint = (direction: number) => {
    if (!selectedElement?.points) return;
    const next = polygonPointIndex + direction;
    if (next < 0 || next >= selectedElement.points.length) return;
    const points = [...selectedElement.points];
    [points[next],points[polygonPointIndex]] = [points[polygonPointIndex],points[next]];
    endContinuous(`polygon:${selectedElement.id}:points`); changePolygonPoints(points); setSelectedPolygonPoint(next); endContinuous(`polygon:${selectedElement.id}:points`);
  };
  const openDialog = (kind: 'versions' | 'media' | 'audio' | 'models') => {
    setDialog(kind); if (kind === 'models') { setModelsLoaded(true); return; } if (kind === 'audio') setAudioLoaded(true); server.onPaneChange(kind === 'versions' ? 'history' : kind === 'audio' ? 'script' : 'media'); if (kind === 'versions') server.onShowHistory();
  };
  const closeDialog = () => { const was = dialog; setDialog(null); if (was !== 'models') server.onPaneChange('project'); };
  const saveVersion = () => { void server.onCreateCheckpoint?.().then(() => { setProjectDataNotice({ tone: 'success', message: 'History checkpoint ready.' }); openDialog('versions'); }).catch(error => setProjectDataNotice({ tone: 'error', message: String(error) })); };
  const selectedPath = selectedElement?.motionPathId ? composition.paths?.find((path) => path.id === selectedElement.motionPathId) : undefined;
  const transitionContext = findSegment(composition, selectedTransition);
  const selectedActiveRange = selectedElement ? activeRangeForElement(composition, selectedElement) : undefined;
  const dormantTransitions = selectedElement?.tracks.flatMap(track => track.segments).filter(segment => transitionOutsideRange(selectedActiveRange!, segment, composition.duration)).length ?? 0;
  const hasNonUniformScaleAnimation = selectedElement?.kind === 'shape' && (() => {
    const scaleX = selectedElement.tracks.find((track) => track.property === 'scaleX')?.segments.flatMap((segment) => [segment.from, segment.to]) ?? [];
    const scaleY = selectedElement.tracks.find((track) => track.property === 'scaleY')?.segments.flatMap((segment) => [segment.from, segment.to]) ?? [];
    return scaleX.some((value, index) => Math.abs(value - (scaleY[index] ?? value)) > 0.001);
  })();
  const animatedStatus = (property: AnimatableProperty) => selectedElement?.tracks.some((track) => track.property === property)
    ? `Canvas at frame ${frame}: ${formatProperty(property, resolveProperty(selectedElement, property, frame))}`
    : undefined;
  useEffect(() => { serverRevisionRef.current = server.initialWorkspace.workspaceRevision; }, [server.initialWorkspace.workspaceRevision]);

  const updatePathPoint = (point: 'start' | 'control1' | 'control2' | 'end', axis: 'x' | 'y', value: number) => {
    if (!selectedPath) return;
    commit((current) => ({
      ...current,
      paths: current.paths?.map((path) => path.id === selectedPath.id ? {
        ...path,
        [point]: { ...path[point], [axis]: value },
      } : path),
    }));
  };

  useEffect(() => {
    // The outgoing preview is not a human edit while a server view is being installed.
    if (changingView) return;
    if (!hasPendingSaveRef.current && composition === savedDocumentRef.current) return;
    if (serverReadOnly || saveConflict || blockedSavesRef.current) return;
    const sequence = ++saveSequenceRef.current;
    const saveContext = saveContextRef.current;
    hasPendingSaveRef.current = true;
    const recoveryKey = `eddy.recovery.${serverUserId}.${workspaceId}.v1`;
    const recovery = { baseServerRevision: serverRevisionRef.current, savedAt: new Date().toISOString(), unsentDocument: composition, resolved: false };
    let recoveryStored = false;
    try { localStorage.setItem(recoveryKey, JSON.stringify(recovery)); recoveryStored = true; } catch { /* Report below; keep the live document. */ }
    setRecoveryUnavailable(!recoveryStored);
    const recoveryDetail = recoveryStored ? 'Unsaved work remains in browser recovery storage.' : 'Browser recovery storage is unavailable. Keep this tab open and export local JSON before leaving.';
    setSaveState({ kind: 'saving', label: 'Unsaved changes' });
    const timer = window.setTimeout(() => {
      const document = composition;
      saveQueueRef.current = saveQueueRef.current.then(async () => {
        if (blockedSavesRef.current || saveContext !== saveContextRef.current) return;
        setSaveState({ kind: 'saving', label: 'Saving…' });
        try {
          const response = await fetch(`/api/projects/${encodeURIComponent(workspaceId)}/workspace`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: serverRevisionRef.current, document }) });
          let result: Partial<Pick<ServerWorkspace, 'workspaceRevision' | 'workingRevision' | 'committedRevision' | 'workingDirty'>> & { details?: { currentRevision?: number }; error?: string };
          try { result = await response.json(); }
          catch {
            if (saveContext !== saveContextRef.current) return;
            setSaveState({ kind: 'server-error', label: `Save failed (HTTP ${response.status})`, detail: `The server returned an unreadable response. ${recoveryDetail}` });
            return;
          }
          if (saveContext !== saveContextRef.current) return;
          if (response.status === 409) {
            blockedSavesRef.current = true;
            setSaveConflict({ currentRevision: result.details?.currentRevision ?? serverRevisionRef.current, document });
            setSaveState({ kind: 'conflict', label: 'Save conflict', detail: result.error ?? 'A newer workspace revision exists on the server.' });
            return;
          }
          if (response.status === 401) {
            blockedSavesRef.current = true;
            setSaveState({ kind: 'auth', label: 'Authentication expired', detail: result.error ?? 'Sign in again before editing can continue.' });
            server.onLockLost(result.error ?? 'Your authentication expired, so editing has been stopped.');
            return;
          }
          if (response.status === 423) {
            blockedSavesRef.current = true;
            setSaveState({ kind: 'lock-lost', label: 'Edit lock lost', detail: result.error ?? 'This workspace is now read only.' });
            server.onLockLost(result.error ?? 'You no longer hold the edit lock.');
            return;
          }
          if (!response.ok) {
            setSaveState({ kind: 'server-error', label: `Save failed (HTTP ${response.status})`, detail: result.error ?? `Server returned ${response.status}.` });
            return;
          }
          serverRevisionRef.current = result.workspaceRevision!;
          savedDocumentRef.current = document;
          server.onWorkspaceRevisionChange(result.workspaceRevision!, document, { workingRevision: result.workingRevision!, committedRevision: result.committedRevision!, workingDirty: result.workingDirty! });
          if (sequence === saveSequenceRef.current) {
            hasPendingSaveRef.current = false;
            setRecoveryUnavailable(false);
            setSaveState({ kind: 'saved', label: 'Saved' });
            try { localStorage.setItem(recoveryKey, JSON.stringify({ ...recovery, baseServerRevision: result.workspaceRevision, resolved: true })); } catch { /* best effort */ }
          }
        } catch (error) {
          if (saveContext !== saveContextRef.current) return;
          setSaveState({ kind: 'network', label: 'Network unavailable', detail: `${error instanceof Error ? error.message : 'The server could not be reached.'} ${recoveryDetail}` });
        }
      });
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [composition, changingView, saveConflict, serverReadOnly, serverUserId, workspaceId, saveAttempt]);

  useEffect(() => { server.onSaveStateChange(saveState.kind === 'saved'); }, [saveState.kind, server.onSaveStateChange]);
  useEffect(() => {
    if (saveState.kind === 'saved') return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [serverUserId, saveState.kind]);

  useEffect(() => {
    const online = () => {
      if (hasPendingSaveRef.current) { setSaveAttempt(attempt => attempt + 1); return; }
      setSaveState(current => current.kind === 'network' ? { kind: 'saved', label: serverReadOnly ? 'Read only' : 'Saved' } : current);
    };
    const offline = () => setSaveState({ kind: 'network', label: 'Network unavailable', detail: 'Keep this tab open until changes are saved, or export local JSON.' });
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
  }, [serverReadOnly]);

  useEffect(() => {
    setTimelineSearchCursor(-1);
  }, [timelineSearch]);


  useEffect(() => {
    const handleHistoryShortcut = (event: KeyboardEvent) => {
      if (serverReadOnly && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'z') return;
      event.preventDefault();
      if (serverReadOnly) return;
      if (event.shiftKey) redo();
      else undo();
    };
    window.addEventListener('keydown', handleHistoryShortcut);
    return () => window.removeEventListener('keydown', handleHistoryShortcut);
  }, [redo, serverReadOnly, undo]);

  const previewState = useMemo<PreviewState>(() => ({ composition, frame, playing, playbackRate: previewPlaybackRate, highlightedId, auditionId: audioAuditionId }), [composition, frame, playing, previewPlaybackRate, highlightedId, audioAuditionId]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    const onFrameUpdate = (event: { detail: { frame: number } }) => {
      markDiagnostic('playerFrameUpdates');
      if (scrubberDraggingRef.current) return;
      frameRef.current = event.detail.frame;
      frameSampledAtRef.current = Date.now();
      paintPlaybackFrame(event.detail.frame);
    };
    const onEnded = () => {
      const exact = composition.duration - 1;
      playingRef.current = false;
      frameRef.current = exact;
      setPlaying(false);
      setFrame(exact);
      paintPlaybackFrame(exact);
    };
    player.addEventListener('frameupdate', onFrameUpdate);
    player.addEventListener('ended', onEnded);
    const onError = () => {
      const exact = player.getCurrentFrame();
      playingRef.current = false;
      frameRef.current = exact;
      setPlaying(false);
      setFrame(exact);
      paintPlaybackFrame(exact);
    };
    player.addEventListener('error', onError);
    return () => {
      player.removeEventListener('frameupdate', onFrameUpdate);
      player.removeEventListener('ended', onEnded);
      player.removeEventListener('error', onError);
    };
  }, [composition.id, composition.width, composition.height, composition.duration, paintPlaybackFrame, reframeMode, previewRecovery.generation]);

  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    previewPlaybackRateRef.current = previewPlaybackRate;
    try {
      localStorage.setItem(playbackRateStorageKey, String(previewPlaybackRate));
    } catch {
      // Playback continues with the in-memory preference when storage is unavailable.
    }
    if (channelRef.current && popupRef.current && !popupRef.current.closed) {
      channelRef.current.postMessage({
        type: 'rate',
        rate: previewPlaybackRate,
        frame: playerRef.current?.getCurrentFrame() ?? frameRef.current,
        sentAt: Date.now(),
        playing: playingRef.current,
      } satisfies PreviewMessage);
      markDiagnostic('detachedRateMessages');
    }
  }, [previewPlaybackRate]);

  useEffect(() => {
    if (!detached || !detachedSessionIdRef.current) return;
    const channel = new BroadcastChannel(previewChannelName(detachedSessionIdRef.current));
    channelRef.current = channel;
    channel.onmessage = (event: MessageEvent<PreviewMessage>) => {
      if (event.data.type === 'ready') {
        const exact = playerRef.current?.getCurrentFrame() ?? frameRef.current;
        channel.postMessage({
          type: 'composition',
          payload: { composition: compositionRef.current, frame: exact, playing: playingRef.current, playbackRate: previewPlaybackRateRef.current, highlightedId: highlightedIdRef.current, auditionId:audioAuditionIdRef.current },
          sentAt: Date.now(),
        } satisfies PreviewMessage);
        markDiagnostic('detachedCompositionMessages');
      }
      if (event.data.type === 'dock') {
        popupRef.current?.close();
        popupRef.current = null;
        detachedPreviewRuntime.popup = null;
        detachedPreviewRuntime.sessionId = null;
        setDetached(false);
      }
      if (event.data.type === 'control') {
        if (event.data.action === 'toggle') {
          if (playingRef.current) detachedActionsRef.current.pausePlayback();
          else detachedActionsRef.current.startPlayback();
        }
        if (event.data.action === 'play') detachedActionsRef.current.startPlayback();
        if (event.data.action === 'pause') detachedActionsRef.current.pausePlayback();
        if (event.data.action === 'rate' && PREVIEW_PLAYBACK_RATES.includes(event.data.rate as PreviewPlaybackRate)) setPreviewPlaybackRate(event.data.rate as PreviewPlaybackRate);
        if (event.data.action === 'seek' && typeof event.data.frame === 'number') {
          const next = Math.max(0, Math.min(compositionRef.current.duration - 1, Math.round(event.data.frame)));
          playerRef.current?.pause();
          playingRef.current = false;
          setPlaying(false);
          detachedActionsRef.current.updateFrame(next);
        }
        if (event.data.action === 'scrubStart' && typeof event.data.frame === 'number') {
          const next = Math.max(0, Math.min(compositionRef.current.duration - 1, Math.round(event.data.frame)));
          scrubberDraggingRef.current = true;
          playerRef.current?.pause();
          if (playingRef.current) suppressNextDetachedPlayingMessageRef.current = true;
          playingRef.current = false;
          setPlaying(false);
          frameRef.current = next;
          detachedActionsRef.current.paintPlaybackFrame(next);
          markDiagnostic('playerSeekRequests');
          playerRef.current?.seekTo(next);
        }
        if (event.data.action === 'scrub' && typeof event.data.frame === 'number') {
          const next = Math.max(0, Math.min(compositionRef.current.duration - 1, Math.round(event.data.frame)));
          frameRef.current = next;
          detachedActionsRef.current.paintPlaybackFrame(next);
          markDiagnostic('playerSeekRequests');
          playerRef.current?.seekTo(next);
        }
        if (event.data.action === 'scrubEnd' && typeof event.data.frame === 'number') {
          const next = Math.max(0, Math.min(compositionRef.current.duration - 1, Math.round(event.data.frame)));
          scrubberDraggingRef.current = false;
          if (next !== committedFrameRef.current) suppressNextDetachedSeekMessageRef.current = true;
          detachedActionsRef.current.updateFrame(next);
        }
      }
      if (event.data.type === 'telemetry') {
        markDiagnostic('detachedTelemetryMessages');
        setDiagnosticGauge('detachedFrame', event.data.frame);
        setDiagnosticGauge('detachedPlaying', event.data.playing ? 1 : 0);
        setDiagnosticGauge('detachedRate', event.data.rate);
        setDiagnosticGauge('detachedProjectMatches', event.data.projectId === compositionRef.current.id ? 1 : 0);
        setDiagnosticGauge('detachedPlayerFrameUpdates', event.data.counters.detachedPlayerFrameUpdates ?? 0);
        setDiagnosticGauge('detachedPlayerSeekRequests', event.data.counters.detachedPlayerSeekRequests ?? 0);
        setDiagnosticGauge('detachedDriftCorrections', event.data.counters.detachedDriftCorrections ?? 0);
      }
    };
    return () => {
      channel.close();
      if (channelRef.current === channel) channelRef.current = null;
    };
  }, [detached]);

  useEffect(() => {
    if (!detached || !channelRef.current) return;
    if (suppressNextDetachedPlayingMessageRef.current) {
      suppressNextDetachedPlayingMessageRef.current = false;
      return;
    }
    const exact = playerRef.current?.getCurrentFrame() ?? frameRef.current;
    channelRef.current.postMessage({
      type: 'composition',
      payload: { composition, frame: exact, playing: playingRef.current, playbackRate: previewPlaybackRateRef.current, highlightedId, auditionId:audioAuditionId },
      sentAt: Date.now(),
    } satisfies PreviewMessage);
    markDiagnostic('detachedCompositionMessages');
  }, [composition, detached, highlightedId, audioAuditionId]);

  useEffect(() => {
    if (!detached || !channelRef.current) return;
    const exact = playerRef.current?.getCurrentFrame() ?? frameRef.current;
    channelRef.current.postMessage(playing
      ? { type: 'play', frame: exact, sentAt: Date.now(), rate: previewPlaybackRateRef.current }
      : { type: 'pause', frame: exact } satisfies PreviewMessage);
    markDiagnostic('detachedTransportMessages');
  }, [detached, playing]);

  useEffect(() => {
    if (!detached || playingRef.current || !channelRef.current) return;
    if (suppressNextDetachedSeekMessageRef.current) {
      suppressNextDetachedSeekMessageRef.current = false;
      return;
    }
    channelRef.current.postMessage({ type: 'seek', frame } satisfies PreviewMessage);
    markDiagnostic('detachedTransportMessages');
  }, [detached, frame]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const sessionId = detachedSessionIdRef.current;
      if (sessionId) savePreviewState({ ...previewState, frame: playerRef.current?.getCurrentFrame() ?? frameRef.current }, workspaceId, sessionId);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [previewState, workspaceId]);

  useEffect(() => {
    if (!detached) return;
    const timer = window.setInterval(() => {
      if (popupRef.current?.closed) {
        popupRef.current = null;
        detachedPreviewRuntime.popup = null;
        detachedPreviewRuntime.sessionId = null;
        setDetached(false);
      }
    }, 700);
    return () => window.clearInterval(timer);
  }, [detached]);

  useEffect(() => {
    if (!detached || !playing) return;
    const timer = window.setInterval(() => {
      if (!channelRef.current || popupRef.current?.closed) return;
      channelRef.current.postMessage({
        type: 'sync',
        // A background editor may stop painting; retain the frame's actual sample time.
        frame: frameRef.current,
        sentAt: frameSampledAtRef.current,
        playing: true,
        rate: previewPlaybackRateRef.current,
      } satisfies PreviewMessage);
      markDiagnostic('detachedSyncMessages');
    }, DETACHED_SYNC_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [detached, playing]);

  const seek = useCallback((next: number) => {
    playerRef.current?.pause();
    playingRef.current = false;
    setPlaying(false);
    updateFrame(Math.max(0, Math.min(composition.duration - 1, Math.round(next))));
  }, [composition.duration, updateFrame]);
  useLayoutEffect(() => {
    if (!previewHandle || !playerRef.current || !stageRef.current) return;
    previewHandle.current = { document: composition, viewKey, player: playerRef.current, element: stageRef.current, seek, play: startPlayback, pause: pausePlayback };
    return () => { previewHandle.current = null; };
  }, [composition, previewHandle, viewKey, seek, startPlayback, pausePlayback, reframeMode, previewRecovery.generation]);

  const beginScrubberDrag = useCallback(() => {
    if (scrubberDraggingRef.current) return;
    scrubberDraggingRef.current = true;
    playerRef.current?.pause();
    const wasPlaying = playingRef.current;
    if (channelRef.current) {
      channelRef.current.postMessage({ type: 'scrubStart', frame: frameRef.current } satisfies PreviewMessage);
      markDiagnostic('detachedTransportMessages');
      if (wasPlaying) suppressNextDetachedPlayingMessageRef.current = true;
    }
    playingRef.current = false;
    setPlaying(false);
  }, []);

  const previewScrubberFrame = useCallback((next: number) => {
    const exact = Math.max(0, Math.min(composition.duration - 1, Math.round(next)));
    markDiagnostic('scrubberInputEvents');
    frameRef.current = exact;
    paintPlaybackFrame(exact);
    pendingScrubberFrameRef.current = exact;
    if (scrubberSeekAnimationFrameRef.current !== null) return;
    scrubberSeekAnimationFrameRef.current = requestAnimationFrame(() => {
      scrubberSeekAnimationFrameRef.current = null;
      const pending = pendingScrubberFrameRef.current;
      pendingScrubberFrameRef.current = null;
      if (pending === null) return;
      markDiagnostic('scrubberPreviewSeeks');
      markDiagnostic('playerSeekRequests');
      playerRef.current?.seekTo(pending);
      if (channelRef.current) {
        channelRef.current.postMessage({ type: 'scrub', frame: pending } satisfies PreviewMessage);
        markDiagnostic('detachedTransportMessages');
      }
    });
  }, [composition.duration, paintPlaybackFrame]);

  const finishScrubberDrag = useCallback((next: number) => {
    if (!scrubberDraggingRef.current) return;
    scrubberDraggingRef.current = false;
    markDiagnostic('scrubberCommits');
    if (scrubberSeekAnimationFrameRef.current !== null) {
      cancelAnimationFrame(scrubberSeekAnimationFrameRef.current);
      scrubberSeekAnimationFrameRef.current = null;
    }
    pendingScrubberFrameRef.current = null;
    const exact = Math.max(0, Math.min(composition.duration - 1, Math.round(next)));
    if (channelRef.current) {
      channelRef.current.postMessage({ type: 'scrubEnd', frame: exact } satisfies PreviewMessage);
      markDiagnostic('detachedTransportMessages');
      if (exact !== committedFrameRef.current) suppressNextDetachedSeekMessageRef.current = true;
    }
    updateFrame(exact);
  }, [composition.duration, updateFrame]);

  useEffect(() => () => {
    if (scrubberSeekAnimationFrameRef.current !== null) cancelAnimationFrame(scrubberSeekAnimationFrameRef.current);
  }, []);

  const selectElement = useCallback((id: string, additive = false) => {
    if (!id) {
      setSelectedIds([]);
      setSelectedTransition(null);
      return;
    }
    setSelectedIds((current) => additive
      ? current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
      : [id]);
    if (!additive) setSelectedTransition(null);
  }, []);

  const scrollTimelineToElement = useCallback((id: string, behavior: ScrollBehavior = 'smooth') => {
    const row = Array.from(timelineScrollRef.current?.querySelectorAll<HTMLElement>('[data-element-row]') ?? [])
      .find((candidate) => candidate.dataset.elementId === id);
    row?.scrollIntoView({ behavior, block: 'center', inline: 'nearest' });
  }, []);

  const selectElementFromCanvas = useCallback((id: string, additive = false) => {
    selectElement(id, additive);
    setSelectedTransition(null);
    if (id) {
      const element = getElement(composition, id);
      const path = element ? elementAncestry(composition, element) : [];
      setCollapsedTimeline(current => {
        if (!path.some(ancestor => current.has(ancestor.id))) return current;
        const next = new Set(current);
        path.forEach(ancestor => next.delete(ancestor.id));
        return next;
      });
      setRightPane('inspector');
      requestAnimationFrame(() => scrollTimelineToElement(id));
    }
  }, [composition, scrollTimelineToElement, selectElement]);

  const selectElementFromDockedPreview = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('[data-polygon-editor]')) return;
    const target = event.target instanceof Element ? event.target.closest<Element>('[data-composition-id]') : null;
    const id = target?.getAttribute('data-composition-id') ?? undefined;
    const element = id ? getElement(composition, id) : undefined;
    const exactFrame = playerRef.current?.getCurrentFrame() ?? frameRef.current;
    if (!element || !isCanvasVisibilityEligible(composition, element, exactFrame)) {
      selectElementFromCanvas('', false);
      return;
    }
    const selected = canvasSelectionTarget(composition, element, event.altKey);
    selectElementFromCanvas(selected.id, event.shiftKey || event.metaKey || event.ctrlKey);
  }, [composition, selectElementFromCanvas]);

  const jumpToTimelineMatch = () => {
    if (!timelineMatches.length) return;
    const next = (timelineSearchCursor + 1) % timelineMatches.length;
    const match = timelineMatches[next];
    setTimelineSearchCursor(next);
    selectElement(match.id);
    requestAnimationFrame(() => scrollTimelineToElement(match.id));
  };

  const flashElement = (id: string) => {
    setHighlightedId(null);
    requestAnimationFrame(() => setHighlightedId(id));
  };

  useEffect(() => {
    if (!highlightedId) return;
    const timer = window.setTimeout(() => setHighlightedId(null), 1100);
    return () => window.clearTimeout(timer);
  }, [highlightedId]);

  const updateSelected = (updater: (element: CompositionElement) => CompositionElement, historyKey?: string) => {
    if (!selectedIds.length) return;
    const update = (current: CompositionDocument) => updateElements(current, selectedIds, updater);
    if (historyKey) commitContinuous(historyKey, update);
    else commit(update);
  };

  const updateSingle = (id: string, updater: (element: CompositionElement) => CompositionElement, historyKey?: string) => {
    const update = (current: CompositionDocument) => updateElement(current, id, updater);
    if (historyKey) commitContinuous(historyKey, update);
    else commit(update);
  };

  const setBase = (property: AnimatableProperty, value: number) => updateSelected(element => setPropertyDefault(element, property,
    ['maskExtent', 'maskRadiusX', 'maskRadiusY'].includes(property) ? Math.max(0.01, value) : ['maskStrength', 'maskSoftness'].includes(property) ? Math.max(0, Math.min(1, value)) : value), `base:${selectedIds.join(',')}:${property}`);

  const nudge = (x: number, y: number) => updateSelected((element) => ({
    ...element,
    base: { ...element.base, x: element.base.x + x, y: element.base.y + y },
  }));

  const alignSelection = (alignment: 'left' | 'center' | 'right') => {
    const elements = selectedIds.map((id) => getElement(composition, id)).filter(Boolean) as CompositionElement[];
    if (elements.length < 2) return;
    const left = Math.min(...elements.map((item) => item.base.x));
    const right = Math.max(...elements.map((item) => item.base.x + item.base.width));
    const center = (left + right) / 2;
    commit((current) => updateElements(current, selectedIds, (element) => ({
      ...element,
      base: {
        ...element.base,
        x: alignment === 'left' ? left : alignment === 'right' ? right - element.base.width : center - element.base.width / 2,
      },
    })));
  };

  const groupSelection = () => {
    if (selectedIds.length < 2) return;
    const selected = selectedIds.map((id) => getElement(composition, id)).filter(Boolean) as CompositionElement[];
    const commonParent = selected.every((element) => element.parentId === selected[0].parentId) ? selected[0].parentId : null;
    const parent = commonParent ? getElement(composition, commonParent) : undefined;
    const id = `group-${Date.now()}`;
    const group: CompositionElement = {
      id,
      name: 'New group',
      kind: 'group',
      parentId: commonParent,
      visible: true,
      locked: false,
      inFrame: Math.min(...selected.map((element) => element.inFrame)),
      outFrame: Math.max(...selected.map((element) => element.outFrame)),
      base: makeBase({ width: parent?.base.width ?? composition.width, height: parent?.base.height ?? composition.height }),
      tracks: [],
    };
    commit((current) => ({
      ...current,
      elements: [...current.elements.map((element) => selectedIds.includes(element.id) ? { ...element, parentId: id } : element), group],
    }));
    setSelectedIds([id]);
  };

  const canUngroup = selectedElement?.kind === 'group' && !selectedElement.locked && !selectedElement.tracks.length && !selectedElement.effects?.some(e=>e.enabled) && !selectedElement.mask && !selectedElement.motionPathId
    && ['rotation','rotationX','rotationY','skewX','skewY','blur','glow'].every(p=>selectedElement.base[p as keyof typeof selectedElement.base]===0)
    && ['scaleX','scaleY','opacity','reveal'].every(p=>selectedElement.base[p as keyof typeof selectedElement.base]===1);
  const ungroupSelection = () => {
    if (!selectedElement || !canUngroup) return;
    commit((current) => ({
      ...current,
      elements: current.elements
        .filter((element) => element.id !== selectedElement.id)
        .map((element) => element.parentId === selectedElement.id ? { ...element, parentId: selectedElement.parentId, base:{...element.base,x:element.base.x+selectedElement.base.x,y:element.base.y+selectedElement.base.y},tracks:element.tracks.map(t=>t.property==='x'||t.property==='y'?{...t,segments:t.segments.map(s=>({...s,from:s.from+selectedElement.base[t.property as 'x'|'y'],to:s.to+selectedElement.base[t.property as 'x'|'y']}))}:t) } : element),
    }));
    setSelectedIds([]);
  };

  const deleteSelection = () => {
    const removals = new Set(selectedIds.flatMap((id) => [id, ...descendantIds(composition, id)]));
    commit((current) => ({ ...current, elements: current.elements.filter((element) => !removals.has(element.id)) }));
    setSelectedIds([]);
    setSelectedTransition(null);
  };

  const duplicateElement = () => {
    if (!selectedElement) return;
    const id = `${selectedElement.kind}-${Date.now()}`;
    if(selectedElement.kind==='group') {
      commit(current=>duplicateElementTree(current,selectedElement.id,id));setSelectedIds([id]);setSelectedTransition(null);return;
    }
    const copy: CompositionElement = {
      ...cloneElementEffects(selectedElement),
      id,
      name: `${selectedElement.name} copy`,
      base: { ...selectedElement.base, x: selectedElement.base.x + 24, y: selectedElement.base.y + 24 },
      points: selectedElement.points?.map((point) => ({ ...point })),
      segments: selectedElement.segments?.map((segment) => ({ ...segment })),
      tracks: cloneElementEffects(selectedElement).tracks.map((track) => ({
        ...track,
        segments: track.segments.map((segment) => ({ ...segment, id: `${segment.id}-${id}` })),
      })),
    };
    commit((current) => ({ ...current, elements: [...current.elements, copy] }));
    setSelectedIds([id]);
    setSelectedTransition(null);
  };

  const addElement = (kind: 'text' | 'shape' | 'polygon' | 'filled-path' | 'image' | 'video' | 'audio' | 'path', source?: {url:string;name:string;audio?:boolean;durationSeconds?:number}) => {
    if (serverReadOnly || server.projectBusy) return;
    const id = `${kind}-${Date.now()}`;
    const pathId = kind === 'path' ? `motion-path-${Date.now()}` : undefined;
    const customGeometry = kind === 'polygon' || kind === 'filled-path';
    const element: CompositionElement = {
      id,
      name: source?.name ?? (kind === 'text' ? 'New text' : kind === 'shape' ? 'New shape' : kind === 'polygon' ? 'New polygon' : kind === 'filled-path' ? 'New filled path' : kind === 'image' ? 'New image' : kind === 'video' ? 'New video' : kind === 'audio' ? 'New audio' : 'New motion path'),
      kind,
      parentId: null,
      visible: true,
      locked: false,
      inFrame: frame,
      outFrame: source?.durationSeconds ? Math.min(composition.duration,frame+Math.max(1,Math.ceil(source.durationSeconds*composition.fps))) : composition.duration,
      base: makeBase({ x: composition.width / 2 - (kind === 'path' ? 250 : 150), y: composition.height / 2 - (kind === 'path' ? 120 : customGeometry ? 90 : 50), width: kind === 'path' ? 500 : 300, height: kind === 'path' ? 240 : customGeometry ? 180 : 100, fontSize: 42, pathProgress: kind === 'path' ? 1 : 0 }),
      text: kind === 'text' ? 'New text' : undefined,
      textAppearance: kind === 'text' ? { fontFamily: 'Timeless Sans', fontWeight: 600, lineHeight: 1.05, textAlign: 'center', color: '#f5f5f1', italic: false, alignment: 'visual' } : undefined,
      shapeAppearance: kind === 'shape' ? { fill: '#2b2f38', borderColor: '#e8e8e4', borderWidth: 1, radius: 12 } : undefined,
      imageAppearance: kind === 'image' ? { src: source?.url ?? '', fit: 'contain', radius: 0 } : undefined,
      audioAppearance: kind === 'audio' ? makeAudioAppearance(source?.url ?? '') : undefined,
      videoAppearance: kind === 'video' ? { src: source?.url ?? '', fit: 'contain', radius: 0, sourceStartFrame: 0, ...(source?.audio ? {audio:{muted:false,gain:1,fadeInFrames:0,fadeOutFrames:0}} : {}) } : undefined,
      pathAppearance: kind === 'path' ? { stroke: '#17d8ca', strokeTo: '#8c72ff', strokeWidth: 4, fill: 'none', glowColor: '#17d8ca' } : undefined,
      geometryAppearance: customGeometry ? { fill: '#2b2f38', stroke: '#e8e8e4', strokeWidth: 2, lineJoin: 'round', lineCap: 'round' } : undefined,
      points: kind === 'polygon' ? [{ x: 150, y: 0 }, { x: 300, y: 180 }, { x: 0, y: 180 }] : undefined,
      closed: kind === 'polygon' ? true : undefined,
      segments: kind === 'filled-path' ? [
        { type: 'move', x: 24, y: 92 },
        { type: 'cubic', c1x: 38, c1y: 20, c2x: 122, c2y: 4, x: 176, y: 32 },
        { type: 'cubic', c1x: 248, c1y: 42, c2x: 292, c2y: 102, x: 264, y: 150 },
        { type: 'cubic', c1x: 196, c1y: 178, c2x: 76, c2y: 174, x: 24, y: 92 },
        { type: 'close' },
      ] : undefined,
      fillRule: kind === 'filled-path' ? 'nonzero' : undefined,
      motionPathId: pathId,
      tracks: [],
    };
    commit((current) => ({
      ...current,
      audioEnabled: kind === 'audio' || source?.audio ? true : current.audioEnabled,
      paths: kind === 'path' && pathId ? [...(current.paths ?? []), {
        id: pathId,
        name: 'New motion path',
        width: 500,
        height: 240,
        start: { x: 20, y: 190 },
        control1: { x: 150, y: 20 },
        control2: { x: 350, y: 220 },
        end: { x: 480, y: 50 },
      }] : current.paths,
      elements: [...(kind === 'audio' || source?.audio ? enableCompositionAudio(current).elements : current.elements), element],
    }));
    setSelectedIds([id]);
  };

  const convertElement = (targetKind: ConvertibleKind) => {
    if (!selectedElement || selectedElement.kind === 'group' || selectedElement.kind === targetKind) return;
    const conversionId = Date.now();
    commit((current) => {
      const source = getElement(current, selectedElement.id);
      if (!source || source.kind === 'group') return current;

      let paths = current.paths;
      let motionPathId = source.motionPathId;
      if (targetKind === 'path' && (!motionPathId || !paths?.some((path) => path.id === motionPathId))) {
        motionPathId = `converted-path-${conversionId}`;
        const width = Math.max(1, source.base.width);
        const height = Math.max(1, source.base.height);
        paths = [...(paths ?? []), {
          id: motionPathId,
          name: `${source.name} path`,
          width,
          height,
          start: { x: width * 0.08, y: height * 0.72 },
          control1: { x: width * 0.34, y: height * 0.18 },
          control2: { x: width * 0.66, y: height * 0.82 },
          end: { x: width * 0.92, y: height * 0.28 },
        }];
      }

      const currentPosition = resolveElementPosition(current, source, frame);
      const provisional = { ...source, kind: targetKind, motionPathId };
      const prospectivePosition = resolveElementPosition({ ...current, paths }, provisional, frame);
      const shiftX = currentPosition.x - prospectivePosition.x;
      const shiftY = currentPosition.y - prospectivePosition.y;
      const tracks = source.tracks.map((track) => {
        const offset = track.property === 'x' ? shiftX : track.property === 'y' ? shiftY : 0;
        if (!offset) return track;
        return {
          ...track,
          segments: track.segments.map((segment) => ({ ...segment, from: segment.from + offset, to: segment.to + offset })),
        };
      });
      const hasPathProgressAnimation = tracks.some((track) => track.property === 'pathProgress' && track.segments.length > 0);
      const converted: CompositionElement = {
        ...source,
        kind: targetKind,
        effects: canEffectElement(targetKind) ? source.effects : undefined,
        blendMode: canBlendElement(targetKind) ? source.blendMode : undefined,
        perspective: canPerspectiveElement(targetKind) ? source.perspective : undefined,
        mask: canMaskElement(targetKind) ? source.mask : { type: 'none' },
        motionPathId,
        base: {
          ...source.base,
          x: source.base.x + shiftX,
          y: source.base.y + shiftY,
          pathProgress: targetKind === 'path' && !hasPathProgressAnimation && source.base.pathProgress === 0 ? 1 : source.base.pathProgress,
        },
        tracks: tracks.filter(track => (canMaskElement(targetKind) || !isMaskProperty(track.property)) && (canEffectElement(targetKind) || !isEffectProperty(track.property)) && (canPerspectiveElement(targetKind)||!isPerspectiveProperty(track.property))),
        text: source.text ?? (targetKind === 'text' ? source.name : undefined),
        textAppearance: source.textAppearance ?? (targetKind === 'text' ? {
          fontFamily: 'Timeless Sans', fontWeight: 600, lineHeight: 1.05, textAlign: 'center', color: '#f5f5f1', italic: false, alignment: 'visual',
        } : undefined),
        shapeAppearance: source.shapeAppearance ?? (targetKind === 'shape' ? {
          fill: '#2b2f38', borderColor: '#e8e8e4', borderWidth: 1, radius: 12,
        } : undefined),
        imageAppearance: source.imageAppearance ?? (targetKind === 'image' ? { src: '', fit: 'contain', radius: 0 } : undefined),
        pathAppearance: source.pathAppearance ?? (targetKind === 'path' ? {
          stroke: '#17d8ca', strokeTo: '#8c72ff', strokeWidth: 4, fill: 'none', glowColor: '#17d8ca',
        } : undefined),
        geometryAppearance: source.geometryAppearance ?? (targetKind === 'polygon' || targetKind === 'filled-path' ? {
          fill: '#2b2f38', stroke: '#e8e8e4', strokeWidth: 2, lineJoin: 'round', lineCap: 'round',
        } : undefined),
        points: source.points ?? (targetKind === 'polygon' ? [
          { x: source.base.width / 2, y: 0 },
          { x: source.base.width, y: source.base.height },
          { x: 0, y: source.base.height },
        ] : undefined),
        closed: source.closed ?? (targetKind === 'polygon' ? true : undefined),
        segments: source.segments ?? (targetKind === 'filled-path' ? [
          { type: 'move', x: source.base.width * 0.08, y: source.base.height * 0.5 },
          { type: 'cubic', c1x: source.base.width * 0.15, c1y: 0, c2x: source.base.width * 0.7, c2y: 0, x: source.base.width * 0.92, y: source.base.height * 0.35 },
          { type: 'cubic', c1x: source.base.width, c1y: source.base.height, c2x: source.base.width * 0.2, c2y: source.base.height, x: source.base.width * 0.08, y: source.base.height * 0.5 },
          { type: 'close' },
        ] : undefined),
        fillRule: source.fillRule ?? (targetKind === 'filled-path' ? 'nonzero' : undefined),
      };
      return updateElement({ ...current, paths }, source.id, () => converted);
    });
    setConvertOpen(false);
  };

  const addTransition = () => {
    if (!selectedElement) return;
    if (isMaskProperty(motionProperty) && !maskProperties(selectedElement).includes(motionProperty)) return;
    const currentValue = resolveProperty(selectedElement, motionProperty, frame);
    const from = motionProperty === 'opacity' || motionProperty === 'pathProgress' || motionProperty === 'colorMix' || motionProperty === 'reveal' || motionProperty === 'glow' || motionProperty === 'blur'
      ? 0
      : motionProperty === 'scaleX' || motionProperty === 'scaleY'
        ? currentValue * 0.9
        : motionProperty === 'x' || motionProperty === 'y'
          ? currentValue - 40
          : currentValue;
    const id = `${selectedElement.id}-${motionProperty}-${Date.now()}`;
    const segment = makeTransition(id, frame, Math.min(composition.duration, frame + 18), from, currentValue);
    commit((current) => authorTransition(current, selectedElement.id, motionProperty, segment));
    setSelectedTransition({ elementId: selectedElement.id, property: motionProperty, segmentId: id });
  };

  const deleteTransition = () => {
    if (!selectedTransition) return;
    commit((current) => updateElement(current, selectedTransition.elementId, (element) => ({
      ...element,
      tracks: element.tracks.map((track) => track.property === selectedTransition.property
        ? { ...track, segments: track.segments.filter((segment) => segment.id !== selectedTransition.segmentId) }
        : track).filter((track) => track.segments.length),
    })));
    setSelectedTransition(null);
  };

  const duplicateTransition = () => {
    if (!selectedTransition || !transitionContext) return;
    const source = transitionContext.segment;
    const length = Math.max(1, source.end - source.start);
    let start = Math.max(0, Math.min(composition.duration - length, source.end));
    if (start === source.start) start = Math.max(0, source.start - length);
    const id = `${selectedTransition.elementId}-${selectedTransition.property}-${Date.now()}`;
    const copy = { ...source, id, start, end: start + length, curve: [...source.curve] as typeof source.curve };
    commit((current) => authorTransition(current, selectedTransition.elementId, selectedTransition.property, copy));
    const next = { ...selectedTransition, segmentId: id };
    setSelectedTransition(next);
    seek(start);
  };

  const moveLayer = (id: string, direction: 'front' | 'back') => {
    commit(current => {
      const row = layerRows(current).find(item => item.element.id === id);
      return row ? setLayerPosition(current, id, row.position + (direction === 'front' ? 1 : -1)) : current;
    });
  };

  const fitSelectedContent = async () => {
    if (!selectedElement || selectedElement.locked || serverReadOnly || fittingSize) return;
    const source = composition;
    setFittingSize(true);
    try {
      const size = await contentSize(source, selectedElement);
      if (compositionRef.current !== source) throw new Error('The project changed. Fit size again.');
      currentCommit.current(current => updateElement(current, selectedElement.id, element => fitContentToSize(current, element, size)));
    } catch (error) { setProjectDataNotice({ tone: 'error', message: String(error instanceof Error ? error.message : error) }); }
    finally { setFittingSize(false); }
  };

  const reorderLayer = (sourceId: string, targetId: string, position: 'before' | 'after') => {
    commit(current => reorderDocumentLayer(current, sourceId, targetId, position));
  };

  const finishLayerDrop = () => {
    setDraggedLayerId(null);
    setLayerDrop(null);
  };

  const layerDragHandlers = (element: CompositionElement): HTMLAttributes<HTMLElement> => ({
    draggable: !serverReadOnly,
    onDragStart: event => {
      if (serverReadOnly) { event.preventDefault(); return; }
      setDraggedLayerId(element.id);
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', element.id);
    },
    onDragOver: event => {
      const source = getElement(composition, draggedLayerId ?? undefined);
      if (serverReadOnly || !source || source.id === element.id || source.parentId !== element.parentId) {
        setLayerDrop(null); return;
      }
      event.preventDefault(); event.dataTransfer.dropEffect = 'move';
      const bounds = event.currentTarget.getBoundingClientRect();
      setLayerDrop({ id: element.id, position: event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after' });
    },
    onDragLeave: event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setLayerDrop(null);
    },
    onDrop: event => {
      event.preventDefault();
      const bounds = event.currentTarget.getBoundingClientRect();
      if (draggedLayerId) reorderLayer(draggedLayerId, element.id, event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after');
      finishLayerDrop();
    },
    onDragEnd: finishLayerDrop,
  });

  const seekFromTrack = (event: React.MouseEvent<HTMLElement>) => {
    const track = event.currentTarget.closest<HTMLElement>('[data-time-track]');
    if (!track) return;
    const bounds = track.getBoundingClientRect();
    const start = Number(track.dataset.frameStart ?? 0), end = Number(track.dataset.frameEnd ?? composition.duration);
    seek(start + ((event.clientX - bounds.left) / Math.max(1, bounds.width)) * (end - start));
  };

  const startTimelineDrag = (
    event: React.PointerEvent<HTMLElement>,
    selection: SelectedTransition,
    mode: 'start' | 'end' | 'move',
  ) => {
    const track = event.currentTarget.closest<HTMLElement>('[data-time-track]');
    const context = findSegment(composition, selection);
    if (!track || !context || serverReadOnly || context.element.locked) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = track.getBoundingClientRect();
    timelineDragRef.current = {
      selection,
      mode,
      originX: event.clientX,
      originY: event.clientY,
      trackWidth: Math.max(1, bounds.width),
      timeSpan: Number(track.dataset.frameEnd ?? composition.duration) - Number(track.dataset.frameStart ?? 0),
      allowRowDrop: !track.closest(".timeline-magnifier"),
      start: context.segment.start,
      end: context.segment.end,
      moved: false,
      targetElementId: null,
    };
    setSelectedIds([selection.elementId]);
    setSelectedTransition(selection);
    setMotionProperty(selection.property);
  };

  const moveTimelineDrag = (event: React.PointerEvent<HTMLElement>) => {
    const drag = timelineDragRef.current;
    if (!drag) return;
    const delta = Math.round(((event.clientX - drag.originX) / drag.trackWidth) * drag.timeSpan);
    const verticalMovement = Math.abs(event.clientY - drag.originY);
    if (Math.abs(delta) >= 1 || verticalMovement >= 6) drag.moved = true;
    if (!drag.moved) return;

    if (drag.mode === 'move' && drag.allowRowDrop && verticalMovement >= 10) {
      const directRow = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-element-row]');
      let targetId = directRow?.dataset.elementId ?? null;
      if (!targetId && timelineSnap) {
        let nearestId: string | null = null;
        let nearestDistance = Number.POSITIVE_INFINITY;
        document.querySelectorAll<HTMLElement>('[data-element-row]').forEach((row) => {
          const bounds = row.getBoundingClientRect();
          const distance = event.clientY < bounds.top ? bounds.top - event.clientY : event.clientY > bounds.bottom ? event.clientY - bounds.bottom : 0;
          const id = row.dataset.elementId;
          if (id && distance <= 16 && distance < nearestDistance) {
            nearestId = id;
            nearestDistance = distance;
          }
        });
        targetId = nearestId;
      }
      drag.targetElementId = targetId && targetId !== drag.selection.elementId && !getElement(composition, targetId)?.locked ? targetId : null;
      setTransitionDropTargetId(drag.targetElementId);
    } else if (drag.mode === 'move') {
      drag.targetElementId = null;
      setTransitionDropTargetId(null);
    }

    const snapCandidates = timelineSnap
      ? [0, composition.duration, frame, ...composition.elements.flatMap((element) => element.tracks.flatMap((track) => track.segments.filter((segment) => segment.id !== drag.selection.segmentId).flatMap((segment) => [segment.start, segment.end])))]
      : [];
    const threshold = Math.max(1, Math.round((8 / drag.trackWidth) * drag.timeSpan));
    const snapToCandidate = (value: number) => {
      const nearest = snapCandidates.reduce<{ value: number; distance: number } | null>((best, candidate) => {
        const distance = Math.abs(candidate - value);
        return distance <= threshold && (!best || distance < best.distance) ? { value: candidate, distance } : best;
      }, null);
      return nearest?.value ?? value;
    };

    editTransition(`timeline:${drag.selection.segmentId}:${drag.mode}`, drag.selection, (segment) => {
      if (drag.mode === 'start') return { ...segment, start: Math.max(0, Math.min(drag.end - 1, snapToCandidate(drag.start + delta))) };
      if (drag.mode === 'end') return { ...segment, end: Math.min(composition.duration, Math.max(drag.start + 1, snapToCandidate(drag.end + delta))) };
      const length = drag.end - drag.start;
      let start = Math.max(0, Math.min(composition.duration - length, drag.start + delta));
      if (timelineSnap) {
        const snappedStart = snapToCandidate(start);
        const snappedEnd = snapToCandidate(start + length);
        start = Math.abs(snappedStart - start) <= Math.abs(snappedEnd - (start + length)) ? snappedStart : snappedEnd - length;
        start = Math.max(0, Math.min(composition.duration - length, start));
      }
      return { ...segment, start, end: start + length };
    });
  };

  const finishTimelineDrag = (event?: React.PointerEvent<HTMLElement>) => {
    if (!timelineDragRef.current) return;
    const drag = timelineDragRef.current;
    const historyKey = `timeline:${drag.selection.segmentId}:${drag.mode}`;
    suppressTimelineClick.current = drag.moved;
    if (event?.type !== 'pointercancel' && drag.mode === 'move' && drag.targetElementId) {
      const targetId = drag.targetElementId;
      commitContinuous(historyKey, (current) => {
        const sourceContext = findSegment(current, drag.selection);
        if (!sourceContext || !getElement(current, targetId)) return current;
        const movedSegment = { ...sourceContext.segment, curve: [...sourceContext.segment.curve] as typeof sourceContext.segment.curve };
        const withoutSource = updateElement(current, drag.selection.elementId, (element) => ({
          ...element,
          tracks: element.tracks.map((track) => track.property === drag.selection.property
            ? { ...track, segments: track.segments.filter((segment) => segment.id !== drag.selection.segmentId) }
            : track).filter((track) => track.segments.length),
        }));
        return authorTransition(withoutSource, targetId, drag.selection.property, movedSegment);
      });
      setSelectedIds([targetId]);
      setSelectedTransition({ ...drag.selection, elementId: targetId });
    }
    endContinuous(historyKey);
    setTransitionDropTargetId(null);
    timelineDragRef.current = null;
  };

  const animationHandlers = (selection: SelectedTransition): AnimationHandlers => ({
    onStart: (event, mode) => startTimelineDrag(event, selection, mode),
    onMove: moveTimelineDrag, onFinish: finishTimelineDrag,
    onSelect: event => {
      event.stopPropagation();
      if (suppressTimelineClick.current) { suppressTimelineClick.current = false; return; }
      selectElement(selection.elementId); setSelectedTransition(selection); setMotionProperty(selection.property); seekFromTrack(event);
    },
    onKeyDown: event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); event.stopPropagation();
        const context = findSegment(composition, selection);
        selectElement(selection.elementId); setSelectedTransition(selection); setMotionProperty(selection.property);
        if (context) seek(context.segment.start);
        if (!magnifierOpen) requestAnimationFrame(() => document.querySelector<SVGCircleElement>('.transition-editor .curve-control')?.focus());
        return;
      }
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || serverReadOnly) return;
      event.preventDefault(); event.stopPropagation();
      const delta = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 10 : 1), key = 'timeline-key:' + selection.segmentId;
      const mode = event.altKey || event.currentTarget.classList.contains('is-start') ? 'start' : event.ctrlKey || event.metaKey || event.currentTarget.classList.contains('is-end') ? 'end' : 'move';
      editTransition(key, selection, segment => {
        if (mode === 'start') return { ...segment, start: Math.max(0, Math.min(segment.end - 1, segment.start + delta)) };
        if (mode === 'end') return { ...segment, end: Math.min(composition.duration, Math.max(segment.start + 1, segment.end + delta)) };
        const start = Math.max(0, Math.min(composition.duration - (segment.end - segment.start), segment.start + delta));
        return { ...segment, start, end: start + segment.end - segment.start };
      });
      endContinuous(key);
    },
    onKeyUp: event => { if (event.key.startsWith('Arrow')) event.stopPropagation(); },
  });
  const toggleMagnifier = () => {
    setAudioMagnifierOpen(false);setAudioAuditionId(null);
    if (!magnifierOpen && !transitionContext) {
      const element = selectedElement?.tracks.some(track => track.segments.length) ? selectedElement : composition.elements.find(item => item.tracks.some(track => track.segments.length));
      const track = element?.tracks.find(item => item.segments.length);
      if (element && track) { setSelectedIds([element.id]); setSelectedTransition({ elementId: element.id, property: track.property, segmentId: track.segments[0].id }); }
    }
    setMagnifierOpen(value => !value);
  };
  const showAnimationInInspector = () => {
    if (!selectedTransition) return;
    setSelectedIds([selectedTransition.elementId]);
    setMotionProperty(selectedTransition.property);
    setRightPane('inspector');
    setMagnifierOpen(false);
    requestAnimationFrame(() => {
      const editor = document.querySelector<HTMLElement>('.transition-editor');
      const scroll = editor?.closest('.inspector-scroll');
      if (editor && scroll) scroll.scrollTop += editor.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
      editor?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
    });
  };
  const detachPreview = () => {
    if (popupRef.current && !popupRef.current.closed) {
      popupRef.current.focus();
      return;
    }
    const url = new URL(window.location.href);
    const sessionId = crypto.randomUUID();
    detachedSessionIdRef.current = sessionId;
    detachedPreviewRuntime.sessionId = sessionId;
    url.search = `?preview=1&session=${encodeURIComponent(sessionId)}`;
    url.searchParams.set('project', workspaceId);
    if (new URLSearchParams(window.location.search).has('diagnostics')) url.searchParams.set('diagnostics', '1');
    const popup = window.open(url.toString(), `eddy-preview-${sessionId}`, 'popup=yes,width=1280,height=820');
    if (!popup) {
      detachedSessionIdRef.current = null;
      detachedPreviewRuntime.sessionId = null;
      setProjectDataNotice({ tone: 'error', message: 'The browser blocked the detached preview. Allow pop-ups for Eddy, then try Detach preview again.' });
      return;
    }
    popupRef.current = popup;
    detachedPreviewRuntime.popup = popup;
    setDetached(true);
    savePreviewState({ ...previewState, frame: playerRef.current?.getCurrentFrame() ?? frameRef.current }, workspaceId, sessionId);
  };

  const closeDetachedPreview = () => {
    channelRef.current?.postMessage({ type: 'close' } satisfies PreviewMessage);
    popupRef.current?.close();
    popupRef.current = null;
    detachedPreviewRuntime.popup = null;
    setDetached(false);
    detachedSessionIdRef.current = null;
    detachedPreviewRuntime.sessionId = null;
  };

  const resolutionName = `${composition.width}x${composition.height}`;
  const centreCamera = async () => {
    if (centreControllerRef.current) { centreControllerRef.current.abort(); centreControllerRef.current = null; setCentreWorking(false); return; }
    const controller = new AbortController();
    centreControllerRef.current = controller;
    setCentreWorking(true);
    try {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const bounds = await getCompositionVisualBoundsAsync(composition, controller.signal);
      if (bounds && !controller.signal.aborted && compositionRef.current === composition) {
        const x = (bounds.left + bounds.right) / 2, y = (bounds.top + bounds.bottom) / 2;
        commit((current) => ({ ...current, frameOriginX: Math.round(x - current.width / 2), frameOriginY: Math.round(y - current.height / 2) }));
      }
    } catch (error) {
      if (!controller.signal.aborted) setProjectDataNotice({ tone: 'error', message: `Centre failed: ${String(error)}` });
    } finally {
      if (centreControllerRef.current === controller) { centreControllerRef.current = null; setCentreWorking(false); }
    }
  };

  const exportProjectJson = async () => {
    try {
    const snapshot = createProjectSnapshot({
      projectId: workspaceId,
      projectTitle: canonicalProjectTitle,
      baseSourceRevision: server.initialWorkspace.sourceRevision,
      document: { ...composition, name: canonicalProjectTitle },
    });
    const assets = await packAssets(snapshot.document);
    const blobUrl = URL.createObjectURL(portableBlob({ ...snapshot, assets }));
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = projectSnapshotFilename(workspaceId, snapshot.exportedAt);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
    setProjectDataNotice({ tone: 'success', message: 'Project JSON snapshot exported.' });
    } catch (error) { setProjectDataNotice({ tone: 'error', message: String(error) }); }
  };

  const openAudioMagnifier = () => { setMagnifierOpen(false); setSelectedTransition(null); setAudioMagnifierOpen(true); };
  const closeAudioMagnifier = () => { setAudioMagnifierOpen(false); setAudioAuditionId(null); requestAnimationFrame(() => focusTimelineTool('Magnify selected audio')); };
  // Mixing, enabling and detaching take a clip, so the Audio & speech dialog can act on any clip, not only the selection.
  const changeAudioMix = (mix: import('./editor/document').AudioMix, target: CompositionElement | null | undefined = selectedElement, historyKey?: string) => {
    if (!target || serverReadOnly || server.projectBusy || elementAncestry(composition,target).some(item=>item.locked)) return;
    const update = (current: CompositionDocument) => updateElement(enableCompositionAudio(current),target.id,element=>withClipAudio(element,mix));
    if (historyKey) commitContinuous(historyKey, update); else commit(update);
  };
  const splitSelectedMedia = () => {
    if (!selectedElement || serverReadOnly || server.projectBusy || playing || frame<=selectedElement.inFrame || frame>=selectedElement.outFrame || elementAncestry(composition,selectedElement).some(item=>item.locked)) return;
    const id=`${selectedElement.kind}-${crypto.randomUUID()}`;
    commit(current=>splitMediaClip(current,selectedElement.id,frame,id)); setSelectedIds([id]);
  };
  const enableSelectedAudio = async (target: CompositionElement | null | undefined = selectedElement) => {
    if (!target || audioBusy || serverReadOnly || server.projectBusy) return;
    const baseline=composition, element=target, controller=new AbortController(); audioOperation.current=controller;
    setAudioBusy(true);
    try {
      if (element.videoAppearance && !(await inspectMedia(element.videoAppearance.src,controller.signal)).hasAudio) throw new Error('This video has no audio stream.');
      if (audioAuthority.current.document!==baseline || audioAuthority.current.id!==element.id || audioAuthority.current.readOnly || audioAuthority.current.busy) return;
      changeAudioMix({...clipAudio(element)??{muted:false,gain:1,fadeInFrames:0,fadeOutFrames:0},muted:false},element);
    } catch (error) { if(!controller.signal.aborted)setProjectDataNotice({tone:'error',message:error instanceof Error?error.message:String(error)}); }
    finally { if(audioOperation.current===controller){audioOperation.current=null;setAudioBusy(false);} }
  };
  const detachSelectedAudio = async (target: CompositionElement | null | undefined = selectedElement) => {
    if (!target?.videoAppearance || serverReadOnly || server.projectBusy || audioBusy || elementAncestry(composition,target).some(item=>item.locked)) return;
    const baseline=composition, element=target, controller=new AbortController(); audioOperation.current=controller;
    setAudioBusy(true);
    try {
      const file=await extractVideoAudio(element.videoAppearance!.src,element.name,controller.signal);
      const src=await server.uploadImage(file); controller.signal.throwIfAborted();
      if (audioAuthority.current.document!==baseline || audioAuthority.current.id!==element.id || audioAuthority.current.readOnly || audioAuthority.current.busy) throw new Error('The composition changed during extraction. The extracted audio is saved in Media; select it to insert.');
      const id=`audio-${crypto.randomUUID()}`;
      commit(current=>detachVideoAudio(current,element.id,src,id)); setSelectedIds([id]); setAudioMagnifierOpen(true);
    } catch (error) { if(!controller.signal.aborted)setProjectDataNotice({tone:'error',message:error instanceof Error?error.message:String(error)}); }
    finally { if(audioOperation.current===controller){audioOperation.current=null;setAudioBusy(false);} }
  };
  const documentRendererProps = useMemo(() => ({
    composition,
    audio: !detached,
    auditionId: audioAuditionId,
    selectedIds,
    highlightedId,
    interactive: true,
    polygonEditing: undefined,
  }), [composition, detached, audioAuditionId, highlightedId, selectedIds, polygonEditing]);

  // Editor shortcuts: Space plays; arrows nudge the selection (shift for x10); [ and ] set its start and end to the
  // playhead; H shows or hides it. Ignored while typing, while a canvas geometry editor owns the keys, or under a dialog.
  useEffect(() => {
    const nudgeKey = 'shortcut-nudge:' + selectedIds.join(',');
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || dialog) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input,textarea,select,[contenteditable],[role=dialog],[role=menu],[role=listbox]')) return;
      if (polygonEditing || maskEditing || pathEditing || motionEditing || perspectiveEditId || perspectiveContentsId || reframeMode) return;
      if (event.key === ' ') { if (target?.closest('button')) return; event.preventDefault(); if (playingRef.current) pausePlayback(); else startPlayback(); return; }
      if (serverReadOnly || server.projectBusy || !selectedIds.length) return;
      const arrow = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[event.key];
      if (arrow) {
        event.preventDefault(); const step = event.shiftKey ? 10 : 1;
        updateSelected(element => element.locked ? element : { ...element, base: { ...element.base, x: element.base.x + arrow[0] * step, y: element.base.y + arrow[1] * step } }, nudgeKey);
        return;
      }
      if (event.key === '[' || event.key === ']') {
        event.preventDefault(); const at = Math.round(frameRef.current);
        updateSelected(element => element.locked || isMediaClip(element) ? element : event.key === '['
          ? { ...element, inFrame: Math.max(0, Math.min(at, element.outFrame - 1)) }
          : { ...element, outFrame: Math.min(compositionRef.current.duration, Math.max(at + 1, element.inFrame + 1)) });
        return;
      }
      if (event.key === 'h' || event.key === 'H') { event.preventDefault(); updateSelected(element => element.locked ? element : { ...element, visible: !element.visible }); }
    };
    const up = (event: KeyboardEvent) => { if (event.key.startsWith('Arrow')) endContinuous(nudgeKey); };
    window.addEventListener('keydown', key); window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('keyup', up); };
  });

  return (
    <EditorShell readOnly={serverReadOnly} workspaceClassName={`studio-workspace editor-workspace is-tab-${rightPane} ${view === 'takes' ? 'is-takes' : ''}`} onExit={server.onExit}
      title={<>
        <DraftInput className="project-title" value={canonicalProjectTitle} disabled={serverReadOnly} maxLength={200} aria-label="Project name" title="Rename project" onApply={draft => {
          const name = draft.trim();
          if (!name) return null;
          if (name !== canonicalProjectTitle) commitContinuous('project:name', (current) => ({ ...current, name }));
          return name;
        }} onEditEnd={() => endContinuous('project:name')} />
        <div
          className={`workspace-status is-${saveState.kind}`}
          role="status"
        >
          {server.agentActive && <i className="agent-flag" aria-label="Agent changes" />}<b>{server.agentActive ? 'Agent changes · Editing paused' : saveState.kind === 'saved' ? serverReadOnly ? 'Read only' : 'Saved' : saveState.label}</b>
          {saveState.kind === 'server-error' && <small>{saveState.detail}</small>}
          {recoveryUnavailable && <small role="alert">Browser recovery storage is unavailable. Keep this tab open until saved, or export local JSON.</small>}
          {['network', 'server-error'].includes(saveState.kind) && <button onClick={() => setSaveAttempt((attempt) => attempt + 1)}>Retry save</button>}

        </div>
        {server.viewStatus}
      </>}
      actions={<>
        <button type="button" className="editor-icon-button editor-undo" title="Undo (⌘Z)" onClick={undo} disabled={!canUndo}>Undo</button>
        <button type="button" className="editor-icon-button editor-redo" title="Redo (⇧⌘Z)" onClick={redo} disabled={!canRedo}>Redo</button>
        <Popover className="editor-settings" accessibleLabel="Project settings" label={<><span aria-hidden="true">⚙</span><span className="editor-wide-only"> {composition.width}×{composition.height} · {composition.fps}fps · {+(composition.duration / composition.fps).toFixed(2)}s</span></>}>
          <ProjectSettings serverReadOnly={serverReadOnly} resolutionName={resolutionName} commit={commit} composition={composition} commitContinuous={commitContinuous} endContinuous={endContinuous} reframeMode={reframeMode} playingRef={playingRef} pausePlayback={pausePlayback} setReframeMode={setReframeMode} centreWorking={centreWorking} centreCamera={centreCamera} canvasZoom={canvasZoom} setCanvasZoom={setCanvasZoom} />
        </Popover>
        <span className="editor-view-switch" role="group" aria-label="View"><button type="button" aria-pressed={view === 'takes'} onClick={() => { pausePlayback(); setView('takes'); }}>Takes</button><button type="button" aria-pressed={view === 'tweak'} onClick={() => setView('tweak')}>Tweak</button></span>
        <button type="button" className="editor-wide-only" disabled={serverReadOnly || server.projectBusy || saveState.kind !== 'saved' || !server.onCreateCheckpoint} onClick={saveVersion}>Save version</button>
        <Popover className="editor-export" panelClassName="editor-export-panel" accessibleLabel="Export MP4 options" title="Export MP4" label="Export">{server.exportPanel}</Popover>
        <AppMenu items={[
          { label: 'Back to Projects', onSelect: server.onExit, divider: false },
          { label: 'Versions…', disabled: saveState.kind !== 'saved' || server.projectBusy, onSelect: () => openDialog('versions'), divider: true },
          { label: 'Save version', disabled: serverReadOnly || server.projectBusy || saveState.kind !== 'saved' || !server.onCreateCheckpoint, onSelect: saveVersion },
          { label: 'Media library…', onSelect: () => openDialog('media') },
          { label: 'Import JSON…', onSelect: server.onImportProject, divider: true },
          { label: 'Export JSON', onSelect: () => void exportProjectJson() },
          { label: 'New project…', onSelect: server.onNewProject },
          // In the artifact a detached preview can only be an overlay, so the menu leaves it out there.
          ...(inArtifact ? [] : [{ label: detached ? 'Dock preview' : 'Detach preview', onSelect: detached ? closeDetachedPreview : detachPreview, divider: true }]),
          { label: 'Audio & speech…', onSelect: () => openDialog('audio'), divider: inArtifact },
          { label: 'Model defaults & benchmark…', onSelect: () => openDialog('models') },
        ]} />
      </>}
      before={<>
          {svgInput && <SvgImportDialog replace={!!svgInput.elementId} onClose={()=>setSvgInput(null)} onApply={geometry=>{
            if(serverReadOnly||server.projectBusy)throw new Error('This composition is currently read only.');
            if(svgInput.elementId){const next=replacePolygonFromSvg(compositionRef.current,svgInput.elementId,geometry);commit(next);setSelectedPolygonPoint(0);}
            else {const elements=elementsFromSvg(geometry,compositionRef.current,frame);commit(current=>({...current,elements:[...current.elements,...elements]}));setSelectedIds([elements[0].id]);}
          }}/>}
      </>}
      after={<>
          <EditorDialog open={dialog === 'versions'} title="Versions" onClose={closeDialog} className="editor-versions-dialog">{server.historyPanel}</EditorDialog>
          <EditorDialog open={dialog === 'media'} title="Media library" onClose={closeDialog} className="editor-media-dialog">{typeof server.mediaPanel === 'function' ? server.mediaPanel({
              document:composition,selectedElement,
              onInsert:(asset,url)=>{const kind=mediaKind(asset);if(kind)addElement(kind,{url,name:asset.filename,audio:asset.metadata?.importMode==='with-audio',durationSeconds:asset.metadata?.durationSeconds});},
              onReplace:(asset,url,shift,duration)=>{if(serverReadOnly||server.projectBusy||!selectedElement)return;if(elementAncestry(composition,selectedElement).some(item=>item.locked))throw new Error('Unlock this clip and its group before replacing media.');const replaced=updateElement(composition,selectedElement.id,item=>replaceElementMedia(item,asset,url));const next=shift&&duration?rippleReplacement(replaced,selectedElement.id,duration*composition.fps):replaced;commit(next);setReplacementPreviewIds([]);},
              onReplacementPreview:ids=>setReplacementPreviewIds(previous=>previous.join('|')===ids.join('|')?previous:ids),
              onSelectElement:id=>{setSelectedIds([id]);setRightPane('inspector');},
            }) : server.mediaPanel}</EditorDialog>
          <EditorDialog open={dialog === 'audio'} title="Audio & speech" onClose={closeDialog} className="editor-audio-dialog"><SoundList document={composition} readOnly={serverReadOnly || server.projectBusy} busy={audioBusy}
            onMix={(element, mix, key) => { setSelectedIds([element.id]); changeAudioMix(mix, element, key); }} onEditEnd={key => endContinuous(key)}
            onEnable={element => { setSelectedIds([element.id]); void enableSelectedAudio(element); }}
            onDetach={element => { setSelectedIds([element.id]); void detachSelectedAudio(element); }}
            onMagnify={element => { setSelectedIds([element.id]); closeDialog(); openAudioMagnifier(); }} />
          {audioLoaded && <Suspense fallback={null}><ScriptPanel document={composition} readOnly={serverReadOnly || server.projectBusy} open={dialog === 'audio'} onChange={commit} onInsert={(asset,url)=>addElement('audio',{url,name:asset.filename,durationSeconds:asset.metadata?.durationSeconds})}/></Suspense>}</EditorDialog>
          <EditorDialog open={dialog === 'models'} title="Model defaults & benchmark" onClose={closeDialog} className="editor-models-dialog">{modelsLoaded && <Suspense fallback={null}><ModelDefaults open={dialog === 'models'} readOnly={serverReadOnly} /></Suspense>}</EditorDialog>
          {projectDataNotice && <p className={`project-data-notice editor-notice is-${projectDataNotice.tone}`} role={projectDataNotice.tone === 'error' ? 'alert' : 'status'}>{projectDataNotice.message}<button type="button" aria-label="Dismiss" onClick={() => setProjectDataNotice(null)}>✕</button></p>}
          {saveConflict && <div className="project-confirm-backdrop">
            <section className="project-confirm-dialog" role="dialog" aria-modal="true">
              <h2>Server project changed</h2>
              <p>{recoveryUnavailable ? 'Browser recovery storage is unavailable. Export local JSON before leaving.' : 'Your unsent document is preserved in browser recovery storage.'} The server is now at revision {saveConflict.currentRevision}; Eddy will not merge or overwrite it automatically.</p>
              <footer>
                <button disabled={recoveryUnavailable} onClick={() => setProjectDataNotice({ tone: 'info', message: 'The local recovery copy remains stored in this browser.' })}>Keep local recovery copy</button>
                <button onClick={exportProjectJson}>Export local version as JSON</button>
                <button className="accent-button" onClick={() => window.location.reload()}>Reload server version</button>
              </footer>
            </section>
          </div>}
      </>}>
        <section className={`stage-panel ${polygonEditing || maskEditing || pathEditing || motionEditing || perspectiveEditId || perspectiveContentsId ? 'is-geometry-focused' : ''}`}>
          {motionEditing && selectedElement && <FocusedMotionEditor key={selectedElement.id} element={selectedElement} width={composition.width} height={composition.height} fps={composition.fps} onDone={finishMotion}
            editing={{ selected: motionKey, onSelect: setMotionKey, onChange: next => commitContinuous(`motion:${selectedElement.id}:path`, current => updateElement(current, selectedElement.id, element => ({ ...element, base: next.base, tracks: next.tracks }))), onEnd: () => endContinuous(`motion:${selectedElement.id}:path`) }} />}
          {perspectiveEditId&&selectedElement?.perspective?.enabled&&<FocusedPerspectiveEditor key={selectedElement.id} composition={composition} element={selectedElement} frame={frame}
            onChange={perspective=>updateSingle(selectedElement.id,element=>({...element,perspective}),`perspective:${selectedElement.id}:geometry`)} onEnd={()=>endContinuous(`perspective:${selectedElement.id}:geometry`)} onDone={()=>{endContinuous(`perspective:${selectedElement.id}:geometry`);setPerspectiveEditId(null);}}/>}
          {perspectiveContentsId&&getElement(composition,perspectiveContentsId)&&<div className="focused-polygon focused-plane-contents" onPointerDown={event=>event.stopPropagation()} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setPerspectiveContentsId(null);}}}>
            <div className="geometry-mode-actions"><span>Group contents · flat local space · select through Layers or preview, edit in Inspector</span><button onClick={()=>setPerspectiveContentsId(null)}>Done · Esc</button></div>
            <div className="flat-plane-preview"><DocumentPreview composition={localPlaneDocument(composition,getElement(composition,perspectiveContentsId)!,false)} frame={frame} interactive selectedIds={selectedIds} onSelectElement={id=>{if(id)setSelectedIds([id]);}}/></div>
          </div>}
          {pathEditing && selectedElement?.segments && <FocusedPathEditor key={selectedElement.id} segments={selectedElement.segments} fillRule={selectedElement.fillRule??'nonzero'} editing={{selected:pathNodeIndex,onSelect:setSelectedPathNode,onChange:changePathSegments,onEnd:()=>endContinuous(`path:${selectedElement.id}:nodes`)}} onDone={finishPath}/>}
          {maskEditing && selectedElement && <FocusedMaskEditor key={selectedElement.id} composition={composition} element={selectedElement} frame={frame}
            onChange={mask => updateSingle(selectedElement.id, element => ({ ...element, mask }), `mask:${selectedElement.id}:geometry`)} onEditEnd={() => endContinuous(`mask:${selectedElement.id}:geometry`)} onDone={finishMask} />}
          {polygonEditing && selectedElement?.points && <FocusedPolygonEditor key={selectedElement.id} points={selectedElement.points} editing={polygonEditing} onDone={finishPolygon} />}
          {reframeMode ? reframeGeometry?.key === reframeKey ? (
            <div className="stage-viewport is-reframing">
              <ReframeCanvas
                composition={composition}
                frame={frame}
                guideCenter={reframeGeometry.guide}
                motionBounds={reframeGeometry.bounds}
                onOriginChange={(x, y) => commitContinuous('canvas:frame-origin', (current) => ({ ...current, frameOriginX: x, frameOriginY: y }))}
                onOriginChangeEnd={() => endContinuous('canvas:frame-origin')}
              />
            </div>
          ) : <div className="stage-viewport" role="status">Calculating exact reframe bounds…</div> : (
            <div ref={stageRef} className="stage-viewport sites-session-preview" title="Click to select an object. Alt-click selects its painted child; Shift-click adds or removes.">
              <PreviewFit width={composition.width} height={composition.height} zoom={canvasZoom === 'fit' || polygonEditing || maskEditing || pathEditing || motionEditing ? undefined : Number(canvasZoom)/100} onPointerDownCapture={selectElementFromDockedPreview}>
                <Player
                  key={`${composition.id}-${composition.width}-${composition.height}-${previewRecovery.generation}`}
                  ref={playerRef}
                  component={DocumentRenderer}
                  errorFallback={previewRecovery.errorFallback}
                  inputProps={documentRendererProps}
                  durationInFrames={composition.duration}
                  initialFrame={Math.max(0, Math.min(composition.duration - 1, frameRef.current))}
                  compositionWidth={composition.width}
                  compositionHeight={composition.height}
                  fps={composition.fps}
                  playbackRate={previewPlaybackRate}
                  preservePitch
                  moveToBeginningWhenEnded={false}
                  acknowledgeRemotionLicense
                  controls={false}
                  style={{ width: '100%', height: '100%' }}
                />
              </PreviewFit>
            </div>
          )}
          <Transport playing={playing} pausePlayback={pausePlayback} startPlayback={startPlayback} seek={seek} transportFrameRef={transportFrameRef} composition={composition} frame={frame} transportTimeRef={transportTimeRef} transportScrubberRef={transportScrubberRef} beginScrubberDrag={beginScrubberDrag} scrubberDraggingRef={scrubberDraggingRef} previewScrubberFrame={previewScrubberFrame} finishScrubberDrag={finishScrubberDrag} previewPlaybackRate={previewPlaybackRate} setPreviewPlaybackRate={setPreviewPlaybackRate} detached={detached} closeDetachedPreview={closeDetachedPreview} detachPreview={detachPreview} />
        </section>


        <div className="editor-tabs" role="tablist" aria-label="Editor panels">
          <button id="selection-tab" role="tab" aria-selected={rightPane === 'inspector'} aria-controls="object-inspector-panel" onClick={() => setRightPane('inspector')}>Selection</button>
          <button id="layers-tab" role="tab" aria-selected={rightPane === 'layers'} aria-controls="timeline-panel" onClick={() => setRightPane('layers')}>Layers</button>
        </div>
        <aside id="object-inspector-panel" className="inspector-panel">
          <div className="panel-title inspector-heading"><b>Selection</b><span>{selectedElement?.kind ?? `${rows.length} objects`}</span></div>
          {convertOpen && selectedElement && <div className="convert-element-control"><label className="text-field"><span>Convert type</span><MenuSelect aria-label="Convert type" value={selectedElement.kind} onChange={event => convertElement(event.target.value as ConvertibleKind)}>{(['text','shape','polygon','filled-path','image','path'] as ConvertibleKind[]).map(kind => <option key={kind} value={kind}>{kind}</option>)}</MenuSelect></label><button onClick={() => setConvertOpen(false)}>Cancel conversion</button></div>}

          {selectedElement && (selectedElement.parentId || selectedElement.kind === 'group') && <nav className="object-hierarchy" aria-label="Object hierarchy">
            <b>Object hierarchy</b>
            {elementAncestry(composition, selectedElement).map(element => <button key={element.id} data-select-element={element.id} aria-current={element.id === selectedElement.id ? 'true' : undefined}
              title={elementDisplayName(element.name)} onClick={() => selectElementFromCanvas(element.id)}>{elementIcon(element.kind)} {elementDisplayName(element.name)}</button>)}
            <small>Alt-click the canvas to select a painted child.</small>
          </nav>}

          <SelectionPanel flashElement={flashElement} rightPane="inspector" serverReadOnly={serverReadOnly} selectedIds={selectedIds} alignSelection={alignSelection} nudge={nudge} composition={composition} setBase={setBase} selectedElement={selectedElement} updateSingle={updateSingle} endContinuous={endContinuous} animatedStatus={animatedStatus} fittingSize={fittingSize} fitSelectedContent={fitSelectedContent} selectedLayerCount={selectedLayerCount} selectedLayerPosition={selectedLayerPosition} commitContinuous={commitContinuous} perspectiveEditId={perspectiveEditId} commit={commit} setPerspectiveEditId={setPerspectiveEditId} pausePlayback={pausePlayback} setReframeMode={setReframeMode} finishPolygon={finishPolygon} maskEditId={maskEditId} setMaskEditId={setMaskEditId} pathEditId={pathEditId} setPathEditId={setPathEditId} motionPath={{ active: motionEditing, toggle: toggleMotionPath }} setPerspectiveContentsId={setPerspectiveContentsId} motionProperty={motionProperty} setMotionProperty={setMotionProperty} selectedTransition={selectedTransition} setSelectedTransition={setSelectedTransition} frame={frame} maskEditing={maskEditing} finishMask={finishMask} hasNonUniformScaleAnimation={hasNonUniformScaleAnimation} pathEditing={pathEditing} finishPath={finishPath} setSelectedPathNode={setSelectedPathNode} editablePathNodes={editablePathNodes} pathNodeIndex={pathNodeIndex} changePathSegments={changePathSegments} polygonEditId={polygonEditId} setPolygonError={setPolygonError} setSelectedPolygonPoint={setSelectedPolygonPoint} setPolygonEditId={setPolygonEditId} setSvgInput={setSvgInput} polygonPointIndex={polygonPointIndex} changePolygonPoints={changePolygonPoints} reorderPolygonPoint={reorderPolygonPoint} polygonError={polygonError} openAudioMagnifier={openAudioMagnifier} selectedPath={selectedPath} updatePathPoint={updatePathPoint} compositionRef={compositionRef} dormantTransitions={dormantTransitions} selectedActiveRange={selectedActiveRange} transitionContext={transitionContext} addTransition={addTransition} setMagnifierOpen={setMagnifierOpen} seek={seek} deleteTransition={deleteTransition} editTransition={editTransition} transitionError={transitionError} inspectorSpeedRef={inspectorSpeedRef} transitionPreviewMode={transitionPreviewMode} setTransitionPreviewMode={setTransitionPreviewMode} transitionPreviewRate={transitionPreviewRate} setTransitionPreviewRate={setTransitionPreviewRate} />
        </aside>

        <Profiler id="timeline" onRender={recordTimelineRender}>
        <LayerRows composition={composition} timelineSearch={timelineSearch} setTimelineSearch={setTimelineSearch} jumpToTimelineMatch={jumpToTimelineMatch} timelineMatches={timelineMatches} serverReadOnly={serverReadOnly} addElement={addElement} setSvgInput={setSvgInput} openMedia={() => openDialog('media')} selectedElement={selectedElement} selectElementFromCanvas={selectElementFromCanvas} groupSelection={groupSelection} selectedIds={selectedIds} ungroupSelection={ungroupSelection} canUngroup={canUngroup} moveLayer={moveLayer} setRightPane={setRightPane} setConvertOpen={setConvertOpen} duplicateElement={duplicateElement} duplicateTransition={duplicateTransition} selectedTransition={selectedTransition} transitionContext={transitionContext} splitSelectedMedia={splitSelectedMedia} frame={frame} detachSelectedAudio={detachSelectedAudio} audioBusy={audioBusy} flashElement={flashElement} deleteSelection={deleteSelection} audioMagnifierOpen={audioMagnifierOpen} closeAudioMagnifier={closeAudioMagnifier} openAudioMagnifier={openAudioMagnifier} magnifierOpen={magnifierOpen} toggleMagnifier={toggleMagnifier} timelineSnap={timelineSnap} setTimelineSnap={setTimelineSnap} setTimelineZoom={setTimelineZoom} timelineZoom={timelineZoom} timelineBase={timelineBase} audioMagnifierRef={audioMagnifierRef} server={server} playing={playing} audioAuditionId={audioAuditionId} seek={seek} changeAudioMix={changeAudioMix} updateSingle={updateSingle} setAudioAuditionId={setAudioAuditionId} enableSelectedAudio={enableSelectedAudio} timelineScrollRef={timelineScrollRef} timelinePlayheadClipRef={timelinePlayheadClipRef} seekFromTrack={seekFromTrack} rulerPlayheadRef={rulerPlayheadRef} timelineRows={timelineRows} collapsedTimeline={collapsedTimeline} visibleRanges={visibleRanges} rows={rows} replacementPreviewIds={replacementPreviewIds} transitionDropTargetId={transitionDropTargetId} layerDrop={layerDrop} layerDragHandlers={layerDragHandlers} setCollapsedTimeline={setCollapsedTimeline} selectElement={selectElement} setSelectedTransition={setSelectedTransition} setMotionProperty={setMotionProperty} commitContinuous={commitContinuous} endContinuous={endContinuous} setMagnifierOpen={setMagnifierOpen} setAudioMagnifierOpen={setAudioMagnifierOpen} animationHandlers={animationHandlers} timelinePlayheadRef={timelinePlayheadRef} magnifierRef={magnifierRef} editTransition={editTransition} showAnimationInInspector={showAnimationInInspector} />
        </Profiler>
        <section className="editor-ask-dock" aria-label="Agent">{activity}</section>
        {view === 'takes' && <div className="takes-host"><Suspense fallback={<p className="take-status" role="status">Loading takes…</p>}><Takes projectId={workspaceId} composition={composition} onTweak={id => id === workspaceId ? setView('tweak') : server.onOpenProject?.(id, 'tweak')} /></Suspense></div>}
    </EditorShell>
  );
};
