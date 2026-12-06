import { confirmAction } from '../shared/confirmAction';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { EditorPreviewHandle, ServerWorkspace } from '../App';
import { flushSync } from 'react-dom';
import { ActionMenu } from '../editor/ActionMenu';
import type { CompositionDocument } from '../editor/document';
import { createProjectSnapshot, isCompositionDocument } from '../editor/projectStorage';
import { registerSessionTools, schema, sessionApi, projectLink, handoff } from './sessionClient';
import { CompositionWorkspace } from './CompositionWorkspace';
import type { BuildView, SessionView } from './sessionProtocol';
import { blankDocument } from '../shared/compositionSession';
import { AgentRuns } from './AgentRuns';
import { assetLimit } from '../shared/assets';
import { unpackAssets, assertPortableSize, type PortableAsset } from '../editor/portableAssets';
import { ExportButton } from './ExportButton';
import { ProjectThumbnail } from './ProjectThumbnail';
import { documentAssets } from '../shared/documentAssets';
import { ProjectMedia } from './ProjectMedia';
import { emptyComparisonGroup, emptyComparisonInputs, maxTakes, type ComparisonDefinition } from '../shared/comparison';
import { followLink } from '../editor/AppMenu';
// The editor loads when a project opens, so the Projects page paints without it.
const App = lazy(() => import('../App').then(module => ({ default: module.App })));

