import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { DocumentRenderer } from '../editor/DocumentRenderer';
import type { CompositionDocument } from '../editor/document';
import { emptyComparisonGroup, emptyComparisonInputs, maxTakes, type ComparisonDefinition } from '../shared/comparison';
import { ComparisonExecutor } from './ComparisonExecutor';
import { followLink } from '../editor/AppMenu';
import type { BuildView } from './sessionProtocol';

// A take set is a tree of rounds (comparison batches); a take is one of a round's runs, each with its own project.
type Run = { id: string; slot: number; session_id: string; project_id: string; status: string; build_id: string | null; error: string | null; favourite: number; label: string };
type Round = { id: string; name: string; state: string; kind: 'scratch' | 'fork' | 'benchmark'; parentRunId: string | null; direction: string | null; spread: number | null; definition: ComparisonDefinition; createdAt: string; runs: Run[] };
type TakeSet = { id: string; rounds: Round[] };
type Take = { key: string; label: string; projectId: string; runId: string | null; status: string; favourite: boolean; document: CompositionDocument | null };

const request = async <T,>(path: string, data?: unknown): Promise<T> => {
  const response = await fetch(path, data === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const value = await response.json(); if (!response.ok) throw new Error(value.error ?? 'Takes request failed.'); return value;
};
const terminal = (run: Run) => ['completed', 'cancelled'].includes(run.status) || !!run.error;

// Columns that make the largest tiles while every take fits the area (each tile has a caption row below it).
export function fitGrid(count: number, width: number, height: number, aspect: number, gap = 8, caption = 26) {
  let best = { columns: 1, tile: 0 };
  for (let columns = 1; columns <= Math.max(1, count); columns++) {
    const rows = Math.ceil(count / columns);
    const tile = Math.min((width - gap * (columns - 1)) / columns, ((height - gap * (rows - 1)) / rows - caption) * aspect);
    if (tile > best.tile) best = { columns, tile };
  }
  return { columns: best.columns, width: Math.max(0, Math.floor(best.tile)) };
}

function TakePlayer({ take, register }: { take: Take; register: (key: string, player: PlayerRef | null) => void }) {
  const document = take.document;
  if (!document) return <p className="take-status">{take.status === 'failed' || take.status === 'error' ? 'Run failed' : take.status === 'active' ? 'Generating…' : take.status === 'cancelled' ? 'Cancelled' : 'Queued'}</p>;
  return <Player ref={player => register(take.key, player)} component={DocumentRenderer} inputProps={{ composition: document }} durationInFrames={document.duration}
    compositionWidth={document.width} compositionHeight={document.height} fps={document.fps} initiallyMuted controls={false}
    style={{ width: '100%', height: '100%' }} errorFallback={({ error }) => <p role="alert">Preview failed: {error.message}</p>} />;
}

// A tile mounts its player only while it is on screen; the others keep their place until scrolled or resized in.
function Visible({ children, className, style, onClick, onDoubleClick, label, pressed }: { children: ReactNode; className: string; style?: CSSProperties; onClick: () => void; onDoubleClick?: () => void; label: string; pressed: boolean }) {
  const box = useRef<HTMLButtonElement>(null), [shown, setShown] = useState(false);
  useEffect(() => { const element = box.current; if (!element) return; const observer = new IntersectionObserver(entries => setShown(entries.some(entry => entry.isIntersecting))); observer.observe(element); return () => observer.disconnect(); }, []);
  return <button ref={box} type="button" className={className} style={style} aria-label={label} aria-pressed={pressed} onClick={onClick} onDoubleClick={onDoubleClick}>{shown ? children : <span className="take-poster" />}</button>;
}

// How a round is named in its tab: scratch rounds count up, a fork names the take it came from.
const roundTitle = (round: Round, rounds: Round[], labels: Map<string, string>) => round.kind === 'fork' ? `Fork of ${labels.get(round.parentRunId ?? '') ?? '?'}`
  : round.kind === 'benchmark' ? 'Benchmark' : `Round ${rounds.filter(item => item.kind === 'scratch' && item.createdAt <= round.createdAt).length}`;

export function Takes({ projectId, composition, onTweak }: { projectId: string; composition: CompositionDocument; onTweak: (projectId: string) => void }) {
  const [set, setSet] = useState<TakeSet | null | undefined>(undefined), [documents, setDocuments] = useState<Record<string, CompositionDocument>>({});
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [mode, setMode] = useState<'grid' | 'focus'>('grid'), [selected, setSelected] = useState<string | null>(null), [roundId, setRoundId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false), [position, setPosition] = useState(0), [area, setArea] = useState({ width: 0, height: 0 });
  const [kind, setKind] = useState<'fork' | 'scratch'>('fork'), [count, setCount] = useState(4), [ask, setAsk] = useState(''), [spread, setSpread] = useState(0.5), [busy, setBusy] = useState(false);
  const players = useRef(new Map<string, PlayerRef>()), clock = useRef({ position: 0, last: 0 }), grid = useRef<HTMLDivElement>(null), loading = useRef(new Set<string>()), requestId = useRef(crypto.randomUUID());
  const fail = (cause: unknown) => setError(String((cause as Error)?.message ?? cause));
  const load = async () => {
    const found = await request<TakeSet | null>(`/api/takes/${encodeURIComponent(projectId)}`); setSet(found);
    for (const run of found?.rounds.flatMap(round => round.runs) ?? []) {
      if (run.status !== 'completed' || !run.build_id || loading.current.has(run.id)) continue;
      loading.current.add(run.id);
      const build = await request<BuildView | null>(`/api/comparisons/runs/${run.id}/output`).catch(() => null);
      if (build) setDocuments(prior => ({ ...prior, [run.id]: build.document })); else loading.current.delete(run.id);
    }
  };
  useEffect(() => { void load().catch(cause => { fail(cause); setSet(prior => prior === undefined ? null : prior); }); }, [projectId]);
  // While any take is still queued or building, follow its progress.
  const pending = set?.rounds.some(round => round.state === 'ready' && round.runs.some(run => !terminal(run)));
  useEffect(() => { if (!pending) return; const timer = setInterval(() => { if (document.visibilityState === 'visible') void load().catch(fail); }, 2000); return () => clearInterval(timer); }, [pending, projectId]);
  const labels = useMemo(() => new Map(set?.rounds.flatMap(round => round.runs.map(run => [run.id, run.label] as const)) ?? []), [set]);
  const round = set?.rounds.find(item => item.id === roundId) ?? set?.rounds.find(item => item.runs.some(run => run.project_id === projectId)) ?? set?.rounds[0];
  const takes: Take[] = useMemo(() => round ? [...round.runs].sort((a, b) => a.slot - b.slot).map(run => ({
    key: run.id, label: `Take ${run.label}`, projectId: run.project_id, runId: run.id, status: run.error ? 'failed' : run.status, favourite: Boolean(run.favourite), document: documents[run.id] ?? null,
  })) : [{ key: projectId, label: 'This project', projectId, runId: null, status: 'completed', favourite: true, document: composition }], [round, documents, composition, projectId]);
  const starred = set?.rounds.flatMap(item => item.runs).find(run => run.favourite), current = takes.find(take => take.key === selected) ?? takes.find(take => take.projectId === projectId) ?? takes[0];
  const aspect = (takes.find(take => take.document)?.document?.width ?? 16) / (takes.find(take => take.document)?.document?.height ?? 9);
  useLayoutEffect(() => { const element = grid.current; if (!element) return; const measure = () => setArea({ width: element.clientWidth, height: element.clientHeight }); measure(); const observer = new ResizeObserver(measure); observer.observe(element); return () => observer.disconnect(); }, [mode, set]);
  const fit = fitGrid(takes.length, area.width, area.height, aspect);
  // One shared clock: every mounted player is seeked to the same fraction of its own duration each frame.
  const seekAll = (fraction: number) => players.current.forEach((player, key) => { const duration = takes.find(take => key.endsWith(take.key))?.document?.duration ?? 1; player.seekTo(Math.round(fraction * Math.max(0, duration - 1))); });
  useEffect(() => {
    if (!playing) return;
    let frame = 0, painted = 0; clock.current.last = performance.now();
    const longest = Math.max(1, ...takes.map(take => take.document ? take.document.duration / take.document.fps : 0));
    const tick = (now: number) => {
      clock.current.position = (clock.current.position + (now - clock.current.last) / 1000 / longest) % 1; clock.current.last = now;
      seekAll(clock.current.position); if (now - painted > 100) { painted = now; setPosition(clock.current.position); }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick); return () => cancelAnimationFrame(frame);
  }, [playing, takes]);
  const register = (key: string, player: PlayerRef | null) => { if (player) { players.current.set(key, player); const duration = takes.find(take => key.endsWith(take.key))?.document?.duration ?? 1; player.seekTo(Math.round(clock.current.position * Math.max(0, duration - 1))); } else players.current.delete(key); };
  const seek = (fraction: number) => { setPlaying(false); clock.current.position = fraction; setPosition(fraction); seekAll(fraction); };
  const favourite = async (take: Take) => { if (!take.runId) return; await request(`/api/comparisons/runs/${take.runId}/favourite`, { favourite: !take.favourite }); await load(); };
  const seconds = (fraction: number) => { const document = current?.document; return document ? `${(fraction * document.duration / document.fps).toFixed(2)} s` : ''; };
  // New takes: a fork of the selected take in a stated direction, or a fresh round of the set's brief (1–16 either way).
  const brief = set?.rounds[0]?.definition.shared?.brief ?? composition.name;
  const runHere = (globalThis as { __eddyComparisons?: (id: string) => Promise<void> }).__eddyComparisons;
  const start = (id: string) => runHere ? void runHere(id).then(() => load(), fail) : setNotice(`Run from the Eddy site folder: node scripts/comparison-runner.mjs --batch ${id}`);
  const generate = async () => {
    const fork = kind === 'fork' && current?.runId ? current : null, parentRound = fork ? set?.rounds.find(item => item.runs.some(run => run.id === fork.runId)) : null;
    const shared = { ...emptyComparisonInputs(), brief: fork ? parentRound?.definition.shared?.brief || brief : ask.trim() || brief, context: parentRound?.definition.shared?.context ?? '' };
    const definition: ComparisonDefinition = { name: (fork ? `Fork of ${fork.label.replace(/^Take /, '')}` : `${set ? 'More takes' : composition.name}`).slice(0, 200), split: [count], shared, groups: [emptyComparisonGroup()],
      round: fork ? { kind: 'fork', parentRunId: fork.runId!, direction: ask.trim(), spread } : set ? { kind: 'scratch', setId: set.id } : { kind: 'scratch' } };
    const draft = await request<{ id: string }>('/api/comparisons', { requestId: requestId.current, name: definition.name });
    const prepared = await request<Round>(`/api/comparisons/${draft.id}/prepare`, definition);
    requestId.current = crypto.randomUUID(); setAsk('');
    if (!set && prepared.runs[0]) { start(prepared.id); followLink(`/?project=${encodeURIComponent(prepared.runs[0].project_id)}&view=takes`); return; }
    await load(); setRoundId(prepared.id); start(prepared.id);
  };
  const tile = (take: Take, className: string, style?: CSSProperties) => <Visible key={take.key} className={`${className} ${take.key === current?.key ? 'is-selected' : ''}`} style={style} label={`${take.label}${take.favourite && set ? ', starred' : ''}`} pressed={take.key === current?.key}
    onClick={() => setSelected(take.key)} onDoubleClick={() => { setSelected(take.key); setMode('focus'); }}><span className="take-stage"><TakePlayer take={take} register={register} /></span></Visible>;
  const counts = round ? { queued: round.runs.filter(run => !run.error && run.status === 'pending').length, building: round.runs.filter(run => !run.error && run.status === 'active').length, done: round.runs.filter(run => run.status === 'completed').length } : null;
  const canFork = !!current?.runId && !!current.document;
  return <div className="takes-view">
    <div className="takes-main">
      <div className="takes-bar">
        <span className="editor-view-switch" role="group" aria-label="Takes layout"><button type="button" aria-pressed={mode === 'grid'} onClick={() => setMode('grid')}>Grid</button><button type="button" aria-pressed={mode === 'focus'} onClick={() => setMode('focus')}>Focus</button></span>
        <button type="button" className="takes-play" aria-label={playing ? 'Pause all takes' : 'Play all takes'} onClick={() => playing ? setPlaying(false) : setPlaying(true)}>{playing ? 'Pause' : 'Play'}</button>
        <input type="range" min="0" max="1000" value={Math.round(position * 1000)} aria-label="Shared playhead" onChange={event => seek(Number(event.target.value) / 1000)} />
        <span className="takes-time">{seconds(position)}</span>
      </div>
      {error && <p className="takes-error" role="alert">{error}</p>}
      {set === undefined ? <p className="take-status" role="status">Loading takes…</p> : mode === 'grid'
        ? <div className="takes-grid-area">
            {set && round && <header className="takes-round">
              <span className="takes-rounds" role="tablist" aria-label="Rounds">{set.rounds.map(item => <button key={item.id} type="button" role="tab" aria-selected={item.id === round.id} onClick={() => { setRoundId(item.id); setSelected(null); }}>{roundTitle(item, set.rounds, labels)}<small>{item.runs.length}</small></button>)}</span>
              <q>{round.kind === 'fork' ? round.direction || 'No direction' : round.definition.shared?.brief ?? round.name}</q>
              <span>{counts!.done} / {round.runs.length} ready{counts!.building ? ` · ${counts!.building} building` : ''}{counts!.queued ? ` · ${counts!.queued} queued` : ''}</span></header>}
            <div ref={grid} className="takes-grid" style={{ gridTemplateColumns: `repeat(${fit.columns}, ${fit.width}px)` }}>
              {takes.map(take => <div key={take.key} className="take-card">{tile(take, 'take-tile', { width: fit.width, height: Math.round(fit.width / aspect) })}
                <footer><span>{take.label}</span>{set && take.runId && <button type="button" className={`take-star ${take.favourite ? 'is-on' : ''}`} aria-pressed={take.favourite} aria-label={take.favourite ? `Unstar ${take.label}` : `Star ${take.label}`} onClick={() => void favourite(take).catch(fail)}>★</button>}</footer></div>)}
            </div>
          </div>
        : <div className="takes-focus">
            <div className="takes-focus-stage">{current && <TakePlayer key={'focus:' + current.key} take={current} register={(key, player) => register('focus:' + key, player)} />}<span className="takes-focus-tag">{current?.label}</span></div>
            <div className="takes-strip">{takes.map(take => tile(take, 'take-strip-tile'))}</div>
          </div>}
    </div>
    <aside className="takes-side">
      {current && <section className="takes-selected"><h3>{current.label}{current.favourite && set ? ' ★' : ''}</h3>
        <p className="take-status">{current.document ? `${current.document.width} × ${current.document.height} · ${(current.document.duration / current.document.fps).toFixed(2)} s` : current.status}</p>
        <div className="takes-actions"><button type="button" className="sites-primary" disabled={!current.document} onClick={() => onTweak(current.projectId)}>Tweak this take</button>
          {starred && starred.id !== current.runId && <button type="button" onClick={() => onTweak(starred.project_id)}>Tweak starred</button>}</div></section>}
      <section className="takes-new" aria-label="New takes"><h3>New takes</h3>
        <span className="editor-view-switch" role="group" aria-label="New takes from"><button type="button" aria-pressed={kind === 'fork'} disabled={!canFork} onClick={() => setKind('fork')}>Fork this take</button><button type="button" aria-pressed={kind === 'scratch' || !canFork} onClick={() => setKind('scratch')}>From scratch</button></span>
        <textarea rows={3} maxLength={2000} value={ask} aria-label={kind === 'fork' && canFork ? 'Direction' : 'Brief'} placeholder={kind === 'fork' && canFork ? 'Where to take it, e.g. warmer colours and a slower reveal' : brief} onChange={event => setAsk(event.target.value)} />
        {kind === 'fork' && canFork && <label className="takes-spread">Spread<input type="range" min="0" max="1" step="0.05" value={spread} aria-label="Spread from close to wild" onChange={event => setSpread(Number(event.target.value))} /><span>{spread < 0.25 ? 'Close' : spread < 0.6 ? 'Varied' : spread < 0.85 ? 'Bold' : 'Wild'}</span></label>}
        <div className="takes-actions"><label className="takes-count">Takes<select value={count} aria-label="Number of takes" onChange={event => setCount(Number(event.target.value))}>{Array.from({ length: maxTakes }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}</select></label>
          <button type="button" className="sites-primary" disabled={busy || !(kind === 'fork' && canFork) && !set && !ask.trim()} onClick={() => { setBusy(true); setError(''); setNotice(''); void generate().catch(fail).finally(() => setBusy(false)); }}>{busy ? 'Preparing…' : `Generate ${count}`}</button></div>
        {notice && <p className="take-status" role="status">{notice}</p>}
        {/* Takes not started yet: run them here (artifact) or name the runner (standalone). */}
        {round?.state === 'ready' && !busy && round.runs.some(run => run.status === 'pending' && !run.error) && (runHere
          ? <button type="button" onClick={() => start(round.id)}>Run waiting takes here</button>
          : !notice && <p className="take-status">To build the waiting takes, run from the Eddy site folder: <code>node scripts/comparison-runner.mjs --batch {round.id}</code></p>)}
      </section>
      {!set && set !== undefined && <p className="take-status">This project has one take. Generate more from scratch to start a set.</p>}
    </aside>
    {/* Builds and inspections of this set's unfinished takes run in this page, as on the batch page. */}
    {set?.rounds.filter(item => item.state === 'ready').flatMap(item => item.runs.filter(run => !terminal(run))).map(run => <ComparisonExecutor key={run.id} sessionId={run.session_id} changed={() => void load().catch(fail)} state={() => {}} />)}
  </div>;
}
