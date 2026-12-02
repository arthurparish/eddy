import { useEffect, useRef, useState } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { DocumentRenderer } from '../editor/DocumentRenderer';
import { comparisonSplit, emptyComparisonGroup, emptyComparisonInputs, resolveComparisonInputs, type ComparisonDefinition, type ComparisonGroup, type ComparisonInputs, type InputMode } from '../shared/comparison';
import type { BuildView } from './sessionProtocol';
import { registerSessionTools, schema } from './sessionClient';
import { ComparisonExecutor } from './ComparisonExecutor';
import type { ExecutorState } from './executorClient';
import './comparisons.css';
import { followLink } from '../editor/AppMenu';

type Run = { id: string; slot: number; group_index: number; repeat: number; session_id: string; project_id: string; status: string; build_id: string | null; error: string | null; execution: string | null; favourite: number; input_hash: string };
type Batch = { id: string; name: string; state: string; definition: ComparisonDefinition; inputHash: string | null; application: { build: { clientBuildId: string } }; createdAt: string; assets: { id: string; filename: string; url: string }[]; runs: Run[] };
type BatchSummary = Pick<Batch, 'id' | 'name' | 'state'> & { created_at: string };
type Upload = { key: string; file: File };
const letters = 'ABCDEFGHI';
const request = async <T,>(path: string, data?: unknown, signal?: AbortSignal): Promise<T> => {
  const response = await fetch(path, data === undefined ? { signal } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal });
  const value = await response.json(); if (!response.ok) throw new Error(value.error ?? 'Comparison request failed.'); return value;
};
const newDefinition = (): ComparisonDefinition => ({ name: 'Composition comparison', split: [3, 3, 3], shared: emptyComparisonInputs(), groups: Array.from({ length: 3 }, emptyComparisonGroup) });
function referencesText(references: string[], uploads: Upload[]) { return references.map(ref => uploads.find(upload => upload.key === ref)?.file.name ?? ref).join('\n'); }
function InputPreview({ inputs, uploads }: { inputs: ComparisonInputs; uploads: Upload[] }) {
  return <details><summary>Preview exact run inputs</summary><dl><dt>Agent model</dt><dd>{inputs.model || 'Runner default, recorded before generation'}</dd><dt>Thinking</dt><dd>{inputs.thinking || 'Selected model’s default, recorded before generation'}</dd><dt>Brief</dt><dd><pre>{inputs.brief || '(empty)'}</pre></dd><dt>Context</dt><dd><pre>{inputs.context || '(none)'}</pre></dd><dt>References</dt><dd><pre>{referencesText(inputs.references, uploads) || '(none)'}</pre></dd></dl><p className="comparison-help">Each attempt receives a fresh history, the same frozen composition contract and capabilities, and only these task inputs.</p></details>;
}
function References({ value, change, uploads, label }: { value: string[]; change: (value: string[]) => void; uploads: Upload[]; label: string }) {
  const local = new Set(uploads.map(upload => upload.key));
  return <div className="comparison-references"><span>{label}</span>{uploads.map(upload => <label className="comparison-check" key={upload.key}><input type="checkbox" checked={value.includes(upload.key)} onChange={event => change(event.target.checked ? [...value, upload.key] : value.filter(ref => ref !== upload.key))} />{upload.file.name}</label>)}<label>Existing Eddy asset URLs, one per line<textarea value={value.filter(ref => !local.has(ref)).join('\n')} onChange={event => change([...value.filter(ref => local.has(ref)), ...event.target.value.split('\n').filter(Boolean)])} placeholder="/api/projects/…/assets/…" /></label></div>;
}
function Group({ index, count, value, shared, change, uploads }: { index: number; count: number; value: ComparisonGroup; shared: ComparisonInputs; change: (value: ComparisonGroup) => void; uploads: Upload[] }) {
  const update = <K extends keyof ComparisonGroup>(key: K, next: ComparisonGroup[K]) => change({ ...value, [key]: next });
  const changes = [value.briefMode !== 'inherit' && 'brief', value.contextMode !== 'inherit' && 'context', value.referencesMode !== 'inherit' && 'references', value.model && 'model', value.thinking && 'thinking'].filter(Boolean).join(' + ');
  return <details className="comparison-group"><summary>{letters[index]} × {count} · {changes || 'Shared inputs'}</summary>
    <label>Brief / creative instructions<select value={value.briefMode} onChange={e => update('briefMode', e.target.value as InputMode)}><option value="inherit">Use shared brief</option><option value="append">Append to shared brief</option><option value="replace">Replace shared brief</option></select></label>
    {value.briefMode !== 'inherit' && <label>{value.briefMode === 'append' ? 'Instructions appended to the brief' : 'Full replacement brief'}<textarea value={value.brief} onChange={e => update('brief', e.target.value)} maxLength={30000} /></label>}
    <label>Context<select value={value.contextMode} onChange={e => update('contextMode', e.target.value as InputMode)}><option value="inherit">Use shared context</option><option value="append">Append to shared context</option><option value="replace">Replace shared context</option><option value="none">No optional context</option></select></label>
    {['append', 'replace'].includes(value.contextMode) && <label>{value.contextMode === 'append' ? 'Additional context' : 'Full replacement context'}<textarea value={value.context} onChange={e => update('context', e.target.value)} maxLength={30000} /></label>}
    <label>References / assets<select value={value.referencesMode} onChange={e => update('referencesMode', e.target.value as InputMode)}><option value="inherit">Use shared references</option><option value="replace">Replace shared references</option><option value="none">No references</option></select></label>
    {value.referencesMode === 'replace' && <References value={value.references} change={next => update('references', next)} uploads={uploads} label="References for this group only" />}
    <label>Model override<input value={value.model} onChange={e => update('model', e.target.value)} placeholder="Inherit shared model" maxLength={200} /></label>
    <label>Thinking override<input value={value.thinking} onChange={e => update('thinking', e.target.value)} placeholder="Inherit shared thinking level" maxLength={40} /></label>
    <InputPreview inputs={resolveComparisonInputs(shared, value)} uploads={uploads} />
  </details>;
}

