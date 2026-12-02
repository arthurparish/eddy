import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { DocumentRenderer } from '../editor/DocumentRenderer';
import type { CompositionDocument } from '../editor/document';
import type { BuildView } from './sessionProtocol';

// Today's data: a round of takes is a comparison batch, and a take is one of its runs (each with its own project).
type Run = { id: string; slot: number; group_index: number; repeat: number; project_id: string; status: string; build_id: string | null; error: string | null; favourite: number };
type Batch = { id: string; name: string; state: string; createdAt: string; definition: { shared?: { brief?: string } }; runs: Run[] };
type Take = { key: string; label: string; projectId: string; runId: string | null; status: string; favourite: boolean; document: CompositionDocument | null };

const request = async <T,>(path: string, data?: unknown): Promise<T> => {
  const response = await fetch(path, data === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const value = await response.json(); if (!response.ok) throw new Error(value.error ?? 'Takes request failed.'); return value;
};

// The batch whose runs include this project, if any. Found through the comparison list (phases 1–4 add no endpoints).
const batchFor = new Map<string, string | null>();
export async function findBatch(projectId: string): Promise<Batch | null> {
  if (batchFor.has(projectId)) { const id = batchFor.get(projectId); return id ? request<Batch>(`/api/comparisons/${id}`) : null; }
  const summaries = await request<{ id: string }[]>('/api/comparisons');
  const batches = await Promise.all(summaries.map(summary => request<Batch>(`/api/comparisons/${summary.id}`).catch(() => null)));
  for (const batch of batches) if (batch) for (const run of batch.runs) batchFor.set(run.project_id, batch.id);
  if (!batchFor.has(projectId)) batchFor.set(projectId, null);
  return batches.find(batch => batch?.runs.some(run => run.project_id === projectId)) ?? null;
}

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

export function Takes({ projectId, composition, onTweak }: { projectId: string; composition: CompositionDocument; onTweak: (projectId: string) => void }) {
  const [batch, setBatch] = useState<Batch | null | undefined>(undefined), [documents, setDocuments] = useState<Record<string, CompositionDocument>>({});
  const [error, setError] = useState(''), [mode, setMode] = useState<'grid' | 'focus'>('grid'), [selected, setSelected] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false), [position, setPosition] = useState(0), [area, setArea] = useState({ width: 0, height: 0 });
  const players = useRef(new Map<string, PlayerRef>()), clock = useRef({ position: 0, last: 0 }), grid = useRef<HTMLDivElement>(null);
  const load = async () => {
    const found = await findBatch(projectId); setBatch(found);
    if (!found) return;
    for (const run of found.runs.filter(run => run.status === 'completed' && run.build_id)) {
      const build = await request<BuildView | null>(`/api/comparisons/runs/${run.id}/output`);
      if (build) setDocuments(prior => ({ ...prior, [run.id]: build.document }));
    }
  };
  useEffect(() => { void load().catch(cause => { setError(String(cause?.message ?? cause)); setBatch(prior => prior === undefined ? null : prior); }); }, [projectId]);
  const takes: Take[] = useMemo(() => batch ? [...batch.runs].sort((a, b) => a.slot - b.slot).map(run => ({
    key: run.id, label: `Take ${run.slot + 1}`, projectId: run.project_id, runId: run.id, status: run.error ? 'failed' : run.status, favourite: Boolean(run.favourite), document: documents[run.id] ?? null,
  })) : [{ key: projectId, label: 'This project', projectId, runId: null, status: 'completed', favourite: true, document: composition }], [batch, documents, composition, projectId]);
  const starred = takes.find(take => take.favourite), current = takes.find(take => take.key === selected) ?? takes.find(take => take.projectId === projectId) ?? takes[0];
  const aspect = (takes.find(take => take.document)?.document?.width ?? 16) / (takes.find(take => take.document)?.document?.height ?? 9);
  useLayoutEffect(() => { const element = grid.current; if (!element) return; const measure = () => setArea({ width: element.clientWidth, height: element.clientHeight }); measure(); const observer = new ResizeObserver(measure); observer.observe(element); return () => observer.disconnect(); }, [mode, batch]);
  const fit = fitGrid(takes.length, area.width, area.height, aspect);
  // One shared clock: every mounted player is seeked to the same fraction of its own duration each frame.
  const seekAll = (fraction: number) => players.current.forEach((player, key) => { const duration = takes.find(take => take.key === key)?.document?.duration ?? 1; player.seekTo(Math.round(fraction * Math.max(0, duration - 1))); });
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
  const register = (key: string, player: PlayerRef | null) => { if (player) { players.current.set(key, player); const duration = takes.find(take => take.key === key)?.document?.duration ?? 1; player.seekTo(Math.round(clock.current.position * Math.max(0, duration - 1))); } else players.current.delete(key); };
  const seek = (fraction: number) => { setPlaying(false); clock.current.position = fraction; setPosition(fraction); seekAll(fraction); };
  const favourite = async (take: Take) => { if (!take.runId || !batch) return; await request(`/api/comparisons/runs/${take.runId}/favourite`, { favourite: !take.favourite }); setBatch(await request<Batch>(`/api/comparisons/${batch.id}`)); };
  const seconds = (fraction: number) => { const document = current?.document; return document ? `${(fraction * document.duration / document.fps).toFixed(2)} s` : ''; };
  const tile = (take: Take, className: string, style?: CSSProperties) => <Visible key={take.key} className={`${className} ${take.key === current?.key ? 'is-selected' : ''}`} style={style} label={`${take.label}${take.favourite && batch ? ', starred' : ''}`} pressed={take.key === current?.key}
    onClick={() => setSelected(take.key)} onDoubleClick={() => { setSelected(take.key); setMode('focus'); }}><span className="take-stage"><TakePlayer take={take} register={register} /></span></Visible>;
  return <div className="takes-view">
    <div className="takes-main">
      <div className="takes-bar">
        <span className="editor-view-switch" role="group" aria-label="Takes layout"><button type="button" aria-pressed={mode === 'grid'} onClick={() => setMode('grid')}>Grid</button><button type="button" aria-pressed={mode === 'focus'} onClick={() => setMode('focus')}>Focus</button></span>
        <button type="button" className="takes-play" aria-label={playing ? 'Pause all takes' : 'Play all takes'} onClick={() => playing ? setPlaying(false) : setPlaying(true)}>{playing ? 'Pause' : 'Play'}</button>
        <input type="range" min="0" max="1000" value={Math.round(position * 1000)} aria-label="Shared playhead" onChange={event => seek(Number(event.target.value) / 1000)} />
        <span className="takes-time">{seconds(position)}</span>
      </div>
      {error && <p className="takes-error" role="alert">{error}</p>}
      {batch === undefined ? <p className="take-status" role="status">Loading takes…</p> : mode === 'grid'
        ? <div className="takes-grid-area">
            {batch && <header className="takes-round"><b>Round 1</b><q>{batch.definition.shared?.brief ?? batch.name}</q><span>{takes.filter(take => take.document).length} / {takes.length} ready</span></header>}
            <div ref={grid} className="takes-grid" style={{ gridTemplateColumns: `repeat(${fit.columns}, ${fit.width}px)` }}>
              {takes.map(take => <div key={take.key} className="take-card">{tile(take, 'take-tile', { width: fit.width, height: Math.round(fit.width / aspect) })}
                <footer><span>{take.label}</span>{batch && take.runId && <button type="button" className={`take-star ${take.favourite ? 'is-on' : ''}`} aria-pressed={take.favourite} aria-label={take.favourite ? `Unstar ${take.label}` : `Star ${take.label}`} onClick={() => void favourite(take).catch(cause => setError(String(cause?.message ?? cause)))}>★</button>}</footer></div>)}
            </div>
          </div>
        : <div className="takes-focus">
            <div className="takes-focus-stage">{current && <TakePlayer key={'focus:' + current.key} take={current} register={(key, player) => register('focus:' + key, player)} />}<span className="takes-focus-tag">{current?.label}</span></div>
            <div className="takes-strip">{takes.map(take => tile(take, 'take-strip-tile'))}</div>
          </div>}
    </div>
    <aside className="takes-side">
      {current && <section className="takes-selected"><h3>{current.label}{current.favourite && batch ? ' ★' : ''}</h3>
        <p className="take-status">{current.document ? `${current.document.width} × ${current.document.height} · ${(current.document.duration / current.document.fps).toFixed(2)} s` : current.status}</p>
        <div className="takes-actions"><button type="button" className="sites-primary" disabled={!current.document} onClick={() => onTweak(current.projectId)}>Tweak this take</button>
          {starred && starred.key !== current.key && <button type="button" onClick={() => onTweak(starred.projectId)}>Tweak starred</button>}</div></section>}
      {batch && <section><h3>Brief</h3><p className="takes-brief">{batch.definition.shared?.brief ?? '—'}</p></section>}
      {!batch && batch !== undefined && <p className="take-status">This project has one take. New takes and forks arrive with the next update.</p>}
    </aside>
  </div>;
}
