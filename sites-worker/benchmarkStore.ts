import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import generation from '../benchmarks/briefs/core.json';
import revisions from '../benchmarks/revisions/core.json';
import archiveImage from '../benchmarks/briefs/archive-study.png';
import { revisionBaselines } from '../benchmarks/revisions/baselines';
import { revisionChanges, type BenchmarkBrief, type RevisionBrief } from '../benchmarks/schema';
import { sourceForDocument } from '../src/shared/compositionSession';
import { hash, CompositionSessionStore } from './sessionStore';
import { summaryColumns, summaryMetrics, type SummaryRow } from './sessionSummary';
import { ProjectStore, StoreError } from './projectStore';
import { cursor, page, pageSize } from './page';
import { storageDb } from './storageDb';
import { evaluationHistory, evaluationSummary, rubric, scoreKeys, revisionScoreKeys, type Evaluation, type EvaluationTarget } from '../src/shared/benchmarkEvidence';

type Campaign = { id: string; owner_id: string; name: string; type: 'generation' | 'revision'; cases_json: string; repeats: number; host_model: string | null; notes: string; created_at: string; disposable: number };
type Run = { id: string; campaign_id: string; blind_id: string; brief_id: string; repeat: number; project_id: string; session_id: string; baseline_document_hash: string | null; baseline_source_hash: string | null; evaluation_json: string | null };
type Deletion = { id: string; campaign_id: string; project_id: string | null; session_id: string | null; keys_json: string; operations_json: string; state: 'pending' | 'complete' };
const now = () => new Date().toISOString();
const short = (value: unknown, max: number, label: string) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new StoreError(400, `Provide ${label}.`);
  return value.trim();
};
const possible = (type: Campaign['type']) => type === 'generation' ? generation as BenchmarkBrief[] : revisions as RevisionBrief[];
const application = typeof __EDDY_BENCHMARK_BUILD__ === 'undefined' ? null : __EDDY_BENCHMARK_BUILD__;

