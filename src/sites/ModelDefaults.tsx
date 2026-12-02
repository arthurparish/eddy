import { useEffect, useRef, useState } from 'react';
import { emptyComparisonGroup, emptyComparisonInputs, maxTakes, type ComparisonDefinition } from '../shared/comparison';
import { followLink } from '../editor/AppMenu';

// The owner's default model and effort for takes that name none, and a one-off benchmark: the same brief run once (or
// a few times) per model as its own blind take set, opened in the Takes view.
type Preferences = { model: string; effort: string };
type Round = { id: string; runs: { project_id: string }[] };
const suggestions = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'];
const efforts = ['', 'low', 'medium', 'high'];
const request = async <T,>(path: string, data?: unknown): Promise<T> => {
  const response = await fetch(path, data === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const value = await response.json(); if (!response.ok) throw new Error(value.error ?? 'Request failed.'); return value;
};
const modelList = (text: string) => [...new Set(text.split(/[\n,]/).map(item => item.trim()).filter(Boolean))];

export function ModelDefaults({ open, readOnly, brief: initialBrief = '' }: { open: boolean; readOnly: boolean; brief?: string }) {
  const [saved, setSaved] = useState<Preferences | null>(null), [model, setModel] = useState(''), [effort, setEffort] = useState('');
  const [models, setModels] = useState(suggestions.slice(0, 3).join('\n')), [repeats, setRepeats] = useState(1), [brief, setBrief] = useState(initialBrief);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const requestId = useRef(crypto.randomUUID());
  useEffect(() => {
    if (!open) return;
    let live = true; setError('');
    request<Preferences>('/api/preferences').then(value => { if (!live) return; setSaved(value); setModel(value.model); setEffort(value.effort); }).catch(e => live && setError(e instanceof Error ? e.message : String(e)));
    return () => { live = false; };
  }, [open]);
  const act = async (work: () => Promise<void>) => { setBusy(true); setError(''); setNotice(''); try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } };
  const save = () => act(async () => { const value = await request<Preferences>('/api/preferences', { model, effort }); setSaved(value); setNotice('Defaults saved. New takes that name no model use them.'); });
  const list = modelList(models), total = list.length * repeats;
  const benchmark = () => act(async () => {
    if (!brief.trim()) throw new Error('Write the brief every model receives.');
    if (!list.length) throw new Error('Name at least one model.');
    if (total > maxTakes) throw new Error(`A benchmark holds at most ${maxTakes} takes.`);
    const definition: ComparisonDefinition = {
      name: `Benchmark · ${list.join(' / ')}`.slice(0, 200), split: list.map(() => repeats),
      shared: { ...emptyComparisonInputs(), brief: brief.trim(), thinking: effort },
      groups: list.map(item => ({ ...emptyComparisonGroup(), model: item })), round: { kind: 'benchmark' },
    };
    const draft = await request<{ id: string }>('/api/comparisons', { requestId: requestId.current, name: definition.name });
    const prepared = await request<Round>(`/api/comparisons/${draft.id}/prepare`, definition);
    requestId.current = crypto.randomUUID();
    const runHere = (globalThis as { __eddyComparisons?: (id: string) => Promise<void> }).__eddyComparisons;
    if (!runHere) { setNotice(`Benchmark prepared. Run it from the Eddy site folder: node scripts/comparison-runner.mjs --batch ${prepared.id}`); return; }
    void runHere(prepared.id);
    if (prepared.runs[0]) followLink(`/?project=${encodeURIComponent(prepared.runs[0].project_id)}&view=takes`);
  });
  const changed = !!saved && (saved.model !== model.trim() || saved.effort !== effort);
  return <div className="model-defaults">
    {error && <p className="model-defaults-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <section aria-labelledby="model-defaults-title">
      <h3 id="model-defaults-title">Defaults</h3>
      <p>Used by takes that don’t choose a model or effort. Leave blank for the agent’s own default.</p>
      <div className="model-defaults-row">
        <label>Model<input list="model-defaults-models" value={model} maxLength={200} placeholder="Agent default" disabled={readOnly || !saved} onChange={event => setModel(event.target.value)} /></label>
        <label>Effort<select value={effort} disabled={readOnly || !saved} onChange={event => setEffort(event.target.value)}>{efforts.map(value => <option key={value} value={value}>{value || 'Model default'}</option>)}</select></label>
        <button type="button" disabled={readOnly || busy || !changed} onClick={() => void save()}>Save defaults</button>
      </div>
      <datalist id="model-defaults-models">{suggestions.map(value => <option key={value} value={value} />)}</datalist>
    </section>
    <section aria-labelledby="model-benchmark-title">
      <h3 id="model-benchmark-title">Benchmark</h3>
      <p>Runs one brief on each model as a blind take set. Takes are labelled by number until you reveal them.</p>
      <label>Brief<textarea value={brief} maxLength={30000} rows={4} disabled={readOnly} placeholder="What every model should make" onChange={event => setBrief(event.target.value)} /></label>
      <div className="model-defaults-row">
        <label>Models, one per line<textarea value={models} rows={4} disabled={readOnly} onChange={event => setModels(event.target.value)} /></label>
        <label>Takes per model<select value={repeats} disabled={readOnly} onChange={event => setRepeats(Number(event.target.value))}>{[1, 2, 3, 4].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      </div>
      <p className="model-defaults-total" role="status">{total} {total === 1 ? 'take' : 'takes'}{total > maxTakes ? ` — at most ${maxTakes}` : ''}{effort ? ` · effort ${effort}` : ''}</p>
      <button type="button" className="is-primary" disabled={readOnly || busy || !list.length || total > maxTakes || !brief.trim()} onClick={() => void benchmark()}>Run benchmark</button>
    </section>
  </div>;
}
