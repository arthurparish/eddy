import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { ProjectStore, StoreError } from './projectStore';
import { validateAudioExtraction } from './audioExtraction';
import { validateDocument } from './validation';
import { CompositionSessionStore, hash } from './sessionStore';
import { storageDb } from './storageDb';
import { failureClass, operational, tracked } from './operational';
import { BrowserActivity } from './browserActivity';
import { validateMediaAnalysis } from './mediaAnalysis';
import { validateTranscription } from './speechTranscription';
import { textLayoutElements, validateTextMeasurements } from '../src/shared/textLayout';

export const executorTiming = { observationMs: 10_000, leaseMs: 30_000, deadlineMs: 180_000, attempts: 3, waitObservations: 6 };
type Kind = 'build' | 'inspect' | 'analyze';
type Authority = { projectId: string; revision: number; mutation: string; version: number; status: string; lease: string | null; sourceRevision: number; sourceHash: string; buildId: string | null; documentHash: string | null; readOnly: boolean };
type Row = { id: string; session_id: string; owner_id: string; kind: Kind; payload: string; status: string; result: string | null; expires_at: number; authority: string | null; executor_id: string | null; attempt: string | null; lease_until: number; attempts: number; cleaned: number };
export const transportTiming = { retentionMs: 86_400_000, frameBytes: 9_000_000, controlBytes: 16_384 };
type Image = { frame: number; key: string; hash: string; bytes: number; mimeType: 'image/png' };
const signal = (owner: string, session: string, id = '') => `executor-signals/${encodeURIComponent(owner)}/${session}/${id}`;
const outcomeKey = (owner: string, id: string) => `executor-outcomes/${encodeURIComponent(owner)}/${id}`;
const imageKey = (id: string, attempt: string, index: number) => `browser-operations/${id}/${attempt}/${index}`;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const digest = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))].map(b => b.toString(16).padStart(2, '0')).join('');

// Evaluated inside each CAS, including AFTER any asynchronous PNG upload. No read/check/write authority gap.
const valid = `EXISTS (SELECT 1 FROM composition_sessions s JOIN projects p ON p.id = s.project_id
 JOIN source_snapshots src ON src.session_id = s.id AND src.revision = json_extract(browser_operations.authority, '$.sourceRevision')
 WHERE s.id = browser_operations.session_id AND p.id = json_extract(browser_operations.authority, '$.projectId') AND p.owner_id = browser_operations.owner_id AND p.execution_revoked_at IS NULL
 AND s.version = json_extract(browser_operations.authority, '$.version') AND s.status = json_extract(browser_operations.authority, '$.status')
 AND (json_extract(browser_operations.authority, '$.readOnly') = 1 OR json_extract(s.data, '$.sourceRevision') = src.revision) AND src.hash = json_extract(browser_operations.authority, '$.sourceHash')
 AND (json_extract(browser_operations.authority, '$.buildId') IS NULL OR EXISTS (SELECT 1 FROM composition_builds b WHERE b.id = json_extract(browser_operations.authority, '$.buildId') AND b.session_id = s.id AND (browser_operations.kind IN ('build','analyze') OR b.source_hash = src.hash) AND b.document_hash = json_extract(browser_operations.authority, '$.documentHash')))
 AND (json_extract(browser_operations.authority, '$.readOnly') = 1 OR
 (s.status = 'active' AND s.lease_hash = json_extract(browser_operations.authority, '$.lease') AND s.lease_until > ?
 AND p.active_session_id = s.id AND p.revision = json_extract(browser_operations.authority, '$.revision') AND p.mutation_id = json_extract(browser_operations.authority, '$.mutation')
 AND COALESCE(json_extract(s.data, '$.baseProjectRevision'), 0) = p.revision
 AND json_extract(s.data, '$.buildId') IS json_extract(browser_operations.authority, '$.buildId'))))`;

export class BrowserOperations {
  constructor(private db: D1Database, private bucket: R2Bucket, private owner: string, private now = Date.now, private sleep = pause, private activityNow = Date.now, private authorize = () => {}) {this.db=storageDb(db);}

  // Wake hints contain no source, build or claim credentials. Every dispatch still passes the D1 authority CAS.
  async observe(sessionId: string) {
    const wakeOptions = { prefix: signal(this.owner, sessionId), limit: 20, include: ['customMetadata'] };
    const [signals, state] = await Promise.all([
      this.bucket.list(wakeOptions),
      this.bucket.head(`executor-state/${encodeURIComponent(this.owner)}/${sessionId}`),
    ]);
    return { operations: signals.objects.filter(object => Number(object.customMetadata?.availableAfter ?? 0) <= this.now()).map(object => object.key.split('/').at(-1)!), version: state?.etag ?? null };
  }

