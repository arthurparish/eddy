import './agentPanel.css';
import { capabilityQueryDescription, assetDiscoveryDescription } from '../shared/compositionCapabilities';
import { MenuSelect } from '../editor/MenuSelect';
import { useEffect, useRef, useState } from 'react';
import { readMigratedStorage } from '../shared/namespaceMigration';
import { DocumentRenderer } from '../editor/DocumentRenderer';
import type { EditorPreviewHandle } from '../App';
import { waitForMedia } from '../editor/Video';
import { assertWebRenderSupported } from '../shared/webRenderSupport';
import { remotionLicenseKey } from './remotionLicense';
import { buildSource } from './buildSource';
import { startExecutor, type ExecutorState } from './executorClient';
import { handoff, projectLink, registerSessionTools, schema, sessionApi } from './sessionClient';
import type { BuildView, SessionContext, SessionView, SourceSnapshot } from './sessionProtocol';
import { MediaAnalysisCache } from './mediaAnalysis';
import { extractVideoAudio } from '../editor/audioMedia';
import { mediaAnalysisDescription, mediaAnalysisProperties, mapMediaCue } from '../shared/mediaCues';
import { TranscriptionCache } from './speechTranscription';
import { transcriptionDescription, transcriptionProperties } from '../shared/speechTranscription';
import { textLayoutDescription, textLayoutProperties, textLayoutResult } from '../shared/textLayout';
import { measureTextLayout } from '../editor/textLayout';

