import '../../src/styles.css';
import '../../src/sites/sites.css';
import '../../src/editor/editorShell.css';
import '../../src/sites/takes.css';
import './app.css';
import '../../src/editor/uiScale.css';
import { lazy, StrictMode, Suspense, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import initSqlJs from 'sql.js/dist/sql-wasm.js';
import sqlWasm from 'virtual:eddy-sql-wasm';
import migrations from 'virtual:eddy-migrations';
import worker from 'virtual:eddy-worker';
import { SqlD1, migrate, type SqlDatabase } from '../platform/d1';
import { MemoryR2, installFixedLengthStream } from '../platform/r2';
import { workerRequest } from '../platform/request';
import { Persistence, type SaveState } from './persistence';
import { ask, installHost, nav, offerFile, onNavigate, toast } from './host';
import { authorComposition, runComparisonHere, sessionCaller, type ToolResult } from './agent';
import { startBridge } from './bridge';
import { takeOps } from './rounds';
import './handoff';
import { diagnostics, executorState, watchPage } from './diagnostics';
import { installBackground, steadyInterval } from './background';
import { SitesWorkspace } from '../../src/sites/SitesWorkspace';
import { ComparisonExecutor } from '../../src/sites/ComparisonExecutor';
import { DetachedPreview } from '../../src/editor/DetachedPreview';
import { renderMp4, type ExportQuality } from '../../src/sites/renderMp4';
import { packAssets, unpackAssets } from '../../src/editor/portableAssets';
import { documentAssets } from '../../src/shared/documentAssets';
import { validateDocument } from '../../src/shared/documentValidation';
// Comparisons loads only when its page is opened.
const Comparisons = lazy(() => import('../../src/sites/Comparisons').then(module => ({ default: module.Comparisons })));

const host = document.getElementById('root')!;
const status = (message: string) => { const line = document.getElementById('eddy-boot'); if (line) line.textContent = message; };
const use = async (name: string): Promise<any> => { try { return await (window as any).claude?.use?.(name) ?? null; } catch { return null; } };
const bytesOf = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0));

let saveState: SaveState = { status: 'local' }; const saveListeners = new Set<() => void>();
let agentLine = ''; const agentBusy = new Map<string, AbortController>(); const agentListeners = new Set<() => void>();
const setAgent = (line: string) => { agentLine = line; agentListeners.forEach(f => f()); };

