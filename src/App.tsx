import { Profiler, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type MutableRefObject, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { readMigratedStorage } from './shared/namespaceMigration';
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
import { FocusedPathEditor } from './editor/FocusedPathEditor';
import { movePathNode, pathNodes } from './editor/pathGeometry';
import type { FilledPathSegment } from './editor/document';
import { FocusedPolygonEditor } from './editor/FocusedPolygonEditor';
import { FocusedMaskEditor } from './editor/FocusedMaskEditor';
import { SvgImportDialog } from './editor/SvgImportDialog';
import { elementsFromSvg, replacePolygonFromSvg } from './editor/svgGeometry';
import { ScriptPanel } from './sites/ScriptPanel';
import { makeAudioAppearance } from './editor/document';
import { mediaKind, replaceElementMedia, type EditorMediaContext } from './editor/mediaActions';
import { clipAudio, detachVideoAudio, editMediaClip, enableCompositionAudio, isMediaClip, rippleReplacement, splitMediaClip, withClipAudio } from './editor/mediaClips';
import { extractVideoAudio, inspectMedia } from './editor/audioMedia';
import { AudioMagnifier, type AudioMagnifierHandle } from './editor/AudioMagnifier';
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

type PreviewPlaybackRate = 0.5 | 1 | 1.5 | 2;
const playbackRateStorageKey = 'eddy.preview-playback-rate.v1';
const DEFAULT_PREVIEW_PLAYBACK_RATE: PreviewPlaybackRate = 1;
const PREVIEW_PLAYBACK_RATES: PreviewPlaybackRate[] = [0.5, 1, 1.5, 2];
const DETACHED_SYNC_INTERVAL_MS = 2000;

const detachedPreviewRuntime: { popup: Window | null; sessionId: string | null } = {
  popup: null,
  sessionId: null,
};

const readPreviewPlaybackRate = (): PreviewPlaybackRate => {
  try {
    const stored = readMigratedStorage(localStorage, playbackRateStorageKey);
    const value = Number(stored);
    if (stored && PREVIEW_PLAYBACK_RATES.includes(value as PreviewPlaybackRate)) return value as PreviewPlaybackRate;
  } catch { /* Browser preferences are optional. */ }
  return DEFAULT_PREVIEW_PLAYBACK_RATE;
};

const recordTimelineRender = () => markDiagnostic('timelineRenders');

type ConvertibleKind = Exclude<CompositionElement['kind'], 'group'>;

const NumberField = ({ label, value, unit, step = 1, min, max, status, onChange, onEditEnd }: { label: string; value: number; unit?: string; step?: number; min?: number; max?: number; status?: string; onChange: (value: number) => void; onEditEnd?: () => void }) => {
  const displayValue = Number.isFinite(value) ? value : 0;
  return <label className={`number-field ${status ? 'is-animated-value' : ''}`}>
    <span>{label}{status && <em title={`${status}. The input sets the default value. A transition sets the canvas value at this frame.`}>{status}</em>}</span>
    <div><NumericInput aria-label={label} min={min} max={max} value={Number(displayValue.toFixed(step < 1 ? Math.ceil(-Math.log10(step)) : 2))} step={step} onCommit={onChange} onEditEnd={onEditEnd} />{unit && <i>{unit}</i>}</div>
  </label>;
};

const ColourField = ({ label, value, onChange, onEditEnd }: { label: string; value: string; onChange: (value: string) => void; onEditEnd?: () => void }) => (
  <label className="colour-field">
    <span>{label}</span>
    <input type="color" value={value.startsWith('#') && value.length === 7 ? value : '#ffffff'} onChange={(event) => onChange(event.target.value)} onBlur={onEditEnd} />
    <input aria-label={`${label} value`} value={value} onChange={(event) => onChange(event.target.value)} onBlur={onEditEnd} />
  </label>
);

const TextContentField = ({ value, onCommit, onEditEnd }: { value: string; onCommit: (value: string) => void; onEditEnd: () => void }) => {
  const [draft, setDraft] = useState(value);
  const commitRef = useRef(onCommit);
  const editEndRef = useRef(onEditEnd);
  const timerRef = useRef<number | null>(null);
  commitRef.current = onCommit;
  editEndRef.current = onEditEnd;

  useEffect(() => setDraft(value), [value]);

  useEffect(() => {
    if (draft === value) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      commitRef.current(draft);
    }, 180);
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
    };
  }, [draft, value]);

  const finish = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    if (draft !== value) commitRef.current(draft);
    editEndRef.current();
  };

  return <label className="text-field"><span>Text</span><textarea value={draft} rows={4} onChange={(event) => setDraft(event.target.value)} onBlur={finish} /></label>;
};

const ShapeElementPreview = ({ element, frame }: { element: CompositionElement; frame: number }) => {
  const width = Math.max(1, resolveProperty(element, 'width', frame) * resolveProperty(element, 'scaleX', frame));
  const height = Math.max(1, resolveProperty(element, 'height', frame) * resolveProperty(element, 'scaleY', frame));
  const appearance = element.shapeAppearance!;
  const maxDimension = Math.max(width, height);
  const previewScale = Math.min(1, 120 / maxDimension);
  return <div className="element-isolation-preview">
    <span>Element preview · frame {frame}</span>
    <div className="element-preview-stage">
      <div style={{
        width: Math.max(8, width * previewScale),
        height: Math.max(8, height * previewScale),
        background: appearance.fill,
        border: appearance.borderWidth ? `${Math.max(1, appearance.borderWidth * previewScale)}px solid ${appearance.borderColor}` : undefined,
        borderRadius: appearance.ellipse ? '50%' : Math.min(60, appearance.radius * previewScale),
        transform: `perspective(600px) rotateX(${resolveProperty(element, 'rotationX', frame)}deg) rotateY(${resolveProperty(element, 'rotationY', frame)}deg) rotateZ(${resolveProperty(element, 'rotation', frame)}deg) skew(${resolveProperty(element, 'skewX', frame)}deg, ${resolveProperty(element, 'skewY', frame)}deg)`,
        transformStyle: 'preserve-3d',
        opacity: resolveProperty(element, 'opacity', frame),
      }} />
    </div>
  </div>;
};

