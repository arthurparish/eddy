import type { D1Database, D1PreparedStatement, R2Bucket } from '@cloudflare/workers-types';
import type { BuildView, SessionView, SourceSnapshot } from '../src/sites/sessionProtocol';
import { blankDocument, sourceForDocument, validateSourceFiles, validateProjectContext, checkHardConstraints, isSessionOpen, type ProjectContext } from '../src/shared/compositionSession';
import { capabilityIndex, queryCapabilities } from '../src/shared/compositionCapabilities';
import { contract, documentTypes, documentDeclarations } from 'eddy:agent-resources';
import { ProjectStore, StoreError } from './projectStore';
import { validateDocument } from './validation';
import { metrics } from '../src/shared/runMetrics';
import { listSessionSummaries, summaryMetrics, type SummaryRow } from './sessionSummary';
import { storageDb } from './storageDb';
import { failureClass, operational, tracked } from './operational';

type SessionData = ProjectContext & {
  request: string; benchmark: boolean; startedAt: string; baseProjectRevision: number | null;
  sourceRevision: number; buildId: string | null; builtSourceRevision: number | null; operationId?: string;
  committedBaselineRevision?: number | null; baseWorkingRevision?: number | null; preserveWorking?: boolean; creationRequestHash?: string;
};
type Row = { id: string; project_id: string; status: SessionView['status']; version: number; lease_hash: string | null; lease_until: number; data: string; updated_at: string };
type Session = Row & { value: SessionData };
const now = () => new Date().toISOString();
const leaseMs = 30 * 60 * 1000;
export const hash = async (text: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('');
const positive = (v: unknown, zero = false) => { if (!Number.isSafeInteger(v) || Number(v) < (zero ? 0 : 1)) throw new StoreError(400, 'Expected a valid revision.'); return Number(v); };
const string = (v: unknown, max: number, label: string) => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw new StoreError(400, 'Provide ' + label + ' (up to ' + max + ' characters).'); return v; };
const redact = (value: unknown): unknown => {
  if (typeof value === 'string') return value.replace(/Bearer\s+[A-Za-z0-9._~+\/-]+|sk-[A-Za-z0-9_-]{12,}/gi, '[redacted]');
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /token|secret|password|authorization|cookie|credential|api.?key/i.test(key) ? '[redacted]' : redact(item)]));
  return value;
};