  async create(sessionId: string, kind: Kind, payload: any, readOnly = false) {
    const current = await this.db.prepare(`SELECT s.version, s.status, s.lease_hash, s.lease_until, s.data, p.id project_id, p.revision, p.mutation_id, p.active_session_id,
      src.hash source_hash, src.revision source_revision, b.document_hash FROM composition_sessions s JOIN projects p ON p.id = s.project_id
      LEFT JOIN composition_builds b ON b.id = json_extract(s.data, '$.buildId') AND b.session_id = s.id
      JOIN source_snapshots src ON src.session_id = s.id AND src.revision = CASE WHEN ? = 1 THEN b.source_revision ELSE json_extract(s.data, '$.sourceRevision') END WHERE s.id = ? AND p.owner_id = ? AND p.execution_revoked_at IS NULL`).bind(readOnly ? 1 : 0, sessionId, this.owner).first<any>();
    if (!current) throw new StoreError(404, 'Composition session not found.');
    const data = JSON.parse(current.data);
    if (readOnly ? kind !== 'inspect' || !['completed', 'cancelled'].includes(current.status) : current.status !== 'active' || current.lease_until <= this.now() || current.active_session_id !== sessionId || current.revision !== (data.baseProjectRevision ?? 0)) throw new StoreError(409, 'Writer conflict: this operation is no longer current.');
    if (kind === 'inspect' && (payload.buildId !== data.buildId || payload.sourceHash !== current.source_hash || payload.documentHash !== current.document_hash || await hash(JSON.stringify(payload.document)) !== current.document_hash)) throw new StoreError(409, 'Inspection identity changed.');
    if (kind === 'build' && await hash(JSON.stringify(payload.files)) !== current.source_hash) throw new StoreError(409, 'Source changed.');
    const authority: Authority = { projectId: current.project_id, revision: current.revision, mutation: current.mutation_id, version: current.version, status: current.status, lease: readOnly ? null : current.lease_hash, sourceRevision: current.source_revision, sourceHash: current.source_hash, buildId: data.buildId, documentHash: current.document_hash, readOnly };
    // The request identity survives caller retries, including lost create/complete acknowledgements.
    const inputHash = await hash(JSON.stringify(payload));
    const descriptor = kind === 'analyze' ? payload : kind === 'build' ? { sourceRevision: current.source_revision, sourceHash: current.source_hash, sdkHash: await hash(payload.sdk) }
      : { frames: payload.frames, buildId: payload.buildId, sourceHash: payload.sourceHash, documentHash: payload.documentHash, ...(payload.task === 'text-layout' ? { task: payload.task, elementIds: payload.elementIds } : {}) };
    if (kind === 'inspect' && (!Array.isArray(payload.frames) || !payload.frames.length || payload.frames.length > 12 || payload.frames.some((f: number) => !Number.isInteger(f) || f < 0 || f >= payload.document.duration))) throw new StoreError(400, 'Choose 1–12 frames inside this composition.');
    if (kind === 'inspect' && payload.task === 'text-layout') {
      try { if (payload.frames.length !== 1) throw new Error('Text layout takes one frame.'); textLayoutElements(payload.document, payload.frames[0], payload.elementIds); }
      catch (error) { throw new StoreError(400, String(error)); }
    }
    let id = await hash(JSON.stringify([this.owner, sessionId, kind, authority, inputHash]));
    if ((kind === 'inspect' || kind === 'analyze') && await this.db.prepare("SELECT id FROM browser_operations WHERE id = ? AND status = 'done' AND json_extract(result, '$.releaseAfter') <= ?").bind(id, this.now()).first()) {
      // Explicit reads after the delivery window get fresh output; saved executor IDs still reconcile the old receipt.
      const window = Math.floor(this.now() / transportTiming.retentionMs);
      // A delivery can straddle two day boundaries (24 hours plus the request deadline). Reuse its receipt across them.
      const candidates = await Promise.all([0, 1, 2].map(offset => hash(JSON.stringify([id, kind === 'inspect' ? 'inspection-delivery' : 'analysis-delivery', window - offset]))));
      const prior = await this.db.prepare('SELECT id FROM browser_operations WHERE id IN (?, ?, ?) AND expires_at + ? > ? ORDER BY expires_at DESC LIMIT 1').bind(...candidates, transportTiming.retentionMs, this.now()).first<{ id: string }>();
      id = prior?.id ?? candidates[0];
    }
    if (kind === 'analyze' && payload.task === 'transcribe') {
      // A completed provider outage/partial result must not prevent recovery on the next identical request.
      for (;;) {
        const previous = await this.db.prepare("SELECT result FROM browser_operations WHERE id = ? AND status = 'done'").bind(id).first<{ result: string }>();
        if (!previous || !['provider-unavailable', 'partial', 'failed'].includes(JSON.parse(previous.result).analysis?.status)) break;
        id = await hash(JSON.stringify([id, 'speech-retry']));
      }
    }
    // An operation that expired or used up its executors is over; asking again starts a fresh one.
    for (;;) {
      const previous = await this.db.prepare('SELECT status, expires_at, attempts, lease_until FROM browser_operations WHERE id = ?').bind(id).first<{ status: string; expires_at: number; attempts: number; lease_until: number | null }>();
      if (!previous || ['done', 'failed'].includes(previous.status)) break;
      const spent = previous.attempts >= executorTiming.attempts && (previous.lease_until ?? 0) <= this.now();
      if (previous.status !== 'interrupted' && previous.expires_at > this.now() && !spent) break;
      id = await hash(JSON.stringify([id, 'retry']));
    }
    this.authorize();
    await tracked('browser-operation',this.owner,current.project_id,()=>this.db.prepare(`INSERT OR IGNORE INTO browser_operations (id, session_id, owner_id, kind, payload, status, expires_at, authority)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`).bind(id, sessionId, this.owner, kind, JSON.stringify({ transportVersion: 1, inputHash, createdAt: this.now(), ...descriptor }), this.now() + executorTiming.deadlineMs, JSON.stringify(authority)).run());
    const row = await this.row(sessionId, id);
    if (!['done', 'failed', 'interrupted'].includes(row.status) && row.expires_at > this.now()) await this.bucket.put(signal(this.owner, sessionId, id), '', { customMetadata: { availableAfter: String(row.status === 'claimed' ? row.lease_until : 0), expiresAt: String(row.expires_at + transportTiming.retentionMs) } }).catch(() => {});
    return id;
  }

