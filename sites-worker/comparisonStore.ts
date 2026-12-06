import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { comparisonAssignments, forkRequest, maxTakes, shuffleComparison, takeLabels, validateComparison, type ComparisonDefinition, type ComparisonInputs } from '../src/shared/comparison';
import { sourceForDocument } from '../src/shared/compositionSession';
import { projectAssetUrl } from '../src/shared/documentAssets';
import { contract, documentTypes } from 'eddy:agent-resources';
import { ProjectStore, StoreError } from './projectStore';
import { CompositionSessionStore, hash } from './sessionStore';
import { storageDb } from './storageDb';
import { callMcpTool, mcpTools } from './mcp';
import { BrowserOperations } from './browserOperations';

type Batch = { id: string; owner_id: string; creator_email: string; request_id: string; name: string; state: string; definition: string; input_hash: string | null; assets_project_id: string; application: string; runner_hash: string | null; runner_until: number; created_at: string; preparation: string | null; preparing_until: number; set_id: string | null; kind: string; parent_run_id: string | null; direction: string | null; spread: number | null };
type Run = { id: string; batch_id: string; slot: number; group_index: number; repeat: number; session_id: string; project_id: string; inputs: string; input_hash: string; asset_manifest: string; run_hash: string | null; execution: string | null; error: string | null; favourite: number };
const application = typeof __EDDY_BENCHMARK_BUILD__ === 'undefined' ? null : __EDDY_BENCHMARK_BUILD__;
const randomToken = () => [...crypto.getRandomValues(new Uint8Array(32))].map(n => n.toString(16).padStart(2, '0')).join('');
const now = () => new Date().toISOString();
const allowed = ['eddy_session_status', 'eddy_read_context', 'eddy_read_source', 'eddy_write_source', 'eddy_build', 'eddy_query_capabilities', 'eddy_list_assets', 'eddy_preview_frame', 'eddy_preview_contact_sheet', 'eddy_get_text_layout', 'eddy_complete'];
const privateArguments = ['sessionId', 'projectId', 'claimToken', 'expectedVersion'];
export const comparisonTools = [...mcpTools.filter(tool => allowed.includes(tool.name)).map(tool => ({ name: tool.name, description: tool.description,
  inputSchema: { ...tool.inputSchema, properties: Object.fromEntries(Object.entries(tool.inputSchema.properties).filter(([key]) => !privateArguments.includes(key))), required: tool.inputSchema.required.filter(key => !privateArguments.includes(key)) } })),
  { name: 'eddy_reference_image', description: 'Read a supplied image from this run’s asset list as model-visible pixels. Pass its asset ID.', inputSchema: { type: 'object', properties: { assetId: { type: 'string' } }, required: ['assetId'], additionalProperties: false } }];