export class BenchmarkStore {
  private projects: ProjectStore;
  private sessions: CompositionSessionStore;
  constructor(private db: D1Database, private bucket: R2Bucket, private owner: string, private evaluator?: { identity: string; userAgent: string | null }, private authorize = () => {}) {
    this.db=storageDb(db);
    this.projects = new ProjectStore(this.db, bucket, owner, authorize);
    this.sessions = new CompositionSessionStore(this.db, bucket, owner, authorize);
  }
  definitions() { return { generation, revision: revisions.map(({ scope: _, ...brief }) => brief) }; }
  private environment() {
    return { browser: { userAgent: this.evaluator?.userAgent || null, version: null, source: this.evaluator?.userAgent ? 'request header (client reported)' : 'unknown' },
      os: null, hardware: { cpu: null, memory: null, gpu: null }, renderingMode: 'document-player', viewport: null, network: null, cache: null, concurrency: null };
  }
  private async corpus(type: Campaign['type']) {
    return { digest: await hash(JSON.stringify({ briefs: possible(type), baselines: type === 'revision' ? revisionBaselines : null, assetDigest: await hash(archiveImage) })), algorithm: 'sha256-json-and-base64-asset-v1' };
  }
  private async evaluatorId() {
    if (!this.evaluator?.identity) throw new StoreError(401, 'Authenticated evaluator identity is required.');
    // Private R2 namespace: only bucket administrators can inspect the verified human mapping.
    const key = `benchmark-evaluators/${await hash(this.evaluator.identity)}`;
    let record = await this.bucket.get(key);
    if (!record) {
      this.authorize();
      await this.bucket.put(key, JSON.stringify({ identity: this.evaluator.identity, pseudonym: crypto.randomUUID() }), { onlyIf: { etagDoesNotMatch: '*' } });
      record = await this.bucket.get(key);
    }
    if (!record) throw new StoreError(503, 'Evaluator identity could not be retained. Retry the submission.');
    return (await record.json<{ pseudonym: string }>()).pseudonym;
  }
  private async target(run: Run): Promise<{ target: EvaluationTarget | null; document: any }> {
    const session = await this.sessions.get(run.session_id);
    const build = session.value.buildId ? await this.db.prepare('SELECT id, source_revision, source_hash, document_hash, document FROM composition_builds WHERE id = ? AND session_id = ?')
      .bind(session.value.buildId, session.id).first<{ id: string; source_revision: number; source_hash: string; document_hash: string; document: string }>() : null;
    const document = build ? JSON.parse(build.document) : null;
    return { document, target: build ? { runId: run.id, sessionId: run.session_id, buildId: build.id, sourceRevision: build.source_revision, sourceHash: build.source_hash, documentHash: build.document_hash,
      output: { kind: 'document-player', width: document.width, height: document.height, fps: document.fps, renderedArtifactDigest: null, applicationBuildId: application?.clientBuildId ?? null } } : null };
  }
  async campaigns(before: string | null = null) {
    const point = cursor(before);
    const rows = (await this.db.prepare(`SELECT id, name, type, host_model, created_at FROM benchmark_campaigns WHERE owner_id = ?
      ${point ? 'AND (created_at < ? OR (created_at = ? AND id < ?))' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .bind(this.owner, ...(point ? [point[0], point[0], point[1]] : []), pageSize + 1).all<Campaign>()).results;
    return page(rows, row => [row.created_at, row.id]);
  }
  async campaign(id: string) {
    const row = await this.db.prepare('SELECT * FROM benchmark_campaigns WHERE id = ? AND owner_id = ?').bind(id, this.owner).first<Campaign>();
    if (!row) throw new StoreError(404, 'Benchmark campaign not found.');
    return row;
  }
  async run(id: string) {
    const row = await this.db.prepare('SELECT r.* FROM benchmark_runs r JOIN benchmark_campaigns c ON c.id = r.campaign_id WHERE r.id = ? AND c.owner_id = ?').bind(id, this.owner).first<Run>();
    if (!row) throw new StoreError(404, 'Benchmark run not found.');
    return row;
  }
  async create(input: any) {
    const name = short(input.name, 200, 'a campaign name');
    if (!['generation', 'revision'].includes(input.type)) throw new StoreError(400, 'Choose generation or revision.');
    const type = input.type as Campaign['type'];
    const valid = possible(type);
    if (!Array.isArray(input.cases) || !input.cases.length || input.cases.some((id: unknown) => typeof id !== 'string' || !valid.some(brief => brief.id === id)) || new Set(input.cases).size !== input.cases.length) throw new StoreError(400, 'Choose valid, unique benchmark cases.');
    if (!Number.isInteger(input.repeats) || input.repeats < 1 || input.repeats > 20 || input.cases.length * input.repeats > 100) throw new StoreError(400, 'Use 1–20 repeats and at most 100 assignments.');
    const hostModel = input.hostModel == null || input.hostModel === '' ? null : short(input.hostModel, 200, 'a model label');
    const notes = input.notes == null ? '' : typeof input.notes === 'string' && input.notes.length <= 5000 ? input.notes : (() => { throw new StoreError(400, 'Notes are too long.'); })();
    const id = crypto.randomUUID();
    if (input.disposable !== undefined && typeof input.disposable !== 'boolean') throw new StoreError(400, 'disposable must be a boolean.');
    this.authorize();
    await this.db.prepare('INSERT INTO benchmark_campaigns (id, owner_id, name, type, cases_json, repeats, host_model, notes, created_at, disposable) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, this.owner, name, type, JSON.stringify(input.cases), input.repeats, hostModel, notes, now(), input.disposable === true ? 1 : 0).run();
    try {
      for (const caseId of input.cases as string[]) for (let repeat = 1; repeat <= input.repeats; repeat++) {
        const brief = valid.find(item => item.id === caseId)!;
        let session;
        let baselineDocumentHash: string | null = null, baselineSourceHash: string | null = null;
        if (type === 'revision') {
          const baseline = revisionBaselines[(brief as RevisionBrief).baseline];
          if (!baseline) throw new StoreError(400, 'Fixed revision baseline is missing.');
          const project = await this.projects.create(baseline);
          if (JSON.stringify(project.document) !== JSON.stringify({ ...baseline, id: project.document.id }) || JSON.stringify(project.sourceFiles) !== JSON.stringify(sourceForDocument(project.document))) throw new StoreError(500, 'Fixed baseline changed during preparation.');
          baselineDocumentHash = await hash(JSON.stringify(project.document));
          baselineSourceHash = await hash(JSON.stringify(sourceForDocument(project.document)));
          session = await this.sessions.create({ projectId: project.document.id, expectedRevision: 1, request: brief.request, benchmark: true,
            hardConstraints: { width: baseline.width, height: baseline.height, fps: baseline.fps, duration: baseline.duration } });
        } else {
          const generationBrief = brief as BenchmarkBrief;
          session = await this.sessions.create({ title: `${name} · ${caseId} · ${repeat}`, request: brief.request, benchmark: true, requestId: `${id}/${caseId}/${repeat}`,
            hardConstraints: generationBrief.hardConstraints ?? {}, brandContext: generationBrief.brandContext ?? null });
        }
        const history = evaluationHistory(null);
        history.provenance = { application, applicationObservation: 'campaign creation; generation application unknown', corpus: await this.corpus(type), fixture: brief, rubric: { ...rubric, digest: await hash(JSON.stringify(rubric)) },
          environment: { ...this.environment(), observation: 'campaign-creation request; execution environment unknown', execution: null }, exclusions: ['No independent human pilot or cross-platform qualification recorded'], hostModel: { label: hostModel, source: hostModel ? 'campaign author declaration' : 'unknown' }, tokenUsage: null, cost: null };
        this.authorize();
        await this.db.prepare('INSERT INTO benchmark_runs (id, campaign_id, blind_id, brief_id, repeat, project_id, session_id, baseline_document_hash, baseline_source_hash, evaluation_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(crypto.randomUUID(), id, crypto.randomUUID(), caseId, repeat, session.projectId, session.id, baselineDocumentHash, baselineSourceHash, JSON.stringify(history)).run();
        if (type === 'generation') {
          const generationBrief = brief as BenchmarkBrief;
          if (generationBrief.assets?.includes('benchmarks/briefs/archive-study.png')) {
            const bytes = Uint8Array.from(atob(archiveImage), char => char.charCodeAt(0));
            const asset = await this.projects.putAsset(session.projectId, 'archive-study.png', 'image/png', bytes.buffer);
            const s = await this.sessions.get(session.id);
            const context = { ...s.value, brandContext: { name: 'Benchmark supplied asset', guidance: 'Use the supplied still image where requested.', assets: [asset.url] } };
            this.authorize();
            await this.db.batch([
              this.db.prepare('UPDATE composition_sessions SET data = ? WHERE id = ?').bind(JSON.stringify(context), s.id),
              this.db.prepare('UPDATE projects SET context_json = ? WHERE id = ?').bind(JSON.stringify({ projectBrief: context.projectBrief, hardConstraints: context.hardConstraints, brandContext: context.brandContext }), s.project_id),
            ]);
          }
        }
      }
    } catch (error) {
      // Failed preparations stay visible for explicit cleanup rather than hiding an orphaned project.
      throw error;
    }
    return this.detail(id);
  }
  private async runSummaries(id: string, before: string | null, limit: number | null, fullEvaluation = false) {
    const point = cursor(before);
    if (point && !/^\d+:[a-zA-Z0-9-]+$/.test(point[1])) throw new StoreError(400, 'Invalid page cursor.');
    const repeat = point ? Number(point[1].split(':')[0]) : 0;
    const runId = point ? point[1].slice(point[1].indexOf(':') + 1) : '';
    type Joined = Run & SummaryRow & { evaluation_submission_ids: string | null; evaluation_cutoff: string | null };
    const rows = (await this.db.prepare(`SELECT r.id, r.campaign_id, r.blind_id, r.brief_id, r.repeat, r.project_id, r.session_id,
      r.baseline_document_hash, r.baseline_source_hash, ${fullEvaluation ? 'r.evaluation_json' : "COALESCE(json_extract(r.evaluation_json, '$.summary.scores'), json_extract(r.evaluation_json, '$.scores')) evaluation_json"}, s.status, s.version, s.lease_until,
      COALESCE(json_extract(r.evaluation_json, '$.summary.submissionIds'), CASE WHEN json_extract(r.evaluation_json, '$.scores') IS NOT NULL THEN '["legacy"]' END) evaluation_submission_ids,
      COALESCE(json_extract(r.evaluation_json, '$.summary.cutoff'), json_extract(r.evaluation_json, '$.submittedAt')) evaluation_cutoff,
      s.started_at, s.updated_at, json_extract(s.data, '$.benchmark') benchmark,
      CASE WHEN length(json_extract(s.data, '$.request')) > 200 THEN substr(json_extract(s.data, '$.request'), 1, 199) || '…' ELSE json_extract(s.data, '$.request') END request,
      p.title, ${summaryColumns}
      FROM benchmark_runs r JOIN composition_sessions s ON s.id = r.session_id JOIN projects p ON p.id = r.project_id
      LEFT JOIN session_summaries m ON m.session_id = s.id WHERE r.campaign_id = ? AND p.owner_id = ?
      ${point ? 'AND (r.brief_id > ? OR (r.brief_id = ? AND (r.repeat > ? OR (r.repeat = ? AND r.id > ?))))' : ''}
      ORDER BY r.brief_id, r.repeat, r.id ${limit ? 'LIMIT ?' : ''}`)
      .bind(id, this.owner, ...(point ? [point[0], point[0], repeat, repeat, runId] : []), ...(limit ? [limit] : [])).all<Joined>()).results;
    return rows.map(row => ({ id: row.id, campaign_id: row.campaign_id, blind_id: row.blind_id, brief_id: row.brief_id, repeat: row.repeat,
      project_id: row.project_id, session_id: row.session_id, baseline_document_hash: row.baseline_document_hash,
      baseline_source_hash: row.baseline_source_hash, evaluation_json: row.evaluation_json ? fullEvaluation ? evaluationHistory(JSON.parse(row.evaluation_json)) : { scores: JSON.parse(row.evaluation_json) } : null,
      evaluationSelection: row.evaluation_submission_ids ? { submissionIds: JSON.parse(row.evaluation_submission_ids) as string[], cutoff: row.evaluation_cutoff } : null,
      session: { id: row.session_id, projectId: row.project_id, title: row.title, benchmark: (row as Joined & {benchmark:number}).benchmark === 1, status: row.status, version: row.version,
        leaseUntil: row.lease_until, startedAt: row.started_at, updatedAt: row.updated_at, request: row.request }, metrics: summaryMetrics(row) }));
  }
  async detail(id: string, before: string | null = null) {
    const campaign = await this.campaign(id);
    const rows = await this.runSummaries(id, before, pageSize + 1);
    const runs = rows.slice(0, pageSize);
    return { ...campaign, cases: JSON.parse(campaign.cases_json), runs,
      nextCursor: rows.length > pageSize ? JSON.stringify([runs.at(-1)!.brief_id, `${runs.at(-1)!.repeat}:${runs.at(-1)!.id}`]) : null };
  }
  async exportRun(id: string) {
    const run = await this.run(id), campaign = await this.campaign(run.campaign_id);
    const bundle = await this.sessions.exportRun(await this.sessions.get(run.session_id));
    let revision = null;
    if (campaign.type === 'revision') {
      const baseline = (await this.projects.load(run.project_id, 1)).document;
      revision = { baselineDocumentHash: run.baseline_document_hash, baselineSourceHash: run.baseline_source_hash,
        changes: bundle.finalDocument ? revisionChanges(baseline, bundle.finalDocument) : null };
    }
    const terminal = bundle.events.findLast(event => event.event === 'complete' || event.event === 'cancel');
    const handoff = bundle.session.startedAt;
    const claim = bundle.events.find(event => event.event === 'claim');
    return { ...bundle, timings: { definitionVersion: 1,
      handoffWallClock: { from: null, to: terminal?.at ?? null, durationMs: null, reason: 'The actual handoff timestamp is not recorded; session.startedAt is assignment preparation.' },
      acceptedClaimToTerminal: { from: claim?.at ?? null, to: terminal?.at ?? null, elapsedMs: terminal && claim ? Math.max(0, Date.parse(terminal.at) - Date.parse(claim.at)) : null },
      assignmentPreparedAt: handoff ?? null,
      eventDerivedSpan: { from: bundle.events[0]?.at ?? null, to: terminal?.at ?? bundle.events.at(-1)?.at ?? null, elapsedMs: bundle.metrics.elapsedMs },
      instrumentedOperations: null }, benchmark: { campaignId: campaign.id, runId: run.id, blindId: run.blind_id, briefId: run.brief_id, repeat: run.repeat,
      hostModel: campaign.host_model, notes: campaign.notes, revision, evaluationHistory: evaluationHistory(run.evaluation_json ? JSON.parse(run.evaluation_json) : null), target: (await this.target(run)).target } };
  }
  async packet(id: string) {
    const run = await this.run(id), campaign = await this.campaign(run.campaign_id);
    const session = await this.sessions.get(run.session_id);
    const { target, document } = await this.target(run);
    const baseline = campaign.type === 'revision' ? (await this.projects.load(run.project_id, 1)).document : null;
    const history = evaluationHistory(run.evaluation_json ? JSON.parse(run.evaluation_json) : null);
    const provenance = history.provenance as { fixture?: BenchmarkBrief | RevisionBrief; rubric?: typeof rubric & { digest: string } } | null;
    const brief = provenance?.fixture;
    const evaluatorId = await this.evaluatorId();
    const ownEvaluation = history.submissions.findLast(item => item.evaluatorId === evaluatorId && JSON.stringify(item.target) === JSON.stringify(target)) ?? null;
    return { blindId: run.blind_id, type: campaign.type, request: session.value.request,
      hardConstraints: session.value.hardConstraints, finalDocument: document, projectId: run.project_id, target,
      baselineDocument: baseline, revisionScope: campaign.type === 'revision' ? (brief as RevisionBrief | undefined)?.scope ?? null : null,
      evaluation: ownEvaluation,
      evaluationHistory: ownEvaluation ? history.submissions : [], evaluatorId, rubric: provenance?.rubric ?? { ...rubric, digest: await hash(JSON.stringify(rubric)) } };
  }
  async evaluate(id: string, input: any) {
    const run = await this.run(id), campaign = await this.campaign(run.campaign_id);
    if ((await this.sessions.get(run.session_id)).status !== 'completed') throw new StoreError(409, 'Complete the run before evaluating.');
    const keys = campaign.type === 'revision' ? [...scoreKeys, ...revisionScoreKeys] : scoreKeys;
    if (!input.scores || keys.some(key => !Number.isInteger(input.scores[key]) || input.scores[key] < 1 || input.scores[key] > 5) || Object.keys(input.scores).some(key => !keys.includes(key))) throw new StoreError(400, 'Score each dimension from 1 to 5.');
    if (![true, false, null].includes(input.wouldUse) || typeof input.conceptualChoices !== 'string' || input.conceptualChoices.length > 5000 || typeof input.notes !== 'string' || input.notes.length > 5000) throw new StoreError(400, 'Invalid evaluation notes.');
    if (input.viewport !== undefined && (!input.viewport || !Number.isInteger(input.viewport.width) || !Number.isInteger(input.viewport.height) || input.viewport.width < 1 || input.viewport.width > 100000 || input.viewport.height < 1 || input.viewport.height > 100000 || !Number.isFinite(input.viewport.devicePixelRatio) || input.viewport.devicePixelRatio <= 0 || input.viewport.devicePixelRatio > 100)) throw new StoreError(400, 'Invalid evaluation viewport.');
    const { target } = await this.target(run);
    if (!target || JSON.stringify(input.target) !== JSON.stringify(target)) throw new StoreError(409, 'Evaluated target/build changed. Reload the evaluation packet.');
    if (!application?.clientBuildId || input.presentationApplicationBuildId !== application.clientBuildId) throw new StoreError(409, 'The evaluation application changed or is unknown. Reload the page before scoring.');
    const evaluatorId = await this.evaluatorId();
    const history = evaluationHistory(run.evaluation_json ? JSON.parse(run.evaluation_json) : null);
    const provenance = history.provenance as { corpus?: unknown; rubric?: typeof rubric & { digest: string } } | null;
    const evaluatedRubric = provenance?.rubric ?? { ...rubric, digest: await hash(JSON.stringify(rubric)) };
    if (input.rubricDigest !== evaluatedRubric.digest) throw new StoreError(409, 'Evaluation rubric changed. Reload the packet.');
    const predecessor = history.submissions.findLast(item => item.evaluatorId === evaluatorId && JSON.stringify(item.target) === JSON.stringify(target));
    if ((input.predecessorId ?? null) !== (predecessor?.id ?? null)) throw new StoreError(409, 'Evaluation history changed. Reload before amending.');
    const evaluation: Evaluation = { id: crypto.randomUUID(), evaluatorId, predecessorId: predecessor?.id ?? null, target,
      scores: input.scores, wouldUse: input.wouldUse, conceptualChoices: input.conceptualChoices, notes: input.notes, submittedAt: now(),
      rubric: evaluatedRubric, corpus: provenance?.corpus ?? null, application, environment: { ...this.environment(), viewport: input.viewport ? {
        width: input.viewport.width, height: input.viewport.height, devicePixelRatio: input.viewport.devicePixelRatio, source: 'client-reported window dimensions' } : null } };
    history.format = 'eddy-evaluations';
    history.submissions.push(evaluation); history.summary = evaluationSummary(history.submissions);
    this.authorize();
    const result = await this.db.prepare(`UPDATE benchmark_runs SET evaluation_json = ? WHERE id = ? AND campaign_id = ? AND evaluation_json IS ?
      AND EXISTS (SELECT 1 FROM composition_sessions s WHERE s.id = benchmark_runs.session_id AND s.status = 'completed' AND json_extract(s.data, '$.buildId') = ?)`)
      .bind(JSON.stringify(history), id, campaign.id, run.evaluation_json, target.buildId).run();
    if (result.meta.changes < 1) throw new StoreError(409, 'Evaluation history or target changed. Reload and retry; prior submissions are retained.');
    return evaluation;
  }
  async exportPage(id: string, before: string | null = null) {
    const campaign = await this.campaign(id);
    const rows = await this.runSummaries(id, before, pageSize + 1, true);
    const runs = rows.slice(0, pageSize).map(run => ({ runId: run.id, blindId: run.blind_id, briefId: run.brief_id, repeat: run.repeat, status: run.session.status,
      metrics: { ...run.metrics, elapsedMsDefinition: 'event-derived elapsed span', tokenUsage: null, cost: null }, evaluation: run.evaluation_json,
      evidenceUrl: `/api/benchmarks/runs/${run.id}/export` }));
    return { format: 'eddy-campaign-manifest', formatVersion: 1, exportedAt: now(), campaign: { id, name: campaign.name, type: campaign.type, hostModel: campaign.host_model },
      evidenceRetrieval: 'Follow nextCursor for every manifest page, then retrieve each evidenceUrl sequentially for complete retained sources/builds/events.', runs,
      nextCursor: rows.length > pageSize ? JSON.stringify([rows[pageSize - 1].brief_id, `${rows[pageSize - 1].repeat}:${rows[pageSize - 1].id}`]) : null };
  }
  async results(id: string) {
    const campaign = await this.campaign(id);
    const detail = { ...campaign, runs: await this.runSummaries(id, null, null) };
    const times = detail.runs.map(run => run.metrics.elapsedMs).sort((a,b) => a-b);
    const total = detail.runs.length;
    const dimensions = Object.fromEntries((detail.type === 'revision' ? [...scoreKeys, ...revisionScoreKeys] : scoreKeys).map(key => {
      const values = detail.runs.map(run => run.evaluation_json && 'scores' in run.evaluation_json ? run.evaluation_json.scores[key] : undefined).filter((v): v is number => typeof v === 'number').sort((a,b) => a-b);
      return [key, { distribution: Object.fromEntries([1,2,3,4,5].map(score => [score, values.filter(v => Math.round(v) === score).length])), mean: values.length ? values.reduce((a,b) => a+b,0)/values.length : null,
        median: values.length ? (values[Math.floor((values.length-1)/2)] + values[Math.floor(values.length/2)])/2 : null }];
    }));
    return { campaign: { id: detail.id, name: detail.name, type: detail.type, hostModel: detail.host_model },
      runCount: detail.runs.length, completed: detail.runs.filter(run => run.session.status === 'completed').length,
      cancelled: detail.runs.filter(run => run.session.status === 'cancelled').length,
      failedBuilds: detail.runs.reduce((sum,run) => sum + run.metrics.failedBuilds,0),
      buildFailureRate: detail.runs.reduce((sum,run) => sum + run.metrics.failedBuilds,0) / Math.max(1,detail.runs.reduce((sum,run) => sum + run.metrics.successfulBuilds + run.metrics.failedBuilds,0)),
      errorRunRate: detail.runs.filter(run => run.metrics.errors > 0).length / Math.max(1,total),
      elapsedMs: { min: times[0] ?? null, median: times.length ? (times[Math.floor((times.length-1)/2)] + times[Math.floor(times.length/2)])/2 : null, max: times.at(-1) ?? null,
      }, elapsedMsDefinition: 'event-derived elapsed span', scorePolicy: 'mean of latest submission per evaluator on the most recently evaluated target; run means rounded only for distribution bins', evidenceCutoff: now(),
      evaluationSelection: { columns: ['runId', 'submissionIds', 'cutoff'], rows: detail.runs.filter(run => run.evaluationSelection).map(run => [run.id, run.evaluationSelection!.submissionIds, run.evaluationSelection!.cutoff]) },
      dimensions };
  }
  async deleteRun(id: string) {
    let receipt = await this.deletion(id);
    if (!receipt) {
      const run = await this.run(id), campaign = await this.campaign(run.campaign_id);
      if (!campaign.disposable) throw new StoreError(409, 'Retained benchmark evidence is protected. Only campaigns explicitly created as disposable can be removed.');
      // The intent, exact media manifest and loss of metadata/access commit together. No R2 delete precedes this transaction.
      // This is scoped to disposable benchmarks; it is NOT an ordinary project Delete implementation.
      const scope = 'SELECT project_id FROM benchmark_deletions WHERE id = ? AND owner_id = ? AND state = \'pending\'';
      const session = 'SELECT session_id FROM benchmark_deletions WHERE id = ? AND owner_id = ? AND state = \'pending\'';
      this.authorize();
      await this.db.batch([
        this.db.prepare(`INSERT OR IGNORE INTO benchmark_deletions (id, owner_id, campaign_id, project_id, session_id, keys_json, operations_json, state, created_at)
          SELECT r.id, c.owner_id, c.id, p.id, s.id,
            (SELECT json_group_array(project_id || '/' || id) FROM assets WHERE project_id = p.id),
            (SELECT json_group_array(id) FROM browser_operations WHERE session_id = s.id), 'pending', ?
          FROM benchmark_runs r JOIN benchmark_campaigns c ON c.id = r.campaign_id JOIN projects p ON p.id = r.project_id JOIN composition_sessions s ON s.id = r.session_id AND s.project_id = p.id
          WHERE r.id = ? AND c.owner_id = ? AND c.disposable = 1 AND p.owner_id = c.owner_id AND p.is_benchmark = 1 AND json_extract(s.data, '$.benchmark') = 1
            AND NOT EXISTS (SELECT 1 FROM benchmark_runs other WHERE other.project_id = p.id AND other.id <> r.id)
            AND NOT EXISTS (SELECT 1 FROM composition_sessions other WHERE other.project_id = p.id AND other.id <> s.id)
            AND NOT EXISTS (SELECT 1 FROM browser_operations o WHERE o.session_id = s.id AND (o.owner_id <> c.owner_id OR o.active_uploads > 0 OR (o.status = 'claimed' AND o.lease_until > ?)))`)
          .bind(now(), id, this.owner, Date.now()),
        this.db.prepare(`DELETE FROM benchmark_runs WHERE id = ? AND project_id IN (${scope})`).bind(id, id, this.owner),
        ...['browser_operations', 'session_events', 'session_summaries', 'source_snapshots', 'composition_builds'].map(table => this.db.prepare(`DELETE FROM ${table} WHERE session_id IN (${session})`).bind(id, this.owner)),
        this.db.prepare(`DELETE FROM composition_sessions WHERE id IN (${session})`).bind(id, this.owner),
        ...['assets', 'revisions'].map(table => this.db.prepare(`DELETE FROM ${table} WHERE project_id IN (${scope})`).bind(id, this.owner)),
        this.db.prepare(`DELETE FROM projects WHERE id IN (${scope}) AND owner_id = ?`).bind(id, this.owner, this.owner),
      ]);
      receipt = await this.deletion(id);
      if (!receipt) throw new StoreError(409, 'Benchmark cleanup scope changed or has an active producer. No media was removed.');
    }
    if (!receipt.project_id || !receipt.session_id) throw new StoreError(404, 'Benchmark run not found.');
    if (receipt.state === 'complete') return { deleted: true };
    // Idempotent deletes: an uncertain R2 outcome or completion acknowledgement leaves the same receipt retryable.
    for (const key of JSON.parse(receipt.keys_json) as string[]) await this.bucket.delete(key);
    for (const operation of JSON.parse(receipt.operations_json) as string[]) {
      let cursor: string | undefined;
      do {
        const objects = await this.bucket.list({ prefix: `browser-operations/${operation}/`, cursor });
        if (objects.objects.length) await this.bucket.delete(objects.objects.map(object => object.key));
        cursor = objects.truncated ? objects.cursor : undefined;
      } while (cursor);
      await this.bucket.delete(`executor-signals/${encodeURIComponent(this.owner)}/${receipt.session_id}/${operation}`);
      await this.bucket.delete(`executor-outcomes/${encodeURIComponent(this.owner)}/${operation}`);
    }
    await this.bucket.delete(`executor-state/${encodeURIComponent(this.owner)}/${receipt.session_id}`);
    await this.db.prepare("UPDATE benchmark_deletions SET state = 'complete' WHERE id = ? AND owner_id = ?").bind(id, this.owner).run();
    return { deleted: true };
  }
  private deletion(id: string) {
    return this.db.prepare('SELECT * FROM benchmark_deletions WHERE id = ? AND owner_id = ?').bind(id, this.owner).first<Deletion>();
  }
  async deleteCampaign(id: string) {
    const receipt = await this.deletion(id);
    if (receipt && receipt.project_id === null) return { deleted: true };
    const campaign = await this.campaign(id);
    if (!campaign.disposable) throw new StoreError(409, 'Retained benchmark evidence is protected. Only campaigns explicitly created as disposable can be removed.');
    const runs = (await this.db.prepare(`SELECT id FROM benchmark_runs WHERE campaign_id = ? UNION SELECT id FROM benchmark_deletions WHERE campaign_id = ? AND owner_id = ? AND state = 'pending'`).bind(id, id, this.owner).all<{id:string}>()).results;
    for (const run of runs) await this.deleteRun(run.id);
    this.authorize();
    await this.db.batch([
      this.db.prepare(`INSERT OR IGNORE INTO benchmark_deletions (id, owner_id, campaign_id, keys_json, operations_json, state, created_at)
        SELECT id, owner_id, id, '[]', '[]', 'complete', ? FROM benchmark_campaigns WHERE id = ? AND owner_id = ? AND disposable = 1
        AND NOT EXISTS (SELECT 1 FROM benchmark_runs WHERE campaign_id = ?) AND NOT EXISTS (SELECT 1 FROM benchmark_deletions WHERE campaign_id = ? AND state = 'pending')`)
        .bind(now(), id, this.owner, id, id),
      this.db.prepare('DELETE FROM benchmark_campaigns WHERE id = ? AND owner_id = ? AND EXISTS (SELECT 1 FROM benchmark_deletions WHERE id = ? AND owner_id = ? AND project_id IS NULL)').bind(id, this.owner, id, this.owner),
    ]);
    if (!(await this.deletion(id))) throw new StoreError(409, 'Campaign cleanup is still pending. Retry the same deletion.');
    return { deleted: true };
  }
}