  private async payload(row: Row) {
    const input = JSON.parse(row.payload);
    if (input.transportVersion !== 1) return input; // In-flight pre-upgrade requests retain their identity.
    if (row.kind === 'analyze') return input;
    if (row.kind === 'build') {
      const source = await this.db.prepare('SELECT files, hash FROM source_snapshots WHERE session_id = ? AND revision = ?').bind(row.session_id, input.sourceRevision).first<{ files: string; hash: string }>();
      const sdk = new CompositionSessionStore(this.db, this.bucket, this.owner).sdk();
      if (!source || source.hash !== input.sourceHash || await hash(sdk) !== input.sdkHash) throw new StoreError(409, 'Build input unavailable or SDK changed.');
      return { files: JSON.parse(source.files), sdk };
    }
    const build = await this.db.prepare('SELECT document, document_hash, source_hash FROM composition_builds WHERE id = ? AND session_id = ?').bind(input.buildId, row.session_id).first<{ document: string; document_hash: string; source_hash: string }>();
    if (!build || build.document_hash !== input.documentHash || build.source_hash !== input.sourceHash) throw new StoreError(409, 'Inspection input unavailable or changed.');
    return { ...input, document: JSON.parse(build.document) };
  }

  private async row(sessionId: string, id: string, payload = false) {
    const row = await this.db.prepare(`SELECT o.id, o.session_id, o.owner_id, o.kind, o.status, o.result, o.expires_at, o.authority, o.executor_id, o.attempt, o.lease_until, o.attempts, o.cleaned${payload ? ', o.payload' : ''} FROM browser_operations o JOIN composition_sessions s ON s.id = o.session_id JOIN projects p ON p.id = s.project_id
      WHERE o.id = ? AND o.session_id = ? AND o.owner_id = ? AND p.owner_id = o.owner_id AND p.execution_revoked_at IS NULL AND (SELECT mutations_enabled FROM store_maintenance WHERE id = 1) = 1`).bind(id, sessionId, this.owner).first<Row>();
    if (!row) throw new StoreError(404, 'Browser operation not found.');
    return row;
  }

  async reconcile(sessionId: string, id: string, executorId?: string, attempt?: string) {
    const row = await this.row(sessionId, id);
    if (['done', 'failed', 'interrupted'].includes(row.status)) return { id, status: row.status, result: row.result ? JSON.parse(row.result) : null };
    const live = await this.db.prepare(`SELECT id FROM browser_operations WHERE id = ? AND expires_at > ? AND ${valid}`).bind(id, this.now(), this.now()).first();
    if (!live) { await this.bucket.delete(signal(this.owner, sessionId, id)).catch(() => {}); return { id, status: 'interrupted' }; }
    if (row.status === 'claimed' && row.lease_until > this.now()) {
      if (executorId === row.executor_id && attempt === row.attempt) return { id, status: 'working', attempt, leaseUntil: row.lease_until, deadlineAt: row.expires_at, kind: row.kind, payload: await this.payload(await this.row(sessionId, id, true)) };
      return { id, status: executorId ? 'connection lost' : 'working' };
    }
    if (row.attempts >= executorTiming.attempts) await this.bucket.delete(signal(this.owner, sessionId, id)).catch(() => {});
    return { id, status: row.attempts >= executorTiming.attempts ? 'interrupted' : row.status === 'claimed' ? 'connection lost' : 'waiting for browser' };
  }