const framePaint = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const savedClaim = (id: string) => { try { return readMigratedStorage(sessionStorage, `eddy.claim.${id}`) ?? ''; } catch { return ''; } };
const newClaimRequest = () => [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, '0')).join('');
export function CompositionWorkspace({ id, handoffTarget, onHandoffTargetChange, copyResult, onDirtyChange, onInspectBuild, onBuildChange, onSessionChange }: {
  id: string; handoffTarget: 'codex' | 'chatgpt'; onHandoffTargetChange: (app: 'codex' | 'chatgpt') => void; copyResult?: 'copied' | 'blocked'; onDirtyChange: (dirty: boolean) => void;
  onInspectBuild: (build: BuildView) => Promise<EditorPreviewHandle>; onBuildChange: (build: BuildView) => void; onSessionChange: (session: SessionView) => void;
}) {
  const [session, setSession] = useState<SessionView | null>(null);
  const [context, setContext] = useState<SessionContext | null>(null);
  const [source, setSource] = useState<SourceSnapshot | null>(null);
  const [build, setBuild] = useState<BuildView | null>(null);
  useEffect(() => { if (build) onBuildChange(build); }, [build?.id]);
  const [files, setFiles] = useState<Record<string, string>>({});
  const [capabilities, setCapabilities] = useState<unknown>(null);
  const dirty = useRef(false);
  const [endFrame, setEndFrame] = useState(1);
  const [frame, setFrame] = useState(0);
  const [busy, setBusy] = useState(false);
  const [executorState, setExecutorState] = useState<ExecutorState>('waiting for browser');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const preview = useRef<EditorPreviewHandle | null>(null);
  const current = useRef<SessionView | null>(null);
  const token = useRef(savedClaim(id));
  const claimRequest = useRef('');
  const mutating = useRef(false);
  const analysisCache = useRef(new MediaAnalysisCache());
  const transcriptionCache = useRef(new TranscriptionCache());
  useEffect(() => { analysisCache.current = new MediaAnalysisCache(); return () => analysisCache.current.dispose(); }, [id]);
  useEffect(() => { transcriptionCache.current = new TranscriptionCache(); return () => transcriptionCache.current.dispose(); }, [id]);
  const update = (s: SessionView) => {
    if (current.current && current.current.version > s.version) return current.current;
    const terminalChange = s.status !== current.current?.status && ['completed', 'cancelled'].includes(s.status);
    current.current = s; setSession(s); if (terminalChange) onSessionChange(s); return s;
  };
  const read = async () => update(await sessionApi<SessionView>(`sessions/${id}`));
  const claim = async () => {
    if (!token.current) {
      if (current.current && current.current.leaseUntil > 0 && current.current.leaseUntil <= Date.now()) claimRequest.current = newClaimRequest();
      if (!claimRequest.current) {
        try { claimRequest.current = readMigratedStorage(sessionStorage, `eddy.claimRequest.${id}`) ?? ''; } catch { /* Keep the live request in memory. */ }
        claimRequest.current ||= newClaimRequest();
      }
      try { sessionStorage.setItem(`eddy.claimRequest.${id}`, claimRequest.current); } catch { /* In-memory retries still recover the same claim. */ }
    }
    const value = await sessionApi<{ session: SessionView; claimToken: string }>(`sessions/${id}/claim`, token.current ? {} : { claimRequestId: claimRequest.current }, token.current);
    token.current = value.claimToken;
    try { sessionStorage.setItem(`eddy.claim.${id}`, value.claimToken); } catch { /* The live browser claim remains usable. */ }
    return update(value.session);
  };
  const operate = async <T,>(action: string, data: Record<string, unknown> = {}): Promise<T> => {
    const s = await read();
    if (action === 'preview' && ['completed', 'cancelled'].includes(s.status)) return sessionApi<T>(`sessions/${id}/preview`, data);
    if (!token.current || s.leaseUntil <= Date.now() || s.status === 'pending') await claim();
    return sessionApi<T>(`sessions/${id}/${action}`, { ...data, expectedVersion: current.current!.version }, token.current);
  };
  const readContext = async (observer = false) => { const value = await sessionApi<SessionContext>(`sessions/${id}/context${observer ? '?observer=1' : ''}`); if (!current.current || value.session.version >= current.current.version) setContext(value); update(value.session); return value; };
  const readSource = async (observer = false) => { const value = await sessionApi<SourceSnapshot>(`sessions/${id}/source${observer ? '?observer=1' : ''}`); if (!current.current || value.revision >= current.current.sourceRevision) { setSource(value); if (!dirty.current) setFiles(value.files); } return value; };
  const refresh = async () => {
    const value = await readContext(true); await readSource(true);
    if (value.session.buildId) {
      const next = await sessionApi<BuildView>(`sessions/${id}/build/${value.session.buildId}`);
      if (current.current?.buildId === next.id) setBuild(next);
    }
    return value;
  };
  const run = async <T,>(task: () => Promise<T>): Promise<T> => {
    if (mutating.current) throw new Error('An operation is already running.');
    mutating.current = true; setBusy(true); setError(''); setNotice('');
    try { return await task(); }
    catch (e) { const status = (e as { status?: number }).status; if (status === 401 || status === 403) setExecutorState('authentication required'); else if (status === 409 || status === 423) setExecutorState('writer conflict'); const message = e instanceof Error ? e.message : String(e); setError(message); if (current.current?.status === 'active' && token.current) await operate('events', { event: 'error', details: { message } }).catch(() => {}); throw e; }
    finally { mutating.current = false; setBusy(false); }
  };
  const click = (task: () => Promise<unknown>) => { void run(task).catch(() => {}); };
  const saveSource = async (value: Record<string, string>) => {
    const s = await operate<SessionView>('source', { files: value }); dirty.current = false; onDirtyChange(false); update(s); await readSource(true); return s;
  };
  const compile = async () => {
    const snapshot = await sessionApi<SourceSnapshot>(`sessions/${id}/source?observer=1`);
    await operate('events', { event: 'build-start', details: { sourceRevision: snapshot.revision, sourceHash: snapshot.hash } });
    try {
      const sdk = await sessionApi<string>(`sessions/${id}/sdk`);
      const document = await buildSource({ ...snapshot.files, 'sdk/document.ts': sdk });
      const result = await operate<{ session: SessionView; build: BuildView }>('build', { sourceRevision: snapshot.revision, sourceHash: snapshot.hash, document });
      update(result.session); setBuild(result.build); setFrame(0);
      return { session: result.session, build: { ...result.build, document: undefined } };
    } catch (e) {
      setExecutorState('build/render failure');
      await operate('events', { event: 'build-failure', details: { sourceRevision: snapshot.revision, message: String(e) } }).catch(() => {});
      throw e;
    }
  };
  const previewFrame = async (requested: number) => {
    const s = await read();
    if (!s.buildId || !['completed', 'cancelled'].includes(s.status) && s.builtSourceRevision !== s.sourceRevision) throw new Error('Build the current saved source first.');
    const value = await sessionApi<BuildView>(`sessions/${id}/build/${s.buildId}`);
    if (!Number.isInteger(requested) || requested < 0 || requested >= value.document.duration) throw new Error('Choose a frame inside the composition.');
    setBuild(value); setFrame(requested);
    preview.current = await onInspectBuild(value);
    preview.current.pause(); preview.current.seek(requested);
    await document.fonts.ready; await framePaint();
    try { await Promise.all([...preview.current.element.querySelectorAll('img')].map(image => image.decode())); await waitForMedia(preview.current.element); }
    catch (e) { if (!['completed', 'cancelled'].includes(s.status)) await operate('events', { event: 'render-failure', details: { buildId: value.id, message: String(e) } }); throw e; }
    await framePaint();
    if (preview.current.player.getCurrentFrame() !== requested) throw new Error('Preview did not reach the requested frame.');
    update(await operate<SessionView>('preview', { buildId: value.id, frame: requested }));
    return { buildId: value.id, sourceRevision: value.sourceRevision, documentHash: value.documentHash, frame: requested, instruction: 'Inspect the rendered preview in the browser. This receipt records display, not a visual-quality judgment.' };
  };
  const play = async (from: number, to: number) => {
    if (!Number.isInteger(to) || to <= from) throw new Error('Choose a later playback end frame.');
    await previewFrame(from);
    const value = await sessionApi<BuildView>(`sessions/${id}/build/${current.current!.buildId}`);
    if (to >= value.document.duration) throw new Error('Choose an end frame inside the composition.');
    preview.current!.play();
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => { clearInterval(poll); reject(new Error('Playback did not reach the end frame.')); }, Math.ceil((to - from) / value.document.fps * 1000) + 15_000);
        const poll = setInterval(() => { if ((preview.current?.player.getCurrentFrame() ?? -1) >= to) { clearInterval(poll); clearTimeout(timeout); resolve(); } }, 50);
      });
    } finally { preview.current?.pause(); }
    await previewFrame(to);
    update(await operate<SessionView>('preview', { buildId: value.id, from, to }));
    return { buildId: value.id, sourceRevision: value.sourceRevision, documentHash: value.documentHash, from, to };
  };
  const query = async (value: string) => {
    const result = await sessionApi<unknown>(`sessions/${id}/capabilities?query=${encodeURIComponent(value)}`); setCapabilities(result); return result;
  };
  const textLayout = async (frame: number, elementIds: string[]) => {
    const s = await read();
    if (!s.buildId || !['completed', 'cancelled'].includes(s.status) && s.builtSourceRevision !== s.sourceRevision) throw new Error('Build current source before reading text layout.');
    const build = await sessionApi<BuildView>(`sessions/${id}/build/${s.buildId}`);
    const measurements = await measureTextLayout(build.document, frame, elementIds);
    return { buildId: build.id, sourceRevision: build.sourceRevision, sourceHash: build.sourceHash, documentHash: build.documentHash, ...textLayoutResult(build.document, frame, elementIds, measurements) };
  };
  const complete = async () => {
    if (dirty.current) await saveSource(files);
    const s = await read();
    if (s.status === 'completed') return s;
    if (!s.buildId || s.builtSourceRevision !== s.sourceRevision) await compile();
    const result = await operate<SessionView>('complete'); update(result);
    try { sessionStorage.removeItem(`eddy.claim.${id}`); } catch { /* Server completion has already revoked the claim. */ }
    return result;
  };

  useEffect(() => { click(refresh); }, [id]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn);
  }, [id]);
  const refreshRef = useRef(refresh); refreshRef.current = refresh;
  useEffect(() => startExecutor(id, {
    state: setExecutorState,
    available: () => !mutating.current && !!current.current,
    backgroundAvailable: () => !!current.current && !['completed', 'cancelled'].includes(current.current.status),
    changed: () => refreshRef.current(),
    capabilities: async () => {
      await buildSource({ 'project.ts': 'export const projectDefinition = { createDocument: () => ({ ready: true }) };' });
      const { renderStillOnWeb } = await import('@remotion/web-renderer');
      const probe = await renderStillOnWeb({ composition: { id: 'executor-probe', component: () => null, width: 2, height: 2, fps: 30, durationInFrames: 1, defaultProps: {} }, inputProps: {}, frame: 0, licenseKey: remotionLicenseKey });
      await probe.blob({ format: 'png' });
      return ['build', 'inspect', 'analyze'];
    },
    execute: async (operation, signal) => {
      signal.throwIfAborted();
      let result: unknown;
          if (operation.kind === 'build') {
            result = { document: await buildSource({ ...operation.payload.files, 'sdk/document.ts': operation.payload.sdk }) };
          } else if (operation.kind === 'analyze') {
            if(operation.payload.task==='extract-audio') {
              const asset=operation.payload.asset,file=await extractVideoAudio(asset.url,asset.id+'.mp4',signal);
              const response=await fetch(asset.url.slice(0,asset.url.lastIndexOf('/')),{method:'POST',headers:{'Content-Type':file.type,'X-Filename':encodeURIComponent(file.name)},body:file,signal});
              const stored=await response.json();if(!response.ok)throw new Error(stored.error??'Could not save extracted audio.');
              result={analysis:{source:asset,asset:stored}};
            } else result = { analysis: operation.payload.task === 'transcribe'
              ? await transcriptionCache.current.transcribe(operation.payload.asset, operation.payload.parameters, signal)
              : await analysisCache.current.analyze(operation.payload.asset, operation.payload.parameters, signal) };
          } else if (operation.payload.task === 'text-layout') {
            result = { measurements: await measureTextLayout(operation.payload.document, operation.payload.frames[0], operation.payload.elementIds, signal) };
          } else {
            const { renderStillOnWeb } = await import('@remotion/web-renderer');
            const document = operation.payload.document as BuildView['document'];
            assertWebRenderSupported(document);
            const images = [];
            for (const [index, frame] of (operation.payload.frames as number[]).entries()) {
              signal.throwIfAborted();
              const still = await renderStillOnWeb({
                composition: { id: 'eddy-inspection', component: DocumentRenderer, width: document.width, height: document.height, fps: document.fps, durationInFrames: document.duration, defaultProps: { composition: document } },
                inputProps: { composition: document }, frame, signal, licenseKey: remotionLicenseKey,
              });
              const blob = await still.blob({ format: 'png' });
              signal.throwIfAborted();
              const uploaded = await fetch(`/api/composition/sessions/${id}/operation/${operation.id}/frames/${index}`, { method: 'PUT', headers: { 'Content-Type': 'image/png', 'X-Executor-Id': operation.executorId, 'X-Executor-Attempt': operation.attempt }, body: blob, signal });
              const reference = await uploaded.json();
              if (!uploaded.ok) throw Object.assign(new Error(reference.error ?? 'Inspection upload failed.'), { status: uploaded.status });
              images.push(reference);
            }
            result = { images };
          }

      return result;
    },
  }), [id]);
  const actions = useRef({ claim, read, readContext, readSource, saveSource, compile, previewFrame, play, query, textLayout, complete, run });
  useEffect(() => {
    const p=preview.current?.player;if(!p||!build)return;
    const onError=(e:{detail:{error:Error}})=>{setError(e.detail.error.message);if(current.current&&!['completed','cancelled'].includes(current.current.status))void operate('events',{event:'render-failure',details:{buildId:build.id,message:e.detail.error.message}}).catch(()=>{});};
    p.addEventListener('error',onError);return()=>p.removeEventListener('error',onError);
  },[build?.id, busy]);
  actions.current = { claim, read, readContext, readSource, saveSource, compile, previewFrame, play, query, textLayout, complete, run };
  useEffect(() => registerSessionTools([
    { name: 'eddy_session_status', description: 'Read technical session status, source/build revisions and lease.', inputSchema: schema(), annotations: { readOnlyHint: true }, execute: () => actions.current.read() },
    { name: 'eddy_read_context', description: 'Read the current request, project context, composition contract, source and capability index.', inputSchema: schema(), annotations: { readOnlyHint: true }, execute: () => actions.current.readContext() },
    { name: 'eddy_read_source', description: 'Read the current immutable source snapshot. Project-relative TypeScript/JSON modules and ./sdk/document are supported; the source worker has no DOM/network or package imports.', inputSchema: schema(), annotations: { readOnlyHint: true }, execute: () => actions.current.readSource() },
    { name: 'eddy_write_source', description: 'Replace the session source snapshot. Include project.ts and all authored modules; projectDefinition.createDocument() returns editable document semantics. Source writes preserve revision state until completion.', inputSchema: schema({ files: { type: 'object', additionalProperties: { type: 'string' } } }, ['files']), execute: input => actions.current.run(() => actions.current.saveSource(input.files)) },
    { name: 'eddy_build', description: 'Compile and execute the saved TypeScript in the isolated browser worker; validate and persist its document with the exact source hash.', inputSchema: schema(), execute: () => actions.current.run(actions.current.compile) },
    { name: 'eddy_preview_frame', description: 'Display a zero-based current-build frame after fonts/media are ready and record its revision-linked display receipt. Inspect browser pixels; the receipt is not imagery or a quality judgment. Saved source must have a current build.', inputSchema: schema({ frame: { type: 'integer', minimum: 0 } }, ['frame']), execute: input => actions.current.run(() => actions.current.previewFrame(input.frame)) },
    { name: 'eddy_preview_playback', description: 'Play a current-build range from/to inclusive frames within its duration, pause at the end and record provenance/bounds. Inspect continuous browser output; this returns a receipt, not a video attachment.', inputSchema: schema({ from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 1 } }, ['from','to']), execute: input => actions.current.run(() => actions.current.play(input.from, input.to)) },
    { name: 'eddy_get_text_layout', description: textLayoutDescription, inputSchema: schema(textLayoutProperties, ['frame', 'elementIds']), annotations: { readOnlyHint: true }, execute: input => actions.current.textLayout(input.frame, input.elementIds) },
    { name: 'eddy_list_assets', description: assetDiscoveryDescription, inputSchema: schema(), annotations: { readOnlyHint: true }, execute: async () => {
      const { projectId } = await actions.current.read();
      const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/assets`);
      const assets = await response.json();
      if (!response.ok) throw new Error(assets.error ?? 'Could not read project assets.');
      return assets;
    } },
    { name: 'eddy_query_capabilities', description: capabilityQueryDescription, inputSchema: schema({ query: { type: 'string' } }, ['query']), annotations: { readOnlyHint: true }, execute: input => actions.current.query(input.query) },
    { name: 'eddy_list_speech_providers', description: 'List configured speech providers, models and voices. No credentials are returned.', inputSchema: schema(), annotations: { readOnlyHint: true }, execute: () => sessionApi(`sessions/${id}/speech-providers`) },
    { name: 'eddy_generate_speech', description: 'Generate 1–5000 text characters in a configured voice and store verified durable audio Media. Returns URL, duration, hash, provider/model/voice and optional alignment. Source and visuals are unchanged. Optionally link a Script segment with linkScriptAudio or author an ordinary Audio element through the SDK after success.', inputSchema: schema({provider:{type:'string'},voiceId:{type:'string'},text:{type:'string',minLength:1,maxLength:5000}},['provider','voiceId','text']), execute: input => actions.current.run(() => operate('speech',input)) },
    { name: 'eddy_analyze_media', description: mediaAnalysisDescription, inputSchema: schema(mediaAnalysisProperties, ['assetId']), annotations: { readOnlyHint: true }, execute: input => operate('analyze', input) },
    { name: 'eddy_extract_audio', description: 'Extract a project MP4’s full primary soundtrack as reusable verified audio Media without changing the composition.', inputSchema: schema({assetId:{type:'string'}},['assetId']), execute: input => actions.current.run(()=>operate('extract-audio',input)) },
    { name: 'eddy_transcribe_media', description: transcriptionDescription, inputSchema: schema(transcriptionProperties, ['assetId']), annotations: { readOnlyHint: true }, execute: input => operate('transcribe', input) },
    { name: 'eddy_map_media_cues', description: 'Map source timestamps through a current built Video or Audio offset, active range and parent gates. Does not mutate source.', inputSchema: schema({ elementId: { type: 'string' }, sourceTimes: { type: 'array', items: { type: 'number', minimum: 0 }, minItems: 1, maxItems: 256 } }, ['elementId','sourceTimes']), annotations: { readOnlyHint: true }, execute: async input => {
      const s = await actions.current.read();
      if (!s.buildId || s.builtSourceRevision !== s.sourceRevision) throw new Error('Build current source before mapping cues.');
      if (!Array.isArray(input.sourceTimes) || !input.sourceTimes.length || input.sourceTimes.length > 256) throw new Error('Choose 1–256 source timestamps.');
      const value = await sessionApi<BuildView>(`sessions/${id}/build/${s.buildId}`);
      return { buildId: value.id, fps: value.document.fps, mappings: input.sourceTimes.map((time: number) => mapMediaCue(value.document, input.elementId, time)) };
    } },
    { name: 'eddy_complete', description: 'Build the latest saved source if needed, validate explicit constraints and publish the next project revision.', inputSchema: schema(), execute: () => actions.current.run(actions.current.complete) },
  ]), [id]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!mutating.current && token.current && current.current?.status === 'active') void actions.current.run(actions.current.claim).catch(() => {});
    }, 5 * 60_000);
    return () => clearInterval(timer);
  }, []);

  const terminal = Boolean(session && ['completed', 'cancelled'].includes(session.status));
  const pending = session?.status === 'pending';
  const copied = Boolean(notice) || copyResult === 'copied';
  const attention = !terminal && (Boolean(error) || ['connection lost', 'authentication required', 'writer conflict', 'build/render failure'].includes(executorState));
  const idleExecutor = ['waiting for browser', 'ready'].includes(executorState);
  const activityStatus = session?.status === 'completed' ? 'Revision complete. The result is saved in this project.' : session?.status === 'cancelled' ? 'Revision cancelled. Your saved composition is preserved.'
    : session?.status === 'pending' && idleExecutor ? copied ? 'Request copied. Paste it into your agent conversation to begin.' : 'Copy this request into your agent conversation to begin.'
    : session?.status === 'active' && idleExecutor ? build ? 'Your agent’s changes appear on this canvas as it builds. Keep this project open.' : 'Your agent is connected. Its first changes will appear on this canvas.' : null;
  const messages: Record<ExecutorState, string> = {
    'waiting for browser': 'Waiting for executor. Keep this project open; the request is saved.',
    ready: 'Ready for agent work. Copy the handoff to continue with your agent.',
    working: 'Agent working…',
    'connection lost': 'Connection lost. Saved work is safe. Reconnect, then refresh.',
    'authentication required': 'Authorization required. Sign in again, then refresh.',
    'writer conflict': 'Writer conflict. Another writer may control this project. Refresh before continuing.',
    'build/render failure': 'Build or render failed. Review the failure details, correct the source and retry.',
  };
  const handoffControls = <div className="agent-handoff-content">
    <label>Agent app<MenuSelect aria-label="Handoff destination" disabled={!session || busy} value={handoffTarget} onChange={e => { onHandoffTargetChange(e.target.value as 'codex' | 'chatgpt'); setNotice(''); }}><option value="codex">Codex / Work</option><option value="chatgpt">ChatGPT</option></MenuSelect></label>
    <button className={copied ? "agent-panel-secondary" : "sites-primary agent-panel-primary"} disabled={!session || busy} onClick={() => click(async () => {
      await navigator.clipboard.writeText(handoff(session!, handoffTarget));
      setNotice('Instructions copied.');
    })}>{copied ? 'Copy again' : 'Copy request'}</button>
    <p className="agent-panel-hint">Paste into {handoffTarget === 'chatgpt' ? 'ChatGPT with @Eddy selected' : 'your Codex / Work conversation'}. Keep this project open while the agent works.</p>
    {copyResult === 'blocked' && !copied && <p className="sites-session-notice" role="status">Automatic copy was blocked. Your request is saved; use Copy request to continue.</p>}
  </div>;
  return <section className="sites-composition sites-agent-activity sites-session-panel" aria-label="Agent activity" hidden={terminal} data-run-state={terminal ? session?.status : pending ? 'pending' : 'active'}>
    <header className="agent-run-heading"><h2>{pending ? 'Continue in your agent' : 'Agent changes'}</h2><span className={`agent-run-badge${attention ? ' needs-attention' : ''}`}>{attention ? 'Needs attention' : session?.status === 'completed' ? 'Complete' : session?.status === 'cancelled' ? 'Cancelled' : pending ? 'Waiting' : session ? 'In progress' : 'Loading'}</span></header>
    <p role="status" aria-label="Executor state">{activityStatus ?? messages[executorState]}</p>
    {error && <div className="sites-session-error" role="alert"><p>Request failed. Saved work is preserved.</p><details><summary>Failure details</summary><pre>{error}</pre></details><button className="agent-panel-secondary" onClick={() => setError('')}>Dismiss</button></div>}
    {executorState === 'authentication required' && session && <a className="agent-panel-primary" href={`/signin-with-chatgpt?return_to=${encodeURIComponent(projectLink(session.projectId))}`} target="_top">Authorize project</a>}
    {build && <button className="agent-panel-secondary" disabled={busy} onClick={() => click(async () => { preview.current = await onInspectBuild(build); })}>Show agent changes</button>}
    {session?.buildId && session.builtSourceRevision !== session.sourceRevision && <p className="agent-panel-hint" role="status">The preview is from an earlier draft. The next build will update it.</p>}
    <div className="agent-run-detail"><details><summary>Request</summary><p className="sites-preserve">{session?.request}</p></details><button className="agent-panel-quiet" title="Check for updates. Progress also updates automatically." disabled={!session || busy} onClick={() => click(refresh)}>Refresh</button></div>
    {!terminal && session && (pending ? <section className="agent-handoff" aria-label="Agent handoff"><h3>Send to your agent conversation</h3>{handoffControls}</section> : <details className="agent-handoff agent-handoff-recovery"><summary>Continue in another agent</summary>{handoffControls}</details>)}
    {!terminal && session && <div className="agent-run-controls"><button className="sites-cancel-session agent-panel-danger" disabled={busy} onClick={() => {
      if (!window.confirm('Stop these agent changes and return to your saved composition? Draft history stays available.')) return;
      click(async () => { const s = await read(); update(await sessionApi<SessionView>(`sessions/${id}/cancel`, { expectedVersion: s.version })); });
    }}>{pending ? 'Cancel request' : 'Stop agent changes'}</button><p className="agent-panel-hint">Cancelling preserves your saved composition.</p></div>}
    {busy && <small className="agent-operation-status" role="status">Working…</small>}
  </section>;
}