const ImageSourceField = ({ value, onCommit, video = false }: { value: string; onCommit: (value: string) => void; video?: boolean }) => {
  const [draft, setDraft] = useState(value);

  useEffect(() => setDraft(value), [value]);
  const result = useMemo(() => normaliseImageSourceInput(draft), [draft]);
  const apply = () => {
    if (result.error) return;
    setDraft(result.value);
    if (result.value !== value) onCommit(result.value);
  };
  const addressField = <>
    <label className="text-field"><span>{video ? 'Video URL' : 'Image URL'}</span><input value={draft} spellCheck={false} autoCapitalize="none" autoCorrect="off" placeholder="/api/projects/…/assets/…" onChange={(event) => setDraft(event.target.value)} onBlur={apply} onKeyDown={(event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        apply();
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDraft(value);
      }
    }} /></label>
    <div className={`image-source-status ${result.error ? 'is-error' : ''}`}><span>{result.error ?? result.note}</span><button type="button" disabled={Boolean(result.error) || result.value === value} onMouseDown={(event) => event.preventDefault()} onClick={apply}>Apply</button></div>
  </>;
  return <div className="image-source-control">
      <small>Choose and use assets in Media.</small>
      <details className="sites-image-address"><summary>{video ? 'Video address' : 'Image address'}</summary>{addressField}</details>
  </div>;
};

const ImageElementPreview = ({ element }: { element: CompositionElement }) => {
  const source = resolveImageSource(element.imageAppearance?.src ?? '');
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [source]);
  return <div className="element-isolation-preview">
    <span>Element preview</span>
    <div className="element-preview-stage">
      {source && !failed
        ? <img key={source} src={source} alt="" onError={() => setFailed(true)} style={{ maxWidth: '88%', maxHeight: '88%', objectFit: element.imageAppearance?.fit ?? 'contain', borderRadius: element.imageAppearance?.radius ?? 0 }} />
        : <div className="image-preview-empty"><b>{failed ? 'Image unavailable' : 'No image selected'}</b></div>}
    </div>
  </div>;
};

export type ServerWorkspace = { projectTitle?: string; workspaceRevision: number; committedRevision: number | null; workingRevision: number | null; currentRunId: string | null; workingDirty: boolean; sourceRevision: number; document: CompositionDocument };
export type EditorPreviewHandle = { document: CompositionDocument; viewKey?: string; player: PlayerRef; element: HTMLDivElement; seek: (frame: number) => void; play: () => void; pause: () => void };
type EditorServerProps = {
  initialWorkspace: ServerWorkspace;
  userId: string;
  readOnly: boolean;
  onExit: () => void;
  onLockLost: (message: string) => void;
  onWorkspaceRevisionChange: (revision: number, savedDocument: CompositionDocument, state: Pick<ServerWorkspace, 'workingRevision' | 'committedRevision' | 'workingDirty'>) => void;
  onSaveStateChange: (saved: boolean) => void;
  onNewProject: () => void;
  onImportProject: () => void;
  exportPanel: ReactNode;
  mediaPanel: ReactNode | ((context: EditorMediaContext) => ReactNode);
  onCreateCheckpoint?: () => Promise<void>;
  historyPanel: ReactNode;
  onPaneChange: (pane: 'project' | 'media' | 'script' | 'agent' | 'history') => void;
  agentActive: boolean;
  projectBusy: boolean;
  viewStatus?: ReactNode;
  onShowHistory: () => void;
  uploadImage: (file: File) => Promise<string>;
};