type Project = { id: string; title: string; revision: number; updated_at: string; active_session_id: string | null; take_set?: string | null; set_name?: string | null; takes?: number; running?: number };
type ProjectPage = { items: Project[]; nextCursor: string | null };
type ProjectStatus = Pick<Project, 'revision' | 'active_session_id'>;
type Revision = { revision: number; label: string; created_at: string; kind: string };
type Recovery = { unsentDocument: CompositionDocument; baseServerRevision: number; resolved: boolean };
// Default views follow the run; choosing history or saved work pins the canvas instead.
type VisibleState = { key: string; kind: 'working' | 'committed' | 'history' | 'run'; value: ServerWorkspace; runId?: string; buildId?: string; followRun?: boolean };
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Project storage is unavailable.');
  return data as T;
}
const write = (method: string, data: unknown) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
const recoveryKey = (userId: string, id: string) => `eddy.recovery.${userId}.${id}.v1`;
// Library card dates as in the mockup: "4 min ago", "Yesterday", then "Nov 28" (with the year once it is not this one).
const cardDate = (date: string) => {
  const then = new Date(date), minutes = Math.round((Date.now() - then.getTime()) / 60_000);
  if (minutes < 1) return 'Just now'; if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60 && then.getDate() === new Date().getDate()) return `${Math.round(minutes / 60)} h ago`;
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
  if (then.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return then.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(then.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
};
// A short project name from a brief: its first sentence, at most 60 characters.
const nameFromBrief = (brief: string) => { const first = brief.trim().split(/(?<=[.!?])\s|\n/)[0].replace(/[.!?]$/, ''); return first.length > 60 ? first.slice(0, 57).trimEnd() + '…' : first || 'Untitled'; };
// A take set's card shows the set's name, not its cover take's ("Launch teaser · take 3").
// A take set is one project with one name: the set's own, else its cover take's title without the take number.
const cardTitle = (project: { title: string; take_set?: string | null; set_name?: string | null }) => project.take_set ? project.set_name?.trim() || project.title.replace(/ · take [\d.]+$/i, '') : project.title;
const formatDate = (date: string) => new Date(date).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const download = (document: CompositionDocument) => {
  const snapshot = createProjectSnapshot({ projectId: document.id, projectTitle: document.name, baseSourceRevision: document.sourceRevision ?? null, document });
  const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
  const link = window.document.createElement('a'); link.href = url; link.download = `${document.id}-recovery.eddy.json`; link.click(); URL.revokeObjectURL(url);
};
const ProjectIcon = () => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M5 3h9l5 5v13H5zM14 3v6h5" /><path d="m10 12 5 3-5 3z" /></svg>;

export function SitesWorkspace() {
  const [userId, setUserId] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [projectCursor, setProjectCursor] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<ServerWorkspace | null>(null);
  const workspaceRef = useRef(workspace); workspaceRef.current = workspace;
  const [runId, setRunId] = useState<string | null>(null);
  const [revisionBrief, setRevisionBrief] = useState('');
  const [requestCopy, setRequestCopy] = useState<{ id: string; copied: boolean } | null>(null);
  const copyRequest = async (session: SessionView) => {
    try { await navigator.clipboard.writeText(handoff(session)); setRequestCopy({ id: session.id, copied: true }); }
    catch { setRequestCopy({ id: session.id, copied: false }); }
  };
  const revisionRequest = useRef({ id: crypto.randomUUID(), text: '' });
  const [visible, setVisible] = useState<VisibleState | null>(null);
  const previewHandle = useRef<EditorPreviewHandle | null>(null);
  const [showRuns, setShowRuns] = useState(false);
  const [showMedia, setShowMedia] = useState(false);
  const [sourceDirty, setSourceDirty] = useState(false);
  const requestId = useRef('');
  const [saved, setSaved] = useState(true);
  const [readOnly, setReadOnly] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<'new' | null>(null);
  const [homeBrief, setHomeBrief] = useState(''), [takeCount, setTakeCount] = useState(6), [homeNotice, setHomeNotice] = useState('');
  const generateRequest = useRef(crypto.randomUUID());
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [history, setHistory] = useState<Revision[] | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [recovery, setRecovery] = useState<{ workspace: ServerWorkspace; local: Recovery } | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const mayChangeView = saved && !sourceDirty;
  const dialogOpen = Boolean(dialog || recovery || showRuns);
  useEffect(() => {
    if (!dialogOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const modal = document.querySelector<HTMLElement>('.sites-dialog');
    const focusable = () => [...(modal?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], summary, [tabindex="0"]') ?? [])].filter(item => item.getClientRects().length > 0 && item.checkVisibility());
    (modal?.querySelector<HTMLInputElement>('input') ?? focusable()[0])?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setDialog(null); setRecovery(null); setShowRuns(false); }
      if (event.key !== 'Tab') return;
      const items = focusable(); const current = items.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey && current <= 0) { event.preventDefault(); items[items.length - 1]?.focus(); }
      else if (!event.shiftKey && current === items.length - 1) { event.preventDefault(); items[0]?.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); previous?.focus(); };
  }, [dialogOpen]);
  const run = async (task: () => Promise<void>) => { setBusy(true); setError(''); try { await task(); } catch (e) { setError(e instanceof Error ? e.message : 'Request failed.'); } finally { setBusy(false); } };
  const refresh = async (archived = showArchived) => { const value = await api<ProjectPage>(`/api/projects?archived=${archived}`); setProjects(value.items); setProjectCursor(value.nextCursor); return value.items; };
  const loadMoreProjects = async () => { if (!projectCursor) return; const value = await api<ProjectPage>(`/api/projects?archived=${showArchived}&cursor=${encodeURIComponent(projectCursor)}`); setProjects(items => [...items, ...value.items]); setProjectCursor(value.nextCursor); };
  useEffect(() => { void run(async () => {
    const user = await api<{ id: string }>('/api/me'); setUserId(user.id);
    const params = new URLSearchParams(location.search);
    initialView.current = params.get('view') === 'takes' ? 'takes' : 'tweak';
    const legacy = params.get('session');
    const projectId = params.get('project') ?? params.get('runs') ?? (legacy ? (await sessionApi<SessionView>(`sessions/${encodeURIComponent(legacy)}`)).projectId : null);
    if (projectId) {
      window.history.replaceState(null, '', projectLink(projectId));
      const value = await api<ServerWorkspace>(`/api/projects/${projectId}/workspace`);
      loadWithRecovery(value, user.id);
      if (params.has('runs')) setShowRuns(true);
      const inspect = params.get('inspect');
      if (!legacy && inspect) {
        const target = await sessionApi<SessionView>(`sessions/${encodeURIComponent(inspect)}`);
        if (target.projectId !== projectId || !['completed', 'cancelled'].includes(target.status)) throw new Error('Only terminal work in this project can be inspected here.');
        setRunId(value.currentRunId ?? inspect); window.history.replaceState(null, '', `${projectLink(projectId)}&inspect=${encodeURIComponent(inspect)}`);
        if (target.buildId) {
          const build = await sessionApi<BuildView>(`sessions/${inspect}/build/${target.buildId}`);
          setVisible({ key: `run:${inspect}:${build.id}`, kind: 'run', runId: inspect, buildId: build.id, value: { ...value, document: build.document } });
        }
      }
    } else await refresh();
  }); }, []);
  useEffect(() => {
    if (!workspace) return;
    let stopped = false, pending = false;
    const controller = new AbortController();
    const observe = async () => {
      if (pending || stopped) return;
      pending = true;
      try {
        const status = await api<ProjectStatus>(`/api/projects/${workspace.document.id}/status`, { signal: controller.signal });
        if (!stopped && (status.active_session_id !== workspace.currentRunId || status.revision !== workspace.workspaceRevision)) {
          if (!mayChangeView) { setReadOnly(true); setError('The project changed. Your local edits remain in this tab. Save or export them before changing workspaces.'); return; }
          const value = await api<ServerWorkspace>(`/api/projects/${workspace.document.id}/workspace`, { signal: controller.signal });
          if (!stopped) loadWithRecovery(value, userId, false);
        }
      } finally { pending = false; }
    };
    const timer = setInterval(() => { void observe().catch(() => {}); }, 10_000);
    const focus = () => { void observe().catch(() => {}); };
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => { stopped = true; controller.abort(); clearInterval(timer); window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', focus); };
  }, [workspace?.document.id, workspace?.workspaceRevision, workspace?.currentRunId, mayChangeView]);
  const createBaseline = useRef<{ id: string; value: Promise<ServerWorkspace | null> } | null>(null);
  const acknowledgedCreateBaseline = useRef<typeof createBaseline.current>(null);
  const createRun = async (input: Record<string, any>) => {
    if (recovery || !mayChangeView) throw new Error('Resolve recovery and save or export local changes before starting another run.');
    const prior = acknowledgedCreateBaseline.current?.id === input.requestId ? acknowledgedCreateBaseline.current : createBaseline.current;
    let pending = prior && input.requestId && prior.id === input.requestId ? prior.value : null;
    if (!pending) {
      pending = workspace && input.expectedRevision === undefined ? api<ServerWorkspace>(`/api/projects/${input.projectId ?? workspace.document.id}/workspace`) : Promise.resolve(workspace);
      if (input.requestId) createBaseline.current = { id: input.requestId, value: pending };
    }
    // Freeze omitted inputs before acceptance; hydration can fail after a manual promotion.
    const baseline = await pending.catch(error => { if (createBaseline.current?.value === pending) createBaseline.current = null; throw error; });
    const value = await sessionApi<SessionView>('sessions', {
      ...(baseline ? { projectId: baseline.document.id, expectedRevision: baseline.workspaceRevision, expectedCommittedRevision: baseline.committedRevision } : {}), ...input,
    });
    // A rejected newer attempt must not displace the acknowledged request's hydration retry.
    if (input.requestId) acknowledgedCreateBaseline.current = { id: input.requestId, value: pending };
    loadWithRecovery(await api<ServerWorkspace>(`/api/projects/${value.projectId}/workspace`), userId, visible?.kind === 'working');
    return { session: value, url: projectLink(value.projectId), nextAction: 'Continue in this project as the same agent.' };
  };
  const createRunRef = useRef(createRun); createRunRef.current = createRun;
  useEffect(() => registerSessionTools([
    { name: 'eddy_list_projects', description: 'List a page of this signed-in account’s stored projects. Pass nextCursor to read the next page.', inputSchema: schema({ cursor: { type: 'string' } }), annotations: { readOnlyHint: true }, execute: (input) => api(`/api/projects${input.cursor ? `?cursor=${encodeURIComponent(input.cursor)}` : ''}`) },
    { name: 'eddy_get_project', description: 'Resolve current committed, working and run state for a durable project.', inputSchema: schema({ projectId: { type: 'string' } }, ['projectId']), annotations: { readOnlyHint: true }, execute: input => api(`/api/projects/${encodeURIComponent(input.projectId)}/workspace`) },
    { name: 'eddy_create_session', description: 'Create an internal revision run in the open project. Reuse requestId and exact inputs on retry. Dirty work requires commit, preserve or discard.',
      inputSchema: schema({ title: { type: 'string' }, request: { type: 'string' }, projectId: { type: 'string' }, expectedRevision: { type: 'integer', minimum: 0 }, expectedCommittedRevision: { type: ['integer', 'null'] }, workingState: { type: 'string', enum: ['commit', 'preserve', 'discard'] }, requestId: { type: 'string' } }, ['request']),
      execute: input => createRunRef.current(input) },
  ]), []);
  const load = (value: ServerWorkspace, replaceVisible = true) => {
    window.history.replaceState(null, '', projectLink(value.document.id));
    setWorkspace(value); setRunId(current => value.currentRunId ?? (workspace?.document.id === value.document.id ? current : null));
    setVisible(current => !current || current.value.document.id !== value.document.id || replaceVisible ||
      current.followRun && (Boolean(workspace?.currentRunId || value.currentRunId) || current.value.committedRevision !== value.committedRevision) && (!value.currentRunId || current.kind === 'working' || current.runId !== value.currentRunId)
      ? { key: `working:${value.workspaceRevision}`, kind: 'working', value, followRun: true } : current);
    setSaved(true); setReadOnly(false); if (workspace?.document.id !== value.document.id) setHistory(null); setRecovery(null); setDialog(null);
  };
  const loadWithRecovery = (value: ServerWorkspace, owner: string, replaceVisible = true) => {
    const id = value.document.id;
    let local: Recovery | undefined;
    try { local = JSON.parse(localStorage.getItem(recoveryKey(owner, id)) ?? 'null'); }
    catch { throw new Error('Browser recovery could not be read. Project opening stopped to protect any unsaved copy. Export it from the original tab, or restore browser storage access before retrying.'); }
    // Unsent drafts may fail save validation. Keep them downloadable; restore validates at the API.
    if (local && !local.resolved && local.unsentDocument?.id !== id) throw new Error('The browser recovery copy belongs to a different project. Project opening stopped to preserve it.');
    if (local && !local.resolved && JSON.stringify(local.unsentDocument) !== JSON.stringify(value.document)) {
      setWorkspace(null); setRecovery({ workspace: value, local });
    } else load(value, replaceVisible);
  };
  const mayLeave = async () => mayChangeView || await confirmAction('Leave with unsaved changes? Check that browser recovery is available, or export local JSON before leaving.');
  // The view a project opens in: Takes when a link or a take asks for it, else Tweak.
  const initialView = useRef<'takes' | 'tweak'>('tweak');
  const open = async (id: string, view: 'takes' | 'tweak' = 'tweak') => {
    if (!await mayLeave()) return;
    initialView.current = view;
    void run(async () => {
      const value = await api<ServerWorkspace>(`/api/projects/${id}/workspace`);
      loadWithRecovery(value, userId);
    });
  };
  const create = async (document: CompositionDocument, assets: PortableAsset[] = [], workingOnly = false) => {
    const empty = structuredClone(document);
    if (assets.length) {
      const references = documentAssets(empty), packaged = new Set(assets.map(asset => asset.src));
      if (references.some(reference => !packaged.has(reference.src))) throw new Error('The package is missing referenced media. Export it again with all assets.');
      references.forEach(reference => reference.replace(''));
      empty.elements=empty.elements.filter(element=>element.kind!=='audio').map(element=>element.videoAppearance?.audio ? {...element,videoAppearance:{...element.videoAppearance,audio:undefined}} : element);
    }
    let value = await api<ServerWorkspace>('/api/projects', write('POST', { document: empty, workingOnly: workingOnly || assets.length > 0 }));
    if (assets.length) {
      const id = value.document.id;
      const imported = await unpackAssets({ ...document, id }, assets, async (file,generation,importMode) => { const asset=await api<{url:string}>(`/api/projects/${id}/assets`, {method:'POST',headers:{'Content-Type':file.type,'X-Filename':encodeURIComponent(file.name)},body:file}); if(generation)await api(asset.url+'/info',write('POST',{generation}));if(importMode)await api(asset.url+'/preferences',write('POST',{importMode}));return asset.url; });
      await api(`/api/projects/${id}/workspace`, write('PUT', {expectedRevision:value.workspaceRevision,document:imported}));
      value = await api<ServerWorkspace>(`/api/projects/${id}/workspace`);
      value = await api<ServerWorkspace>(`/api/projects/${id}/commit`, write('POST', { expectedRevision: value.workspaceRevision, expectedCommittedRevision: null }));
    }
    load(value); await refresh();
  };
  const showNew = async () => { if (!await mayLeave()) return; requestId.current = crypto.randomUUID(); setTitle(''); setBrief(''); setDialog('new'); };
  const startBlank = async () => { await showNew(); if (homeBrief.trim()) { setTitle(nameFromBrief(homeBrief)); setBrief(homeBrief); } };
  // Generate: a new take set of N takes from the brief. In the artifact the page runs it and opens the Takes view;
  // elsewhere the Takes view names the runner command.
  const generate = () => void run(async () => {
    const text = homeBrief.trim(); if (!text) throw new Error('Describe what to make first.');
    const name = nameFromBrief(text);
    const definition: ComparisonDefinition = { name, split: [takeCount], shared: { ...emptyComparisonInputs(), brief: text }, groups: [emptyComparisonGroup()], round: { kind: 'scratch' } };
    const draft = await api<{ id: string }>('/api/comparisons', write('POST', { requestId: generateRequest.current, name }));
    const prepared = await api<{ id: string; runs: { project_id: string }[] }>(`/api/comparisons/${draft.id}/prepare`, write('POST', definition));
    generateRequest.current = crypto.randomUUID(); setHomeBrief('');
    const runHere = (globalThis as { __eddyComparisons?: (id: string) => Promise<void> }).__eddyComparisons;
    if (runHere) void runHere(prepared.id);
    if (prepared.runs[0]) followLink(`/?project=${encodeURIComponent(prepared.runs[0].project_id)}&view=takes`);
    else { setHomeNotice(`Prepared ${takeCount} takes. Run them from the Eddy site folder: node scripts/comparison-runner.mjs --batch ${prepared.id}`); await refresh(); }
  });
  const chooseImport = async () => { if (await mayLeave()) importRef.current?.click(); };
  const showHistory = () => {
    if (!workspace || busy || !mayChangeView) return;
    void run(async () => { const items = await api<Revision[]>(`/api/projects/${workspace.document.id}/revisions`); setHistory(items); setHasOlder(items.length === 50); });
  };
  const exit = async () => { if (await mayLeave()) void run(async () => { await refresh(); window.history.replaceState(null, '', '/'); setWorkspace(null); setRunId(null); setHistory(null); }); };
  const uploadImage = async (file: File) => {
    if (!workspace) throw new Error('Open a project first.');
    if (workspaceReadOnly || busy) throw new Error('Uploads are available in the current editable working state.');
    if (file.size > assetLimit(file.type)) throw new Error('Images must be under 10 MB; MP4 must be under 100 MB.');
    return (await api<{ url: string }>(`/api/projects/${workspace.document.id}/assets`, { method: 'POST', headers: { 'Content-Type': file.type, 'X-Filename': encodeURIComponent(file.name) }, body: file })).url;
  };
  const showWorking = () => { if (workspace && mayChangeView) void run(async () => {
    const value = await api<ServerWorkspace>(`/api/projects/${workspace.document.id}/workspace`);
    loadWithRecovery(value, userId);
    setVisible(current => current ? { ...current, followRun: !value.currentRunId } : current);
  }); };
  const showRevision = (revision: number) => {
    if (!workspace || !mayChangeView) return;
    void run(async () => { const value = await api<ServerWorkspace>(`/api/projects/${workspace.document.id}/revisions/${revision}`); setVisible({ key: `revision:${revision}`, kind: revision === workspace.committedRevision ? 'committed' : 'history', value }); });
  };
  const inspectBuild = async (build: BuildView) => {
    if (!workspace || !saved) throw new Error('Save or export local edits before inspecting another composition.');
    const key = `run:${runId}:${build.id}`;
    flushSync(() => setVisible({ key, kind: 'run', runId: runId!, buildId: build.id, value: { ...workspace, document: build.document }, followRun: workspace.currentRunId === runId }));
    const deadline = Date.now() + 5000;
    while (previewHandle.current?.viewKey !== key) {
      if (Date.now() > deadline) throw new Error('The selected preview is unavailable.');
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    return previewHandle.current;
  };
  const reconcileRef = useRef<(session: SessionView) => void>(() => {});
  reconcileRef.current = session => {
    if (!workspace || session.projectId !== workspace.document.id || session.id !== runId) return;
    void api<ServerWorkspace>(`/api/projects/${session.projectId}/workspace`).then(value => {
      const current = workspaceRef.current;
      if (current?.document.id !== session.projectId || current.currentRunId && current.currentRunId !== session.id || value.workspaceRevision < current.workspaceRevision) return;
      load(value, false);
    }).catch(e => setError(String(e)));
  };
  const followBuild = (id: string, build: BuildView) => {
    const current = workspaceRef.current;
    if (!current || current.currentRunId !== id || !mayChangeView) return;
    setVisible(view => view?.followRun && view.value.document.id === current.document.id && view.buildId !== build.id
      ? { key: `run:${id}:${build.id}`, kind: 'run', runId: id, buildId: build.id, value: { ...current, document: build.document }, followRun: true } : view);
  };
  const viewingCurrentWorking = visible?.kind === 'working' && workspace && (visible.value.workingRevision === workspace.workingRevision || JSON.stringify(visible.value.document) === JSON.stringify(workspace.document));
  const workspaceReadOnly = readOnly || !viewingCurrentWorking || Boolean(workspace?.currentRunId);
  const selectedRevision = visible && (visible.kind === 'working' ? visible.value.workingRevision : visible.value.workspaceRevision);

  return <>
    {error && <div className="sites-error" role="alert"><span>{error}</span><button onClick={() => setError('')}>Dismiss</button></div>}
    <input ref={importRef} type="file" accept=".json,application/json" hidden onChange={(event) => {
      const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
      void run(async () => { assertPortableSize(file.size); const data = JSON.parse(await file.text()); const document = data.document ?? data; if (!isCompositionDocument(document)) throw new Error('Choose an Eddy document or snapshot.'); await create(document, data.assets ?? []); });
    }} />
    {!workspace && <div className="sites-home">
      <header className="sites-home-brand"><b>Eddy<span aria-hidden="true">.</span></b>
        {projects.some(project => project.running) && <span className="home-activity" role="status"><i aria-hidden="true" />{projects.filter(project => project.running).length} running</span>}
        <ActionMenu label="☰" accessibleLabel="Menu" disabled={busy || !userId} items={[
          { label: 'New blank project…', onSelect: () => void startBlank() },
          { label: 'Import project JSON…', onSelect: chooseImport },
          { label: 'Comparisons', onSelect: () => followLink('/?comparisons'), divider: true },
          { label: showArchived ? 'Active projects' : 'Archived projects', onSelect: () => void run(async () => { setShowArchived(!showArchived); await refresh(!showArchived); }) },
          { label: 'Refresh projects', onSelect: () => void run(async () => { await refresh(); }) },
        ]} />
      </header>
      <main className="sites-library">
        <h1 className="visually-hidden">Projects</h1>
        {!showArchived && <form className="home-brief" aria-label="Generate takes" onSubmit={event => { event.preventDefault(); if (!busy && homeBrief.trim()) generate(); }}>
          <textarea aria-label="Brief" placeholder="Describe a video: what it says, how it should feel, any media to use." value={homeBrief} maxLength={30_000} rows={2} onChange={event => setHomeBrief(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (!busy && homeBrief.trim()) generate(); } }} />
          <div className="home-brief-actions">
            <div className="home-stepper" role="group" aria-label="Takes"><button type="button" aria-label="Fewer takes" disabled={takeCount <= 1} onClick={() => setTakeCount(n => Math.max(1, n - 1))}>−</button><output aria-live="polite">{takeCount}</output><button type="button" aria-label="More takes" disabled={takeCount >= maxTakes} onClick={() => setTakeCount(n => Math.min(maxTakes, n + 1))}>+</button></div>
            <span className="home-stepper-label">takes</span>
            <button className="sites-primary" disabled={busy || !userId || !homeBrief.trim()}>Generate</button>
            <button type="button" className="home-start-blank" disabled={busy || !userId} onClick={() => void startBlank()}>Start blank</button>
          </div>
        </form>}
        {homeNotice && <p className="home-notice" role="status">{homeNotice}<button type="button" aria-label="Dismiss" onClick={() => setHomeNotice('')}>✕</button></p>}
        <section className="sites-recents" aria-labelledby="recent-projects-title">
          <h2 id="recent-projects-title" className={showArchived ? 'sites-list-heading' : 'visually-hidden'}>{showArchived ? 'Archived projects' : 'Recent projects'}</h2>
          {busy && !projects.length && <div className="sites-empty" role="status">Loading projects…</div>}
          {!busy && !projects.length && <div className="sites-empty"><ProjectIcon /><h3>{showArchived ? 'No archived projects' : 'No projects yet'}</h3>{!showArchived && <p>Describe a video above and Generate takes, or Start blank.</p>}</div>}
          <ul className="sites-project-grid">{projects.map(project => <li key={project.id}>
            <button className="sites-project-card-preview" aria-label={`Open ${project.title}`} disabled={busy} onClick={() => open(project.id, project.take_set ? 'takes' : 'tweak')}><ProjectThumbnail id={project.id} updatedAt={project.updated_at} />{project.running ? <span className="home-card-running">Running</span> : null}</button>
            <div className="sites-project-card-body"><b title={project.title}>{cardTitle(project)}</b><small><time dateTime={project.updated_at} title={formatDate(project.updated_at)}>{cardDate(project.updated_at)}</time> · {project.takes && project.takes > 1 ? `${project.takes} takes` : '1 take'}</small>
            <ActionMenu label="⋯" accessibleLabel={`Actions for ${project.title}`} disabled={busy} items={[
              { label: 'Open in Tweak', onSelect: () => void open(project.id) },
              ...(project.take_set ? [{ label: 'Open in Takes', onSelect: () => void open(project.id, 'takes') }] : []),
              { label: showArchived ? 'Restore project' : 'Archive project', divider: true, onSelect: () => void run(async () => { await api(`/api/projects/${project.id}/archive`, write('POST', { archived: !showArchived })); await refresh(); }) },
              { label: 'Delete project permanently…', onSelect: async () => {
                if (await confirmAction(`Permanently delete “${project.title}” and all its history, runs and uploaded media? This is irreversible. Neither you nor an administrator can recover it.`)) void run(async () => { await api(`/api/projects/${project.id}/delete`, write('POST', { confirmation: project.id })); await refresh(); });
              } },
            ]} />
            </div>
          </li>)}</ul>
          {projectCursor && <button className="home-load-more" disabled={busy} onClick={() => void run(loadMoreProjects)}>Load older projects</button>}
        </section>
      </main>
    </div>}
    {workspace && visible && <Suspense fallback={<main className="editor-loading" aria-busy="true" />}><App key={workspace.document.id} viewKey={visible.key} previewHandle={previewHandle} workspaceId={workspace.document.id} activity={<>
      {runId && <CompositionWorkspace key={runId} id={runId} copyResult={requestCopy?.id === runId ? requestCopy.copied ? 'copied' : 'blocked' : undefined} onDirtyChange={setSourceDirty} onInspectBuild={inspectBuild} onBuildChange={build => followBuild(runId, build)} onSessionChange={session => reconcileRef.current(session)} />}
      {!workspace.currentRunId && <form className="sites-revision-form" onSubmit={event => {
        event.preventDefault(); if (busy || !mayChangeView || !viewingCurrentWorking || !revisionBrief.trim()) return;
        if (revisionRequest.current.text !== revisionBrief) revisionRequest.current = {id:crypto.randomUUID(),text:revisionBrief};
        void run(async () => { const created = await createRun({projectId:workspace.document.id,expectedRevision:workspace.workspaceRevision,expectedCommittedRevision:workspace.committedRevision,request:revisionBrief,requestId:revisionRequest.current.id,workingState:'commit'}); await copyRequest(created.session); revisionRequest.current = {id:crypto.randomUUID(),text:''}; setRevisionBrief(''); });
      }} aria-label="Ask agent to make changes"><header><h2>Ask your agent</h2><p>Describe what should change, then copy the request into your agent conversation.</p></header><label>What should change?<textarea aria-label="Changes for agent" placeholder="Ask the agent…" value={revisionBrief} onChange={event => setRevisionBrief(event.target.value)} rows={4} maxLength={30_000} required /></label><p className="agent-panel-hint">{!viewingCurrentWorking ? 'Load the latest composition to request changes.' : !mayChangeView ? 'Save or resolve your changes first.' : 'Changes will appear on this canvas. Keep the project open.'}</p><button type="submit" className="sites-primary agent-panel-primary" disabled={busy || !mayChangeView || !viewingCurrentWorking || !revisionBrief.trim()}>Copy request for agent</button></form>}
    </>} server={{
      userId, initialWorkspace: { ...visible.value, workspaceRevision: workspace.workspaceRevision, currentRunId: workspace.currentRunId }, onSaveStateChange: setSaved, uploadImage,
      readOnly: workspaceReadOnly,
      onNewProject: showNew, onImportProject: chooseImport, onShowHistory: showHistory,
      onCreateCheckpoint: async () => {
        if (!saved || busy || workspaceReadOnly || !viewingCurrentWorking) throw new Error('Wait for the current editable composition to save.');
        setBusy(true);
        try {
          const value=await api<ServerWorkspace>(`/api/projects/${workspace.document.id}/commit`, write('POST',{expectedRevision:workspace.workspaceRevision,expectedCommittedRevision:workspace.committedRevision}));
          setWorkspace(value);
          setVisible({key:visible.key,kind:'working',value,followRun:true});
          const items=await api<Revision[]>(`/api/projects/${workspace.document.id}/revisions`);
          setHistory(items);setHasOlder(items.length===50);
        } finally {setBusy(false);}
      },
      agentActive: Boolean(workspace.currentRunId),
      projectBusy: busy,
      onPaneChange: pane => setShowMedia(pane === 'media'),
      viewStatus: !viewingCurrentWorking ? <div className="project-view-status"><span role="status" aria-label="Visible composition">{visible.kind === 'run' ? 'Agent preview' : visible.kind === 'committed' || visible.kind === 'history' ? `Revision ${visible.value.workspaceRevision} preview` : 'Previous composition'} · Read only</span>{(!workspace.currentRunId || workspace.workingRevision !== null) && <button disabled={busy || !mayChangeView} onClick={showWorking}>{workspace.currentRunId ? 'View saved composition' : 'Load latest composition'}</button>}</div> : undefined,
      exportPanel: <ExportButton projectId={workspace.document.id} revision={selectedRevision ?? 0} document={visible.value.document} disabled={busy || !mayChangeView} run={visible.kind === 'run' ? { id: visible.runId!, buildId: visible.buildId! } : undefined} />,
      mediaPanel: context => <ProjectMedia projectId={workspace.document.id} open={showMedia} readOnly={workspaceReadOnly || busy} uploadAsset={uploadImage} {...context} />,
      historyPanel: <section className="sites-history-panel"><header className="project-pane-heading"><h2>History</h2><button disabled={busy || !mayChangeView} onClick={showHistory}>Refresh</button></header>
        {history === null && <p role="status">{busy ? 'Loading history…' : 'Open History to load revisions.'}</p>}
        {history?.length === 0 && <p>No revisions yet.</p>}
        <ol className="sites-revisions">{history?.map(item => <li key={item.revision} className={item.revision === selectedRevision ? 'is-selected' : ''}><div><b>Revision {item.revision}</b><time dateTime={item.created_at}>{formatDate(item.created_at)}</time><span>{item.label}</span></div><div className="history-actions"><button aria-pressed={item.revision === selectedRevision} disabled={busy || !mayChangeView} onClick={() => showRevision(item.revision)}>Inspect</button><button disabled={busy || !mayChangeView || !!workspace.currentRunId || item.revision === workspace.workingRevision} onClick={async () => {
          if (!await confirmAction(`Restore revision ${item.revision}?${workspace.workingDirty ? ' This replaces your saved changes.' : ''} Existing revisions stay in history.`)) return;
          void run(async () => { await api(`/api/projects/${workspace.document.id}/revisions/${item.revision}`, write('POST', { expectedRevision: workspace.workspaceRevision, workingState: 'discard' })); load(await api(`/api/projects/${workspace.document.id}/workspace`)); showHistory(); });
        }}>Restore</button></div></li>)}</ol>
        {hasOlder && history?.length && <button disabled={busy} onClick={() => void run(async () => { const older = await api<Revision[]>(`/api/projects/${workspace.document.id}/revisions?before=${history[history.length - 1].revision}`); setHistory([...history, ...older]); setHasOlder(older.length === 50); })}>Load older revisions</button>}
      </section>,
      onLockLost: (message) => { setReadOnly(true); setError(message); },
      onWorkspaceRevisionChange: (revision, document, state) => {
        const update = (current: ServerWorkspace) => ({ ...current, workspaceRevision: revision, ...state, document, projectTitle: document.name });
        setWorkspace(current => current?.document.id === document.id ? update(current) : current);
        setVisible(current => current?.kind === 'working' && current.value.document.id === document.id ? { ...current, value: update(current.value) } : current);
      },
      onExit: exit,
      initialView: initialView.current,
      onOpenProject: (id, view) => void open(id, view),
    }} /></Suspense>}
    {dialog && <section className="sites-dialog-backdrop"><div role="dialog" aria-modal="true" aria-labelledby="sites-dialog-title" className="sites-dialog sites-small-dialog">
      <h2 id="sites-dialog-title">New project</h2>
      <form onSubmit={event => {
        event.preventDefault(); const agentStart = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'agent';
        if (busy || !title.trim() || agentStart && !brief.trim()) return;
        void run(async () => {
          if (!agentStart) { await create(blankDocument('new', title.trim()), [], true); return; }
          const value = await sessionApi<SessionView>('sessions', { request: brief, requestId: requestId.current, title });
          loadWithRecovery(await api<ServerWorkspace>(`/api/projects/${value.projectId}/workspace`), userId, false);
          await copyRequest(value);
        });
      }}>
        <label className="sites-name-field">Project name<input value={title} onChange={e => setTitle(e.target.value)} required maxLength={200} /></label>
        <label className="sites-name-field">Composition brief (optional)<textarea value={brief} onChange={e => setBrief(e.target.value)} rows={6} maxLength={30_000} /></label>
        <footer><button type="button" onClick={() => setDialog(null)}>Cancel</button><button className="sites-primary" disabled={busy || !title.trim()}>Create blank project</button><button value="agent" disabled={busy || !brief.trim() || !title.trim()}>{busy ? 'Creating…' : 'Start with agent'}</button></footer>
      </form>
    </div></section>}
    {showRuns && workspace && <section className="sites-dialog-backdrop"><div role="dialog" aria-modal="true" aria-labelledby="sites-runs-title" className="sites-dialog sites-runs-dialog"><AgentRuns projectId={workspace.document.id} initialSelection={runId ?? undefined} onClose={() => setShowRuns(false)} onInspect={id => {
      if (!mayChangeView) return;
      void run(async () => {
        const target = await sessionApi<SessionView>(`sessions/${id}`);
        if (target.projectId !== workspace.document.id) throw new Error('Run does not belong to this project.');
        if (!['completed', 'cancelled'].includes(target.status) && target.id !== workspace.currentRunId) throw new Error('This run is no longer current. Its saved diagnostics remain available.');
        setRunId(workspace.currentRunId ?? id); setShowRuns(false);
        if (target.buildId) { const build = await sessionApi<BuildView>(`sessions/${id}/build/${target.buildId}`); setVisible({ key: `run:${id}:${build.id}`, kind: 'run', runId: id, buildId: build.id, value: { ...workspace, document: build.document } }); }
      });
    }} /></div></section>}
    {recovery && <section className="sites-dialog-backdrop"><div role="dialog" aria-modal="true" aria-labelledby="sites-recovery-title" className="sites-dialog"><h2 id="sites-recovery-title">Unsaved changes found</h2><p>This browser has an unsaved copy of {recovery.workspace.document.name}. Restoring it saves working state. Opening the saved version resolves this recovery copy.</p><footer><button onClick={() => download(recovery.local.unsentDocument)}>Download unsaved JSON</button><button onClick={() => void run(async () => {
      localStorage.setItem(recoveryKey(userId, recovery.workspace.document.id), JSON.stringify({ ...recovery.local, resolved: true }));
      load(recovery.workspace);
    })}>Open saved version</button><button className="sites-primary" disabled={busy} onClick={() => void run(async () => {
      const id = recovery.workspace.document.id;
      await api(`/api/projects/${id}/workspace`, write('PUT', { expectedRevision: recovery.workspace.workspaceRevision, document: recovery.local.unsentDocument }));
      const value = await api<ServerWorkspace>(`/api/projects/${id}/workspace`);
      try { localStorage.setItem(recoveryKey(userId, id), JSON.stringify({ ...recovery.local, resolved: true })); } catch { /* The saved server revision remains authoritative. */ }
      load(value);
    })}>Restore unsaved changes</button></footer></div></section>}
  </>;
}