export function Comparisons() {
  const [definition, setDefinition] = useState(newDefinition), [splitText, setSplitText] = useState('3 / 3 / 3'), [uploads, setUploads] = useState<Upload[]>([]);
  const [batch, setBatch] = useState<Batch | null>(null), [batches, setBatches] = useState<BatchSummary[]>([]), [outputs, setOutputs] = useState<Record<string, BuildView>>({});
  const [states, setStates] = useState<Record<string, ExecutorState>>({}), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [blind, setBlind] = useState(true), [playing, setPlaying] = useState(false), [position, setPosition] = useState(0), [enlarged, setEnlarged] = useState<string | null>(null);
  const players = useRef(new Map<string, PlayerRef>()), current = useRef<Batch | null>(null), sequence = useRef(0), outputCache = useRef<Record<string, BuildView>>({});
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null), requestId = useRef(crypto.randomUUID()), ticket = useRef<{ token: string; expiresAt: number } | null>(null);
  current.current = batch; outputCache.current = outputs;
  const list = async () => setBatches(await request('/api/comparisons'));
  const refresh = async (id: string, version = sequence.current) => {
    const next = await request<Batch>(`/api/comparisons/${id}`); if (version !== sequence.current) return;
    setBatch(next);
    for (const run of next.runs.filter(run => run.status === 'completed' && run.build_id && outputCache.current[run.id]?.id !== run.build_id)) {
      const build = await request<BuildView | null>(`/api/comparisons/runs/${run.id}/output`); if (version !== sequence.current) return;
      if (build) setOutputs(prior => ({ ...prior, [run.id]: build }));
    }
  };
  const changed = () => { if (refreshTimer.current || !current.current) return; refreshTimer.current = setTimeout(() => { refreshTimer.current = null; if (current.current) void refresh(current.current.id).catch(e => setError(String(e))); }, 200); };
  const act = async (work: () => Promise<void>) => { setBusy(true); setError(''); setNotice(''); try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } };
  useEffect(() => {
    void list().catch(e => setError(String(e))); const params = new URLSearchParams(location.search), id = params.get('comparisons');
    // A saved comparison with runs opens as its project's Takes view (the starred take's project, else the first run's).
    // `&view=batch` keeps the batch page itself, which hosts the batch's browser executor and the evidence harnesses.
    if (id) void request<Batch>(`/api/comparisons/${id}`).then(found => {
      const run = found.runs.find(item => item.favourite) ?? [...found.runs].sort((a, b) => a.slot - b.slot)[0];
      if (run && params.get('view') !== 'batch') followLink(`/?project=${encodeURIComponent(run.project_id)}&view=takes`); else return refresh(id);
    }).catch(e => setError(String(e)));
    const timer = setInterval(() => { const active = current.current; if (document.visibilityState === 'visible' && active?.state === 'ready' && active.runs.some(run => ['pending', 'active'].includes(run.status) && !run.error)) void refresh(active.id).catch(e => setError(String(e))); }, 5000);
    return () => { sequence.current++; clearInterval(timer); if (refreshTimer.current) clearTimeout(refreshTimer.current); };
  }, []);
  const open = async (id: string) => { sequence.current++; setBatch(null); setOutputs({}); ticket.current = null; setPlaying(false); setEnlarged(null); history.replaceState(null, '', `/?comparisons=${encodeURIComponent(id)}`); await refresh(id); };
  const prepare = async () => {
    const split = comparisonSplit(splitText); if (!split) throw new Error('Group sizes must total nine.');
    let draft = current.current?.state === 'draft' ? current.current : null;
    draft ??= await request<Batch>('/api/comparisons', { requestId: requestId.current, name: definition.name }); setBatch(draft);
    const mapping = new Map<string, string>();
    for (const upload of uploads) {
      const response = await fetch(`/api/comparisons/${draft.id}/assets`, { method: 'POST', headers: { 'Content-Type': upload.file.type, 'X-Filename': encodeURIComponent(upload.file.name) }, body: upload.file });
      const asset = await response.json(); if (!response.ok) throw new Error(asset.error ?? 'Reference upload failed.'); mapping.set(upload.key, asset.url);
    }
    const references = (values: string[]) => values.map(value => mapping.get(value) ?? value);
    const prepared = { ...definition, split, shared: { ...definition.shared, references: references(definition.shared.references) }, groups: split.map((_, i) => ({ ...(definition.groups[i] ?? emptyComparisonGroup()), references: references(definition.groups[i]?.references ?? []) })) };
    // Retain the frozen definition locally even if the preparation response is interrupted.
    setBatch({ ...draft, state: 'preparing', definition: prepared }); history.replaceState(null, '', `/?comparisons=${draft.id}`);
    try { setBatch(await request<Batch>(`/api/comparisons/${draft.id}/prepare`, prepared)); }
    catch (error) { await refresh(draft.id); throw error; }
    await list();
  };
  const handoff = () => `Run this prepared Eddy comparison batch: from the Eddy site checkout, run \`node scripts/comparison-runner.mjs --batch ${batch!.id}\` and wait for it to finish. The runner fetches its own ticket, qualifies isolation, and runs each assignment as a fresh isolated agent in its dedicated signed-in profile (first time: \`node scripts/comparison-runner.mjs --login\`). Never put runner tokens in command arguments or logs. Do not compose outputs in this chat, fork this chat, or pass its history to any composing run. Report the batch outcome.`;
  useEffect(() => registerSessionTools([{ name: 'eddy_comparison_runner_ticket', description: 'Obtain a short-lived coordinator ticket for the selected prepared comparison batch. Only the local batch runner may use it; composing agents receive separate run-only grants.', inputSchema: schema(), execute: async () => {
    const selected = current.current; if (!selected || selected.state !== 'ready') throw new Error('Select a prepared comparison batch.');
    if (!ticket.current || ticket.current.expiresAt <= Date.now()) ticket.current = await request(`/api/comparisons/${selected.id}/runner`, {});
    return { url: `${location.origin}/api/comparison-runner/${selected.id}`, ...ticket.current };
  } }]), []);
  const stop = () => { players.current.forEach(player => player.pause()); setPlaying(false); };
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => { const first = players.current.entries().next().value; if (first) { const duration = outputs[first[0]]?.document.duration ?? 1; setPosition(first[1].getCurrentFrame() / Math.max(1, duration - 1)); } }, 100);
    return () => clearInterval(timer);
  }, [playing, outputs]);
  useEffect(() => { if (!enlarged) return; const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setEnlarged(null); }; document.addEventListener('keydown', close); return () => document.removeEventListener('keydown', close); }, [enlarged]);
  const togglePlayback = () => { if (playing) stop(); else { players.current.forEach((player, id) => { player.seekTo(Math.round(position * Math.max(0, (outputs[id]?.document.duration ?? 1) - 1))); void player.play(); }); setPlaying(true); } };
  const seek = (value: number) => { stop(); setPosition(value); players.current.forEach((player, id) => player.seekTo(Math.round(value * ((outputs[id]?.document.duration ?? 1) - 1)))); };
  const groupName = (run: Run) => blind ? `Result ${String(run.slot + 1).padStart(2, '0')}` : `${letters[run.group_index]} · attempt ${run.repeat}`;
  const viewer = (id: string, controls = false) => { const document = outputs[id]?.document; return document && <Player key={`${id}:${controls}`} ref={controls ? undefined : ref => { if (ref) players.current.set(id, ref); else players.current.delete(id); }} component={DocumentRenderer} inputProps={{ composition: document }} durationInFrames={document.duration} compositionWidth={document.width} compositionHeight={document.height} fps={document.fps} initiallyMuted controls={controls} loop style={controls ? { width: '100%', aspectRatio: `${document.width}/${document.height}` } : { width: '100%', height: '100%' }} errorFallback={({ error }) => <p role="alert">Preview failed: {error.message}</p>} />; };
  const frozen = batch && batch.state !== 'draft';
  const runHere = (globalThis as { __eddyComparisons?: (id: string) => Promise<void> }).__eddyComparisons;
  return <div className="comparison-page"><header className="comparison-header"><a href="/">Eddy</a><span>/ Comparisons</span></header>
    {error && <p className="comparison-error" role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <div className="comparison-layout"><aside>
      <h1>One brief. Nine results.</h1>
      <label>Saved comparisons<select value={batch?.id ?? ''} onChange={event => { if (event.target.value) void act(() => open(event.target.value)); }}><option value="">New comparison</option>{batches.map(saved => <option key={saved.id} value={saved.id}>{saved.name}</option>)}</select></label>
      {batch && <button disabled={busy} onClick={() => { sequence.current++; setBatch(null); setOutputs({}); setStates({}); ticket.current = null; requestId.current = crypto.randomUUID(); setDefinition(newDefinition()); setUploads([]); setSplitText('3 / 3 / 3'); history.replaceState(null, '', '/?comparisons'); }}>New comparison</button>}
      {!frozen ? <fieldset disabled={busy}><label>Name<input value={definition.name} maxLength={200} onChange={event => setDefinition({ ...definition, name: event.target.value })} /></label>
        <label>Shared brief<textarea value={definition.shared.brief} maxLength={30000} onChange={event => setDefinition({ ...definition, shared: { ...definition.shared, brief: event.target.value } })} /></label>
        <details><summary>Shared context, references & agent settings</summary>
          <label>Shared context<textarea value={definition.shared.context} maxLength={30000} onChange={event => setDefinition({ ...definition, shared: { ...definition.shared, context: event.target.value } })} /></label>
          <label>Upload reference assets<input type="file" multiple accept="image/png,image/jpeg,image/webp,video/mp4" onChange={event => { const files = [...event.target.files ?? []]; event.target.value = ''; if (uploads.length + files.length > 8 || files.some(file => file.size > 16_000_000)) { setError('Use at most eight reference assets, each at most 16 MB.'); return; } const added = files.map(file => ({ key: `upload:${crypto.randomUUID()}`, file })); setUploads([...uploads, ...added]); setDefinition({ ...definition, shared: { ...definition.shared, references: [...definition.shared.references, ...added.map(upload => upload.key)] } }); }} /></label>
          <References value={definition.shared.references} change={references => setDefinition({ ...definition, shared: { ...definition.shared, references } })} uploads={uploads} label="Shared references" />
          <label>Shared model<input value={definition.shared.model} maxLength={200} placeholder="Runner default (Claude Code: claude-opus-5-5)" onChange={event => setDefinition({ ...definition, shared: { ...definition.shared, model: event.target.value } })} /></label>
          <label>Shared thinking level<input value={definition.shared.thinking} maxLength={40} placeholder="Runner default (Claude Code: high; low–max)" onChange={event => setDefinition({ ...definition, shared: { ...definition.shared, thinking: event.target.value } })} /></label>
        </details><p className="comparison-help">Only explicit inputs are shared. Each agent starts without previous compositions or chat history.</p>
        <label>Group sizes<input value={splitText} onChange={event => { setSplitText(event.target.value); const split = comparisonSplit(event.target.value); if (split) setDefinition({ ...definition, split }); }} aria-invalid={!comparisonSplit(splitText)} /></label>
        <div className="comparison-presets">{['4 / 5', '3 / 3 / 3', '9'].map(value => <button type="button" key={value} aria-pressed={comparisonSplit(splitText)?.join(' / ') === value} onClick={() => { setSplitText(value); setDefinition({ ...definition, split: comparisonSplit(value)! }); }}>{value}</button>)}</div>
        <p className="comparison-help">Runs per setting. Total: nine. Presets preserve group inputs.</p>
        {definition.split.map((count, index) => <Group key={index} index={index} count={count} shared={definition.shared} value={definition.groups[index] ?? emptyComparisonGroup()} uploads={uploads} change={group => setDefinition({ ...definition, groups: Array.from({ length: Math.max(definition.groups.length, index + 1) }, (_, i) => i === index ? group : definition.groups[i] ?? emptyComparisonGroup()) })} />)}
        <button className="sites-primary" disabled={!comparisonSplit(splitText) || definition.split.some((_, i) => !resolveComparisonInputs(definition.shared, definition.groups[i] ?? emptyComparisonGroup()).brief.trim())} onClick={() => void act(prepare)}>Prepare nine isolated runs</button>
      </fieldset> : <><h2>{batch.name}</h2><p className="comparison-help">{batch.definition.split?.map((count, i) => `${letters[i]} × ${count}`).join(' / ')} · frozen inputs</p>
        <details><summary>Frozen group inputs</summary>{batch.definition.groups?.map((group, index) => <section key={index}><h3>Group {letters[index]}</h3><InputPreview inputs={resolveComparisonInputs(batch.definition.shared, group)} uploads={[]} /></section>)}</details>
        {batch.state === 'preparing' && <button disabled={busy} onClick={() => void act(async () => { setBatch(await request(`/api/comparisons/${batch.id}/prepare`, batch.definition)); })}>Resume preparation</button>}
        <button disabled={busy || batch.state !== 'ready'} className="sites-primary" onClick={() => void act(async () => { await navigator.clipboard.writeText(handoff()); setNotice('One batch handoff copied.'); })}>Copy batch handoff</button>
        {batch.state === 'ready' && runHere && <button disabled={busy} className="sites-primary" onClick={() => void act(async () => { void runHere(batch.id).catch(e => setError(String(e?.message ?? e))); setNotice('Nine runs started in this page. Keep it open.'); })}>Run nine here with Claude</button>}
        {batch.state === 'ready' && !runHere && <p className="comparison-help">Run from the Eddy site folder: <code>node scripts/comparison-runner.mjs --batch {batch.id}</code>. Eddy’s headless executor builds and inspects the outputs, so this page can be closed. The runner’s dedicated agent profile needs a one-time <code>--login</code>.</p>}
        <button disabled={busy || batch.state === 'cancelled'} onClick={() => void act(async () => { setBatch(await request(`/api/comparisons/${batch.id}/cancel`, {})); stop(); })}>Cancel unfinished runs</button>
      </>}
    </aside><main><div className="comparison-toolbar"><h2>{batch ? `${batch.runs.filter(run => run.status === 'completed').length} / 9 complete` : 'Nine result slots'}</h2><label className="comparison-check"><input type="checkbox" checked={blind} onChange={event => setBlind(event.target.checked)} />Hide settings</label></div>
      <div className="comparison-grid">{Array.from({ length: 9 }, (_, slot) => { const run = batch?.runs.find(run => run.slot === slot); return <article key={run?.id ?? slot}>
        <div className="comparison-stage">{run && outputs[run.id] ? viewer(run.id) : <p>{run ? run.error ? 'Run failed' : run.status === 'active' ? 'Generating…' : run.status === 'cancelled' ? 'Cancelled' : 'Queued' : 'Awaiting batch'}</p>}</div>
        <footer><span>{run ? groupName(run) : `Result ${String(slot + 1).padStart(2, '0')}`}</span>{run && outputs[run.id] && <><button onClick={() => { stop(); setEnlarged(run.id); }}>Enlarge</button><button aria-pressed={!!run.favourite} onClick={() => void act(async () => { await request(`/api/comparisons/runs/${run.id}/favourite`, { favourite: !run.favourite }); await refresh(batch!.id); })}>{run.favourite ? 'Picked' : 'Pick'}</button></>}</footer>
        {run?.error && <p className="comparison-error">{run.error}</p>}{run && !outputs[run.id] && <p className="comparison-help">{states[run.id] ?? run.status}</p>}
        {run && !blind && <details className="comparison-provenance"><summary>Applied settings & provenance</summary><pre>{run.execution ? JSON.stringify(JSON.parse(run.execution), null, 2) : 'Awaiting runner'}{'\n'}Input hash: {run.input_hash}{'\n'}Application: {batch?.application.build.clientBuildId}</pre></details>}
      </article>; })}</div>
      <div className="comparison-transport"><button disabled={!Object.keys(outputs).length} onClick={togglePlayback}>{playing ? 'Pause all' : 'Play all'}</button><input type="range" min="0" max="1000" value={Math.round(position * 1000)} onChange={event => seek(Number(event.target.value) / 1000)} aria-label="Shared playback position" /><span>{Math.round(position * 100)}%</span></div>
      <p className="comparison-help">Read-only outputs · shared position is relative to each animation’s duration.</p>
      {batch?.state === 'ready' && batch.runs.filter(run => !['completed', 'cancelled'].includes(run.status) && !run.error).map(run => <ComparisonExecutor key={run.id} sessionId={run.session_id} changed={changed} state={value => setStates(previous => previous[run.id] === value ? previous : { ...previous, [run.id]: value })} />)}
    </main></div>
    {enlarged && <div className="sites-dialog-backdrop" onClick={() => setEnlarged(null)}><section className="comparison-enlarged" role="dialog" aria-modal="true" aria-label="Enlarged result" onClick={event => event.stopPropagation()}><button autoFocus onClick={() => setEnlarged(null)}>Close enlarged view</button>{viewer(enlarged, true)}</section></div>}
  </div>;
}
