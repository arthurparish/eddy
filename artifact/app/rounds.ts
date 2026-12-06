// Takes from a conversation: the same rounds and forks the Takes view makes, as bridge ops.
//   start_round {brief, takes?, name?, context?, projectId?} – a new take set from a brief, or, with the projectId of any
//     take in a set, another round of that set (brief defaults to the set's).
//   fork_take {projectId, direction?, takes?, spread?} – a fork of that take: each new take starts from its saved source.
//   takes {projectId} – the set that take belongs to: rounds, labels, states, which take is starred.
// Rounds start building at once where this page can run Claude; otherwise they wait, prepared, and the answer says so.
import { emptyComparisonGroup, emptyComparisonInputs, maxTakes, type ComparisonDefinition } from '../../src/shared/comparison';

type Json = (route: string, method?: string, data?: unknown) => Promise<any>;
type Runner = ((id: string) => Promise<void>) | undefined;
type Run = { id: string; project_id: string; label: string; status: string | null; error: string | null; favourite: number; slot: number };
type Round = { id: string; name: string; state: string; kind: string; parentRunId: string | null; direction: string | null; spread: number | null; definition: ComparisonDefinition; runs: Run[] };

const count = (value: unknown) => {
  const takes = value === undefined ? 4 : Number(value);
  if (!Number.isInteger(takes) || takes < 1 || takes > maxTakes) throw new Error(`takes must be a whole number from 1 to ${maxTakes}.`);
  return takes;
};
const text = (value: unknown, field: string, limit: number) => {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > limit) throw new Error(`${field} must be text of at most ${limit} characters.`);
  return value.trim();
};
// As the library names a set made from its brief box: the first sentence, at most 60 characters.
const nameFromBrief = (brief: string) => { const first = brief.trim().split(/(?<=[.!?])\s|\n/)[0].replace(/[.!?]$/, ''); return first.length > 60 ? first.slice(0, 57).trimEnd() + '…' : first; };
const summary = (round: Round, building: boolean) => ({
  roundId: round.id, kind: round.kind, name: round.name, state: round.state,
  takes: round.runs.map(run => ({ label: run.label ?? String(run.slot + 1), runId: run.id, projectId: run.project_id })),
  building,
  ...(building ? {} : { note: 'Prepared, not building: this page cannot run Claude. Open Eddy where Claude is available, or run node scripts/comparison-runner.mjs --batch ' + round.id + ' from the Eddy site folder.' }),
});
const setOf = async (json: Json, projectId: unknown) => {
  if (typeof projectId !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(projectId)) throw new Error('projectId must name a take (a project id from the library).');
  const set = await json(`/api/takes/${projectId}`) as { id: string; rounds: Round[] } | null;
  if (!set) throw new Error(`Project ${projectId} is not a take in a set.`);
  return set;
};
const launch = async (json: Json, run: Runner, definition: ComparisonDefinition) => {
  const draft = await json('/api/comparisons', 'POST', { requestId: crypto.randomUUID(), name: definition.name });
  await json(`/api/comparisons/${draft.id}/prepare`, 'POST', definition);
  // Labels come from the set, so read the round back through it.
  const prepared = await json(`/api/comparisons/${draft.id}`) as Round;
  const set = prepared.runs[0] ? await json(`/api/takes/${prepared.runs[0].project_id}`) as { id: string; rounds: Round[] } : null;
  const round = set?.rounds.find(item => item.id === draft.id) ?? prepared;
  if (run) void run(draft.id).catch(() => {});
  return { setId: set?.id ?? draft.id, ...summary(round, Boolean(run)) };
};

export function takeOps(json: Json, runner: () => Runner) {
  return {
    async startRound(args: Record<string, unknown>) {
      const takes = count(args.takes), set = args.projectId === undefined ? null : await setOf(json, args.projectId);
      const first = set?.rounds[0]?.definition.shared;
      const brief = text(args.brief, 'brief', 20_000) || first?.brief || '';
      if (!brief) throw new Error('Give a brief: what the takes should make.');
      const name = (text(args.name, 'name', 200) || (set ? 'More takes' : nameFromBrief(brief))).slice(0, 200) || 'Takes';
      const definition: ComparisonDefinition = { name, split: [takes], shared: { ...emptyComparisonInputs(), brief, context: text(args.context, 'context', 20_000) || first?.context || '' },
        groups: [emptyComparisonGroup()], round: set ? { kind: 'scratch', setId: set.id } : { kind: 'scratch' } };
      return launch(json, runner(), definition);
    },
    async forkTake(args: Record<string, unknown>) {
      const set = await setOf(json, args.projectId), takes = count(args.takes);
      const spread = args.spread === undefined ? 0.5 : Number(args.spread);
      if (!(spread >= 0 && spread <= 1)) throw new Error('spread must be from 0 (stay close) to 1 (take liberties).');
      const parentRound = set.rounds.find(round => round.runs.some(run => run.project_id === args.projectId))!;
      const parent = parentRound.runs.find(run => run.project_id === args.projectId)!;
      if (parent.status !== 'completed') throw new Error(`Take ${parent.label} has not finished building; fork it once it has.`);
      const definition: ComparisonDefinition = { name: `Fork of ${parent.label}`, split: [takes],
        shared: { ...emptyComparisonInputs(), brief: parentRound.definition.shared?.brief ?? '', context: parentRound.definition.shared?.context ?? '' },
        groups: [emptyComparisonGroup()], round: { kind: 'fork', parentRunId: parent.id, direction: text(args.direction, 'direction', 2000), spread } };
      return launch(json, runner(), definition);
    },
    async takes(args: Record<string, unknown>) {
      const set = await setOf(json, args.projectId);
      return { setId: set.id, rounds: set.rounds.map(round => ({ roundId: round.id, kind: round.kind, name: round.name, state: round.state, direction: round.direction,
        takes: round.runs.map(run => ({ label: run.label, runId: run.id, projectId: run.project_id, status: run.error ? 'failed' : run.status ?? 'pending', ...(run.error ? { error: run.error } : {}), starred: Boolean(run.favourite) })) })) };
    },
  };
}
