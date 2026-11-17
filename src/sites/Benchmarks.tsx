import { MenuSelect } from '../editor/MenuSelect';
import { useEffect, useRef, useState } from 'react';
import { Player } from '@remotion/player';
import type { CompositionDocument } from '../editor/document';
import { DocumentRenderer } from '../editor/DocumentRenderer';
import { handoff, projectLink } from './sessionClient';
import type { SessionView } from './sessionProtocol';
import { downloadCsv, downloadJson } from './AgentRuns';
import type { Evaluation, EvaluationTarget } from '../shared/benchmarkEvidence';

type Brief = { id: string; request: string };
type Campaign = { id: string; name: string; type: 'generation' | 'revision'; host_model: string | null; notes: string; created_at: string };
type CampaignPage = { items: Campaign[]; nextCursor: string | null };
type Run = { id: string; blind_id: string; brief_id: string; repeat: number; project_id: string; session_id: string; session: Pick<SessionView, 'id' | 'status'>; metrics: { inspections: number; selfRevisionPasses: number; failedBuilds: number; elapsedMs: number }; evaluation_json: Pick<Evaluation, 'scores'> | null };
type Detail = Campaign & { cases: string[]; repeats: number; runs: Run[]; nextCursor: string | null };
type Packet = { blindId: string; type: 'generation' | 'revision'; request: string; hardConstraints: unknown; finalDocument: CompositionDocument | null; baselineDocument: CompositionDocument | null; revisionScope: unknown; evaluation: Evaluation | null;
  target: EvaluationTarget | null; evaluatorId: string; evaluationHistory: Evaluation[]; rubric: { digest: string } };
const keys = [['briefFit','Brief fit'],['composition','Visual composition'],['motion','Motion quality'],['pacing','Pacing / flow'],['legibility','Legibility / polish'],['interest','Visual interest'],['distinctiveness','Originality / distinctiveness'],['usability','Usability']];
const revisionKeys = [['requestedChangeAccuracy','Requested change accuracy'],['collateralChange','Collateral change / preservation']];
const request = async <T,>(path: string, init?: RequestInit): Promise<T> => { const response = await fetch(path, init); const value = await response.json(); if (!response.ok) throw new Error(value.error ?? 'Benchmark request failed.'); return value as T; };
const write = (method: string, value?: unknown): RequestInit => ({ method, headers: value === undefined ? undefined : { 'Content-Type': 'application/json' }, body: value === undefined ? undefined : JSON.stringify(value) });
const viewer = (document: CompositionDocument) => <Player key={document.id + ':' + document.sourceRevision} component={DocumentRenderer} inputProps={{ composition: document }} durationInFrames={document.duration} compositionWidth={document.width} compositionHeight={document.height} fps={document.fps} controls initiallyMuted style={{ width: '100%', aspectRatio: `${document.width}/${document.height}` }} />;
const copy = async (value: string) => { await navigator.clipboard.writeText(value); alert('Handoff copied.'); };
const presentationApplicationBuildId = typeof __EDDY_CLIENT_BUILD_ID__ === 'undefined' ? null : __EDDY_CLIENT_BUILD_ID__;