export class ComparisonStore {
  private db: D1Database;
  private sessions: CompositionSessionStore;
  private projects: ProjectStore;
  constructor(db: D1Database, private bucket: R2Bucket, private owner: string, private authorize = () => {}) {
    this.db = storageDb(db); this.sessions = new CompositionSessionStore(this.db, bucket, owner, authorize); this.projects = new ProjectStore(this.db, bucket, owner, authorize);
  }
  async batch(id: string) {
    const row = await this.db.prepare('SELECT * FROM comparison_batches WHERE id = ? AND owner_id = ?').bind(id, this.owner).first<Batch>();
    if (!row) throw new StoreError(404, 'Comparison not found.'); return row;
  }
  async list() {
    return (await this.db.prepare('SELECT id, name, state, created_at FROM comparison_batches WHERE owner_id = ? ORDER BY created_at DESC, id DESC LIMIT 50').bind(this.owner).all()).results;
  }
  async create(requestId: string, name: string, email: string) {
    if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId) || typeof name !== 'string' || !name.trim() || name.length > 200) throw new StoreError(400, 'Provide a name and request identity.');
    const prior = await this.db.prepare('SELECT id FROM comparison_batches WHERE owner_id = ? AND request_id = ?').bind(this.owner, requestId).first<{ id: string }>();
    if (prior) return this.detail(prior.id);
    const stage = crypto.randomUUID(), id = crypto.randomUUID();
    this.authorize();
    try {
      // This asset-only container has no authored revision. Creation and request deduplication are atomic.
      await this.db.batch([
        this.db.prepare("INSERT INTO projects (id, owner_id, title, revision, mutation_id, updated_at, is_benchmark) VALUES (?, ?, 'Comparison reference assets', 0, ?, ?, 1)").bind(stage, this.owner, crypto.randomUUID(), now()),
        this.db.prepare("INSERT INTO comparison_batches (id, owner_id, creator_email, request_id, name, state, definition, assets_project_id, application, created_at) VALUES (?, ?, ?, ?, ?, 'draft', '{}', ?, ?, ?)")
          .bind(id, this.owner, email, requestId, name.trim(), stage, JSON.stringify({ build: application, contractHash: await hash(contract), sdkHash: await hash(documentTypes), slots: shuffleComparison(Array.from({ length: maxTakes }, (_, i) => i)) }), now()),
      ]);
    } catch (error) {
      const saved = await this.db.prepare('SELECT id FROM comparison_batches WHERE owner_id = ? AND request_id = ?').bind(this.owner, requestId).first<{ id: string }>();
      if (saved) return this.detail(saved.id); throw error;
    }
    return this.detail(id);
  }
  async upload(id: string, filename: string, type: string, bytes: Uint8Array) {
    const batch = await this.batch(id); if (batch.state !== 'draft') throw new StoreError(409, 'References are frozen after preparing a batch.');
    if (bytes.byteLength > 16_000_000) throw new StoreError(413, 'Comparison references are limited to 16 MB per file.');
    try { filename = decodeURIComponent(filename); } catch { throw new StoreError(400, 'Invalid reference filename.'); }
    return this.projects.putAsset(batch.assets_project_id, filename.slice(0, 200), type, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  }
  private currentApplication(batch: Batch) {
    if (JSON.parse(batch.application).build?.clientBuildId !== application?.clientBuildId) throw new StoreError(409, 'Eddy changed since this batch was created. Start a new batch to keep every run on the same application build.');
  }
  async prepare(id: string, input: unknown) {
    const batch = await this.batch(id); this.currentApplication(batch);
    let definition: ComparisonDefinition; try { definition = validateComparison(input); } catch (error) { throw new StoreError(400, String(error)); }
    const encoded = JSON.stringify(definition), inputHash = await hash(encoded);
    if (batch.state !== 'draft' && batch.input_hash !== inputHash) throw new StoreError(409, 'This batch’s inputs are frozen. Create another batch for different inputs.');
    if (batch.state === 'cancelled') throw new StoreError(409, 'This batch was cancelled.');
    if (batch.state === 'ready') return this.detail(id);
    this.authorize();
    // Where this round sits in its take set. A fork joins its parent take's set; a scratch round may join a named set.
    // A definition without a round comes from the Comparisons page: a blind benchmark, as before rounds existed.
    const round = definition.round ?? { kind: 'benchmark' as const };
    const parent = round.kind === 'fork' ? await this.run(round.parentRunId!) : null;
    const parentBatch = parent ? await this.batch(parent.batch_id) : null;
    if (round.setId && !await this.db.prepare('SELECT 1 FROM comparison_batches WHERE owner_id = ? AND set_id = ?').bind(this.owner, round.setId).first()) throw new StoreError(404, 'Take set not found.');
    const setId = parentBatch?.set_id ?? parentBatch?.id ?? round.setId ?? id;
    const preparation = crypto.randomUUID();
    const locked = await this.db.prepare("UPDATE comparison_batches SET state = 'preparing', definition = ?, input_hash = ?, name = ?, preparation = ?, preparing_until = ?, set_id = ?, kind = ?, parent_run_id = ?, direction = ?, spread = ? WHERE id = ? AND owner_id = ? AND (state = 'draft' OR (state = 'preparing' AND input_hash = ? AND preparing_until < ?))")
      .bind(encoded, inputHash, definition.name, preparation, Date.now() + 300_000, setId, round.kind, parent?.id ?? null, round.kind === 'fork' ? round.direction ?? '' : null, round.kind === 'fork' ? round.spread ?? 0.5 : null, id, this.owner, inputHash, Date.now()).run();
    if (!locked.meta.changes) throw new StoreError(409, 'Preparation is already running. Refresh this batch to see its progress.');
    const renew = async () => {
      this.authorize(); const result = await this.db.prepare("UPDATE comparison_batches SET preparing_until = ? WHERE id = ? AND preparation = ? AND state = 'preparing' AND preparing_until > ?").bind(Date.now() + 300_000, id, preparation, Date.now()).run();
      if (!result.meta.changes) throw new StoreError(409, 'Preparation was cancelled or superseded.');
    };
    try {
    const assignments = comparisonAssignments(definition), shuffled: number[] = JSON.parse(batch.application).slots;
    // Only benchmark rounds are blind: their slots are shuffled. Scratch and fork rounds keep slot order.
    const order = round.kind === 'benchmark' ? shuffled.filter(slot => slot < assignments.length) : assignments.map((_, slot) => slot);
    // Rounds that name no model use the owner's default.
    const preferences = await this.preferences();
    // A fork starts from its parent take's latest saved source; the parent's session and source hash enter each run's inputs.
    const seed = parent ? await this.forkSeed(parent) : null;
    const label = parent && parentBatch ? await this.label(parent.id, parentBatch.set_id ?? parentBatch.id) : '';
    for (let slot = 0; slot < assignments.length; slot++) {
      await renew();
      if (await this.db.prepare('SELECT id FROM comparison_runs WHERE batch_id = ? AND slot = ?').bind(id, slot).first()) continue;
      const base = assignments[order[slot]];
      const assignment = { ...base, inputs: { ...base.inputs, model: base.inputs.model || preferences.model, thinking: base.inputs.thinking || preferences.effort } };
      const request = seed ? forkRequest(assignment.inputs.brief, label, round.direction ?? '', round.spread ?? 0.5) : assignment.inputs.brief;
      // Benchmark takes stay protected evidence; scratch and fork takes are ordinary projects with their own history.
      const session = await this.sessions.create({ title: round.kind === 'benchmark' ? 'Comparison output' : `${definition.name} · take ${slot + 1}`, request,
        projectBrief: assignment.inputs.context || null, benchmark: round.kind === 'benchmark', requestId: `comparison/${id}/${slot}` }, { seedSource: seed?.files });
      if (seed) await this.copyForkAssets(seed, session.id, session.projectId);
      const assets: { original: string; url: string; sha256: string; filename: string }[] = [];
      for (const reference of assignment.inputs.references) {
        await renew();
        const match = /^\/api\/projects\/([a-zA-Z0-9-]+)\/assets\/([a-zA-Z0-9-]+)$/.exec(reference)!;
        const source = await this.projects.getAsset(match[1], match[2]);
        if (source.size > 16_000_000) throw new StoreError(413, 'Comparison references are limited to 16 MB per file.');
        const original = (await this.projects.listAssets(match[1])).find(asset => asset.id === match[2])!;
        const filename = `reference-${match[2]}-${original.filename}`;
        const existing = (await this.projects.listAssets(session.projectId)).find(asset => asset.filename === filename);
        const bytes = await source.object.arrayBuffer();
        const copied = existing ?? await this.projects.putAsset(session.projectId, filename, source.contentType, bytes);
        const checksum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
        assets.push({ original: reference, url: copied.url, sha256: checksum, filename: String(original.filename) });
      }
      const inputs = { ...assignment.inputs, references: assets.map(asset => asset.url), ...(seed ? { parentSessionId: seed.sessionId, parentSourceHash: seed.sourceHash, direction: round.direction ?? '', spread: round.spread ?? 0.5 } : {}) };
      const data = await this.sessions.get(session.id);
      data.value.brandContext = assets.length ? { name: 'Supplied references', guidance: 'These are the supplied assets for this request.', assets: inputs.references } : null;
      await renew();
      await this.db.batch([
        this.db.prepare('UPDATE composition_sessions SET data = ? WHERE id = ? AND status = \'pending\'').bind(JSON.stringify(data.value), session.id),
        this.db.prepare('INSERT OR IGNORE INTO comparison_runs (id, batch_id, slot, group_index, repeat, session_id, project_id, inputs, input_hash, asset_manifest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(crypto.randomUUID(), id, slot, assignment.group, assignment.repeat, session.id, session.projectId, JSON.stringify(inputs), await hash(JSON.stringify({ ...inputs, references: assets.map(({ sha256, filename }) => ({ sha256, filename })) })), JSON.stringify(assets)),
      ]);
    }
    await renew(); await this.db.prepare("UPDATE comparison_batches SET state = 'ready', preparation = NULL, preparing_until = 0 WHERE id = ? AND owner_id = ? AND state = 'preparing' AND preparation = ? AND (SELECT count(*) FROM comparison_runs WHERE batch_id = ?) = ?").bind(id, this.owner, preparation, id, assignments.length).run();
    return this.detail(id);
    } catch (error) {
      if ((await this.batch(id)).state === 'cancelled') await this.cancel(id);
      throw error;
    } finally {
      await this.db.prepare('UPDATE comparison_batches SET preparation = NULL, preparing_until = 0 WHERE id = ? AND preparation = ?').bind(id, preparation).run();
    }
  }
  /** The owner's default model and effort for rounds that name none. */
  async preferences() {
    const row = await this.db.prepare('SELECT default_model, default_effort FROM owner_preferences WHERE owner_id = ?').bind(this.owner).first<{ default_model: string | null; default_effort: string | null }>();
    return { model: row?.default_model ?? '', effort: row?.default_effort ?? '' };
  }
  async setPreferences(input: unknown) {
    const value = input as { model?: unknown; effort?: unknown };
    if (!value || typeof value !== 'object' || typeof value.model !== 'string' || value.model.length > 200 || typeof value.effort !== 'string' || value.effort.length > 40) throw new StoreError(400, 'Provide a model (at most 200 characters) and effort (at most 40).');
    this.authorize();
    await this.db.prepare('INSERT INTO owner_preferences (owner_id, default_model, default_effort) VALUES (?, ?, ?) ON CONFLICT(owner_id) DO UPDATE SET default_model = excluded.default_model, default_effort = excluded.default_effort')
      .bind(this.owner, value.model.trim() || null, value.effort.trim() || null).run();
    return this.preferences();
  }
  /** The parent take's latest saved source (files and hash) and the assets of its own project that the source uses. */
  private async forkSeed(parent: Run) {
    const saved = await this.projects.load(parent.project_id);
    if (!saved.workspaceRevision) throw new StoreError(409, 'This take has no saved result to fork yet.');
    const files = saved.sourceFiles ?? sourceForDocument(saved.document), text = JSON.stringify(files);
    const prefix = projectAssetUrl(parent.project_id, '');
    const used = new Set([...text.matchAll(/\/api\/projects\/([a-zA-Z0-9-]+)\/assets\/([a-zA-Z0-9-]+)/g)].filter(match => match[1] === parent.project_id).map(match => match[2]));
    return { files, sourceHash: await hash(text), sessionId: parent.session_id, projectId: parent.project_id, prefix, assets: [...used] };
  }
  /** Copies the parent's used assets into the fork's project (reusing a copy made by an earlier attempt) and points the
   *  pending session's starting source at the copies and at the fork's own project id. */
  private async copyForkAssets(seed: NonNullable<Awaited<ReturnType<ComparisonStore['forkSeed']>>>, sessionId: string, projectId: string) {
    const existing = await this.projects.listAssets(projectId), sources = await this.projects.listAssets(seed.projectId);
    let text = JSON.stringify(seed.files);
    for (const assetId of seed.assets) {
      const original = sources.find(asset => asset.id === assetId); if (!original) continue;
      const filename = `fork-${assetId}-${original.filename}`.slice(0, 200);
      let url = existing.find(asset => asset.filename === filename)?.url;
      if (!url) { const source = await this.projects.getAsset(seed.projectId, assetId); url = (await this.projects.putAsset(projectId, filename, source.contentType, await source.object.arrayBuffer())).url; }
      text = text.replaceAll(projectAssetUrl(seed.projectId, assetId), url);
    }
    // The fork is its own project: the parent's project id (the document id, any remaining references) becomes the fork's.
    text = text.replaceAll(seed.projectId, projectId);
    this.authorize();
    await this.db.prepare("UPDATE source_snapshots SET files = ?, hash = ? WHERE session_id = ? AND revision = 0 AND EXISTS (SELECT 1 FROM composition_sessions WHERE id = ? AND status = 'pending')").bind(text, await hash(text), sessionId, sessionId).run();
  }
  private async setRuns(setId: string) {
    return (await this.db.prepare("SELECT r.id, r.slot, r.batch_id, b.kind, b.parent_run_id, b.created_at FROM comparison_runs r JOIN comparison_batches b ON b.id = r.batch_id WHERE b.owner_id = ? AND coalesce(b.set_id, b.id) = ?").bind(this.owner, setId).all<{ id: string; slot: number; batch_id: string; kind: string; parent_run_id: string | null; created_at: string }>()).results
      .map(row => ({ id: row.id, slot: row.slot, batch: { id: row.batch_id, kind: row.kind, parent_run_id: row.parent_run_id, created_at: row.created_at } }));
  }
  private async label(runId: string, setId: string) { return takeLabels(await this.setRuns(setId)).get(runId) ?? '?'; }
  /** Every round of the take set a project belongs to, oldest first, with labels derived from lineage. */
  async takeSet(projectId: string) {
    const member = await this.db.prepare('SELECT coalesce(b.set_id, b.id) set_id FROM comparison_runs r JOIN comparison_batches b ON b.id = r.batch_id WHERE r.project_id = ? AND b.owner_id = ?').bind(projectId, this.owner).first<{ set_id: string }>();
    if (!member) return null;
    const ids = (await this.db.prepare('SELECT id FROM comparison_batches WHERE owner_id = ? AND coalesce(set_id, id) = ? ORDER BY created_at, id').bind(this.owner, member.set_id).all<{ id: string }>()).results;
    const labels = takeLabels(await this.setRuns(member.set_id)), rounds = [];
    for (const { id } of ids) { const round = await this.detail(id); rounds.push({ ...round, runs: round.runs.map((run: any) => ({ ...run, label: labels.get(run.id) ?? String(run.slot + 1) })) }); }
    return { id: member.set_id, rounds };
  }
  async detail(id: string) {
    const batch = await this.batch(id);
    const runs = (await this.db.prepare("SELECT r.id, r.slot, r.group_index, r.repeat, r.session_id, r.project_id, r.input_hash, r.execution, r.error, r.favourite, s.status, json_extract(s.data, '$.buildId') build_id FROM comparison_runs r JOIN composition_sessions s ON s.id = r.session_id WHERE r.batch_id = ? ORDER BY r.slot").bind(id).all()).results;
    return { id, name: batch.name, state: batch.state, definition: JSON.parse(batch.definition), inputHash: batch.input_hash, application: JSON.parse(batch.application), createdAt: batch.created_at,
      setId: batch.set_id ?? batch.id, kind: batch.kind ?? 'scratch', parentRunId: batch.parent_run_id, direction: batch.direction, spread: batch.spread,
      assetsProjectId: batch.assets_project_id, assets: batch.state === 'draft' ? await this.projects.listAssets(batch.assets_project_id) : [], runs };
  }
  async run(id: string) {
    const run = await this.db.prepare('SELECT r.* FROM comparison_runs r JOIN comparison_batches b ON b.id = r.batch_id WHERE r.id = ? AND b.owner_id = ?').bind(id, this.owner).first<Run>();
    if (!run) throw new StoreError(404, 'Comparison run not found.'); return run;
  }
  async output(id: string) {
    const run = await this.run(id), session = await this.sessions.get(run.session_id);
    return session.status === 'completed' && session.value.buildId ? this.sessions.buildView(session.id, session.value.buildId) : null;
  }
  async favourite(id: string, value: unknown) {
    await this.run(id); if (typeof value !== 'boolean') throw new StoreError(400, 'Choose a favourite value.');
    // One starred take per set: it is the set's cover and the take that opens from the library.
    this.authorize();
    const set = 'SELECT coalesce(b.set_id, b.id) FROM comparison_runs r JOIN comparison_batches b ON b.id = r.batch_id WHERE r.id = ? AND b.owner_id = ?';
    await this.db.batch([
      ...(value ? [this.db.prepare(`UPDATE comparison_runs SET favourite = 0 WHERE favourite = 1 AND id <> ? AND batch_id IN (SELECT id FROM comparison_batches WHERE owner_id = ? AND coalesce(set_id, id) = (${set}))`).bind(id, this.owner, id, this.owner)] : []),
      this.db.prepare('UPDATE comparison_runs SET favourite = ? WHERE id = ?').bind(value ? 1 : 0, id),
    ]);
    return { favourite: value };
  }
  async cancel(id: string) {
    await this.batch(id); this.authorize();
    await this.db.prepare("UPDATE comparison_batches SET state = 'cancelled', runner_hash = NULL, runner_until = 0 WHERE id = ? AND owner_id = ?").bind(id, this.owner).run();
    // Include a session whose creation raced cancellation before its comparison row was saved.
    const runs = (await this.db.prepare(`SELECT id session_id FROM composition_sessions WHERE owner_id = ? AND request_key IN (${Array(maxTakes).fill('?').join(',')})`).bind(this.owner, ...Array.from({ length: maxTakes }, (_, slot) => `comparison/${id}/${slot}`)).all<{ session_id: string }>()).results;
    for (const run of runs) { const session = await this.sessions.get(run.session_id); if (['pending', 'active'].includes(session.status)) await this.sessions.cancel(session.id, session.version); }
    return this.detail(id);
  }
  async grant(id: string) {
    const batch = await this.batch(id); this.currentApplication(batch);
    if (batch.state !== 'ready') throw new StoreError(409, 'Prepare this batch before handing it off.');
    if (await this.db.prepare("SELECT r.id FROM comparison_runs r JOIN composition_sessions s ON s.id = r.session_id WHERE r.batch_id = ? AND s.status = 'active' AND s.lease_until > ? LIMIT 1").bind(id, Date.now()).first()) throw new StoreError(409, 'A runner is already active for this batch. Cancel it before starting another.');
    const token = randomToken(), tokenHash = await hash(token), until = Date.now() + 2 * 60 * 60_000;
    const runs = (await this.db.prepare('SELECT id FROM comparison_runs WHERE batch_id = ?').bind(id).all<{ id: string }>()).results;
    this.authorize(); const result = await this.db.batch([
      this.db.prepare("UPDATE comparison_batches SET runner_hash = ?, runner_until = ? WHERE id = ? AND owner_id = ? AND state = 'ready' AND runner_hash IS ? AND NOT EXISTS (SELECT 1 FROM comparison_runs r JOIN composition_sessions s ON s.id = r.session_id WHERE r.batch_id = ? AND s.status = 'active' AND s.lease_until > ?)").bind(tokenHash, until, id, this.owner, batch.runner_hash, id, Date.now()),
      ...await Promise.all(runs.map(async run => this.db.prepare('UPDATE comparison_runs SET run_hash = ? WHERE id = ? AND EXISTS (SELECT 1 FROM comparison_batches WHERE id = ? AND runner_hash = ?)').bind(await hash(await hash(`comparison-run:${token}:${run.id}`)), run.id, id, tokenHash))),
    ]);
    if (!result[0].meta.changes) throw new StoreError(409, 'Another handoff arrived first. Refresh the batch.');
    return { token, expiresAt: until };
  }
}

type RunnerEnv = { DB: D1Database; BUCKET: R2Bucket; EDDY_LOCAL_OWNER?: string; MCP_FILE_HOSTS?: string };
export async function comparisonRunnerRoute(request: Request, env: RunnerEnv, readInput: (r: Request) => Promise<any>) {
  const path = new URL(request.url).pathname;
  const route = /^\/api\/comparison-(runner|run)\/([a-zA-Z0-9-]+)(?:\/(manifest|start|error|tool|alive))?$/.exec(path);
  if (!route) return null;
  const response = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
  try {
    const token = request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]; if (!token) throw new StoreError(401, 'A scoped comparison grant is required.');
    const db = storageDb(env.DB), run = route[1] === 'run' ? await db.prepare('SELECT * FROM comparison_runs WHERE id = ?').bind(route[2]).first<Run>() : null;
    const batch = await db.prepare('SELECT * FROM comparison_batches WHERE id = ?').bind(run?.batch_id ?? route[2]).first<Batch>();
    if (!batch || route[1] === 'run' && !run || await hash(token) !== (run ? run.run_hash : batch.runner_hash)) throw new StoreError(401, 'Invalid comparison grant.');
    const authorize = () => {
      if (batch.runner_until <= Date.now() || batch.state !== 'ready') throw new StoreError(403, 'Comparison authority expired or changed.');
      if (JSON.parse(batch.application).build?.clientBuildId !== application?.clientBuildId) throw new StoreError(409, 'The application changed. Start a new batch.');
    };
    authorize();
    const gate = await db.prepare('SELECT generation, (SELECT mutations_enabled FROM store_maintenance WHERE id = 1) ready, (SELECT restore_evidence FROM store_maintenance WHERE id = 1) evidence FROM store_generation').first<{ generation: number; ready: number; evidence: string | null }>();
    if (gate?.generation !== 1 || gate.ready !== 1) throw new StoreError(503, 'Comparison storage is unavailable.');
    const sessions = new CompositionSessionStore(db, env.BUCKET, batch.owner_id, authorize);
    if (!run && route[3] === 'alive' && request.method === 'GET') return response({ active: true });
    if (!run && route[3] === 'manifest' && request.method === 'GET') {
      const rows = (await db.prepare('SELECT * FROM comparison_runs WHERE batch_id = ?').bind(batch.id).all<Run>()).results;
      return response({ application: JSON.parse(batch.application), tools: comparisonTools, runs: await Promise.all(shuffleComparison(rows).map(async row => ({ id: row.id, sessionId: row.session_id, configuration: { model: JSON.parse(row.inputs).model, thinking: JSON.parse(row.inputs).thinking }, token: await hash(`comparison-run:${token}:${row.id}`), status: (await sessions.get(row.session_id)).status }))) });
    }
    if (run && route[3] === 'start' && request.method === 'POST') {
      const data = await readInput(request);
      if (typeof data.model !== 'string' || !data.model || data.model.length > 200 || typeof data.thinking !== 'string' || data.thinking.length > 40 || typeof data.runtime !== 'string' || data.runtime.length > 200) throw new StoreError(400, 'Record the applied model, thinking level and qualified runtime.');
      const expected: ComparisonInputs = JSON.parse(run.inputs);
      if (expected.model && expected.model !== data.model || expected.thinking && expected.thinking !== data.thinking) throw new StoreError(409, 'Applied model settings differ from the frozen assignment.');
      authorize(); const result = await db.prepare('UPDATE comparison_runs SET execution = ? WHERE id = ? AND execution IS NULL').bind(JSON.stringify({ model: data.model, thinking: data.thinking, runtime: data.runtime, startedAt: now() }), run.id).run();
      if (!result.meta.changes) throw new StoreError(409, 'This run has already been launched.');
      try { await sessions.claim(run.session_id, undefined, await hash(`comparison-writer:${token}`)); }
      catch (error) {
        const session = await sessions.get(run.session_id);
        if (['pending', 'active'].includes(session.status)) await sessions.cancel(session.id, session.version);
        await db.prepare('UPDATE comparison_runs SET error = ? WHERE id = ?').bind('Writer startup failed. Start a new batch.', run.id).run(); throw error;
      }
      return response({ started: true });
    }
    if (run && route[3] === 'error' && request.method === 'POST') {
      const data = await readInput(request); if (typeof data.error !== 'string' || data.error.length > 1000) throw new StoreError(400, 'Provide a short failure description.');
      const session = await sessions.get(run.session_id); authorize();
      if (session.status !== 'completed') { if (['pending', 'active'].includes(session.status)) await sessions.cancel(session.id, session.version); await db.prepare('UPDATE comparison_runs SET error = ? WHERE id = ?').bind(data.error, run.id).run(); }
      return response({ recorded: true });
    }
    if (run && route[3] === 'tool' && request.method === 'POST') {
      const data = await readInput(request), tool = comparisonTools.find(tool => tool.name === data.name), args = data.arguments ?? {};
      if (!run.execution) throw new StoreError(409, 'Start this run before using its tools.');
      if (!tool || !args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties, key)) || tool.inputSchema.required.some(key => !Object.hasOwn(args, key))) throw new StoreError(400, 'Unknown tool or arguments outside this run’s scope.');
      const session = await sessions.get(run.session_id);
      if (data.name === 'eddy_read_context') {
        const context = await sessions.context(session); return response({ result: { content: [{ type: 'text', text: JSON.stringify({ ...context, tools: comparisonTools.map(tool => `eddy.${tool.name.replace(/^eddy_/, '')}`) }) }] } });
      }
      if (data.name === 'eddy_reference_image') {
        const projects = new ProjectStore(db, env.BUCKET, batch.owner_id, authorize);
        const asset = await projects.getAsset(run.project_id, args.assetId);
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(asset.contentType) || asset.size > 8_000_000) throw new StoreError(400, 'Choose a supplied PNG/JPEG/WebP image of at most 8 MB.');
        const bytes = new Uint8Array(await asset.object.arrayBuffer()); let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192)); authorize();
        return response({ result: { content: [{ type: 'image', mimeType: asset.contentType, data: btoa(binary) }] } });
      }
      const inspection = ['eddy_preview_frame', 'eddy_preview_contact_sheet', 'eddy_get_text_layout'].includes(data.name);
      const terminal = ['completed', 'cancelled'].includes(session.status);
      let writer = { claimToken: '', expectedVersion: session.version };
      if (!terminal && ['eddy_write_source', 'eddy_build', 'eddy_complete', ...(inspection ? [data.name] : [])].includes(data.name)) {
        const claim = await sessions.claim(session.id, undefined, await hash(`comparison-writer:${token}`)); writer = { claimToken: claim.claimToken, expectedVersion: claim.session.version };
      }
      const result = await callMcpTool(env, batch.owner_id, data.name, { ...args, sessionId: run.session_id, projectId: run.project_id, ...writer }, authorize);
      authorize();
      if ('inspection' in result) return new BrowserOperations(db, env.BUCKET, batch.owner_id, undefined, undefined, undefined, authorize).inspectionResponse(run.session_id, result.inspection.operationId, 'comparison', result.inspection.metadata);
      return response({ result });
    }
    throw new StoreError(404, 'Comparison runner operation not found.');
  } catch (error) { return response({ error: error instanceof StoreError ? error.message : 'Comparison operation failed. Saved work is retained.' }, error instanceof StoreError ? error.status : 503); }
}