  async claim(sessionId: string, id: string, input: { executorId: string; capabilities: Kind[]; available: boolean }) {
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(input?.executorId) || input.available !== true || !Array.isArray(input.capabilities) || input.capabilities.some(k => !['build', 'inspect', 'analyze'].includes(k))) throw new StoreError(400, 'A responsive, available executor with tested capabilities is required.');
    const attempt = crypto.randomUUID(), time = this.now();
    this.authorize();
    const changed = await this.db.prepare(`UPDATE browser_operations SET status = 'claimed', executor_id = ?, attempt = ?, attempts = attempts + 1, lease_until = MIN(expires_at, ?)
      WHERE id = ? AND session_id = ? AND owner_id = ? AND kind IN (${input.capabilities.map(() => '?').join(',') || 'NULL'})
      AND (status = 'pending' OR (status = 'claimed' AND lease_until <= ?)) AND expires_at > ? AND attempts < ? AND ${valid}
      AND NOT EXISTS (SELECT 1 FROM browser_operations busy WHERE busy.owner_id = browser_operations.owner_id AND busy.session_id = browser_operations.session_id AND busy.executor_id = ? AND busy.status = 'claimed' AND busy.lease_until > ? AND busy.expires_at > ?)`)
      .bind(input.executorId, attempt, time + executorTiming.leaseMs, id, sessionId, this.owner, ...input.capabilities, time, time, executorTiming.attempts, time, input.executorId, time, time).run();
    if (changed.meta.changes < 1) return this.reconcile(sessionId, id);
    const row = await this.row(sessionId, id, true);
    await this.bucket.put(signal(this.owner, sessionId, id), '', { customMetadata: { availableAfter: String(row.lease_until), expiresAt: String(row.expires_at + transportTiming.retentionMs) } }).catch(() => {});
    return { id, status: 'working', attempt, leaseUntil: row.lease_until, deadlineAt: row.expires_at, kind: row.kind, payload: await this.payload(row) };
  }

  async renew(sessionId: string, id: string, executorId: string, attempt: string) {
    const time = this.now();
    this.authorize();
    const changed = await this.db.prepare(`UPDATE browser_operations SET lease_until = MIN(expires_at, ?) WHERE id = ? AND session_id = ? AND owner_id = ?
      AND status = 'claimed' AND executor_id = ? AND attempt = ? AND lease_until > ? AND expires_at > ? AND ${valid}`)
      .bind(time + executorTiming.leaseMs, id, sessionId, this.owner, executorId, attempt, time, time, time).run();
    if (!changed.meta.changes) throw new StoreError(409, 'Assignment expired or authority changed. Reconcile before retrying.');
    const row = await this.row(sessionId, id), leaseUntil = Math.min(time + executorTiming.leaseMs, row.expires_at);
    await this.bucket.put(signal(this.owner, sessionId, id), '', { customMetadata: { availableAfter: String(leaseUntil), expiresAt: String(row.expires_at + transportTiming.retentionMs) } }).catch(() => {});
    return { status: 'working', leaseUntil };
  }

  async upload(sessionId: string, id: string, index: number, executorId: string, attempt: string, read: (signal: AbortSignal) => Promise<Uint8Array>) {
    const row = await this.row(sessionId, id, true), frames = JSON.parse(row.payload).frames;
    if (row.kind !== 'inspect' || !Number.isInteger(index) || index < 0 || index >= frames.length) throw new StoreError(400, 'Invalid inspection frame index.');
    const time = this.now();
    this.authorize();
    const producer = await BrowserActivity.acquire(this.db, this.bucket, id, this.owner,
      `session_id = ? AND active_uploads = 0 AND status = 'claimed' AND executor_id = ? AND attempt = ? AND lease_until > ? AND expires_at > ? AND ${valid}`,
      [sessionId, executorId, attempt, time, time, time], this.activityNow);
    let transfer:string|undefined;
    try {
      producer.check();
      const bytes = await read(producer.signal);
      this.authorize();
      producer.check();
      if (bytes.length < 8 || bytes.length > transportTiming.frameBytes || ![137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b)) throw new StoreError(400, 'Browser inspection returned invalid PNG data.');
      const key = imageKey(id, `${attempt}/${crypto.randomUUID()}`, index), checksum = await digest(bytes);
      this.authorize();
      transfer=crypto.randomUUID();
      await this.db.prepare("INSERT INTO asset_transfers (id,project_id,owner_id,key,state,active,created_at,reserved_bytes,operation_id) VALUES (?,?,?,?,'staging',1,?,?,?)").bind(transfer,JSON.parse(row.authority!).projectId,this.owner,key,new Date(this.now()).toISOString(),bytes.length,id).run();
      this.authorize();
      await producer.write(key, bytes, { httpMetadata: { contentType: 'image/png' }, customMetadata: { owner: this.owner, session: sessionId, operation: id, attempt, index: String(index), hash: checksum } });
      producer.check();
      const live = await this.db.prepare(`SELECT id FROM browser_operations WHERE id = ? AND status = 'claimed' AND executor_id = ? AND attempt = ? AND lease_until > ? AND expires_at > ? AND ${valid}`).bind(id, executorId, attempt, this.now(), this.now(), this.now()).first();
      if (!live) throw new StoreError(409, 'Operation authority changed during upload.');
      producer.check();
      this.authorize();
      await this.db.prepare("UPDATE asset_transfers SET state='transport',active=0 WHERE id=?").bind(transfer).run();
      producer.check();
      operational({operation:'browser-operation',ownerId:this.owner,projectId:JSON.parse(row.authority!).projectId,sessionId,bytes:bytes.length,outcome:'accepted'});
      return { frame: frames[index], mimeType: 'image/png', key, hash: checksum, bytes: bytes.length } satisfies Image;
    } catch(error) {
      const failure=failureClass(error);operational({operation:failure==='quota-rejection'?'quota':'browser-operation',ownerId:this.owner,projectId:JSON.parse(row.authority!).projectId,sessionId,failure,outcome:'failed'});throw error;
    } finally {
      if (await producer.release() && transfer) await this.db.prepare("UPDATE asset_transfers SET state='failed',active=0 WHERE id=? AND state='staging'").bind(transfer).run().catch(()=>{});
    }
  }

  async submit(sessionId: string, id: string, value: any) {
    const row = await this.row(sessionId, id, true);
    if (value?.executorId !== row.executor_id || value?.attempt !== row.attempt) throw new StoreError(409, 'Stale executor assignment.');
    if (row.status === 'done' || row.status === 'failed') {
      if (row.cleaned === 0 && row.expires_at + transportTiming.retentionMs > this.now()) await this.bucket.put(outcomeKey(this.owner, id), '', { customMetadata: { expiresAt: String(row.expires_at + transportTiming.retentionMs) } }).catch(() => {});
      await this.bucket.delete(signal(this.owner, sessionId, id)).catch(() => {});
      return { recorded: true, status: row.status };
    } // Lost acknowledgement: never process the payload twice.
    if (row.status !== 'claimed' || row.expires_at <= this.now() || row.lease_until <= this.now()) throw new StoreError(409, 'Browser assignment expired.');
    let result: any, status = 'done', build: { document: string; hash: string; authority: Authority } | undefined;
    if (typeof value.error === 'string') { result = { error: value.error.slice(0, 1000) }; status = 'failed'; }
    else if (row.kind === 'build') {
      // The authored source produced this document. Rejecting it is a build failure the author must see and fix;
      // answering with an HTTP error made executors retry the submit until their lease lapsed, hiding the reason.
      const authority = JSON.parse(row.authority!) as Authority;
      const document = value.document && typeof value.document === 'object' ? JSON.stringify({ ...value.document, sourceRevision: authority.sourceRevision }) : '';
      const rejection = !document ? 'The source produced no document.' : (() => {
        try { validateDocument(value.document); } catch (error) { return `Built document is invalid: ${String(error instanceof Error ? error.message : error).replace(/^Error: /, '')}`; }
        if (value.document.id !== authority.projectId) return `Built document id must be the project id "${authority.projectId}", but the source set "${String(value.document.id).slice(0, 80)}".`;
        if (new TextEncoder().encode(document).length > 1_400_000) return 'Built document exceeds 1.4 MB.';
        return null;
      })();
      if (rejection) { result = { error: rejection.slice(0, 1000) }; status = 'failed'; }
      else {
        build = { document, hash: await hash(document), authority };
        result = { buildId: id, documentHash: build.hash };
      }
    } else if (row.kind === 'analyze') {
      const payload = JSON.parse(row.payload), authority = JSON.parse(row.authority!);
      const asset = await this.bucket.head(`${authority.projectId}/${payload.asset.id}`);
      if (!asset || asset.etag !== payload.asset.identity) throw new StoreError(409, 'Media changed before analysis acceptance.');
      const analysis = payload.task === 'extract-audio' ? await validateAudioExtraction(value.analysis,payload,new ProjectStore(this.db,this.bucket,this.owner,this.authorize),authority.projectId)
        : payload.task === 'transcribe' ? validateTranscription(value.analysis,payload) : validateMediaAnalysis(value.analysis,payload);
      result = { analysis, releaseAfter: row.expires_at + transportTiming.retentionMs };
    } else if (row.kind === 'inspect' && JSON.parse(row.payload).task === 'text-layout') {
      try { result = { measurements: validateTextMeasurements(value.measurements, JSON.parse(row.payload).elementIds), releaseAfter: row.expires_at + transportTiming.retentionMs }; }
      catch (error) { result = { error: `Text layout measurement was invalid: ${String(error instanceof Error ? error.message : error).slice(0, 900)}` }; status = 'failed'; }
    } else {
      const frames = JSON.parse(row.payload).frames as number[], images = value.images as Image[];
      if (!Array.isArray(images) || images.length !== frames.length || images.some((image, index) => image?.frame !== frames[index] || image.mimeType !== 'image/png' || typeof image.key !== 'string' || !image.key.startsWith(`browser-operations/${id}/${row.attempt}/`) || !image.key.endsWith(`/${index}`) || typeof image.hash !== 'string')) throw new StoreError(400, 'Browser inspection returned invalid PNG frame references.');
      const stored: Image[] = [];
      for (const [index, image] of images.entries()) {
        const object = await this.bucket.head(image.key);
        if (!object) throw new StoreError(503, 'Inspection transport object unavailable.');
        if (object.size !== image.bytes || object.customMetadata?.hash !== image.hash || object.customMetadata?.owner !== this.owner || object.customMetadata?.operation !== id || object.customMetadata?.attempt !== row.attempt || object.customMetadata?.index !== String(index)) throw new StoreError(409, 'Inspection transport identity changed.');
        stored.push({ frame: image.frame, mimeType: image.mimeType, key: image.key, hash: image.hash, bytes: image.bytes });
      }
      result = { images: stored, releaseAfter: row.expires_at + transportTiming.retentionMs };
    }
    const time = this.now();
    result = { ...result, acceptedAt: time, outcomeHash: await hash(JSON.stringify(result)) };
    const receipt = JSON.stringify(result);
    const accept = this.db.prepare(`UPDATE browser_operations SET status = ?, result = ? WHERE id = ? AND owner_id = ? AND session_id = ?
      AND status = 'claimed' AND attempt = ? AND executor_id = ? AND lease_until > ? AND expires_at > ? AND ${valid}`)
      .bind(status, receipt, id, this.owner, sessionId, row.attempt, row.executor_id, time, time, time);
    // Accepted build bytes go directly to the existing authoritative build store in the same transaction.
    this.authorize();
    const changed = await tracked(row.kind==='build'?'build':'render',this.owner,JSON.parse(row.authority!).projectId,async()=>build ? (await this.db.batch([accept, this.db.prepare(`INSERT OR IGNORE INTO composition_builds (id, session_id, source_revision, source_hash, document, document_hash, created_at)
      SELECT id, session_id, ?, ?, ?, ?, ? FROM browser_operations WHERE id = ? AND status = 'done' AND result = ?`)
      .bind(build.authority.sourceRevision, build.authority.sourceHash, build.document, build.hash, new Date(time).toISOString(), id, receipt)]))[0] : await accept.run());
    if(status==='failed')operational({operation:row.kind==='build'?'build':'render',ownerId:this.owner,projectId:JSON.parse(row.authority!).projectId,sessionId,failure:'executor-failure',outcome:'failed'});
    if (!changed.meta.changes) {
      const actual = await this.row(sessionId, id);
      if (actual.attempt !== row.attempt || !['done', 'failed'].includes(actual.status)) throw new StoreError(409, 'Operation authority changed before result acceptance.');
      status = actual.status;
    }
    await this.bucket.put(outcomeKey(this.owner, id), '', { customMetadata: { expiresAt: String(row.expires_at + transportTiming.retentionMs) } }).catch(() => {});
    await this.bucket.delete(signal(this.owner, sessionId, id)).catch(() => {});
    return { recorded: true, status };
  }

  async result(sessionId: string, id: string) {
    const row = await this.row(sessionId, id, true);
    if (row.status !== 'done') throw new StoreError(row.status === 'failed' ? 422 : 409, row.result ? JSON.parse(row.result).error : 'Operation has no accepted result.');
    const result = JSON.parse(row.result!);
    if (row.kind === 'build' && result.buildId) {
      const build = await this.db.prepare('SELECT document, document_hash FROM composition_builds WHERE id = ? AND session_id = ?').bind(result.buildId, sessionId).first<{ document: string; document_hash: string }>();
      if (!build || build.document_hash !== result.documentHash) throw new StoreError(503, 'Accepted build unavailable. Its receipt remains retained.');
      return { document: JSON.parse(build.document) };
    }
    if ((row.kind === 'inspect' || row.kind === 'analyze') && (result.releasedAt || result.releaseAfter && result.releaseAfter <= this.now())) throw new StoreError(410, `${row.kind === 'inspect' ? 'Inspection' : 'Analysis'} transport expired; its provenance receipt remains retained.`);
    return result;
  }

  async wait(id: string, sessionId: string) {
    // Fixed observation budget, R2 hints only. Waiting never polls D1 and never destroys the saved request.
    for (let n = 0; n < executorTiming.waitObservations; n++) {
      if (await this.bucket.head(outcomeKey(this.owner, id))) return this.result(sessionId, id);
      await this.sleep(executorTiming.observationMs);
    }
    // Reconcile once even if the successful D1 write lost its R2 notification.
    const current = await this.reconcile(sessionId, id);
    if (current.status === 'done') return this.result(sessionId, id);
    if (current.status === 'failed') throw new StoreError(422, current.result?.error);
    // An operation no executor ever claimed was not interrupted by losses; say what actually happened.
    const unclaimed = current.status === 'interrupted' && !(await this.db.prepare('SELECT attempts FROM browser_operations WHERE id = ?').bind(id).first<{ attempts: number }>())?.attempts;
    const progress: Record<string, string> = {
      'waiting for browser': 'is queued and no browser executor has picked it up yet. A browser executor is an open Eddy page: in the Claude artifact, the Eddy page itself (it may be hidden); locally, a project tab or the headless executor that npm start runs',
      'working': 'is still running in a browser executor',
      'connection lost': 'lost its browser executor before finishing; another executor can take it over',
      'interrupted': unclaimed ? 'expired before any browser executor picked it up, so no Eddy page was running builds; calling the tool again starts a fresh attempt' : 'was interrupted after repeated executor losses; calling the tool again starts a fresh attempt',
    };
    throw new StoreError(503, `Browser operation ${id} ${progress[current.status] ?? `is ${current.status}`}. Call the same tool again with the same arguments to keep waiting for this result; the saved source is unchanged, so do not rewrite it because of this message.`);
  }

  async inspectionResponse(sessionId: string, id: string, rpcId: string | number, metadata: unknown) {
    const result = await this.result(sessionId, id);
    const consumer = await BrowserActivity.acquire(this.db, this.bucket, id, this.owner,
      "status = 'done' AND cleaned = 0 AND (json_extract(result, '$.releaseAfter') IS NULL OR json_extract(result, '$.releaseAfter') > ?) AND EXISTS (SELECT 1 FROM composition_sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = browser_operations.session_id AND p.owner_id = browser_operations.owner_id AND p.execution_revoked_at IS NULL)",
      [this.now()], this.activityNow);
    const release = () => { consumer.signal.removeEventListener('abort', abortReader); return consumer.release(); };
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const abortReader = () => { void reader?.cancel().catch(() => {}); };
    try {
      // Fail missing-object requests before starting JSON. Hold the consumer until completion/cancellation.
      for (const image of result.images) { consumer.check(); if (!await this.bucket.head(image.key)) throw new StoreError(503, 'Inspection transport object unavailable.'); }
    } catch (error) { await release(); throw error; }
    const bucket = this.bucket, authorize = this.authorize;
    consumer.signal.addEventListener('abort', abortReader);
    async function* chunks() {
      authorize(); consumer.check();
      yield `{"jsonrpc":"2.0","id":${JSON.stringify(rpcId)},"result":{"content":[${JSON.stringify({ type: 'text', text: JSON.stringify(metadata) })}`;
      for (const image of result.images as Image[]) {
        authorize(); consumer.check();
        const object = await bucket.get(image.key);
        authorize(); consumer.check();
        if (!object) throw new StoreError(503, 'Inspection transport object unavailable.');
        yield `,${JSON.stringify({ type: 'text', text: `Frame ${image.frame}` })},{"type":"image","mimeType":"image/png","data":"`;
        reader = (object.body as unknown as ReadableStream<Uint8Array>).getReader();
        let carry = new Uint8Array(0);
        try {
          for (;;) {
            authorize(); consumer.check();
            const next = await reader.read(); if (next.done) break;
            for (let offset = 0; offset < next.value.length; offset += 48_000) {
              authorize(); consumer.check();
              const part = next.value.subarray(offset, offset + 48_000), bytes = new Uint8Array(carry.length + part.length);
              bytes.set(carry); bytes.set(part, carry.length);
              const count = bytes.length - bytes.length % 3;
              let binary = ''; for (let i = 0; i < count; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 8192, count)));
              carry = bytes.slice(count);
              if (count) yield btoa(binary);
            }
          }
          authorize(); consumer.check(); if (carry.length) yield btoa(String.fromCharCode(...carry));
        } finally { await reader.cancel(); reader.releaseLock(); reader = undefined; }
        authorize(); consumer.check(); yield '"}';
      }
      authorize(); consumer.check(); yield ']}}';
    }
    const iterator = chunks(), encoder = new TextEncoder();
    return new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        try { const next = await iterator.next(); if (next.done) { await release(); controller.close(); } else controller.enqueue(encoder.encode(next.value)); }
        catch (error) { await release(); controller.error(error); }
      },
      async cancel() { try { await reader?.cancel(); await iterator.return(undefined); } finally { await release(); } },
    }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  }

  static async cleanup(db: D1Database, bucket: R2Bucket, time = Date.now(), activityTime = Date.now()) {
    // Retention tests may advance their horizon; holder liveness uses the current wall clock independently.
    await BrowserActivity.recover(db, bucket, activityTime);
    // Exact remote abort and durable holder release precede clearing abandoned quota reservations.
    await db.prepare(`UPDATE asset_transfers SET state='failed',active=0 WHERE id IN (
      SELECT t.id FROM asset_transfers t JOIN browser_operations o ON o.id=t.operation_id
      WHERE t.active=1 AND t.state='staging' AND o.active_uploads=0 AND json_extract(o.payload,'$.activityVersion')=1
      AND NOT EXISTS (SELECT 1 FROM json_each(o.payload,'$.activities')) ORDER BY t.created_at LIMIT 20)`).run();
    // Upgrade only expired, quiescent Ticket 14 transport rows. Unknown legacy/evidence ownership is held.
    const legacy = (await db.prepare("SELECT * FROM browser_operations WHERE authority IS NOT NULL AND active_uploads = 0 AND expires_at < ? AND json_extract(payload, '$.transportVersion') IS NULL ORDER BY expires_at LIMIT 1").bind(time).all<Row>()).results;
    for (const row of legacy) {
      const payload = JSON.parse(row.payload), authority = JSON.parse(row.authority!) as Authority;
      const result = row.result ? JSON.parse(row.result) : null;
      if (row.kind === 'build') {
        if (!payload.files || await hash(JSON.stringify(payload.files)) !== authority.sourceHash) continue;
        const source = await db.prepare('SELECT hash FROM source_snapshots WHERE session_id = ? AND revision = ?').bind(row.session_id, authority.sourceRevision).first<{ hash: string }>();
        if (source && source.hash !== authority.sourceHash) continue;
        if (!source) await db.prepare('INSERT OR IGNORE INTO source_snapshots (session_id, revision, files, hash, created_at) VALUES (?, ?, ?, ?, ?)').bind(row.session_id, authority.sourceRevision, JSON.stringify(payload.files), authority.sourceHash, new Date(time).toISOString()).run();
      }
      const input = JSON.stringify({ transportVersion: 1, evidenceHold: row.kind === 'inspect', inputHash: await hash(row.payload), createdAt: null,
        ...(row.kind === 'build' ? { sourceRevision: authority.sourceRevision, sourceHash: authority.sourceHash, sdkHash: await hash(payload.sdk ?? '') }
          : { frames: payload.frames, buildId: authority.buildId, sourceHash: authority.sourceHash, documentHash: authority.documentHash }) });
      if (row.kind === 'build' && result?.document) {
        const document = JSON.stringify({ ...result.document, sourceRevision: authority.sourceRevision });
        const checksum = await hash(document);
        const prior = await db.prepare('SELECT document_hash FROM composition_builds WHERE id = ? AND session_id = ?').bind(row.id, row.session_id).first<{ document_hash: string }>();
        if (prior && prior.document_hash !== checksum) continue;
        await db.batch([
          db.prepare('INSERT OR IGNORE INTO composition_builds (id, session_id, source_revision, source_hash, document, document_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(row.id, row.session_id, authority.sourceRevision, authority.sourceHash, document, checksum, new Date(time).toISOString()),
          db.prepare('UPDATE browser_operations SET payload = ?, result = ? WHERE id = ? AND active_uploads = 0 AND payload = ? AND result = ?').bind(input, JSON.stringify({ buildId: row.id, documentHash: checksum, outcomeHash: await hash(row.result!), acceptedAt: null }), row.id, row.payload, row.result),
        ]);
      } else await db.prepare('UPDATE browser_operations SET payload = ? WHERE id = ? AND active_uploads = 0 AND payload = ?').bind(input, row.id, row.payload).run();
    }
    // Fence first. New inspection pixels have an explicit delivery window; benchmark/legacy evidence is held.
    await db.prepare("UPDATE browser_operations SET status = 'interrupted', lease_until = 0 WHERE id IN (SELECT id FROM browser_operations WHERE cleaned = 0 AND authority IS NOT NULL AND expires_at <= ? AND status IN ('pending', 'claimed') ORDER BY expires_at LIMIT 20)").bind(time).run();
    const rows = (await db.prepare("SELECT o.*, p.id project_id, s.data session_data, (p.is_benchmark OR EXISTS (SELECT 1 FROM benchmark_runs r WHERE r.project_id = p.id)) protected_evidence FROM browser_operations o JOIN composition_sessions s ON s.id = o.session_id JOIN projects p ON p.id = s.project_id WHERE o.authority IS NOT NULL AND o.cleaned <= 0 AND o.active_uploads = 0 AND json_extract(o.payload, '$.transportVersion') = 1 AND o.expires_at < ? ORDER BY o.expires_at LIMIT 20").bind(time - transportTiming.retentionMs).all<Row & { project_id:string; session_data: string; protected_evidence: number }>()).results;
    for (const row of rows) {
      await tracked('reclamation',row.owner_id,row.project_id,async()=>{
      const fence = await db.prepare('UPDATE browser_operations SET cleaned = -1 WHERE id = ? AND cleaned <= 0 AND active_uploads = 0').bind(row.id).run();
      if (!fence.meta.changes) return; // A newly registered consumer wins; a failed delete remains retryable.
      const input = JSON.parse(row.payload), result = row.result ? JSON.parse(row.result) : null;
      const benchmark = row.protected_evidence || JSON.parse(row.session_data).benchmark === true;
      const canRelease = input.transportVersion === 1 && !input.evidenceHold && !benchmark;
      const protectedKeys = new Set<string>((canRelease ? [] : result?.images ?? []).map((image: any) => image.key));
      let cursor: string | undefined;
      do {
        const objects = await bucket.list({ prefix: `browser-operations/${row.id}/`, cursor });
        const disposable = objects.objects.filter(object => !protectedKeys.has(object.key)).map(object => object.key);
        if (disposable.length) await bucket.delete(disposable);
        cursor = objects.truncated ? objects.cursor : undefined;
      } while (cursor);
      const held=[...protectedKeys];
      const transfers=(await db.prepare(`SELECT id,key FROM asset_transfers WHERE operation_id=? AND active=0 ${held.length?`AND key NOT IN (${held.map(()=>'?').join(',')})`:''}`).bind(row.id,...held).all<{id:string;key:string}>()).results;
      for(const transfer of transfers){await bucket.delete(transfer.key);await db.prepare('DELETE FROM asset_transfers WHERE id=? AND active=0').bind(transfer.id).run();}
      await bucket.delete(signal(row.owner_id, row.session_id, row.id));
      await bucket.delete(outcomeKey(row.owner_id, row.id)); // D1 receipt remains the outcome-first reconciliation authority.
      if (canRelease && result?.analysis) {
        const { analysis, ...receipt } = result;
        await db.prepare('UPDATE browser_operations SET cleaned=1, result=? WHERE id=? AND cleaned=-1 AND active_uploads=0').bind(JSON.stringify({ ...receipt, releasedAt: time, analysisReceipt: { asset: analysis.asset, provenance: analysis.provenance, counts: analysis.counts } }), row.id).run();
      }
      else if (canRelease && result?.images) await db.prepare("UPDATE browser_operations SET cleaned=1, result = json_set(result, '$.releasedAt', ?) WHERE id = ? AND cleaned=-1 AND active_uploads = 0").bind(time, row.id).run();
      else await db.prepare('UPDATE browser_operations SET cleaned = 1 WHERE id = ?').bind(row.id).run();
      });
    }
    // One bounded R2 page per invocation. The system-owned cursor is replaceable cleanup control state.
    const cursorKey = 'executor-cleanup/cursor';
    const savedCursor = await bucket.get(cursorKey);
    const statePage = await bucket.list({ prefix: 'executor-', cursor: savedCursor ? await savedCursor.text() || undefined : undefined, limit: 100, include: ['customMetadata'] } as Parameters<R2Bucket['list']>[0]);
    for (const state of statePage.objects) {
      if (Number(state.customMetadata?.expiresAt ?? Infinity) <= time) { await bucket.delete(state.key); continue; }
      if (state.customMetadata?.expiresAt) continue;
      const parts = state.key.split('/');
      if (parts[0] === 'executor-state' && parts.length === 3) {
        const linked = await db.prepare("SELECT s.id FROM composition_sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ? AND p.owner_id = ? AND (s.status IN ('completed', 'cancelled') OR s.lease_until <= ?)").bind(parts[2], decodeURIComponent(parts[1]), time).first();
        if (linked) await bucket.delete(state.key);
      } else if (parts[0] === 'executor-outcomes' && parts.length === 3 || parts[0] === 'executor-signals' && parts.length === 4) {
        const linked = await db.prepare('SELECT id FROM browser_operations WHERE id = ? AND owner_id = ? AND authority IS NOT NULL AND expires_at < ?').bind(parts.at(-1), decodeURIComponent(parts[1]), time - transportTiming.retentionMs).first();
        if (linked) await bucket.delete(state.key);
      }
    }
    if (statePage.truncated) await bucket.put(cursorKey, statePage.cursor);
    else await bucket.delete(cursorKey);
    return { reconciled: rows.length };
  }
}