type SaveStateKind = 'saved' | 'saving' | 'network' | 'auth' | 'lock-lost' | 'conflict' | 'server-error';
type SaveState = { kind: SaveStateKind; label: string; detail?: string };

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
  const [projectOpen, setProjectOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [rightPane, setRightPane] = useState<'inspector' | 'layers'>('inspector');
  const inspectorToggle = useRef<HTMLButtonElement>(null);
  const collapsedInspectorToggle = useRef<HTMLButtonElement>(null);
  const [projectPane, setProjectPane] = useState<'project' | 'media' | 'script' | 'agent' | 'history'>(server.agentActive ? 'agent' : 'project');
  useEffect(() => { if (server.agentActive) { setProjectPane('agent'); setProjectOpen(true); server.onPaneChange('agent'); } }, [server.agentActive]);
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
  const [timelineZoom, setTimelineZoom] = useState(1.5);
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
    const transform = `translateX(${next / composition.duration * Math.round(900 * timelineZoom)}px)`;
    if (timelinePlayheadRef.current) timelinePlayheadRef.current.style.transform = transform;
    if (rulerPlayheadRef.current) rulerPlayheadRef.current.style.transform = transform;
    magnifierRef.current?.paintFrame(next);
    audioMagnifierRef.current?.paintFrame(next);
    inspectorSpeedRef.current?.paintFrame(next);
  }, [composition.duration, composition.fps, timelineZoom]);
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
  useEffect(() => { if (polygonEditId) { setInspectorOpen(true); setRightPane('inspector'); } }, [polygonEditId]);
  useEffect(()=>{if(perspectiveEditId && (serverReadOnly||selectedIds.length!==1||selectedIds[0]!==perspectiveEditId||getElement(composition,perspectiveEditId)?.locked||!getElement(composition,perspectiveEditId)?.perspective?.enabled)){endContinuous(`perspective:${perspectiveEditId}:geometry`);setPerspectiveEditId(null);}if(perspectiveContentsId&&!getElement(composition,perspectiveContentsId))setPerspectiveContentsId(null);},[selectedIds,perspectiveEditId,perspectiveContentsId,composition,serverReadOnly]);
  useEffect(()=>{if(!perspectiveEditId&&!perspectiveContentsId)return;const key=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();if(perspectiveEditId)endContinuous(`perspective:${perspectiveEditId}:geometry`);setPerspectiveEditId(null);setPerspectiveContentsId(null);}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[perspectiveEditId,perspectiveContentsId]);
  useEffect(()=>{if(maskEditId||pathEditId||polygonEditId||reframeMode){if(perspectiveEditId)endContinuous(`perspective:${perspectiveEditId}:geometry`);setPerspectiveEditId(null);setPerspectiveContentsId(null);}},[maskEditId,pathEditId,polygonEditId,reframeMode]);
  useEffect(() => { if (selectedTransition) { setInspectorOpen(true); setRightPane('inspector'); } }, [selectedTransition?.segmentId]);
  const finishPolygon = () => { if (polygonEditId) endContinuous(`polygon:${polygonEditId}:points`); setPolygonEditId(null); };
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
  const openProjectPane = (pane: typeof projectPane) => {
    if (projectOpen && projectPane === pane) { setProjectOpen(false); return; }
    setProjectPane(pane); setProjectOpen(true); server.onPaneChange(pane); if (pane === 'history') server.onShowHistory();
  };
  const closeObjectPane = () => { setInspectorOpen(false); requestAnimationFrame(() => collapsedInspectorToggle.current?.focus()); };
  const openObjectPane = (pane: typeof rightPane) => {
    if (inspectorOpen && rightPane === pane) { closeObjectPane(); return; }
    setRightPane(pane); setInspectorOpen(true);
  };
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
      setInspectorOpen(true);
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
      textAppearance: kind === 'text' ? { fontFamily: 'Hanken Grotesk', fontWeight: 600, lineHeight: 1.05, textAlign: 'center', color: '#f5f5f1', italic: false, alignment: 'visual' } : undefined,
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
          fontFamily: 'Hanken Grotesk', fontWeight: 600, lineHeight: 1.05, textAlign: 'center', color: '#f5f5f1', italic: false, alignment: 'visual',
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
    setInspectorOpen(true);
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
  const closeAudioMagnifier = () => { setAudioMagnifierOpen(false); setAudioAuditionId(null); requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>('[aria-label="Magnify selected audio"]')?.focus()); };
  const changeAudioMix = (mix: import('./editor/document').AudioMix) => {
    if (!selectedElement || serverReadOnly || server.projectBusy || elementAncestry(composition,selectedElement).some(item=>item.locked)) return;
    commit(current=>{const enabled=enableCompositionAudio(current);return updateElement(enabled,selectedElement.id,element=>withClipAudio(element,mix));});
  };
  const splitSelectedMedia = () => {
    if (!selectedElement || serverReadOnly || server.projectBusy || playing || frame<=selectedElement.inFrame || frame>=selectedElement.outFrame || elementAncestry(composition,selectedElement).some(item=>item.locked)) return;
    const id=`${selectedElement.kind}-${crypto.randomUUID()}`;
    commit(current=>splitMediaClip(current,selectedElement.id,frame,id)); setSelectedIds([id]);
  };
  const enableSelectedAudio = async () => {
    if (!selectedElement || audioBusy || serverReadOnly || server.projectBusy) return;
    const baseline=composition, element=selectedElement, controller=new AbortController(); audioOperation.current=controller;
    setAudioBusy(true);
    try {
      if (element.videoAppearance && !(await inspectMedia(element.videoAppearance.src,controller.signal)).hasAudio) throw new Error('This video has no audio stream.');
      if (audioAuthority.current.document!==baseline || audioAuthority.current.id!==element.id || audioAuthority.current.readOnly || audioAuthority.current.busy) return;
      changeAudioMix({...clipAudio(element)??{muted:false,gain:1,fadeInFrames:0,fadeOutFrames:0},muted:false});
    } catch (error) { if(!controller.signal.aborted)setProjectDataNotice({tone:'error',message:error instanceof Error?error.message:String(error)}); }
    finally { if(audioOperation.current===controller){audioOperation.current=null;setAudioBusy(false);} }
  };
  const detachSelectedAudio = async () => {
    if (!selectedElement?.videoAppearance || serverReadOnly || server.projectBusy || audioBusy || elementAncestry(composition,selectedElement).some(item=>item.locked)) return;
    const baseline=composition, element=selectedElement, controller=new AbortController(); audioOperation.current=controller;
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

  const sidebarIcon = (right = false) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={`M3 4h18v16H3ZM${right ? 15 : 9} 4v16`} /></svg>;
  const paneIcons = {script:'M5 3h14v18H5ZM8 7h8M8 11h8M8 15h5',project:'M4 7h16M4 17h16M8 4v6M16 14v6',media:'M3 5h18v14H3ZM4 17l6-6 4 4 3-3 4 5',agent:'M5 6h14v12H5ZM9 10h.1M15 10h.1M9 14h6M12 3v3',history:'M4 6v5h5M5 10a8 8 0 1 1 0 7M12 7v5l3 2'};
  return (
    <main className={`studio-shell sites-editor ${serverReadOnly ? 'is-read-only' : ''}`}>
      {svgInput && <SvgImportDialog replace={!!svgInput.elementId} onClose={()=>setSvgInput(null)} onApply={geometry=>{
        if(serverReadOnly||server.projectBusy)throw new Error('This composition is currently read only.');
        if(svgInput.elementId){const next=replacePolygonFromSvg(compositionRef.current,svgInput.elementId,geometry);commit(next);setSelectedPolygonPoint(0);}
        else {const elements=elementsFromSvg(geometry,compositionRef.current,frame);commit(current=>({...current,elements:[...current.elements,...elements]}));setSelectedIds([elements[0].id]);}
      }}/>}
      <div className={`studio-workspace ${projectPane === 'media' ? 'media-open' : projectPane === 'script' ? 'script-open' : ''} ${projectOpen ? '' : 'project-collapsed'} ${inspectorOpen ? '' : 'inspector-collapsed'}`}>
        <nav className="project-rail" aria-label="Project controls">
          <button aria-label="Back to Projects" title="Back to Projects" onClick={server.onExit}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H4v16h6M14 7l5 5-5 5M8 12h11" /></svg></button>
          <button aria-label={projectOpen ? 'Collapse project sidebar' : 'Expand project sidebar'} title={projectOpen ? 'Collapse project sidebar' : 'Expand project sidebar'} aria-expanded={projectOpen} onClick={() => setProjectOpen(value => !value)}>{sidebarIcon()}</button>
          {(['project','media','script','agent'] as const).map(pane => <button key={pane} className={projectOpen && projectPane === pane ? 'is-active' : ''} aria-label={`${pane[0].toUpperCase()+pane.slice(1)} controls`} title={pane[0].toUpperCase()+pane.slice(1)} aria-pressed={projectOpen && projectPane === pane} aria-expanded={projectOpen && projectPane === pane} onClick={() => openProjectPane(pane)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={paneIcons[pane]} /></svg>{pane === 'agent' && server.agentActive && <i className="agent-flag" aria-label="Agent changes" />}</button>)}
          <span className="rail-space" />
          <button aria-label="History controls" title="History" aria-pressed={projectOpen && projectPane === 'history'} aria-expanded={projectOpen && projectPane === 'history'} className={projectOpen && projectPane === 'history' ? 'is-active' : ''} disabled={!(projectOpen && projectPane === 'history') && (saveState.kind !== 'saved' || server.projectBusy)} onClick={() => openProjectPane('history')}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={paneIcons.history} /></svg></button>
          <b className="rail-brand">Eddy<span>.</span></b>
        </nav>
        <section className={`stage-panel ${polygonEditing || maskEditing || pathEditing || perspectiveEditId || perspectiveContentsId ? 'is-geometry-focused' : ''}`}>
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
              <PreviewFit width={composition.width} height={composition.height} zoom={canvasZoom === 'fit' || polygonEditing || maskEditing || pathEditing ? undefined : Number(canvasZoom)/100} onPointerDownCapture={selectElementFromDockedPreview}>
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
          <div className="transport">
            <button className="play-button" aria-label={playing ? 'Pause preview' : 'Play preview'} onClick={() => playing ? pausePlayback() : startPlayback()}>{playing ? 'Pause' : 'Play'}</button>
            <button className="transport-restart" onClick={() => seek(0)}>Restart</button>
            <label className="transport-number-control transport-frame-control"><span>Frame</span><NumericInput ref={transportFrameRef} aria-label="Current frame" min="0" max={composition.duration - 1} value={frame} onFocus={pausePlayback} onCommit={seek} /></label>
            <label className="transport-number-control transport-time-control"><span>Time</span><NumericInput ref={transportTimeRef} aria-label="Current time" min="0" max={composition.duration / composition.fps} step="0.01" value={(frame / composition.fps).toFixed(2)} onFocus={pausePlayback} onCommit={value => seek(value * composition.fps)} /><i>s</i></label>
            <input
              ref={transportScrubberRef}
              className="transport-scrubber"
              type="range"
              min="0"
              max={composition.duration - 1}
              defaultValue={frame}
              aria-label="Playback position"
              onPointerDown={beginScrubberDrag}
              onInput={(event) => {
                const next = Number(event.currentTarget.value);
                if (scrubberDraggingRef.current) previewScrubberFrame(next);
                else seek(next);
              }}
              onPointerUp={(event) => finishScrubberDrag(Number(event.currentTarget.value))}
              onPointerCancel={(event) => finishScrubberDrag(Number(event.currentTarget.value))}
              onBlur={(event) => finishScrubberDrag(Number(event.currentTarget.value))}
            />
            <label className="preview-rate-control"><span>Speed</span><MenuSelect aria-label="Preview speed" value={previewPlaybackRate} onChange={(event) => setPreviewPlaybackRate(Number(event.target.value) as PreviewPlaybackRate)}>{PREVIEW_PLAYBACK_RATES.map((rate) => <option key={rate} value={rate}>{rate}×</option>)}</MenuSelect></label>
            <button className="transport-dock" onClick={detached ? closeDetachedPreview : detachPreview}>{detached ? 'Dock' : 'Detach'}</button>
            <b className={`transport-connection${detached ? ' is-connected' : ''}`}>{detached ? 'Connected' : 'Docked'}</b>
          </div>
        </section>

        <section className="control-panel" hidden={!projectOpen}>
          <header className="control-panel-header">
            <input key={canonicalProjectTitle} className="project-title" defaultValue={canonicalProjectTitle} disabled={serverReadOnly} maxLength={200} aria-label="Project name" title="Rename project" onBlur={(event) => {
              const name = event.currentTarget.value.trim();
              event.currentTarget.value = name || canonicalProjectTitle;
              if (name && name !== canonicalProjectTitle) commit((current) => ({ ...current, name }));
            }} onKeyDown={(event) => {
              if (event.key === 'Escape') { event.preventDefault(); event.currentTarget.value = canonicalProjectTitle; event.currentTarget.blur(); }
              if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
            }} />
            <div
              className={`workspace-status is-${saveState.kind}`}
              role="status"
              title={[
                saveState.detail,
                navigator.onLine ? 'Server connection online' : 'Server connection offline',
                serverReadOnly ? 'Read-only workspace' : 'Editable workspace',
              ].filter(Boolean).join('\n')}
            >
              <b>{server.agentActive ? 'Agent changes · Editing paused' : saveState.kind === 'saved' ? serverReadOnly ? 'Read only' : 'Saved' : saveState.label}</b>
              {saveState.kind === 'server-error' && <small>{saveState.detail}</small>}
              {recoveryUnavailable && <small role="alert">Browser recovery storage is unavailable. Keep this tab open until saved, or export local JSON.</small>}
              {['network', 'server-error'].includes(saveState.kind) && <button onClick={() => setSaveAttempt((attempt) => attempt + 1)}>Retry save</button>}

            </div>
            {server.viewStatus}
          </header>
          <div className="control-panel-body">
            <div hidden={projectPane !== 'project'}>
              <div className="project-pane-heading"><h2>Project</h2><ActionMenu label="File" items={[
                {label:'New project…',onSelect:server.onNewProject},
                {label:'Import JSON…',onSelect:server.onImportProject},
                {label:'Export JSON',onSelect:exportProjectJson,divider:true},
                {label:'Create History Checkpoint',disabled:serverReadOnly||server.projectBusy||saveState.kind!=='saved',divider:true,onSelect:()=>{void server.onCreateCheckpoint?.().then(()=>{setProjectDataNotice({tone:'success',message:'History checkpoint ready.'});setProjectPane('history');setProjectOpen(true);server.onPaneChange('history');}).catch(error=>setProjectDataNotice({tone:'error',message:String(error)}));}},
              ]} /></div>
              {projectDataNotice && <p className={`project-data-notice is-${projectDataNotice.tone}`} role={projectDataNotice.tone === 'error' ? 'alert' : 'status'}>{projectDataNotice.message}</p>}
            <section className="control-section">
              <h2>Canvas</h2>
              <div className="canvas-resolution">
                <label><span>Format</span><MenuSelect disabled={serverReadOnly} value={['1600x900', '1920x1080', '1080x1080', '1080x1350', '1080x1920'].includes(resolutionName) ? resolutionName : 'custom'} onChange={(event) => {
                  if (event.target.value === 'custom') return;
                  const [width, height] = event.target.value.split('x').map(Number);
                  commit((current) => resizedComposition(current, width, height));
                }}><option value="1600x900">16:9 · 1600 × 900</option><option value="1920x1080">16:9 · 1920 × 1080</option><option value="1080x1080">Square · 1080 × 1080</option><option value="1080x1350">Portrait · 1080 × 1350</option><option value="1080x1920">Story · 1080 × 1920</option><option value="custom">Custom</option></MenuSelect></label>
                <label><span>Width</span><NumericInput aria-label="Canvas width" disabled={serverReadOnly} min="320" max="7680" value={composition.width} onCommit={value => commitContinuous('canvas:width', current => resizedComposition(current, value, current.height))} onEditEnd={() => endContinuous('canvas:width')} /></label>
                <i>×</i>
                <label><span>Height</span><NumericInput aria-label="Canvas height" disabled={serverReadOnly} min="320" max="7680" value={composition.height} onCommit={value => commitContinuous('canvas:height', current => resizedComposition(current, current.width, value))} onEditEnd={() => endContinuous('canvas:height')} /></label>
                <button disabled={serverReadOnly} className={reframeMode ? 'is-active' : ''} aria-pressed={reframeMode} title="Show the output frame over the unchanged animation world and drag it to reframe" onClick={() => { if (!reframeMode && playingRef.current) pausePlayback(); setReframeMode((value) => !value); }}>Reframe</button>
                <button disabled={serverReadOnly} title={centreWorking ? 'Cancel Centre calculation' : 'Centre the output frame on the authored composition bounds'} onClick={centreCamera}>{centreWorking ? 'Cancel Centre…' : 'Centre'}</button>
              </div>
            </section>
              <section className="control-section"><h2>Timing</h2><fieldset disabled={serverReadOnly} className="two-column-fields">
                <NumberField label="Frame rate" unit="fps" value={composition.fps} onChange={value => { if(value > 0 && value <= 120) commitContinuous('canvas:fps',current => ({...current,fps:value})); }} onEditEnd={() => endContinuous('canvas:fps')} />
                <NumberField label="Duration" unit="s" step={0.01} value={composition.duration/composition.fps} onChange={value => { const duration=Math.round(value*composition.fps); if(duration >= 1 && duration <= 1_000_000) commitContinuous('canvas:duration',current => ({...current,duration})); }} onEditEnd={() => endContinuous('canvas:duration')} />
              </fieldset></section>
              <section className="control-section"><h2>View</h2><label className="text-field"><span>Canvas zoom</span><MenuSelect aria-label="Canvas zoom" value={canvasZoom} onChange={event => setCanvasZoom(event.target.value)}><option value="fit">Fit composition</option><option value="100">100%</option><option value="50">50%</option><option value="25">25%</option></MenuSelect></label></section>
              <section className="control-section"><h2>Export</h2>{server.exportPanel}</section>
            </div>
            <div hidden={projectPane !== 'script'}><ScriptPanel document={composition} readOnly={serverReadOnly || server.projectBusy} open={projectOpen && projectPane === 'script'} onChange={commit} onInsert={(asset,url)=>addElement('audio',{url,name:asset.filename,durationSeconds:asset.metadata?.durationSeconds})}/></div>
            <div hidden={projectPane !== 'media'}>{typeof server.mediaPanel === 'function' ? server.mediaPanel({
              document:composition,selectedElement,
              onInsert:(asset,url)=>{const kind=mediaKind(asset);if(kind)addElement(kind,{url,name:asset.filename,audio:asset.metadata?.importMode==='with-audio',durationSeconds:asset.metadata?.durationSeconds});},
              onReplace:(asset,url,shift,duration)=>{if(serverReadOnly||server.projectBusy||!selectedElement)return;if(elementAncestry(composition,selectedElement).some(item=>item.locked))throw new Error('Unlock this clip and its group before replacing media.');const replaced=updateElement(composition,selectedElement.id,item=>replaceElementMedia(item,asset,url));const next=shift&&duration?rippleReplacement(replaced,selectedElement.id,duration*composition.fps):replaced;commit(next);setReplacementPreviewIds([]);},
              onReplacementPreview:ids=>setReplacementPreviewIds(previous=>previous.join('|')===ids.join('|')?previous:ids),
              onSelectElement:id=>{setSelectedIds([id]);setInspectorOpen(true);setRightPane('inspector');},
            }) : server.mediaPanel}</div>
            <div hidden={projectPane !== 'agent'}>{activity}</div>
            <div hidden={projectPane !== 'history'}>{server.historyPanel}</div>
          </div>
        </section>

        <aside className="inspector-panel" hidden={!inspectorOpen}>
          <div className="panel-title inspector-heading">
            <div className="inspector-tabs" role="tablist" aria-label="Object panels" onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === 'Home' ? 'inspector' : event.key === 'End' ? 'layers' : rightPane === 'inspector' ? 'layers' : 'inspector';
              setRightPane(next);
              event.currentTarget.querySelector<HTMLButtonElement>(`#${next}-tab`)?.focus();
            }}>
              <button id="inspector-tab" role="tab" aria-selected={rightPane === 'inspector'} aria-controls="object-inspector" tabIndex={rightPane === 'inspector' ? 0 : -1} onClick={() => openObjectPane('inspector')}>Inspector</button>
              <button id="layers-tab" role="tab" aria-selected={rightPane === 'layers'} aria-controls="object-layers" tabIndex={rightPane === 'layers' ? 0 : -1} onClick={() => openObjectPane('layers')}>Layers</button>
            </div>
            <span>{rightPane === 'inspector' ? selectedElement?.kind : `${rows.length} objects`}</span>
            <button ref={inspectorToggle} className="inspector-toggle" aria-label="Collapse Inspector sidebar" title="Collapse object panels" aria-expanded="true" onClick={closeObjectPane}>{sidebarIcon(true)}</button>
          </div>
          <div id="object-layers" className="layers-panel" role="tabpanel" aria-labelledby="layers-tab" hidden={rightPane !== 'layers'}>
            <div className="layers-order-heading"><span>Front</span><span>Position</span></div>
            <ol aria-label="Layers from front to back">{rows.map(({element, depth, position}) => <li key={element.id} data-layer-id={element.id} className={layerDrop?.id === element.id ? `is-drop-${layerDrop.position}` : ''} {...layerDragHandlers(element)}>
              <button aria-pressed={selectedIds.includes(element.id)} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" title={`${elementDisplayName(element.name)}${element.visible ? '' : ' — hidden'}${element.locked ? ' — locked' : ''}. Drag to reorder within this group. Alt+Up/Down moves one position.`} style={{paddingLeft: 12 + depth * 16}} onClick={event => selectElement(element.id, event.shiftKey || event.ctrlKey || event.metaKey)} onKeyDown={event => {
                if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                event.preventDefault(); moveLayer(element.id, event.key === 'ArrowUp' ? 'front' : 'back');
              }}>
                <i className="layer-drag-handle" aria-hidden="true">⋮⋮</i><i aria-hidden="true">{elementIcon(element.kind)}</i><span>{elementDisplayName(element.name)}<small>{element.kind}{element.visible ? '' : ' · Hidden'}{element.locked ? ' · Locked' : ''}</small></span><b aria-label={`Layer position ${position}`}>{position}</b>
              </button>
            </li>)}</ol>
            <p className="layers-back">Back</p>
            {!rows.length && <p>Insert an object in the timeline.</p>}
          </div>
          {rightPane === 'inspector' && convertOpen && selectedElement && <div className="convert-element-control"><label className="text-field"><span>Convert type</span><MenuSelect aria-label="Convert type" value={selectedElement.kind} onChange={event => convertElement(event.target.value as ConvertibleKind)}>{(['text','shape','polygon','filled-path','image','path'] as ConvertibleKind[]).map(kind => <option key={kind} value={kind}>{kind}</option>)}</MenuSelect></label><button onClick={() => setConvertOpen(false)}>Cancel conversion</button></div>}

          {rightPane === 'inspector' && selectedElement && (selectedElement.parentId || selectedElement.kind === 'group') && <nav className="object-hierarchy" aria-label="Object hierarchy">
            <b>Object hierarchy</b>
            {elementAncestry(composition, selectedElement).map(element => <button key={element.id} data-select-element={element.id} aria-current={element.id === selectedElement.id ? 'true' : undefined}
              title={elementDisplayName(element.name)} onClick={() => selectElementFromCanvas(element.id)}>{elementIcon(element.kind)} {elementDisplayName(element.name)}</button>)}
            <small>Alt-click the canvas to select a painted child.</small>
          </nav>}

          <fieldset id="object-inspector" className="inspector-readonly" role="tabpanel" aria-labelledby="inspector-tab" hidden={rightPane !== 'inspector'} disabled={serverReadOnly}>
          {!selectedIds.length && <div className="empty-inspector"><b>Select an object</b><p>Edit its content, layout, appearance and individual property transitions.</p></div>}
          {selectedIds.length > 1 && <div className="inspector-scroll"><section><h3>Batch layout</h3><p className="section-note">Changes apply directly to every selected object.</p><div className="button-grid"><button onClick={() => alignSelection('left')}>Align left</button><button onClick={() => alignSelection('center')}>Align centre</button><button onClick={() => alignSelection('right')}>Align right</button></div><div className="nudge-grid"><button onClick={() => nudge(-10, 0)}>← 10</button><button onClick={() => nudge(0, -10)}>↑ 10</button><button onClick={() => nudge(0, 10)}>↓ 10</button><button onClick={() => nudge(10, 0)}>10 →</button></div><NumberField label="Opacity" unit="%" value={editorValue('opacity', selectedIds.reduce((sum, id) => sum + (getElement(composition, id)?.base.opacity ?? 0), 0) / selectedIds.length)} onChange={(value) => setBase('opacity', documentValue('opacity', value))} /></section></div>}
          {selectedElement && <div className="inspector-scroll">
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
              {!composition.audioEnabled && <p className="section-note">Sound is disabled for this older composition. Enable it in audio Magnify.</p>}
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
              <label className="text-field"><span>Font</span><MenuSelect value={selectedElement.textAppearance.fontFamily} onChange={(event) => updateSingle(selectedElement.id, (element) => ({ ...element, textAppearance: { ...element.textAppearance!, fontFamily: event.target.value } }))}><option>Hanken Grotesk</option><option>Roboto</option><option>Newsreader</option><option>Plus Jakarta Sans</option><option>Arial</option><option>Georgia</option></MenuSelect></label>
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
            {selectedElement.kind !== 'audio' && <><details className="inspector-disclosure" open={Boolean(transitionContext && selectedTransition?.elementId === selectedElement.id)}><summary>Motion & easing</summary>            <section>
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
          </div>}
          </fieldset>
        </aside>

        <Profiler id="timeline" onRender={recordTimelineRender}>
        <section className="timeline-panel">
          <div className="timeline-head">
            <div title="Track colours: blue = move, purple = scale, green = fade, amber = type"><b>Timeline</b><span>{composition.elements.length} objects</span></div>
            <div className="timeline-object-actions">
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
              <button onClick={undo} disabled={!canUndo}>Undo</button><button onClick={redo} disabled={!canRedo}>Redo</button>
              <ActionMenu label="Insert" disabled={serverReadOnly} items={[
                {label:'Text',onSelect:()=>addElement('text')},{label:'Shape',onSelect:()=>addElement('shape')},{label:'Polygon',onSelect:()=>addElement('polygon')},{label:'Filled path',onSelect:()=>addElement('filled-path')},{label:'SVG…',onSelect:()=>setSvgInput({})},
                {label:'Image',onSelect:()=>addElement('image'),divider:true},{label:'Video',onSelect:()=>addElement('video')},{label:'Motion path',onSelect:()=>addElement('path'),divider:true},
              ]} />
              <ActionMenu label="Object actions" items={[
                {label:'Jump to parent',onSelect:()=>selectedElement?.parentId&&selectElementFromCanvas(selectedElement.parentId),disabled:!selectedElement?.parentId},
                {label:'Group',onSelect:groupSelection,disabled:serverReadOnly||selectedIds.length<2},{label:'Ungroup',onSelect:ungroupSelection,disabled:serverReadOnly||!canUngroup},
                {label:'Forward',onSelect:()=>selectedElement&&moveLayer(selectedElement.id,'front'),disabled:serverReadOnly||!selectedElement,divider:true},{label:'Back',onSelect:()=>selectedElement&&moveLayer(selectedElement.id,'back'),disabled:serverReadOnly||!selectedElement},
                {label:'Convert type…',onSelect:()=>{setInspectorOpen(true);setRightPane('inspector');setConvertOpen(true);},disabled:serverReadOnly||!selectedElement||selectedElement.kind==='group'},
                {label:'Duplicate object',onSelect:duplicateElement,disabled:serverReadOnly||!selectedElement,divider:true},{label:'Duplicate motion',onSelect:duplicateTransition,disabled:serverReadOnly||!selectedTransition||!transitionContext},
                {label:'Split clip at playhead',onSelect:splitSelectedMedia,disabled:serverReadOnly||!selectedElement||!isMediaClip(selectedElement)||selectedElement.locked||frame<=selectedElement.inFrame||frame>=selectedElement.outFrame},
                {label:'Detach Audio',onSelect:()=>void detachSelectedAudio(),disabled:serverReadOnly||!selectedElement?.videoAppearance||selectedElement.locked||audioBusy},
                {label:'Flash in preview',onSelect:()=>selectedElement&&flashElement(selectedElement.id),disabled:!selectedElement},
                {label:'Delete object',onSelect:deleteSelection,disabled:serverReadOnly||!selectedIds.length,divider:true},
              ]} />
            </div>
            <div className="timeline-tools">
              <button className={'timeline-magnify-toggle '+(audioMagnifierOpen?'is-active':'')} aria-label="Magnify selected audio" aria-pressed={audioMagnifierOpen} disabled={!selectedElement||!isMediaClip(selectedElement)} onClick={()=>audioMagnifierOpen?closeAudioMagnifier():openAudioMagnifier()}>Audio</button>
              <button className={'timeline-magnify-toggle ' + (magnifierOpen ? 'is-active' : '')} aria-label="Magnify selected animation" aria-pressed={magnifierOpen} disabled={!composition.elements.some(element => element.tracks.some(track => track.segments.length))} onClick={toggleMagnifier}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m15 15 6 6" /></svg>Magnify</button>
              <button disabled={serverReadOnly} className={`timeline-snap-toggle ${timelineSnap ? 'is-active' : ''}`} aria-pressed={timelineSnap} title="Soft-snap transition edges to nearby boundaries and row drops" onClick={() => setTimelineSnap((value) => !value)}>Snap</button>
              <div className="timeline-zoom"><span>Zoom</span><button aria-label="Zoom timeline out" onClick={() => setTimelineZoom((value) => Math.max(1, value - 0.25))}>−</button><b>{Math.round(timelineZoom * 100)}%</b><button aria-label="Zoom timeline in" onClick={() => setTimelineZoom((value) => Math.min(3, value + 0.25))}>+</button></div>
            </div>
          </div>
          {audioMagnifierOpen && selectedElement && isMediaClip(selectedElement) && <AudioMagnifier ref={audioMagnifierRef} document={composition} element={selectedElement} frame={frame} disabled={serverReadOnly||server.projectBusy||playing||elementAncestry(composition,selectedElement).some(item=>item.locked)} busy={audioBusy} audition={audioAuditionId===selectedElement.id}
            onSeek={seek} onMix={changeAudioMix} onSourceStart={value=>updateSingle(selectedElement.id,element=>element.audioAppearance?{...element,audioAppearance:{...element.audioAppearance,sourceStartFrame:value}}:{...element,videoAppearance:{...element.videoAppearance!,sourceStartFrame:value}})}
            onSplit={splitSelectedMedia} onDetach={()=>void detachSelectedAudio()} onAudition={()=>setAudioAuditionId(current=>current===selectedElement.id?null:selectedElement.id)} onClose={closeAudioMagnifier}
            onEnable={()=>void enableSelectedAudio()}/>}
          <div ref={timelineScrollRef} className="timeline-scroll" hidden={audioMagnifierOpen || magnifierOpen && Boolean(transitionContext)} style={{ '--timeline-width': `${Math.round(900 * timelineZoom)}px` } as CSSProperties} onScroll={event => {
            if (timelinePlayheadClipRef.current) timelinePlayheadClipRef.current.style.clipPath = `inset(0 0 0 ${event.currentTarget.scrollLeft}px)`;
          }}>
            <div className="timeline-content">
            <div className="timeline-ruler"><span aria-hidden="true" /><div data-time-track onClick={seekFromTrack}>{Array.from({ length: 7 }, (_, index) => Math.round((composition.duration / 6) * index)).map((tick) => <i key={tick} style={{ left: `${tick / composition.duration * 100}%` }}><b>{(tick / composition.fps).toFixed(0)}s</b></i>)}<em ref={rulerPlayheadRef} style={{ transform: `translateX(${frame / composition.duration * Math.round(900 * timelineZoom)}px)` }} /></div></div>
            {timelineRows.map(({ element, depth, position }) => {
              const selected = selectedIds.includes(element.id), collapsed = collapsedTimeline.has(element.id);
              const lanes = collapsed ? [] : element.tracks.flatMap(track => track.segments.map(segment => ({ property: track.property, segment })));
              const rowHeight = 36 + lanes.length * 22, visibleRange = visibleRanges.get(element.id);
              const expandable = element.tracks.some(track => track.segments.length) || rows.some(row => row.element.parentId === element.id);
              const searchMatch = timelineSearch.trim() !== '' && timelineMatches.some(match => match.id === element.id);
              return <div key={element.id} data-element-row data-element-id={element.id} className={`timeline-object ${replacementPreviewIds.includes(element.id)?'is-ripple-target':''} ${selected ? 'is-expanded' : ''} ${transitionDropTargetId === element.id ? 'is-transition-target' : ''} ${searchMatch ? 'is-search-match' : ''} ${timelineSearch.trim() && !searchMatch ? 'is-search-muted' : ''}`}>
                <div className="timeline-summary-row" style={{ height: rowHeight }}>
                  <div className={`timeline-layer-cell ${layerDrop?.id === element.id ? `is-drop-${layerDrop.position}` : ''}`} {...layerDragHandlers(element)}>
                    <div className="timeline-layer-header" style={{ paddingLeft: 10 + depth * 16 }}>
                      <button className="timeline-disclosure" disabled={!expandable} aria-label={(collapsed ? 'Expand ' : 'Collapse ') + elementDisplayName(element.name) + ' timeline rows'} aria-expanded={!collapsed} onClick={() => setCollapsedTimeline(current => { const next = new Set(current); if (next.has(element.id)) next.delete(element.id); else next.add(element.id); return next; })}><svg viewBox="0 0 12 12" aria-hidden="true"><path d={collapsed ? 'm4 2 4 4-4 4' : 'm2 4 4 4 4-4'} /></svg></button>
                      <button className="timeline-layer-select" onClick={event => selectElement(element.id, event.shiftKey || event.ctrlKey || event.metaKey)}><i>{elementIcon(element.kind)}</i><span>{elementDisplayName(element.name)}</span><small title={`Layer position ${position}`}>L{position}</small></button>
                      <button className="timeline-flash" title="Flash this object in the preview" aria-label={`Flash ${elementDisplayName(element.name)} in preview`} onClick={() => flashElement(element.id)}><svg viewBox="0 0 16 20" aria-hidden="true"><path d="M9 1 2 11h5l-1 8 8-11H9z" /></svg></button>
                      <button disabled={serverReadOnly} className={element.visible ? '' : 'is-muted'} title={element.visible ? 'Hide in preview' : 'Show in preview'} aria-label={`${element.visible ? 'Hide' : 'Show'} ${elementDisplayName(element.name)} in preview`} onClick={() => updateSingle(element.id, item => ({ ...item, visible: !item.visible }))}><svg viewBox="0 0 20 16" aria-hidden="true"><path d="M1 8s3-6 9-6 9 6 9 6-3 6-9 6-9-6-9-6Z" /><circle cx="10" cy="8" r="2.5" />{!element.visible && <path d="m2 1 16 14" />}</svg></button>
                      <button disabled={serverReadOnly} className={element.locked ? 'is-active' : ''} title={element.locked ? 'Unlock object' : 'Lock object'} aria-label={`${element.locked ? 'Unlock' : 'Lock'} ${elementDisplayName(element.name)}`} onClick={() => updateSingle(element.id, item => ({ ...item, locked: !item.locked }))}><svg viewBox="0 0 16 20" aria-hidden="true"><rect x="3" y="9" width="10" height="9" rx="1" /><path d={element.locked ? 'M5 9V6a3 3 0 0 1 6 0v3' : 'M5 9V6a3 3 0 0 1 6 0'} /></svg></button>
                    </div>
                    <div className="timeline-property-labels">{lanes.map(({ property, segment }) => <button key={segment.id} style={{ paddingLeft: 44 + depth * 16, "--branch-offset": 28 + depth * 16 + "px" } as CSSProperties} onClick={() => { selectElement(element.id); setSelectedTransition({ elementId: element.id, property, segmentId: segment.id }); setMotionProperty(property); }}><i style={{ background: propertyMetadata(property).colour }} /><span>{animationLabel(property, element)}</span></button>)}</div>
                  </div>
                  <div className="timeline-track object-track-sheet" data-time-track>
                    {visibleRange && <span className="timeline-visibility-fill" aria-label={'Active range for ' + elementDisplayName(element.name)} title={`Active: frames ${visibleRange.start}–${visibleRange.end} (end exclusive, including parent timing)`} style={{ left: visibleRange.start / composition.duration * 100 + '%', width: (visibleRange.end - visibleRange.start) / composition.duration * 100 + '%' }} />}
                    <div className="object-time-header" onClick={event => { selectElement(element.id); seekFromTrack(event); }} />
                    {isMediaClip(element) && <MediaClipBar document={composition} element={element} disabled={serverReadOnly||server.projectBusy||playing||elementAncestry(composition,element).some(item=>item.locked)} onSelect={()=>selectElement(element.id)} onChange={next=>commitContinuous(`media:${element.id}:range`,next)} onEnd={()=>endContinuous(`media:${element.id}:range`)} onMagnify={()=>{selectElement(element.id);setMagnifierOpen(false);setSelectedTransition(null);setAudioMagnifierOpen(true);}}/>}
                    {lanes.map(({ property, segment }, index) => {
                      const selection: SelectedTransition = { elementId: element.id, property, segmentId: segment.id };
                      return <div key={segment.id} className="property-lane" style={{ top: 36 + index * 22 }} onClick={seekFromTrack}><AnimationBar element={element} property={property} segment={segment} range={{ start: 0, end: composition.duration }} selected={selectedTransition?.elementId === element.id && selectedTransition.segmentId === segment.id} dormant={transitionOutsideRange(activeRangeForElement(composition, element), segment, composition.duration)} disabled={serverReadOnly || element.locked} handlers={animationHandlers(selection)} /></div>;
                    })}
                  </div>
                </div>
              </div>;
            })}
            <div ref={timelinePlayheadClipRef} className="timeline-playhead" aria-hidden="true"><em ref={timelinePlayheadRef} style={{ transform: `translateX(${frame / composition.duration * Math.round(900 * timelineZoom)}px)` }} /></div>
            <div className="timeline-stack-end"><span>Back of stack</span></div>
            </div>
          </div>
          {magnifierOpen && transitionContext && selectedTransition && <TimelineMagnifier ref={magnifierRef} key={selectedTransition.elementId + ':' + selectedTransition.segmentId} element={transitionContext.element} property={selectedTransition.property} segment={transitionContext.segment} duration={composition.duration} fps={composition.fps} frame={frame} disabled={serverReadOnly || transitionContext.element.locked} handlers={animationHandlers(selectedTransition)} onSeek={seek} onEasingChange={easing => editTransition(`transition:${selectedTransition.segmentId}:curve`, selectedTransition, segment => ({ ...segment, easing }))} onCurveChange={curve => editTransition('transition:' + selectedTransition.segmentId + ':curve', selectedTransition, segment => ({ ...segment, curve, easing: undefined }))} onCurveEnd={() => endContinuous('transition:' + selectedTransition.segmentId + ':curve')} onShowInspector={showAnimationInInspector} onClose={() => { setMagnifierOpen(false); requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[aria-label="Magnify selected animation"]')?.focus()); }} />}
        </section>
        </Profiler>
        <button ref={collapsedInspectorToggle} hidden={inspectorOpen} className="inspector-toggle inspector-restore" aria-label="Expand Inspector sidebar" title="Expand object panels" aria-expanded="false" onClick={() => { setInspectorOpen(true); requestAnimationFrame(() => inspectorToggle.current?.focus()); }}>{sidebarIcon(true)}</button>
      </div>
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
    </main>
  );
};