export class CompositionSessionStore {
  private projects: ProjectStore;
  constructor(private db: D1Database, private bucket: R2Bucket, private owner: string, private authorize = () => {}) { this.db=storageDb(db);this.projects = new ProjectStore(this.db, bucket, owner, authorize); }
  private async notify(id: string, version: number, terminal = false) {
    const key = `executor-state/${encodeURIComponent(this.owner)}/${id}`;
    // D1 is authoritative; advisory wake failures cannot fail accepted mutations.
    try {
      if (terminal) await this.bucket.delete(key);
      else await this.bucket.put(key, String(version), { customMetadata: { expiresAt: String(Date.now() + leaseMs) } });
    } catch { operational({operation:'session-wake',ownerId:this.owner,projectId:null,sessionId:id,failure:'ancillary-storage',outcome:'pending'}); }
  }
  private async acceptedEvent(s: Session, event: string, details: unknown = null) {
    // Status/source acceptance is authoritative; these events are telemetry, not publication receipts.
    try { await this.event(s, event, details); }
    catch(error) { operational({operation:failureClass(error)==='quota-rejection'?'quota':'session-event',ownerId:this.owner,projectId:s.project_id,sessionId:s.id,failure:failureClass(error)==='quota-rejection'?'quota-rejection':'ancillary-storage',outcome:'pending'}); }
  }
  async get(id: string): Promise<Session> {
    const row = await this.db.prepare('SELECT s.* FROM composition_sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ? AND p.owner_id = ? AND p.execution_revoked_at IS NULL AND (SELECT mutations_enabled FROM store_maintenance WHERE id = 1) = 1').bind(id, this.owner).first<Row>();
    if (!row) throw new StoreError(404, 'Composition session not found.');
    return { ...row, value: JSON.parse(row.data) };
  }
  async view(s: Session): Promise<SessionView> {
    const { operationId: _, ...value } = s.value;
    return { ...value, projectUrl: `/?project=${encodeURIComponent(s.project_id)}`, updatedAt: s.updated_at, id: s.id, projectId: s.project_id, title: (await this.projects.project(s.project_id)).title, status: s.status, version: s.version, leaseUntil: s.lease_until };
  }
  async list(projectId?: string, before: string | null = null) {
    return listSessionSummaries(this.db, this.owner, projectId, before);
  }
  async create(input: Partial<ProjectContext> & { projectId?: string; title?: string; request?: string; expectedRevision?: number; expectedCommittedRevision?: number | null; workingState?: 'commit' | 'preserve' | 'discard'; requestId?: string; benchmark?: boolean }, internal: { seedSource?: Record<string, string> } = {}) {
    const request = string(input.request, 30_000, 'a composition request');
    const creationRequestHash = await hash(JSON.stringify(Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'requestId').sort(([a], [b]) => a.localeCompare(b)))));
    const requestKey = input.requestId !== undefined ? string(input.requestId, 200, 'a request identity') : creationRequestHash;
    const accepted = async () => {
      if (await this.db.prepare('SELECT project_id FROM deleted_session_requests WHERE owner_id = ? AND request_key = ?').bind(this.owner, requestKey).first()) throw new StoreError(410, 'The Project accepted for this request was permanently deleted. Use a new requestId to start another Project.');
      const prior = await this.db.prepare('SELECT id, data FROM composition_sessions WHERE owner_id = ? AND request_key = ?').bind(this.owner, requestKey).first<{ id: string; data: string }>();
      if (!prior) return null;
      if (JSON.parse(prior.data).creationRequestHash !== creationRequestHash) throw new StoreError(409, 'This request identity was already used for a different handoff.');
      return this.view(await this.get(prior.id));
    };
    const prior = await accepted(); if (prior) return prior;
    const project = input.projectId ? await this.projects.project(input.projectId) : null;
    if (project && project.revision !== positive(input.expectedRevision, true)) throw new StoreError(409, 'The project changed. Reload it before starting a session.');
    if (project && input.expectedCommittedRevision !== undefined && project.committed_revision !== input.expectedCommittedRevision) throw new StoreError(409, 'The committed baseline changed. Reconcile before starting a run.');
    if (input.workingState !== undefined && !['commit', 'preserve', 'discard'].includes(input.workingState)) throw new StoreError(400, 'Choose commit, preserve or discard working state.');
    const working = project ? await this.projects.load(project.id) : null;
    if (working?.workingDirty && !input.workingState) throw new StoreError(409, 'Working changes exist. Choose commit/use it, preserve it while using the committed version, or explicitly discard it.');
    const promote = !!working?.workingDirty && input.workingState === 'commit';
    if (working?.workingDirty && !promote && project?.committed_revision === null) throw new StoreError(409, 'There is no committed baseline. Commit the working state before starting a revision.');
    const workspace = working?.workingDirty && !promote ? await this.projects.load(project!.id, project!.committed_revision!) : working;
    const title = project?.title ?? string(input.title, 200, 'a project name').trim();
    const projectId = project?.id ?? crypto.randomUUID();
    let context: ProjectContext;
    try { context = validateProjectContext({ ...(project ? JSON.parse(project.context_json) : { projectBrief: request }), ...Object.fromEntries(Object.entries(input).filter(([key]) => ['projectBrief', 'hardConstraints', 'brandContext'].includes(key))) }); }
    catch (e) { throw new StoreError(400, String(e)); }
    const base = project ? project.revision + (promote || working?.workingDirty && input.workingState === 'discard' ? 1 : 0) : 0;
    const committed = promote ? base : project?.committed_revision ?? null;
    const data: SessionData = { ...context, request, benchmark: input.benchmark === true, startedAt: now(), baseProjectRevision: base || null, committedBaselineRevision: committed, baseWorkingRevision: working?.workingRevision ?? null, preserveWorking: !!working?.workingDirty && input.workingState === 'preserve', creationRequestHash, sourceRevision: 0, buildId: null, builtSourceRevision: null };
    // A fork's new project starts from its parent take's saved source (internal only; never from request input).
    const files = promote ? sourceForDocument(workspace!.document) : workspace?.sourceFiles ?? (!project && internal.seedSource ? internal.seedSource : sourceForDocument(workspace?.document ?? blankDocument(projectId, title)));
    if (workspace) validateDocument(workspace.document);
    try { validateSourceFiles(files); }
    catch (error) { throw new StoreError(400, `This project has unsupported source: ${String(error)} Choose a supported revision or import its document as a new project.`); }
    const id = crypto.randomUUID(), time = now();
    const statements = project ? [this.db.prepare('UPDATE projects SET active_session_id = ?, revision = ?, committed_revision = ?, working_revision = ?, mutation_id = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND revision = ? AND committed_revision IS ? AND active_session_id IS NULL AND execution_revoked_at IS NULL').bind(id, base, committed, promote ? base : input.workingState === 'discard' ? committed : working!.workingRevision, id, time, projectId, this.owner, project.revision, project.committed_revision)]
      : [this.db.prepare('INSERT INTO projects (id, owner_id, title, revision, mutation_id, active_session_id, context_json, updated_at, is_benchmark) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)').bind(projectId, this.owner, title, crypto.randomUUID(), id, JSON.stringify(context), time, input.benchmark === true ? 1 : 0)];
    if (promote) statements.push(this.db.prepare("INSERT INTO revisions (project_id, revision, document, source_files, label, created_at, kind, source_format) SELECT id, revision, ?, ?, 'Manual draft handoff', ?, 'manual', 'generated-v1' FROM projects WHERE id = ? AND active_session_id = ? AND mutation_id = ?").bind(JSON.stringify(workspace!.document), JSON.stringify(files), time, projectId, id, id));
    let result;
    const sourceHash=await hash(JSON.stringify(files));
    this.authorize();
    try { result = await tracked('save',this.owner,projectId,()=>this.db.batch([...statements,
      this.db.prepare("INSERT INTO composition_sessions (id, project_id, owner_id, started_at, request_key, status, version, lease_hash, lease_until, data, updated_at, retention_version) SELECT ?, id, owner_id, ?, ?, 'pending', 1, NULL, 0, ?, ?, 1 FROM projects WHERE id = ? AND owner_id = ? AND active_session_id = ?").bind(id, data.startedAt, requestKey, JSON.stringify(data), time, projectId, this.owner, id),
      this.db.prepare('INSERT INTO source_snapshots (session_id, revision, files, hash, created_at) SELECT id, 0, ?, ?, ? FROM composition_sessions WHERE id = ?').bind(JSON.stringify(files), sourceHash, time, id),
    ])); } catch (error) { const retry = await accepted(); if (retry) return retry; throw error; }
    if (result[0].meta.changes < 1) { const retry = await accepted(); if (retry) return retry; throw new StoreError(409, 'This project already has a composition session, or its revision changed.'); }
    const session = await this.get(id); await this.acceptedEvent(session, 'session-start'); return this.view(session);
  }
  async claim(id: string, supplied?: string, claimRequestId?: string) {
    // A caller keeps this random secret BEFORE sending the request. No token/secret is exposed in read views.
    if (claimRequestId !== undefined && (typeof claimRequestId !== 'string' || !/^[a-f0-9]{64}$/.test(claimRequestId))) throw new StoreError(400, 'Use a private random 32-byte hex claimRequestId, reused only for this claim request.');
    const s = await this.get(id);
    if (!isSessionOpen(s.status)) throw new StoreError(409, 'This session has ended.');
    const requestToken = claimRequestId === undefined ? undefined : await hash(JSON.stringify(['claim', this.owner, id, claimRequestId]));
    const requestHash = requestToken && await hash(requestToken);
    if (!supplied && requestHash === s.lease_hash) {
      if (s.lease_until <= Date.now()) throw new StoreError(409, 'This claim request expired. Start a new claim request.');
      await this.currentWriter(s);
      return { session: await this.view(s), claimToken: requestToken! };
    }
    if (s.lease_until > Date.now() && (!supplied || await hash(supplied) !== s.lease_hash)) throw new StoreError(409, 'Another agent holds this session.');
    const token = supplied && s.lease_hash === await hash(supplied) ? supplied : requestToken ?? crypto.randomUUID() + crypto.randomUUID();
    const tokenHash = await hash(token), time = now();
    this.authorize();
    const result = await this.db.batch([
      this.db.prepare(`UPDATE composition_sessions SET status = 'active', lease_hash = ?, lease_until = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ? AND status IN ('pending', 'active')
        AND EXISTS (SELECT 1 FROM projects p WHERE p.id = composition_sessions.project_id AND p.owner_id = ? AND p.execution_revoked_at IS NULL AND p.active_session_id = composition_sessions.id AND p.revision = COALESCE(json_extract(composition_sessions.data, '$.baseProjectRevision'), 0))`)
        .bind(tokenHash, Date.now() + leaseMs, time, id, s.version, this.owner),
      this.db.prepare("INSERT INTO session_events (session_id, at, event, source_revision, build_id, details) SELECT id, ?, 'claim', ?, ?, 'null' FROM composition_sessions WHERE id = ? AND version = ? AND lease_hash = ? AND updated_at = ? AND changes() = 1")
        .bind(time, s.value.sourceRevision, s.value.buildId, id, s.version + 1, tokenHash, time),
    ]);
    if (result[0].meta.changes < 1) {
      const accepted = await this.get(id);
      if (!supplied && requestHash === accepted.lease_hash && accepted.status === 'active' && accepted.lease_until > Date.now()) {
        await this.currentWriter(accepted);
        return { session: await this.view(accepted), claimToken: requestToken! };
      }
      throw new StoreError(409, 'Another claim arrived first.');
    }
    await this.notify(s.id, s.version + 1);
    await this.projects.maintain(s.project_id);
    return { session: await this.view(await this.get(id)), claimToken: token };
  }
  private async currentWriter(s: Session) {
    const current = await this.db.prepare(`SELECT id FROM projects WHERE id = ? AND owner_id = ? AND execution_revoked_at IS NULL AND active_session_id = ? AND revision = ?
      AND EXISTS (SELECT 1 FROM composition_sessions WHERE id = ? AND version = ? AND lease_hash = ? AND status = 'active' AND lease_until > ?)`)
      .bind(s.project_id, this.owner, s.id, s.value.baseProjectRevision ?? 0, s.id, s.version, s.lease_hash, Date.now()).first();
    if (!current) throw new StoreError(409, 'Session authority changed.');
  }
  async leased(id: string, token: string | undefined, version: unknown) {
    const s = await this.get(id);
    if (s.status !== 'active' || s.lease_until <= Date.now() || !token || await hash(token) !== s.lease_hash) throw new StoreError(423, 'A current session claim is required.');
    if (s.version !== positive(version)) throw new StoreError(409, 'Session changed. Read its current state before retrying.');
    s.value.operationId = crypto.randomUUID(); return s;
  }
  private async mutate(s: Session, extra: D1PreparedStatement[] = [], status = s.status, event = 'update', details: unknown = null) {
    // Every dependent statement is conditioned on this exact successful operation.
    this.authorize();
    const result = await this.db.batch([
      this.db.prepare('UPDATE composition_sessions SET data = ?, status = ?, version = version + 1, lease_until = ?, updated_at = ? WHERE id = ? AND version = ? AND lease_hash = ? AND lease_until > ? AND status = ? AND EXISTS (SELECT 1 FROM projects WHERE id = ? AND active_session_id = ? AND revision = ? AND owner_id = ? AND execution_revoked_at IS NULL)')
        .bind(JSON.stringify(s.value), status, isSessionOpen(status) ? Date.now() + leaseMs : 0, now(), s.id, s.version, s.lease_hash, Date.now(), 'active', s.project_id, s.id, s.value.baseProjectRevision ?? 0, this.owner), ...extra,
      this.db.prepare("INSERT INTO session_events (session_id, at, event, source_revision, build_id, details) SELECT id, ?, ?, ?, ?, ? FROM composition_sessions WHERE id = ? AND version = ? AND json_extract(data, '$.operationId') = ?").bind(now(), event, s.value.sourceRevision, s.value.buildId, JSON.stringify(details), s.id, s.version + 1, s.value.operationId!),
    ]);
    if (result[0].meta.changes < 1) throw new StoreError(409, 'Session, claim or project revision changed. Your draft remains saved.');
    await this.notify(s.id, s.version + 1, !isSessionOpen(status));
    await this.projects.maintain(s.project_id);
    return this.view(await this.get(s.id));
  }
  async event(s: Session, event: string, details: unknown = null) {
    if(event==='render-failure')operational({operation:'render',ownerId:this.owner,projectId:s.project_id,sessionId:s.id,failure:'executor-failure',outcome:'failed'});
    this.authorize();
    await this.db.prepare('INSERT INTO session_events (session_id, at, event, source_revision, build_id, details) VALUES (?, ?, ?, ?, ?, ?)').bind(s.id, now(), event, s.value.sourceRevision, s.value.buildId, JSON.stringify(redact(details))).run();
    await this.projects.maintain(s.project_id);
  }
  async events(s: Session) { return (await this.db.prepare('SELECT * FROM session_events WHERE session_id = ? ORDER BY id').bind(s.id).all<{details:string}>()).results.map(row => ({ ...row, details: JSON.stringify(redact(JSON.parse(row.details))) })); }
  async exportRun(s: Session) {
    const project = await this.projects.project(s.project_id);
    const session = await this.view(s);
    const events = (await this.events(s)).map((row: any) => ({ id: row.id, at: row.at, event: row.event, sourceRevision: row.source_revision, buildId: row.build_id, details: redact(JSON.parse(row.details)) }));
    const retainedSources = (await this.db.prepare('SELECT revision, files, hash, created_at FROM source_snapshots WHERE session_id = ? ORDER BY revision').bind(s.id).all<{revision:number;files:string;hash:string;created_at:string}>()).results.map(row => ({ revision: row.revision, files: JSON.parse(row.files) as Record<string,string>, hash: row.hash, createdAt: row.created_at }));
    const retainedBuilds = (await this.db.prepare('SELECT * FROM composition_builds WHERE session_id = ? ORDER BY created_at, id').bind(s.id).all<{id:string;source_revision:number;source_hash:string;document:string;document_hash:string;created_at:string}>()).results.map(row => ({ id: row.id, sourceRevision: row.source_revision, sourceHash: row.source_hash, documentHash: row.document_hash, document: JSON.parse(row.document), createdAt: row.created_at }));
    const finalSource = retainedSources.findLast(row => row.revision === s.value.sourceRevision) ?? null;
    const finalBuild = retainedBuilds.find(row => row.id === s.value.buildId) ?? null;
    const assetManifest = await this.projects.listAssets(s.project_id);
    const summary = !s.value.benchmark ? await this.db.prepare('SELECT * FROM session_summaries WHERE session_id = ?').bind(s.id).first<SummaryRow>() : null;
    return { format: 'eddy-agent-run', formatVersion: 1, exportedAt: now(),
      project: { id: project.id, title: project.title, currentRevision: project.revision }, session,
      request: session.request, projectContext: { projectBrief: session.projectBrief, hardConstraints: session.hardConstraints, brandContext: session.brandContext },
      metrics: summary && summary.event_count > events.length ? summaryMetrics({ ...summary, status: session.status }) : metrics(events, finalSource?.files ?? {}, session.status), events, retainedSources, retainedBuilds,
      finalSource, finalBuild, finalDocument: finalBuild?.document ?? null, assetManifest,
      host: null, model: null, tokenUsage: null, cost: null,
      retention: session.benchmark ? 'all intermediate sources and builds retained' : 'older intermediate sources and builds may have been pruned',
    };
  }
  async context(s: Session) {
    return { session: await this.view(s), contract, capabilities: capabilityIndex, source: await this.source(s), tools: ['session_status', 'read_context', 'read_source', 'write_source', 'build', 'preview_frame', 'get_text_layout', 'preview_playback', 'list_assets', 'list_speech_providers', 'generate_speech', 'extract_audio', 'analyze_media', 'transcribe_media', 'map_media_cues', 'query_capabilities', 'complete'].map(n => 'eddy_' + n) };
  }
  async capabilities(s: Session, query: string) { const result = queryCapabilities(query, documentDeclarations); await this.event(s, 'capability-query', { query }); return result; }
  sdk() { return documentTypes; }
  async source(s: Session, revision = s.value.sourceRevision): Promise<SourceSnapshot> {
    const row = await this.db.prepare('SELECT revision, files, hash FROM source_snapshots WHERE session_id = ? AND revision = ?').bind(s.id, positive(revision, true)).first<{ revision: number; files: string; hash: string }>();
    if (!row) throw new StoreError(404, 'Source revision not found.');
    return { ...row, files: JSON.parse(row.files) };
  }
  async sync(s: Session, input: unknown) {
    return tracked('save',this.owner,s.project_id,()=>this.syncAccepted(s,input));
  }
  private async syncAccepted(s: Session, input: unknown) {
    let files: Record<string, string>; try { files = validateSourceFiles(input); } catch (e) { throw new StoreError(400, String(e)); }
    const text = JSON.stringify(files), sourceHash = await hash(text), prior = await this.source(s);
    if (prior.hash === sourceHash) return this.view(s);
    s.value.sourceRevision++;
    const result = await this.mutate(s, [this.db.prepare("INSERT INTO source_snapshots (session_id, revision, files, hash, created_at) SELECT id, ?, ?, ?, ? FROM composition_sessions WHERE id = ? AND version = ? AND json_extract(data, '$.operationId') = ?").bind(s.value.sourceRevision, text, sourceHash, now(), s.id, s.version + 1, s.value.operationId!)], s.status, 'source-write', { sourceHash, bytes: text.length, changedFiles: Object.keys({ ...prior.files, ...files }).filter(k => prior.files[k] !== files[k]).length });
    return result;
  }
  async build(s: Session, input: { sourceHash: string; sourceRevision: number; document: unknown }, operationId?: string) {
    return tracked('build',this.owner,s.project_id,()=>this.buildAccepted(s,input,operationId));
  }
  private async buildAccepted(s: Session, input: { sourceHash: string; sourceRevision: number; document: unknown }, operationId?: string) {
    const source = await this.source(s);
    if (input.sourceRevision !== source.revision || input.sourceHash !== source.hash) throw new StoreError(409, 'The build uses stale source.');
    validateDocument(input.document);
    if (input.document.id !== s.project_id) throw new StoreError(400, 'Built document must keep this project ID.');
    const document = { ...input.document, sourceRevision: source.revision };
    await this.projects.verifyAssetReferences(document);
    const text = JSON.stringify(document); if (new TextEncoder().encode(text).length > 1_400_000) throw new StoreError(413, 'Built document exceeds 1.4 MB.');
    const id = operationId ?? crypto.randomUUID(), documentHash = await hash(text);
    if (operationId) {
      const accepted = await this.db.prepare('SELECT document_hash FROM composition_builds WHERE id = ? AND session_id = ?').bind(operationId, s.id).first<{ document_hash: string }>();
      if (accepted && accepted.document_hash !== documentHash) throw new StoreError(409, 'Accepted build identity changed.');
    }
    s.value.buildId = id; s.value.builtSourceRevision = source.revision;
    const session = await this.mutate(s, [this.db.prepare("INSERT OR IGNORE INTO composition_builds (id, session_id, source_revision, source_hash, document, document_hash, created_at) SELECT ?, id, ?, ?, ?, ?, ? FROM composition_sessions WHERE id = ? AND version = ? AND json_extract(data, '$.operationId') = ?").bind(id, source.revision, source.hash, text, documentHash, now(), s.id, s.version + 1, s.value.operationId!)], s.status, 'build-success', { sourceHash: source.hash, documentHash });
    await this.projects.maintain(s.project_id);
    return { session, build: await this.buildView(s.id, id) };
  }
  async buildView(sessionId: string, id: string): Promise<BuildView> {
    const row = await this.db.prepare('SELECT * FROM composition_builds WHERE id = ? AND session_id = ?').bind(id, sessionId).first<{ id: string; source_revision: number; source_hash: string; document_hash: string; document: string }>();
    if (!row) throw new StoreError(404, 'Build not found.');
    return { id: row.id, sourceRevision: row.source_revision, sourceHash: row.source_hash, documentHash: row.document_hash, document: JSON.parse(row.document) };
  }
  async preview(s: Session, input: { buildId: string; frame?: number; from?: number; to?: number }) {
    const terminal = ['completed', 'cancelled'].includes(s.status);
    if (input.buildId !== s.value.buildId || !terminal && s.value.builtSourceRevision !== s.value.sourceRevision) throw new StoreError(409, 'Preview the current build.');
    const build = await this.buildView(s.id, input.buildId);
    const frames = input.frame === undefined ? [input.from, input.to] : [input.frame];
    if (frames.some(f => !Number.isInteger(f) || Number(f) < 0 || Number(f) >= build.document.duration) || (input.frame === undefined && Number(input.to) <= Number(input.from))) throw new StoreError(400, 'Choose a valid frame or playback range.');
    this.authorize();
    const result = await this.db.prepare(`INSERT INTO session_events (session_id, at, event, source_revision, build_id, details)
      SELECT id, ?, ?, ?, ?, ? FROM composition_sessions
      WHERE id = ? AND version = ? AND ((? = 1 AND status IN ('completed', 'cancelled')) OR (lease_hash = ? AND lease_until > ? AND status = 'active'))
      AND json_extract(data, '$.buildId') = ? AND json_extract(data, '$.sourceRevision') = ?
      AND EXISTS (SELECT 1 FROM projects p WHERE p.id = composition_sessions.project_id AND p.owner_id = ? AND p.execution_revoked_at IS NULL AND (? = 1 OR (p.active_session_id = composition_sessions.id AND p.revision = COALESCE(json_extract(composition_sessions.data, '$.baseProjectRevision'), 0))))`)
      .bind(now(), input.frame === undefined ? 'preview-playback' : 'preview-frame', build.sourceRevision, build.id,
        JSON.stringify({ ...input, sourceHash: build.sourceHash, documentHash: build.documentHash }),
        s.id, s.version, terminal ? 1 : 0, s.lease_hash, Date.now(), build.id, s.value.sourceRevision, this.owner, terminal ? 1 : 0).run();
    if (result.meta.changes < 1) throw new StoreError(409, 'Session or build changed during inspection.');
    await this.projects.maintain(s.project_id);
    return this.view(s);
  }
  async completeRequest(id: string, token: string | undefined, expectedVersion: number) {
    try { return await this.complete(await this.leased(id, token, expectedVersion)); }
    catch (error) {
      if (error instanceof StoreError && [409, 423].includes(error.status) && (await this.get(id)).status === 'completed') return this.completed(id, token, expectedVersion);
      throw error;
    }
  }
  async completed(id: string, token: string | undefined, expectedVersion: number) {
    const s = await this.get(id);
    if (s.status !== 'completed' || !token || await hash(token) !== s.lease_hash) throw new StoreError(423, 'The original completion claim is required.');
    const built = await this.db.prepare("SELECT id FROM browser_operations WHERE id = ? AND session_id = ? AND owner_id = ? AND status = 'done' AND json_extract(authority, '$.version') = ? AND json_extract(authority, '$.lease') = ?").bind(s.value.buildId, id, this.owner, expectedVersion, s.lease_hash).first();
    if (expectedVersion !== s.version - 1 && !(expectedVersion === s.version - 2 && built)) throw new StoreError(409, 'This is not the accepted completion request.');
    return this.view(s);
  }
  async complete(s: Session) {
    const d = s.value;
    if (!d.buildId || d.builtSourceRevision !== d.sourceRevision) throw new StoreError(409, 'The publish operation requires a build of the latest source.');
    const build = await this.buildView(s.id, d.buildId), source = await this.source(s);
    if (build.sourceHash !== source.hash) throw new StoreError(409, 'Source/build mismatch.');
    if (await this.db.prepare("SELECT id FROM session_events WHERE session_id = ? AND build_id = ? AND event = 'render-failure' LIMIT 1").bind(s.id, build.id).first()) throw new StoreError(422, 'This build failed to render. Fix the source or asset and rebuild before completing.');
    try { checkHardConstraints(build.document, d.hardConstraints); } catch (e) { throw new StoreError(422, String(e)); }
    await this.projects.verifyAssetReferences(build.document);
    const version = s.version + 1, time = now(), base = d.baseProjectRevision ?? 0;
    const baselineRevision = d.committedBaselineRevision === undefined ? base : d.committedBaselineRevision;
    const baseline=baselineRevision ? (await this.projects.load(s.project_id,baselineRevision)).sourceFiles ?? {} : {};
    const context = { projectBrief: d.projectBrief, hardConstraints: d.hardConstraints, brandContext: d.brandContext };
    try { return await this.mutate(s, [
      this.db.prepare("UPDATE projects SET revision = revision + 1, committed_revision = revision + 1, working_revision = CASE WHEN ? THEN working_revision ELSE revision + 1 END, title = ?, mutation_id = ?, context_json = ?, updated_at = ?, active_session_id = NULL WHERE id = ? AND revision = ? AND active_session_id = ? AND EXISTS (SELECT 1 FROM composition_sessions WHERE id = ? AND version = ? AND status = ? AND json_extract(data, '$.operationId') = ?)").bind(d.preserveWorking ? 1 : 0, build.document.name, d.operationId!, JSON.stringify(context), time, s.project_id, base, s.id, s.id, version, 'completed', d.operationId!),
      this.db.prepare("INSERT INTO revisions (project_id, revision, document, source_files, label, created_at, kind, document_build_id, source_session_id, source_revision) SELECT id, revision, ?, ?, ?, ?, 'agent', ?, ?, ? FROM projects WHERE id = ? AND mutation_id = ? AND revision = ?").bind(JSON.stringify(build.document), JSON.stringify(source.files), 'Composition session ' + s.id, time, build.id, s.id, source.revision, s.project_id, d.operationId!, base + 1),
    ], 'completed', 'complete', { projectRevision: base + 1, elapsedMs: Date.now() - Date.parse(d.startedAt), finalSourceBytes: new TextEncoder().encode(JSON.stringify(source.files)).length,changedFiles:Object.keys({...baseline,...source.files}).filter(k=>baseline[k]!==source.files[k]).length,sourceBytesDelta:new TextEncoder().encode(JSON.stringify(source.files)).length-new TextEncoder().encode(JSON.stringify(baseline)).length });
    } catch (error) {
      if (error instanceof StoreError && error.status === 409) {
        const accepted = await this.get(s.id);
        if (accepted.status === 'completed' && accepted.version === s.version + 1 && accepted.lease_hash === s.lease_hash && accepted.value.buildId === d.buildId) return this.view(accepted);
      }
      throw error;
    }
  }
  async cancel(id: string, version: number) {
    const s = await this.get(id);
    if (s.status === 'cancelled') return this.view(s);
    if (!isSessionOpen(s.status)) throw new StoreError(409, 'This session has ended.');
    if (s.version !== positive(version)) throw new StoreError(409, 'Session changed.');
    let result;
    this.authorize();
    try { result = await this.db.batch([
      this.db.prepare(`UPDATE composition_sessions SET status = 'cancelled', version = version + 1, lease_hash = NULL, lease_until = 0, updated_at = ? WHERE id = ? AND version = ? AND status IN ('pending', 'active')
        AND EXISTS (SELECT 1 FROM projects p WHERE p.id = composition_sessions.project_id AND p.owner_id = ? AND p.execution_revoked_at IS NULL AND p.active_session_id = composition_sessions.id AND p.revision = COALESCE(json_extract(composition_sessions.data, '$.baseProjectRevision'), 0))`).bind(now(), id, version, this.owner),
      this.db.prepare("UPDATE projects SET active_session_id = NULL WHERE id = ? AND active_session_id = ? AND EXISTS (SELECT 1 FROM composition_sessions WHERE id = ? AND version = ? AND status = 'cancelled')").bind(s.project_id, id, id, version + 1),
    ]); } catch (error) {
      const accepted = await this.get(id);
      if (accepted.status !== 'cancelled') throw error;
    }
    if (result && result[0].meta.changes < 1) {
      const accepted = await this.get(id);
      if (accepted.status === 'cancelled') return this.view(accepted);
      throw new StoreError(409, 'Session authority changed.');
    }
    await this.notify(s.id, version + 1, true);
    await this.acceptedEvent(s, 'cancel', { elapsedMs: Date.now() - Date.parse(s.value.startedAt) }); return this.view(await this.get(id));
  }
}
