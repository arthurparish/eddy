export type InputMode = 'inherit' | 'append' | 'replace' | 'none';
export type ComparisonInputs = { brief: string; context: string; references: string[]; model: string; thinking: string };
export type ComparisonGroup = ComparisonInputs & { briefMode: InputMode; contextMode: InputMode; referencesMode: InputMode };
// A round of takes: from scratch (optionally added to an existing set), forked from one take, or a blind benchmark.
export type RoundKind = 'scratch' | 'fork' | 'benchmark';
export type RoundSpec = { kind: RoundKind; setId?: string; parentRunId?: string; direction?: string; spread?: number };
export type ComparisonDefinition = { name: string; split: number[]; shared: ComparisonInputs; groups: ComparisonGroup[]; round?: RoundSpec };
/** Takes per round: 1–16 (a 4 × 4 grid at most). */
export const maxTakes = 16;
export const emptyComparisonInputs = (): ComparisonInputs => ({ brief: '', context: '', references: [], model: '', thinking: '' });
export const emptyComparisonGroup = (): ComparisonGroup => ({ ...emptyComparisonInputs(), briefMode: 'inherit', contextMode: 'inherit', referencesMode: 'inherit' });
export function comparisonSplit(value: string): number[] | null {
  if (!/^\d+(?:\s*\/\s*\d+)*$/.test(value.trim())) return null;
  const split = value.split('/').map(Number);
  const total = split.reduce((a, b) => a + b, 0);
  return split.every(n => Number.isSafeInteger(n) && n > 0) && total >= 1 && total <= maxTakes ? split : null;
}
export function resolveComparisonInputs(shared: ComparisonInputs, group: ComparisonGroup): ComparisonInputs {
  const text = (base: string, mode: InputMode, value: string) => mode === 'none' ? '' : mode === 'replace' ? value : mode === 'append' ? [base, value].filter(Boolean).join('\n\n') : base;
  return { brief: text(shared.brief, group.briefMode, group.brief), context: text(shared.context, group.contextMode, group.context),
    references: group.referencesMode === 'none' ? [] : group.referencesMode === 'replace' ? [...group.references] : [...shared.references], model: group.model || shared.model, thinking: group.thinking || shared.thinking };
}
export function validateComparison(input: unknown): ComparisonDefinition {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Provide a comparison definition.');
  const value = input as ComparisonDefinition;
  const text = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
  const inputs = (v: ComparisonInputs) => v && text(v.brief, 30000) && text(v.context, 30000) && text(v.model, 200) && text(v.thinking, 40)
    && Array.isArray(v.references) && v.references.length <= 8 && v.references.every(ref => text(ref, 2048) && /^\/api\/projects\/[a-zA-Z0-9-]+\/assets\/[a-zA-Z0-9-]+$/.test(ref));
  if (!text(value.name, 200) || !value.name.trim()) throw new Error('Name this comparison.');
  if (!Array.isArray(value.split) || !value.split.length || value.split.some(n => !Number.isInteger(n) || n < 1) || value.split.reduce((a, b) => a + b, 0) > maxTakes) throw new Error(`Group sizes must be positive whole numbers totaling 1–${maxTakes}.`);
  if (value.round !== undefined) {
    const round = value.round, id = (v: unknown) => v === undefined || typeof v === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(v);
    if (!round || typeof round !== 'object' || !['scratch', 'fork', 'benchmark'].includes(round.kind) || !id(round.setId) || !id(round.parentRunId)
      || round.direction !== undefined && !text(round.direction, 2000) || round.spread !== undefined && !(typeof round.spread === 'number' && round.spread >= 0 && round.spread <= 1)
      || Object.keys(round).some(key => !['kind', 'setId', 'parentRunId', 'direction', 'spread'].includes(key))) throw new Error('Invalid round.');
    if (round.kind === 'fork' ? !round.parentRunId || round.setId !== undefined : round.parentRunId !== undefined || round.direction !== undefined || round.spread !== undefined) throw new Error('A fork names the take it starts from; other rounds do not.');
    if (round.kind === 'benchmark' && round.setId !== undefined) throw new Error('A benchmark round starts its own set.');
  }
  if (!inputs(value.shared) || !Array.isArray(value.groups) || value.groups.length !== value.split.length) throw new Error('Provide shared inputs and one configuration per group.');
  for (const group of value.groups) {
    if (!inputs(group) || !['inherit', 'append', 'replace'].includes(group.briefMode) || !['inherit', 'append', 'replace', 'none'].includes(group.contextMode) || !['inherit', 'replace', 'none'].includes(group.referencesMode)) throw new Error('Invalid group inputs.');
    const resolved = resolveComparisonInputs(value.shared, group);
    if (!resolved.brief.trim() || resolved.brief.length > 30000 || resolved.context.length > 30000) throw new Error('Each group needs a brief of at most 30,000 characters and context of at most 30,000 characters.');
  }
  return structuredClone(value);
}
export function comparisonAssignments(definition: ComparisonDefinition) {
  return definition.split.flatMap((count, group) => Array.from({ length: count }, (_, repeat) => ({ group, repeat: repeat + 1, inputs: resolveComparisonInputs(definition.shared, definition.groups[group]) })));
}
export function shuffleComparison<T>(values: T[]): T[] {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const bound = 0x100000000 - 0x100000000 % (i + 1); let random: number;
    do { random = crypto.getRandomValues(new Uint32Array(1))[0]; } while (random >= bound);
    const j = random % (i + 1); [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** The request a fork's takes receive: the brief plus where to take the parent and how far. */
export function forkRequest(brief: string, label: string, direction: string, spread: number) {
  const reach = spread < 0.25 ? 'Stay close to it: refine, keep its structure and look.' : spread < 0.6 ? 'Keep what works and change it noticeably.' : spread < 0.85 ? 'Take clear liberties with layout, motion and style.' : 'Go wild: reinterpret it freely while keeping the brief.';
  return [brief, `This take is a fork of take ${label}. Its source is already loaded as your starting point: read it before writing.`, direction.trim() ? `Direction: ${direction.trim()}` : '', `Spread ${spread.toFixed(2)} (0 close, 1 wild). ${reach}`].filter(Boolean).join('\n\n');
}

type LabelledRun = { id: string; slot: number; batch: { id: string; kind: string; parent_run_id: string | null; created_at: string } };
/** Take labels from lineage (never stored): root takes number 1, 2, … across the set's scratch rounds in order; a fork
 *  of take 3 makes 3.1, 3.2 …; a fork of 3.2 makes 3.2.1. Benchmark rounds number their own takes. */
export function takeLabels(runs: LabelledRun[]) {
  const labels = new Map<string, string>(), ordered = [...runs].sort((a, b) => a.batch.created_at.localeCompare(b.batch.created_at) || a.batch.id.localeCompare(b.batch.id) || a.slot - b.slot);
  let root = 0;
  const forks = new Map<string, number>();
  for (const run of ordered) {
    if (run.batch.kind !== 'fork' || !run.batch.parent_run_id) { labels.set(run.id, String(++root)); continue; }
    const parent = labels.get(run.batch.parent_run_id) ?? '?', count = (forks.get(run.batch.parent_run_id) ?? 0) + 1;
    forks.set(run.batch.parent_run_id, count); labels.set(run.id, `${parent}.${count}`);
  }
  return labels;
}
