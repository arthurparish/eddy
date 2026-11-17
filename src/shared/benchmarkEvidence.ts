export type EvaluationTarget = { runId: string; sessionId: string; buildId: string; sourceRevision: number; sourceHash: string; documentHash: string; output: { kind: 'document-player'; width: number; height: number; fps: number; renderedArtifactDigest: null; applicationBuildId: string | null } };
export type Evaluation = { scores: Record<string, number>; wouldUse: boolean | null; conceptualChoices: string; notes: string; submittedAt: string | null;
  id: string; evaluatorId: string | null; predecessorId: string | null; target: EvaluationTarget | null; rubric: unknown; corpus: unknown; application: unknown; environment: unknown };
export type EvaluationHistory = { format: 'eddy-evaluations' | 'kinemotion-evaluations'; version: 1; provenance: unknown; submissions: Evaluation[]; summary: EvaluationSummary | null };
type EvaluationSummary = { scores: Record<string, number>; submissionIds: string[]; policy: 'mean-of-latest-per-evaluator-per-target'; cutoff: string | null };
export const scoreKeys = ['briefFit', 'composition', 'motion', 'pacing', 'legibility', 'interest', 'distinctiveness', 'usability'];
export const revisionScoreKeys = ['requestedChangeAccuracy', 'collateralChange'];
export const rubric = { version: 'eddy-rubric-1', dimensions: scoreKeys, revisionDimensions: revisionScoreKeys,
  anchors: { 1: 'fails', 3: 'usable with substantial changes', 5: 'strong, usable result' }, basis: 'rendered work; revision accuracy and collateral preservation compare baseline and final across requested/protected ranges' };

export function evaluationHistory(value: unknown): EvaluationHistory {
  if (!value) return { format: 'eddy-evaluations', version: 1, provenance: null, submissions: [], summary: null };
  const record = value as EvaluationHistory;
  // Historical envelopes and their provenance remain verbatim on reads.
  if (record.format === 'eddy-evaluations' || record.format === 'kinemotion-evaluations') {
    if (record.version !== 1 || !Array.isArray(record.submissions)) throw new Error('Unsupported evaluation history version.');
    return record;
  }
  // Preserve legacy values verbatim; their human, target and rubric were never recorded.
  const legacy = { ...(value as Evaluation), submittedAt: (value as Evaluation).submittedAt ?? null, id: 'legacy', evaluatorId: null, predecessorId: null, target: null, rubric: null, corpus: null, application: null, environment: null };
  return { format: 'eddy-evaluations', version: 1, provenance: null, submissions: [legacy], summary: evaluationSummary([legacy]) };
}

export function evaluationSummary(submissions: Evaluation[]): EvaluationSummary | null {
  if (!submissions.length) return null;
  const target = JSON.stringify(submissions.at(-1)!.target);
  const latest = new Map<string, Evaluation>();
  for (const submission of submissions) if (JSON.stringify(submission.target) === target) latest.set(JSON.stringify([submission.evaluatorId ?? submission.id, submission.rubric]), submission);
  const selected = [...latest.values()];
  const dimensions = [...new Set(selected.flatMap(item => Object.keys(item.scores)))];
  return { scores: Object.fromEntries(dimensions.map(key => {
    const values = selected.map(item => item.scores[key]).filter(value => typeof value === 'number');
    return [key, values.reduce((a, b) => a + b, 0) / values.length];
  })), submissionIds: selected.map(item => item.id), policy: 'mean-of-latest-per-evaluator-per-target', cutoff: submissions.at(-1)!.submittedAt ?? null };
}