const json = async (route: string, method = 'GET', data?: unknown) => {
  const response = await fetch(route, data === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const value = await response.json(); if (!response.ok) throw new Error(value.error ?? `Request failed (${response.status}).`); return value;
};
async function rpc(method: string, params: unknown = {}) {
  const response = await fetch('/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const body = await response.text(), line = response.headers.get('content-type')?.includes('event-stream') ? body.split('\n').filter(l => l.startsWith('data: ')).at(-1)!.slice(6) : body;
  const value = JSON.parse(line); if (value.error) throw new Error(value.error.message ?? value.error); return value.result;
}
const tool = (name: string, args: Record<string, unknown>): Promise<ToolResult> => rpc('tools/call', { name, arguments: args });

/** The projects whose media a request will render: a project whose document it loads, every take of a take set, a
 *  run's or a session's project. Other requests (status, lists) load nothing; a single asset loads on its own read. */
function mediaProjects(store: SqlD1, url: string): string[] {
  const path = new URL(url, location.origin).pathname, rows = (sql: string, id: string) => (store.sql.exec(sql.replace('?', `'${id}'`))[0]?.values ?? []).map(row => String(row[0])); // ids match [a-zA-Z0-9-]
  let match: RegExpExecArray | null;
  if ((match = /^\/api\/projects\/([a-zA-Z0-9-]+)\/(?:workspace|revisions)(?:\/|$)/.exec(path))) return [match[1]];
  if ((match = /^\/api\/takes\/([a-zA-Z0-9-]+)$/.exec(path))) return [match[1], ...rows("SELECT r2.project_id FROM comparison_runs r JOIN comparison_batches b ON b.id = r.batch_id JOIN comparison_batches b2 ON coalesce(b2.set_id, b2.id) = coalesce(b.set_id, b.id) JOIN comparison_runs r2 ON r2.batch_id = b2.id WHERE r.project_id = ?", match[1])];
  if ((match = /^\/api\/comparisons\/runs\/([a-zA-Z0-9-]+)\/output$/.exec(path))) return rows('SELECT project_id FROM comparison_runs WHERE id = ?', match[1]);
  if ((match = /^\/api\/composition\/sessions\/([a-zA-Z0-9-]+)/.exec(path))) return rows('SELECT project_id FROM composition_sessions WHERE id = ?', match[1]);
  return [];
}

// The bridge's MP4 export takes the editor's export path (renderMp4): capability check, cancellation, software retry.
async function exportMp4({ projectId, revision, quality }: { projectId: string; revision?: number; quality?: ExportQuality }, signal?: AbortSignal) {
  const saved = await json(revision === undefined ? `/api/projects/${projectId}/workspace` : `/api/projects/${projectId}/revisions/${revision}`), document = saved.document;
  try {
    const { blob, durationInFrames, audio } = await renderMp4(document, { quality, signal, onProgress: value => setAgent(`Rendering MP4 ${Math.round(value.progress * 100)}%${window.document.visibilityState === 'hidden' ? ' · tab hidden, slower' : ''}`), onRetry: () => setAgent('Rendering MP4 again on the software encoder') });
    return { blob, detail: { projectId, revision: saved.workspaceRevision, width: document.width, height: document.height, fps: document.fps, frames: durationInFrames, audio } };
  } finally { setAgent(''); }
}
async function exportProject({ projectId }: { projectId: string }) {
  const value = await json(`/api/projects/${projectId}/workspace`);
  return { format: 'eddy-project-snapshot', formatVersion: 1, snapshotId: crypto.randomUUID(), projectId, projectTitle: value.projectTitle ?? value.document.name, baseSourceRevision: value.document.sourceRevision ?? null, exportedAt: new Date().toISOString(), document: value.document, assets: await packAssets(value.document) };
}
async function importProject({ asset, path }: { asset?: string; path?: string }) {
  const source = asset ? '/_blob/' + asset : path && /^projects\/[\w.-]+\.json$/.test(path) ? path : null; if (!source) throw new Error('Name an uploaded asset id or a projects/ file.');
  const data = await (await fetch(source)).json(), assets = data.assets ?? [], original = data.document; validateDocument(original);
  const empty = structuredClone(original); documentAssets(empty).forEach((reference: any) => reference.replace(''));
  empty.elements = empty.elements.filter((e: any) => e.kind !== 'audio').map((e: any) => e.videoAppearance?.audio ? { ...e, videoAppearance: { ...e.videoAppearance, audio: undefined } } : e);
  let value = await json('/api/projects', 'POST', { document: assets.length ? empty : original, workingOnly: assets.length > 0 });
  const id = value.document.id;
  if (assets.length) {
    const restored = await unpackAssets({ ...original, id }, assets, async (file, generation, importMode) => {
      const response = await fetch(`/api/projects/${id}/assets`, { method: 'POST', headers: { 'Content-Type': file.type, 'X-Filename': encodeURIComponent(file.name) }, body: file }), stored = await response.json();
      if (!response.ok) throw new Error(stored.error); if (generation) await json(stored.url + '/info', 'POST', { generation }); if (importMode) await json(stored.url + '/preferences', 'POST', { importMode }); return stored.url;
    });
    await json(`/api/projects/${id}/workspace`, 'PUT', { expectedRevision: value.workspaceRevision, document: restored });
    value = await json(`/api/projects/${id}/workspace`);
    await json(`/api/projects/${id}/commit`, 'POST', { expectedRevision: value.workspaceRevision, expectedCommittedRevision: null });
  }
  return { projectId: id, title: data.projectTitle ?? original.name };
}

/** Executes builds and inspections for active runs whose project is not the one open in the editor. */
function BackgroundExecutors() {
  const [sessions, setSessions] = useState<string[]>([]);
  useEffect(() => {
    const look = async () => {
      const page = await json('/api/projects').catch(() => null); if (!page) return;
      const open = new URLSearchParams(nav.search).get('project');
      const next = page.items.filter((p: any) => p.active_session_id && p.id !== open).map((p: any) => p.active_session_id);
      setSessions(previous => previous.join() === next.join() ? previous : next);
    };
    void look(); return steadyInterval(() => void look(), 2500);
  }, []);
  return <>{sessions.map(id => <ComparisonExecutor key={id} sessionId={id} changed={() => {}} state={value => executorState(id, value)} />)}</>;
}
function StatusBar({ canClaude, takeOver }: { canClaude: boolean; takeOver: (() => void) | null }) {
  const [, tick] = useState(0);
  useEffect(() => { const update = () => tick(n => n + 1); saveListeners.add(update); agentListeners.add(update); return () => { saveListeners.delete(update); agentListeners.delete(update); }; }, []);
  // In the editor the status is a chip in the title bar (its `editor-status-slot`); elsewhere it floats at the bottom.
  const [slot, setSlot] = useState<Element | null>(null);
  useEffect(() => steadyInterval(() => setSlot(previous => { const next = document.querySelector('.editor-status-slot'); return next === previous ? previous : next; }), 400), []);
  const [fullscreen, setFullscreen] = useState(() => !!document.fullscreenElement);
  useEffect(() => { const change = () => setFullscreen(!!document.fullscreenElement); document.addEventListener('fullscreenchange', change); return () => document.removeEventListener('fullscreenchange', change); }, []);
  const label = { saved: 'Saved', pending: 'Saving soon', saving: 'Saving', error: 'Not saved', local: 'This browser only', readonly: 'Read only' }[saveState.status];
  const detail = saveState.detail ?? (canClaude ? '' : 'Claude is not available in this view');
  // Saving is not something to watch: the label stays for assistive tech and only shows when it needs the person.
  const bar = <div className={`eddy-status ${slot ? 'is-inline' : ''}`} data-state={saveState.status}>
    <span className={['error', 'readonly'].includes(saveState.status) ? 'eddy-save' : 'eddy-save visually-hidden'} title={saveState.status === 'error' ? detail : undefined} role="status">{label}</span>
    {!slot && saveState.detail && ['error', 'readonly'].includes(saveState.status) && <span className="eddy-detail">{saveState.detail}</span>}
    {takeOver && <button onClick={takeOver} title="Eddy is open for editing in another window. Edit in this one instead.">{slot ? 'Edit here' : 'Edit here instead'}</button>}
    {saveState.status === 'readonly' && !takeOver && <button onClick={() => location.reload()}>Reload</button>}
    {agentLine && <span className="eddy-agent">{agentLine}</span>}
    {agentBusy.size > 0 && <button onClick={() => agentBusy.forEach(c => c.abort())}>Stop Claude</button>}
    {slot && document.fullscreenEnabled && <button className="eddy-fullscreen" aria-label={fullscreen ? 'Exit full screen' : 'Full screen'} title={fullscreen ? 'Exit full screen' : 'Full screen'} onClick={() => void (fullscreen ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {})}>{fullscreen ? '⤡' : '⤢'}</button>}
  </div>;
  return slot ? createPortal(bar, slot) : bar;
}
function Screen({ children }: { children: ReactNode }) { return <StrictMode>{children}</StrictMode>; }

async function boot() {
  status('Opening your workspace…');
  installFixedLengthStream();
  const [db, assets, downloads, sample] = await Promise.all(['db', 'assets', 'downloads', 'sample'].map(use));
  const SQL = await initSqlJs({ wasmBinary: bytesOf(sqlWasm) });
  const bucket = new MemoryR2(), store = new SqlD1(new SQL.Database() as unknown as SqlDatabase);
  const persistence = new Persistence(store, bucket, { db, assets });
  store.replace(await persistence.load(ask, image => new SQL.Database(image) as unknown as SqlDatabase, migrations));
  migrate(store, migrations);
  await persistence.settle();
  // Runs cannot outlive the page that was executing them, so a reload starts with no borrowed uploads.
  const env = { DB: store, BUCKET: bucket, ASSETS: { fetch: async () => new Response('Not found', { status: 404 }) }, EDDY_LOCAL_OWNER: 'local-owner' };
  watchPage(); installBackground();
  installHost({
    downloads, media: key => { const object = bucket.objects.get(key); return object ? new Blob([object.bytes as BlobPart], { type: object.httpMetadata.contentType }) : null; },
    api: async (url, init) => {
      if (!persistence.writable && !['GET', 'HEAD'].includes(init.method ?? 'GET') && !(/\/api\/mcp$/.test(url) && /"tools\/list"/.test(String(init.body)))) return Response.json({ error: 'This view is read only. Choose “Edit here instead” or reload.' }, { status: 423 });
      // Media loads per project: a request about a project, its take set, a run or a session first loads that media.
      await persistence.ensureMedia(mediaProjects(store, url)).catch(() => {});
      return worker.fetch(workerRequest(url, init as any), env);
    },
  });
  persistence.onState = value => { saveState = value; saveListeners.forEach(f => f()); };
  persistence.start();
  const claimed = await persistence.claim();
  if (!claimed) { persistence.writable = false; saveState = { status: 'readonly', detail: 'Eddy is open for editing somewhere else.' }; }
  setInterval(() => void worker.scheduled({}, env).catch(() => {}), 15 * 60_000);

  if (sample) {
    (globalThis as any).__eddyAgent = {
      busy: (id: string) => agentBusy.has(id),
      async run(sessionId: string) {
        if (agentBusy.has(sessionId)) return;
        const controller = new AbortController(); agentBusy.set(sessionId, controller); setAgent('Starting Claude');
        try {
          const session = sessionCaller(tool, sessionId); await session.claim();
          await authorComposition(sample, session.call, [], { signal: controller.signal, log: setAgent });
          toast('Claude finished and published the composition.');
        } catch (error: any) { toast(error?.code === 'cancelled' ? 'Claude stopped. Your saved composition is unchanged.' : `Claude could not finish: ${error?.message ?? error}`, 'error'); }
        finally { agentBusy.delete(sessionId); setAgent(''); }
      },
    };
    (globalThis as any).__eddyComparisons = async (id: string) => { try { await runComparisonHere(sample, id, setAgent); toast('Comparison finished.'); } finally { setAgent(''); } };
  }
  if (db && assets) startBridge(db, assets, {
    status: async () => ({ ...diagnostics(), save: saveState, view: nav.search, agent: agentLine }),
    tool, tools: async () => (await rpc('tools/list')).tools, exportMp4, exportProject, importProject,
    ...(() => { const ops = takeOps(json, () => (globalThis as any).__eddyComparisons); return { startRound: ops.startRound, forkTake: ops.forkTake, takes: ops.takes }; })(),
    open: async ({ projectId }) => { nav.go(projectId ? `/?project=${projectId}` : '/'); return { opened: projectId ?? 'library' }; },
    // The library lists projects once when it mounts.
    changed: () => { const at = new URLSearchParams(nav.search); if (!at.has('project') && !at.has('comparisons')) render(); },
  }, () => persistence.writable);

  const root = createRoot(host); let mount = 0;
  const overlay = document.createElement('div'); overlay.id = 'eddy-detached'; overlay.hidden = true; document.body.append(overlay);
  let preview: ReturnType<typeof createRoot> | null = null;
  nav.open = url => {
    nav.previewSearch = new URL(url).search; overlay.hidden = false; preview = createRoot(overlay);
    const handle = { closed: false, focus() {}, close() { if (handle.closed) return; handle.closed = true; overlay.hidden = true; preview?.unmount(); preview = null; } };
    preview.render(<><button className="eddy-close-preview" onClick={() => handle.close()}>Close preview</button><DetachedPreview /></>);
    return handle;
  };
  const render = () => {
    const comparisons = new URLSearchParams(nav.search).has('comparisons'); mount++;
    const takeOver = claimed ? null : () => { void persistence.takeOver(); };
    root.render(<><Screen key={mount}>{comparisons ? <Suspense fallback={null}><Comparisons /></Suspense> : <SitesWorkspace />}</Screen><BackgroundExecutors /><StatusBar canClaude={Boolean(sample)} takeOver={takeOver} /></>);
  };
  onNavigate(render); render();
}
boot().catch(error => { console.error(error); status(`Eddy could not open: ${error?.message ?? error}`); });
void offerFile;
