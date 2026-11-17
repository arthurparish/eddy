import { useEffect, useRef, useState } from 'react';
import type { CompositionSessionView } from '../shared/compositionSession';
import { projectLink } from './sessionClient';

type Summary = Pick<CompositionSessionView, 'id' | 'status' | 'startedAt' | 'request'> & { metrics: { inspections: number; selfRevisionPasses: number; sourceWrites: number; successfulBuilds: number; elapsedMs: number } };
type SummaryPage = { items: Summary[]; nextCursor: string | null };
type Bundle = { project: { title: string }; session: CompositionSessionView; metrics: Record<string, unknown>; events: { id: number; at: string; event: string; sourceRevision: number; buildId: string | null; details: unknown }[]; retainedSources: { revision: number; createdAt: string; files: Record<string,string> }[]; retainedBuilds: { id: string; sourceRevision: number; createdAt: string }[]; finalSource: unknown; finalBuild: unknown; finalDocument: unknown; retention: string };
const date = (value?: string) => value ? new Date(value).toLocaleString() : '—';
const readable = (event: Bundle['events'][number]) => {
  const details = event.details as Record<string, unknown> | null;
  if (event.event === 'preview-frame') return `Frame ${details?.frame ?? '—'}`;
  if (event.event === 'preview-playback') return `Frames ${details?.from ?? '—'}–${details?.to ?? '—'}`;
  if (event.event === 'source-write') return `${details?.changedFiles ?? '—'} changed files · ${details?.bytes ?? '—'} bytes`;
  if (event.event === 'build-failure' || event.event === 'render-failure' || event.event === 'error') return String(details?.message ?? 'Error recorded');
  if (event.event === 'complete') return `Published project revision ${details?.projectRevision ?? '—'}`;
  return '';
};
export function downloadJson(name: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function downloadCsv(name: string, rows: Record<string, unknown>[]) {
  const keys = [...new Set(rows.flatMap(row => Object.keys(row)))];
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const csv = [keys.map(cell).join(','), ...rows.map(row => keys.map(key => cell(row[key])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const get = async <T,>(path: string, signal?: AbortSignal): Promise<T> => { const response = await fetch(path, { signal }); const value = await response.json(); if (!response.ok) throw new Error(value.error); return value; };

export function AgentRuns({ projectId, initialSelection, onClose, onInspect }: { projectId: string; initialSelection?: string; onClose?: () => void; onInspect?: (id: string) => void }) {
  const [runs, setRuns] = useState<Summary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState(initialSelection ?? new URLSearchParams(location.search).get('run') ?? '');
  const selection = useRef(selected); selection.current = selected;
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { void get<SummaryPage>(`/api/composition/sessions?projectId=${encodeURIComponent(projectId)}`).then(page => { setRuns(page.items); setNextCursor(page.nextCursor); }).catch(e => setError(String(e))); }, [projectId]);
  const loadMore = async () => { if (!nextCursor) return; const page = await get<SummaryPage>(`/api/composition/sessions?projectId=${encodeURIComponent(projectId)}&cursor=${encodeURIComponent(nextCursor)}`); setRuns(items => [...items, ...page.items]); setNextCursor(page.nextCursor); };
  useEffect(() => {
    setBundle(null); setError(''); if (!selected) return;
    const controller = new AbortController();
    void get<Bundle>(`/api/composition/sessions/${selected}/export`, controller.signal).then(value => {
      if (controller.signal.aborted || selection.current !== selected) return;
      if (value.session.projectId !== projectId) throw new Error('Run does not belong to this project.'); setBundle(value);
    }).catch(e => { if (!controller.signal.aborted && selection.current === selected) setError(String(e)); });
    return () => controller.abort();
  }, [selected, projectId]);
  const exportRun = () => { if (!bundle || bundle.session.id !== selection.current) return; downloadJson(`${bundle.project.title.replace(/[^a-z0-9-]+/gi,'-').toLowerCase()}-${bundle.session.id}.eddy-run.json`, bundle); };
  return <div className="sites-feature-page"><header>{!onClose && <a href={`/?project=${encodeURIComponent(projectId)}`}>← Project</a>}<h1 id="sites-runs-title">Agent runs</h1>{onClose && <button onClick={onClose}>Close</button>}</header>
    {error && <p role="alert">{error}</p>}
    <div className="sites-feature-columns"><section><h2>Sessions</h2>{runs.length === 0 && <p>No composition sessions yet.</p>}
      {runs.map(run => <button className={`sites-feature-row ${selected === run.id ? 'selected' : ''}`} key={run.id} onClick={() => { selection.current = run.id; setBundle(null); setSelected(run.id); }}>
        <b>{run.status} · {date(run.startedAt)}</b><small>{run.id}</small><span>{run.request}</span>
        <small>{run.metrics.inspections} inspections · {run.metrics.selfRevisionPasses} self revision passes · {run.metrics.sourceWrites} writes · {run.metrics.successfulBuilds} builds</small>
      </button>)}{nextCursor && <button onClick={() => void loadMore().catch(e => setError(String(e)))}>Load older sessions</button>}</section><section>{bundle ? <><h2>Run telemetry</h2><p>{bundle.session.request}</p>
        <dl className="sites-feature-facts"><dt>Status</dt><dd>{bundle.session.status}</dd><dt>Created</dt><dd>{date(bundle.session.startedAt)}</dd><dt>Completed / cancelled</dt><dd>{date(bundle.events.findLast(event => event.event === 'complete' || event.event === 'cancel')?.at)}</dd><dt>Benchmark</dt><dd>{String(bundle.session.benchmark)}</dd><dt>Base revision</dt><dd>{bundle.session.baseProjectRevision ?? 'New project'}</dd><dt>Published revision</dt><dd>{String(bundle.metrics.finalProjectRevision ?? '—')}</dd><dt>Elapsed</dt><dd>{Math.round(Number(bundle.metrics.elapsedMs ?? 0) / 1000)}s</dd><dt>Errors</dt><dd>{String(bundle.metrics.errors ?? 0)}</dd></dl>
        <div className="sites-feature-actions">{onInspect ? <button onClick={() => onInspect(bundle.session.id)}>Inspect run</button> : <a href={`${projectLink(bundle.session.projectId)}${['completed', 'cancelled'].includes(bundle.session.status) ? `&inspect=${encodeURIComponent(bundle.session.id)}` : ''}`}>Open project work</a>}<button disabled={bundle.session.id !== selected} onClick={exportRun}>Export agent run</button></div>
        <h3>Recorded operations</h3><p><b>{String(bundle.metrics.selfRevisionPasses)}</b> inspect → write → successful build cycles. This records tool order, not model reasoning.</p>
        <dl className="sites-feature-facts">{Object.entries(bundle.metrics).filter(([key]) => ['sourceReads','sourceWrites','successfulBuilds','failedBuilds','exactFrameInspections','playbackInspections','capabilityQueries','errors','retries','editBuildInspectLoops','inspections','writesAfterInspection','buildsAfterInspection','selfRevisionPasses','finalSourceBytes'].includes(key)).map(([key,value]) => <><dt key={key+'-label'}>{key}</dt><dd key={key}>{String(value)}</dd></>)}</dl>
        <h3>Timeline</h3><ol className="sites-feature-timeline">{bundle.events.map(event => <li key={event.id}><time>{date(event.at)}</time><b>{event.event}</b><span>{readable(event)}</span><small>Source {event.sourceRevision} · Build {event.buildId ?? '—'}</small><details><summary>Raw details</summary><pre>{JSON.stringify(event.details, null, 2)}</pre></details></li>)}</ol>
        <h3>Retained history</h3><p>{bundle.retention}</p><p>{bundle.retainedSources.length} source snapshots · {bundle.retainedBuilds.length} builds. Missing pruned intermediates cannot be recovered.</p>
        <details><summary>Source snapshots</summary>{bundle.retainedSources.map(source => <details key={source.revision}><summary>Revision {source.revision} · {date(source.createdAt)}</summary><pre>{JSON.stringify(source.files, null, 2)}</pre></details>)}</details>
        <details><summary>Builds and documents</summary>{bundle.retainedBuilds.map(build => <details key={build.id}><summary>{build.id} · source {build.sourceRevision} · {date(build.createdAt)}</summary><pre>{JSON.stringify(build, null, 2)}</pre></details>)}</details>
        <details><summary>Final source</summary><pre>{JSON.stringify(bundle.finalSource, null, 2)}</pre></details>
        <details><summary>Final build and document</summary><pre>{JSON.stringify(bundle.finalBuild, null, 2)}</pre></details>
      </> : <p>Select a run to inspect its telemetry.</p>}</section></div>
  </div>;
}