export function Benchmarks() {
  const [definitions, setDefinitions] = useState<{ generation: Brief[]; revision: Brief[] } | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignCursor, setCampaignCursor] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const selection = useRef(0);
  const action = useRef(0);
  const listVersion = useRef(0);
  const [evidenceCursor, setEvidenceCursor] = useState<string | null>(null);
  const [results, setResults] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [type, setType] = useState<'generation' | 'revision'>('generation');
  const [cases, setCases] = useState<string[]>([]);
  const [repeats, setRepeats] = useState(1);
  const [hostModel, setHostModel] = useState('');
  const [notes, setNotes] = useState('');
  const refresh = async () => { const version = ++listVersion.current; const page = await request<CampaignPage>('/api/benchmarks/campaigns'); if (version === listVersion.current) { setCampaigns(page.items); setCampaignCursor(page.nextCursor); } };
  const olderCampaigns = async () => { if (!campaignCursor) return; const version = ++listVersion.current; const page = await request<CampaignPage>(`/api/benchmarks/campaigns?cursor=${encodeURIComponent(campaignCursor)}`); if (version === listVersion.current) { setCampaigns(items => [...items, ...page.items]); setCampaignCursor(page.nextCursor); } };
  const open = async (id: string) => { const version = ++selection.current; setDetail(null); setResults(null); setEvidenceCursor(null); try { const value = await request<Detail>(`/api/benchmarks/campaigns/${id}`); if (selection.current === version) setDetail(value); } catch (error) { if (selection.current === version) throw error; } };
  const olderAssignments = async () => { if (!detail?.nextCursor) return; const version = selection.current; const page = await request<Detail>(`/api/benchmarks/campaigns/${detail.id}?cursor=${encodeURIComponent(detail.nextCursor)}`); if (version === selection.current) setDetail(current => current?.id === page.id ? { ...current, runs: [...current.runs, ...page.runs], nextCursor: page.nextCursor } : current); };
  const act = async (work: () => Promise<void>) => { const version = ++action.current; setBusy(true); setError(''); try { await work(); } catch (error) { if (version === action.current) setError(String(error)); } finally { if (version === action.current) setBusy(false); } };
  useEffect(() => { let obsolete = false; const version = ++listVersion.current; void Promise.all([request<{generation:Brief[];revision:Brief[]}>('/api/benchmarks/definitions'), request<CampaignPage>('/api/benchmarks/campaigns')]).then(([d,c]) => { if (!obsolete) { setDefinitions(d); if (version === listVersion.current) { setCampaigns(c.items); setCampaignCursor(c.nextCursor); } } }).catch(e => { if (!obsolete && version === listVersion.current) setError(String(e)); }); return () => { obsolete = true; selection.current++; action.current++; listVersion.current++; }; }, []);
  const exportRun = async (run: Run) => downloadJson(`${run.brief_id}-${run.id}.eddy-run.json`, await request(`/api/benchmarks/runs/${run.id}/export`));
  const exportResults = async (csv = false) => { if (!detail) return; const version = selection.current; const value = await request<any>(`/api/benchmarks/campaigns/${detail.id}/export${evidenceCursor ? `?cursor=${encodeURIComponent(evidenceCursor)}` : ''}`); if (version !== selection.current) return;
    const filename = `${detail.name}-evidence-${value.runs[0]?.runId ?? 'empty'}`;
    if (csv) downloadCsv(`${filename}.csv`, value.runs.map((run: any) => ({ ...run, metrics: JSON.stringify(run.metrics), evaluation: JSON.stringify(run.evaluation) }))); else downloadJson(`${filename}.json`, value);
    setEvidenceCursor(value.nextCursor); };
  const showResults = async () => { if (!detail) return; const version = selection.current; const value = await request(`/api/benchmarks/campaigns/${detail.id}/results`); if (version === selection.current) setResults(value); };
  return <div className="sites-feature-page"><header><a href="/">← Projects</a><h1>Benchmarks</h1><button onClick={() => void act(refresh)}>Refresh</button></header>
    {error && <p role="alert">{error}</p>}
    <div className="sites-feature-columns"><section><h2>Campaigns</h2>{campaigns.map(campaign => <button key={campaign.id} className={`sites-feature-row ${detail?.id === campaign.id ? 'selected' : ''}`} onClick={() => void act(() => open(campaign.id))}><b>{campaign.name}</b><small>{campaign.type} · {new Date(campaign.created_at).toLocaleString()}</small></button>)}{campaignCursor && <button disabled={busy} onClick={() => void act(olderCampaigns)}>Load older campaigns</button>}
      <h2>Create campaign</h2><form onSubmit={event => { event.preventDefault(); void act(async () => { const version = ++selection.current; const value = await request<Detail>('/api/benchmarks/campaigns', write('POST', { name, type, cases, repeats, hostModel, notes })); await refresh(); if (version === selection.current) { setDetail(value); setResults(null); setEvidenceCursor(null); setName(''); } }); }}>
        <label>Name<input required maxLength={200} value={name} onChange={e => setName(e.target.value)} /></label>
        <label>Type<MenuSelect value={type} onChange={e => { setType(e.target.value as typeof type); setCases([]); }}><option value="generation">Generation</option><option value="revision">Fixed baseline revision</option></MenuSelect></label>
        <fieldset><legend>Core cases</legend>{definitions?.[type].map(brief => <label key={brief.id}><input type="checkbox" checked={cases.includes(brief.id)} onChange={e => setCases(e.target.checked ? [...cases, brief.id] : cases.filter(id => id !== brief.id))} /> {brief.id}</label>)}</fieldset>
        <label>Repeats per case<input type="number" min={1} max={20} value={repeats} onChange={e => setRepeats(Number(e.target.value))} /></label>
        <label>Host / model label (optional)<input value={hostModel} maxLength={200} onChange={e => setHostModel(e.target.value)} /></label>
        <label>Notes<textarea value={notes} maxLength={5000} onChange={e => setNotes(e.target.value)} /></label>
        <button disabled={busy || !cases.length}>Prepare independent assignments</button><p>No model is launched. Each assignment gets a normal Site project and composition session.</p>
      </form></section><section>{detail ? <><h2>{detail.name}</h2><p>{detail.type} · {detail.runs.length}{detail.nextCursor ? '+' : ''} assignments shown · {detail.runs.filter(r => r.session.status === 'completed').length} completed · {detail.runs.filter(r => r.session.status === 'cancelled').length} cancelled · {detail.runs.filter(r => r.session.status === 'active').length} active · {detail.runs.filter(r => r.session.status === 'pending').length} not started</p>
        <div className="sites-feature-actions"><button onClick={() => void act(showResults)}>Results</button><button disabled={busy} onClick={() => void act(() => exportResults())}>{evidenceCursor ? 'Export next JSON page' : 'Export JSON page'}</button><button disabled={busy} onClick={() => void act(() => exportResults(true))}>{evidenceCursor ? 'Export next CSV page' : 'Export CSV page'}</button><button onClick={() => { if (!confirm(`Delete campaign ${detail.name} and its benchmark projects?`)) return; void act(async () => { const version = selection.current; await request(`/api/benchmarks/campaigns/${detail.id}`, write('DELETE')); if (version === selection.current) { selection.current++; setDetail(null); setResults(null); } await refresh(); }); }}>Delete campaign</button></div>
        <p>Evidence exports contain up to 50 assignments per page, retained evaluations and links to each complete run bundle. Follow subsequent pages and run links for all evidence.</p>
        {results && <section><h3>Results</h3><p>{results.completed}/{results.runCount} completed · {results.failedBuilds} failed builds · {(results.buildFailureRate*100).toFixed(1)}% build failure rate · {(results.errorRunRate*100).toFixed(1)}% runs with errors</p><p>Event-derived elapsed span min / median / max: {results.elapsedMs.min ?? '—'} / {results.elapsedMs.median ?? '—'} / {results.elapsedMs.max ?? '—'} ms</p><p>{results.scorePolicy} · cutoff {results.evidenceCutoff}</p><table><thead><tr><th>Dimension</th><th>Mean</th><th>Median</th><th>Scores 1–5</th></tr></thead><tbody>{Object.entries(results.dimensions as Record<string,any>).map(([key,value]) => <tr key={key}><td>{key}</td><td>{value.mean?.toFixed(2) ?? '—'}</td><td>{value.median ?? '—'}</td><td>{Object.values(value.distribution).join(' / ')}</td></tr>)}</tbody></table><p>Conceptual diversity is assessed by people from rendered work. Telemetry does not infer it.</p></section>}
        <h3>Assignments</h3>{detail.runs.map(run => <article className="sites-benchmark-run" key={run.id}><h4>{run.brief_id} · repeat {run.repeat}</h4><p>Blind ID {run.blind_id} · {run.session.status} · {run.evaluation_json ? 'evaluated' : 'unevaluated'}{detail.host_model ? ` · ${detail.host_model}` : ''}</p><p>{run.metrics.inspections} inspections · {run.metrics.selfRevisionPasses} self revision passes · {Math.round(run.metrics.elapsedMs/1000)}s</p>
          <div className="sites-feature-actions"><a href={projectLink(run.project_id)}>Open session</a><button onClick={() => void act(async () => copy(handoff(await request<SessionView>(`/api/composition/sessions/${run.session_id}`), 'codex')))}>Copy Codex / Work handoff</button><button onClick={() => void act(async () => copy(handoff(await request<SessionView>(`/api/composition/sessions/${run.session_id}`), 'chatgpt')))}>Copy ChatGPT handoff</button>{run.session.status === 'completed' && <a href={`/?project=${encodeURIComponent(run.project_id)}`}>Final project</a>}<a href={`/?runs=${encodeURIComponent(run.project_id)}&run=${encodeURIComponent(run.session_id)}`}>Telemetry</a><button onClick={() => void act(() => exportRun(run))}>Export run</button><a href={`/?evaluate=${encodeURIComponent(run.id)}`}>Evaluate</a><button onClick={() => { if (!confirm(`Delete disposable run ${run.id} and its benchmark project?`)) return; void act(async () => { const version = selection.current; await request(`/api/benchmarks/runs/${run.id}`, write('DELETE')); if (version === selection.current) await open(detail.id); }); }}>Remove run</button></div>
        </article>)}{detail.nextCursor && <button disabled={busy} onClick={() => void act(olderAssignments)}>Load more assignments</button>}</> : <p>Select a campaign to inspect its assignments.</p>}</section></div>
  </div>;
}

