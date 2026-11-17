import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { comparisonAssignments, shuffleComparison, validateComparison, type ComparisonDefinition, type ComparisonInputs } from '../src/shared/comparison';
import { contract, documentTypes } from 'eddy:agent-resources';
import { ProjectStore, StoreError } from './projectStore';
import { CompositionSessionStore, hash } from './sessionStore';
import { storageDb } from './storageDb';
import { ownerMapping, siteMapping, type SiteMappingEnv } from './ownerMapping';
import { restoredConfiguration } from './storeAvailability';
import { callMcpTool, mcpTools } from './mcp';
import { BrowserOperations } from './browserOperations';
import type { McpAuthEnv } from './mcpAuth';

type Batch = { id: string; owner_id: string; creator_email: string; request_id: string; name: string; state: string; definition: string; input_hash: string | null; assets_project_id: string; application: string; runner_hash: string | null; runner_until: number; created_at: string; preparation: string | null; preparing_until: number };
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
          .bind(id, this.owner, email, requestId, name.trim(), stage, JSON.stringify({ build: application, contractHash: await hash(contract), sdkHash: await hash(documentTypes), slots: shuffleComparison(Array.from({ length: 9 }, (_, i) => i)) }), now()),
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
    const preparation = crypto.randomUUID();
    const locked = await this.db.prepare("UPDATE comparison_batches SET state = 'preparing', definition = ?, input_hash = ?, name = ?, preparation = ?, preparing_until = ? WHERE id = ? AND owner_id = ? AND (state = 'draft' OR (state = 'preparing' AND input_hash = ? AND preparing_until < ?))")
      .bind(encoded, inputHash, definition.name, preparation, Date.now() + 300_000, id, this.owner, inputHash, Date.now()).run();
    if (!locked.meta.changes) throw new StoreError(409, 'Preparation is already running. Refresh this batch to see its progress.');
    const renew = async () => {
      this.authorize(); const result = await this.db.prepare("UPDATE comparison_batches SET preparing_until = ? WHERE id = ? AND preparation = ? AND state = 'preparing' AND preparing_until > ?").bind(Date.now() + 300_000, id, preparation, Date.now()).run();
      if (!result.meta.changes) throw new StoreError(409, 'Preparation was cancelled or superseded.');
    };
    try {
    const assignments = comparisonAssignments(definition), slots: number[] = JSON.parse(batch.application).slots;
    for (let slot = 0; slot < assignments.length; slot++) {
      await renew();
      if (await this.db.prepare('SELECT id FROM comparison_runs WHERE batch_id = ? AND slot = ?').bind(id, slot).first()) continue;
      const assignment = assignments[slots[slot]], session = await this.sessions.create({ title: 'Comparison output', request: assignment.inputs.brief,
        projectBrief: assignment.inputs.context || null, benchmark: true, requestId: `comparison/${id}/${slot}` });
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
      const inputs = { ...assignment.inputs, references: assets.map(asset => asset.url) };
      const data = await this.sessions.get(session.id);
      data.value.brandContext = assets.length ? { name: 'Supplied references', guidance: 'These are the supplied assets for this request.', assets: inputs.references } : null;
      await renew();
      await this.db.batch([
        this.db.prepare('UPDATE composition_sessions SET data = ? WHERE id = ? AND status = \'pending\'').bind(JSON.stringify(data.value), session.id),
        this.db.prepare('INSERT OR IGNORE INTO comparison_runs (id, batch_id, slot, group_index, repeat, session_id, project_id, inputs, input_hash, asset_manifest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(crypto.randomUUID(), id, slot, assignment.group, assignment.repeat, session.id, session.projectId, JSON.stringify(inputs), await hash(JSON.stringify({ ...assignment.inputs, references: assets.map(({ sha256, filename }) => ({ sha256, filename })) })), JSON.stringify(assets)),
      ]);
    }
    await renew(); await this.db.prepare("UPDATE comparison_batches SET state = 'ready', preparation = NULL, preparing_until = 0 WHERE id = ? AND owner_id = ? AND state = 'preparing' AND preparation = ? AND (SELECT count(*) FROM comparison_runs WHERE batch_id = ?) = 9").bind(id, this.owner, preparation, id).run();
    return this.detail(id);
    } catch (error) {
      if ((await this.batch(id)).state === 'cancelled') await this.cancel(id);
      throw error;
    } finally {
      await this.db.prepare('UPDATE comparison_batches SET preparation = NULL, preparing_until = 0 WHERE id = ? AND preparation = ?').bind(id, preparation).run();
    }
  }
  async detail(id: string) {
    const batch = await this.batch(id);
    const runs = (await this.db.prepare("SELECT r.id, r.slot, r.group_index, r.repeat, r.session_id, r.project_id, r.input_hash, r.execution, r.error, r.favourite, s.status, json_extract(s.data, '$.buildId') build_id FROM comparison_runs r JOIN composition_sessions s ON s.id = r.session_id WHERE r.batch_id = ? ORDER BY r.slot").bind(id).all()).results;
    return { id, name: batch.name, state: batch.state, definition: JSON.parse(batch.definition), inputHash: batch.input_hash, application: JSON.parse(batch.application), createdAt: batch.created_at,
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
    this.authorize(); await this.db.prepare('UPDATE comparison_runs SET favourite = ? WHERE id = ?').bind(value ? 1 : 0, id).run(); return { favourite: value };
  }
  async cancel(id: string) {
    await this.batch(id); this.authorize();
    await this.db.prepare("UPDATE comparison_batches SET state = 'cancelled', runner_hash = NULL, runner_until = 0 WHERE id = ? AND owner_id = ?").bind(id, this.owner).run();
    // Include a session whose creation raced cancellation before its comparison row was saved.
    const runs = (await this.db.prepare(`SELECT id session_id FROM composition_sessions WHERE owner_id = ? AND request_key IN (${Array(9).fill('?').join(',')})`).bind(this.owner, ...Array.from({ length: 9 }, (_, slot) => `comparison/${id}/${slot}`)).all<{ session_id: string }>()).results;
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

type RunnerEnv = { DB: D1Database; BUCKET: R2Bucket } & SiteMappingEnv & McpAuthEnv;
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
      if (batch.runner_until <= Date.now() || batch.state !== 'ready' || !env.SITE_USER_MAP || ownerMapping(siteMapping(env), true)[batch.creator_email] !== batch.owner_id) throw new StoreError(403, 'Comparison authority expired or changed.');
      if (JSON.parse(batch.application).build?.clientBuildId !== application?.clientBuildId) throw new StoreError(409, 'The application changed. Start a new batch.');
    };
    authorize();
    const gate = await db.prepare('SELECT generation, (SELECT mutations_enabled FROM store_maintenance WHERE id = 1) ready, (SELECT restore_evidence FROM store_maintenance WHERE id = 1) evidence FROM store_generation').first<{ generation: number; ready: number; evidence: string | null }>();
    if (gate?.generation !== 1 || gate.ready !== 1 || !await restoredConfiguration(gate.evidence, siteMapping(env), 'site')) throw new StoreError(503, 'Comparison storage is unavailable.');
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