export function BenchmarkEvaluator({ runId }: { runId: string }) {
  const [packet, setPacket] = useState<Packet | null>(null);
  const [scores, setScores] = useState<Record<string, number>>({});
  const [wouldUse, setWouldUse] = useState<'' | 'yes' | 'no'>('');
  const [conceptualChoices, setConceptualChoices] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const selection = useRef(runId); selection.current = runId;
  const generation = useRef(0);
  const [submitting, setSubmitting] = useState(false);
  const applicationMatches = !!presentationApplicationBuildId && packet?.target?.output.applicationBuildId === presentationApplicationBuildId;
  useEffect(() => { generation.current++; const controller = new AbortController(); setPacket(null); setScores({}); setWouldUse(''); setConceptualChoices(''); setNotes(''); setSaved(false); setError(''); setSubmitting(false);
    void request<Packet>(`/api/benchmarks/runs/${runId}/evaluate`, { signal: controller.signal }).then(value => { if (controller.signal.aborted || selection.current !== runId) return; setPacket(value); if (value.evaluation) { setScores(value.evaluation.scores); setWouldUse(value.evaluation.wouldUse == null ? '' : value.evaluation.wouldUse ? 'yes' : 'no'); setConceptualChoices(value.evaluation.conceptualChoices); setNotes(value.evaluation.notes); } }).catch(e => { if (!controller.signal.aborted && selection.current === runId) setError(String(e)); }); return () => controller.abort(); }, [runId]);
  const submit = async () => { if (!packet || submitting || !applicationMatches) return; const selected = runId, version = generation.current; setSubmitting(true); setSaved(false); setError(''); try {
    const value = await request<Evaluation>(`/api/benchmarks/runs/${selected}/evaluate`, write('POST', { scores, wouldUse: wouldUse === '' ? null : wouldUse === 'yes', conceptualChoices, notes, target: packet.target, rubricDigest: packet.rubric.digest, predecessorId: packet.evaluation?.id ?? null,
      viewport: { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio }, presentationApplicationBuildId }));
    if (selection.current === selected && generation.current === version) { setPacket(current => current ? { ...current, evaluation: value, evaluationHistory: [...current.evaluationHistory, value] } : current); setSaved(true); }
  } catch (error) { if (selection.current === selected && generation.current === version) setError(String(error)); } finally { if (selection.current === selected && generation.current === version) setSubmitting(false); } };
  const dimensions = packet?.type === 'revision' ? [...keys, ...revisionKeys] : keys;
  return <div className="sites-feature-page"><header><a href="/?benchmarks">← Benchmarks</a><h1>Blind evaluation</h1></header>{error && <p role="alert">{error}</p>}{packet && <><p>Blind ID <b>{packet.blindId}</b></p><h2>Assignment</h2><p>{packet.request}</p><details><summary>Hard constraints</summary><pre>{JSON.stringify(packet.hardConstraints, null, 2)}</pre></details>
    {packet.type === 'revision' && <><h2>Canonical baseline</h2>{packet.baselineDocument && viewer(packet.baselineDocument)}<details open><summary>Requested and protected scope</summary><pre>{JSON.stringify(packet.revisionScope, null, 2)}</pre></details></>}
    <h2>Final composition</h2>{packet.finalDocument ? viewer(packet.finalDocument) : <p>The assignment has no final composition yet.</p>}
    {packet.finalDocument && !applicationMatches && <p role="alert">The evaluation application changed or is unknown. Reload this page before scoring.</p>}
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <h2>Score from rendered work</h2>{dimensions.map(([key,label]) => <label key={key}>{label}<MenuSelect required value={scores[key] ?? ''} onChange={e => setScores({ ...scores, [key]: Number(e.target.value) })}><option value="">Choose 1–5</option>{[1,2,3,4,5].map(score => <option key={score} value={score}>{score}</option>)}</MenuSelect></label>)}
      <label>Would use<MenuSelect value={wouldUse} onChange={e => setWouldUse(e.target.value as typeof wouldUse)}><option value="">Not recorded</option><option value="yes">Yes</option><option value="no">No</option></MenuSelect></label>
      <label>Conceptual choices<textarea value={conceptualChoices} maxLength={5000} onChange={e => setConceptualChoices(e.target.value)} /></label><label>Evaluator notes<textarea value={notes} maxLength={5000} onChange={e => setNotes(e.target.value)} /></label>
      <button disabled={!packet.finalDocument || submitting || !applicationMatches}>{packet.evaluation ? 'Submit amendment' : 'Submit evaluation'}</button>{saved && <p role="status">Evaluation saved; prior submissions retained.</p>}
    </form><h2>Retained evaluation history</h2><p>Your evaluator ID: {packet.evaluatorId}. History is shown after your first submission; reload to see other evaluators. Legacy attribution and targets remain unknown. Administrators can inspect complete history through Export run.</p>
    {packet.evaluationHistory.map(item => <details key={item.id}><summary>{item.submittedAt ?? 'Unknown time'} · {item.evaluatorId ?? 'Unknown evaluator'} · {item.predecessorId ? `Amends ${item.predecessorId}` : 'First submission'} · build {item.target?.buildId ?? 'unknown'}</summary><pre>{JSON.stringify(item, null, 2)}</pre></details>)}</>}</div>;
}
