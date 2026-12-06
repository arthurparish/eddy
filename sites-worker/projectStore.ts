import type { D1Database, R2Bucket, ReadableStream as WorkerReadableStream } from '@cloudflare/workers-types';
import type { CompositionDocument } from '../src/editor/document';
import { blankDocument, sourceForDocument, validateSourceFiles } from '../src/shared/compositionSession';
import { audioDuration, isAudioType, normalizeAudioMime, sha256, type SpeechProvenance, validateProvenance } from '../src/shared/audio';
import { assetLimit, validateAsset } from '../src/shared/assets';
import { byteRange } from '../src/shared/byteRange';
import { documentAssets, projectAssetUrl } from '../src/shared/documentAssets';
import { validateDocument } from './validation';
import { cursor, page, pageSize } from './page';
import { compactProject } from './historyRetention';
import { deleteProject } from './projectLifecycle';
import { storageDb } from './storageDb';
import { StoreError } from './storeError';
import { operational, tracked } from './operational';

export { StoreError } from './storeError';
type Project = { id: string; title: string; revision: number; committed_revision: number | null; working_revision: number | null; updated_at: string; active_session_id: string | null; context_json: string; archived_at: string | null };

// All ownership checks, revision transactions and immutable asset keys live here.
export class ProjectStore {
  constructor(private db: D1Database, private bucket: R2Bucket, private ownerId: string, private authorize = () => {}) {this.db=storageDb(db);}
  async maintain(id: string) {
    try {
      const gate = await this.db.prepare('SELECT retention_enabled FROM store_maintenance WHERE id = 1').first<{ retention_enabled: number }>();
      if (gate?.retention_enabled) {
        const result=await compactProject(this.db, this.ownerId, id);
        operational({operation:'retention',ownerId:this.ownerId,projectId:id,outcome:'accepted',count:result.actions.length,bytes:result.reclaimableBytes});
      }
    } catch {
      operational({operation:'retention',ownerId:this.ownerId,projectId:id,failure:'compaction-pending',outcome:'pending'});
    }
  }

  async list(before: string | null = null, archived = false) {
    const point = cursor(before);
    // A take set shows as one card: its cover (the starred take's project, else its first take's); other takes are hidden.
    // `running` counts agent sessions that are actually working now (claimed, live lease), for this project or its set;
    // a session that is prepared but not started, or whose agent went away, is not running.
    const rows = (await this.db.prepare(`WITH member AS (SELECT r.project_id, coalesce(b.set_id, b.id) set_id FROM comparison_runs r JOIN comparison_batches b ON b.id = r.batch_id WHERE b.owner_id = ?)
      SELECT p.id, p.title, p.revision, p.updated_at, p.active_session_id, m.set_id take_set, (SELECT count(*) FROM member x WHERE x.set_id = m.set_id) takes,
        (SELECT n.name FROM comparison_batches n WHERE n.id = m.set_id) set_name,
        (SELECT count(*) FROM composition_sessions s JOIN projects q ON q.active_session_id = s.id WHERE s.status = 'active' AND s.lease_until > ?
          AND (q.id = p.id OR q.id IN (SELECT x.project_id FROM member x WHERE m.set_id IS NOT NULL AND x.set_id = m.set_id))) running FROM projects p LEFT JOIN member m ON m.project_id = p.id
      WHERE p.owner_id = ? AND p.is_benchmark = 0 AND p.deleted_at IS NULL AND p.execution_revoked_at IS NULL AND p.archived_at IS ${archived ? 'NOT ' : ''}NULL AND (SELECT mutations_enabled FROM store_maintenance WHERE id = 1) = 1
      AND (m.set_id IS NULL OR p.id = (SELECT r2.project_id FROM comparison_runs r2 JOIN comparison_batches b2 ON b2.id = r2.batch_id JOIN projects p2 ON p2.id = r2.project_id
        WHERE b2.owner_id = p.owner_id AND coalesce(b2.set_id, b2.id) = m.set_id AND p2.is_benchmark = 0 AND p2.deleted_at IS NULL ORDER BY r2.favourite DESC, b2.created_at, b2.id, r2.slot LIMIT 1))
      ${point ? 'AND (p.updated_at < ? OR (p.updated_at = ? AND p.id < ?))' : ''}
      ORDER BY p.updated_at DESC, p.id DESC LIMIT ?`)
      .bind(this.ownerId, Date.now(), this.ownerId, ...(point ? [point[0], point[0], point[1]] : []), pageSize + 1).all<Project & { take_set: string | null; set_name: string | null; takes: number; running: number }>()).results;
    return page(rows, row => [row.updated_at, row.id]);
  }
  // A take set has one name, kept on its first round. Renaming any of its takes renames the set; each take's own
  // " · take N" suffix is not part of it.
  private async renameTakeSet(id: string, title: string) {
    const name = title.replace(/ · take [\d.]+$/i, '').trim();
    if (!name) return;
    await this.db.prepare(`UPDATE comparison_batches SET name = ? WHERE owner_id = ? AND name <> ? AND id = (SELECT coalesce(b.set_id, b.id) FROM comparison_runs r
      JOIN comparison_batches b ON b.id = r.batch_id WHERE r.project_id = ? AND b.owner_id = ? LIMIT 1)`).bind(name, this.ownerId, name, id, this.ownerId).run();
  }
  async project(id: string) {
    const project = await this.db.prepare('SELECT id, title, revision, committed_revision, working_revision, updated_at, active_session_id, context_json, archived_at FROM projects WHERE id = ? AND owner_id = ? AND deleted_at IS NULL AND execution_revoked_at IS NULL AND (SELECT mutations_enabled FROM store_maintenance WHERE id = 1) = 1').bind(id, this.ownerId).first<Project>();
    if (!project) throw new StoreError(404, 'Project not found.');
    return project;
  }
  async status(id: string) {
    const status = await this.db.prepare('SELECT revision, active_session_id FROM projects WHERE id = ? AND owner_id = ? AND deleted_at IS NULL AND execution_revoked_at IS NULL AND (SELECT mutations_enabled FROM store_maintenance WHERE id = 1) = 1').bind(id, this.ownerId).first<Pick<Project, 'revision' | 'active_session_id'>>();
    if (!status) throw new StoreError(404, 'Project not found.');
    return status;
  }
  async archive(id: string, archived: boolean) {
    await this.project(id);
    this.authorize();
    // Archiving a take acts on its whole set, so the set's card moves as one.
    const changed = await this.db.prepare(`UPDATE projects SET archived_at = ? WHERE owner_id = ? AND deleted_at IS NULL AND execution_revoked_at IS NULL AND is_benchmark = 0 AND (id = ? OR id IN (
      SELECT r.project_id FROM comparison_runs r JOIN comparison_batches b ON b.id = r.batch_id WHERE b.owner_id = ? AND coalesce(b.set_id, b.id) IN (
        SELECT coalesce(b1.set_id, b1.id) FROM comparison_runs r1 JOIN comparison_batches b1 ON b1.id = r1.batch_id WHERE r1.project_id = ?)))`).bind(archived ? new Date().toISOString() : null, this.ownerId, id, this.ownerId, id).run();
    if (!changed.meta.changes) throw new StoreError(409, 'Project placement changed or benchmark evidence is protected.');
    return { archived };
  }
  async delete(id: string, confirmation: unknown) { return deleteProject(this.db, this.bucket, this.ownerId, id, confirmation, this.authorize); }
  private async beginTransfer(id: string, assetId: string, bytes: number) {
    try {
      this.authorize();
      const inserted = await this.db.prepare("INSERT INTO asset_transfers (id, project_id, owner_id, key, state, active, created_at, reserved_bytes) SELECT ?, id, owner_id, ?, 'staging', 1, ?, ? FROM projects WHERE id = ? AND owner_id = ? AND deleted_at IS NULL AND execution_revoked_at IS NULL").bind(assetId, `${id}/${assetId}`, new Date().toISOString(), bytes, id, this.ownerId).run();
      if (!inserted.meta.changes) throw new StoreError(404, 'Project not found.');
    } catch (error) {
      if (!await this.db.prepare('SELECT id FROM asset_transfers WHERE id = ? AND project_id = ? AND owner_id = ? AND active = 1').bind(assetId, id, this.ownerId).first()) throw error;
    }
  }
  private async failedTransfer(assetId: string) {
    await this.db.prepare("UPDATE asset_transfers SET state = CASE WHEN state = 'accepted' OR EXISTS (SELECT 1 FROM assets WHERE id = ?) THEN 'accepted' ELSE 'failed' END, active = 0 WHERE id = ? AND owner_id = ?").bind(assetId, assetId, this.ownerId).run();
  }
  async create(document: CompositionDocument, workingOnly = false) {
    const id = crypto.randomUUID();
    const time = new Date().toISOString();
    const saved = { ...document, id };
    validateSourceFiles(sourceForDocument(saved));
    this.authorize();
    await tracked('save',this.ownerId,id,()=>this.db.batch([
      this.db.prepare('INSERT INTO projects (id, owner_id, title, revision, committed_revision, working_revision, mutation_id, updated_at) VALUES (?, ?, ?, 1, ?, 1, ?, ?)').bind(id, this.ownerId, saved.name, workingOnly ? null : 1, crypto.randomUUID(), time),
      this.db.prepare("INSERT INTO revisions (project_id, revision, document, source_files, label, created_at, kind, source_format) VALUES (?, 1, ?, ?, ?, ?, ?, 'generated-v1')").bind(id, JSON.stringify(saved), JSON.stringify(sourceForDocument(saved)), 'Initial document', time, workingOnly ? 'checkpoint' : 'manual'),
    ]));
    return this.load(id);
  }
  async load(id: string, revision?: number) {
    const project = await this.project(id);
    const working = project.working_revision ?? (project.revision || null);
    const state = { workspaceRevision: project.revision, committedRevision: project.committed_revision, workingRevision: working, currentRunId: project.active_session_id, workingDirty: working !== project.committed_revision };
    if (revision === undefined && working === null) return { ...state, workingDirty: false, projectTitle: project.title, sourceRevision: 0, document: blankDocument(id, project.title), sourceFiles: null };
    const row = await this.db.prepare(`SELECT r.document, r.revision, r.source_files, r.source_format,
      CASE WHEN w.document IS NULL THEN 0 WHEN c.document IS NULL THEN 1 ELSE w.document <> c.document END working_dirty
      FROM revision_contents r LEFT JOIN revision_contents w ON w.project_id = r.project_id AND w.revision = ?
      LEFT JOIN revision_contents c ON c.project_id = r.project_id AND c.revision = ?
      WHERE r.project_id = ? AND r.revision = ?`).bind(working, project.committed_revision, id, revision ?? working).first<{ document: string; revision: number; source_files: string | null; source_format: string; working_dirty: number }>();
    if (!row) throw new StoreError(404, 'Revision not found.');
    const document = JSON.parse(row.document) as CompositionDocument;
    const sourceFiles = row.source_files ? JSON.parse(row.source_files) as Record<string, string> : null;
    return { ...state, workingDirty: row.working_dirty === 1, workspaceRevision: revision ?? project.revision, projectTitle: document.name, sourceRevision: document.sourceRevision ?? 0, document,
      sourceFiles: sourceFiles && row.source_format === 'generated-v1' ? { 'baseline.json': row.document, ...sourceFiles } : sourceFiles };
  }
  async save(id: string, expectedRevision: number, document: CompositionDocument, label = 'Editor save', sourceFiles = sourceForDocument(document), workingState?: string) {
    return tracked('save',this.ownerId,id,()=>this.saveAccepted(id,expectedRevision,document,label,sourceFiles,workingState));
  }
  private async saveAccepted(id: string, expectedRevision: number, document: CompositionDocument, label: string, sourceFiles: Record<string,string>, workingState?: string) {
    const project = await this.project(id);
    if (project.active_session_id) throw new StoreError(423, 'A composition session controls this project. Complete or cancel it before editing.');
    validateDocument(document);
    if (document.id !== id) throw new StoreError(400, 'Document belongs to a different project.');
    try { validateSourceFiles(sourceFiles); }
    catch (error) { throw new StoreError(400, `This revision has unsupported source: ${String(error)} Choose a supported revision or import its document as a new project.`); }
    await this.verifyAssetReferences(document);
    const current = await this.load(id);
    if (label !== 'Editor save' && current.workingDirty && workingState !== 'discard') throw new StoreError(409, 'Working changes exist. Explicitly discard them before restoring a revision.');
    // A lost response may be retried; identical content must not create another revision.
    if (label === 'Editor save' && JSON.stringify(current.document) === JSON.stringify(document)) return { workspaceRevision: current.workspaceRevision, workingRevision: current.workingRevision, committedRevision: current.committedRevision, workingDirty: current.workingDirty };
    if (project.revision !== expectedRevision) throw new StoreError(409, 'A newer revision exists. Your local changes were not overwritten.', { currentRevision: current.workspaceRevision });
    const mutation = crypto.randomUUID();
    const time = new Date().toISOString();
    this.authorize();
    const results = await this.db.batch([
      this.db.prepare('UPDATE projects SET revision = revision + 1, working_revision = revision + 1, committed_revision = CASE WHEN ? THEN revision + 1 ELSE committed_revision END, title = ?, mutation_id = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND revision = ? AND active_session_id IS NULL AND execution_revoked_at IS NULL AND deleted_at IS NULL').bind(label !== 'Editor save' ? 1 : 0, document.name, mutation, time, id, this.ownerId, expectedRevision),
      this.db.prepare(`INSERT INTO revisions (project_id, revision, document, source_files, label, created_at, kind, source_format)
        SELECT id, revision, ?, ?, ?, ?, ?, ? FROM projects WHERE id = ? AND owner_id = ? AND mutation_id = ?`).bind(JSON.stringify(document), JSON.stringify(sourceFiles), label, time, label === 'Editor save' ? 'checkpoint' : 'manual', JSON.stringify(sourceFiles) === JSON.stringify(sourceForDocument(document)) ? 'generated-v1' : 'inline', id, this.ownerId, mutation),
      this.db.prepare(`SELECT p.revision workspaceRevision, p.working_revision workingRevision, p.committed_revision committedRevision,
        CASE WHEN c.document IS NULL OR c.document <> ? THEN 1 ELSE 0 END workingDirty
        FROM projects p LEFT JOIN revision_contents c ON c.project_id = p.id AND c.revision = p.committed_revision
        WHERE p.id = ? AND p.mutation_id = ?`).bind(JSON.stringify(document), id, mutation),
    ]);
    // The primary key permits one Project row; D1 also counts native accounting-trigger writes.
    if (results[0].meta.changes < 1) throw new StoreError(409, 'Another save arrived first. Reload the latest revision.', { currentRevision: (await this.project(id)).revision });
    const receipt = results[2].results[0] as { workspaceRevision: number; workingRevision: number; committedRevision: number | null; workingDirty: number };
    await this.renameTakeSet(id, document.name);
    await this.maintain(id);
    return { ...receipt, workingDirty: receipt.workingDirty === 1 };
  }
  async commit(id: string, expectedRevision: number, expectedCommittedRevision: number | null) {
    const project = await this.project(id);
    if (project.active_session_id) throw new StoreError(423, 'An authoring run controls this project.');
    const current = await this.load(id);
    if (project.revision !== expectedRevision || project.committed_revision !== expectedCommittedRevision) throw new StoreError(409, 'The project changed. Reconcile before saving a version.');
    if (!current.workingDirty && project.committed_revision !== null) return current;
    validateDocument(current.document);
    const files = sourceForDocument(current.document); validateSourceFiles(files);
    await this.verifyAssetReferences(current.document);
    const mutation = crypto.randomUUID(), time = new Date().toISOString();
    this.authorize();
    const result = await tracked('save',this.ownerId,id,()=>this.db.batch([
      this.db.prepare('UPDATE projects SET revision = revision + 1, committed_revision = revision + 1, working_revision = revision + 1, title = ?, mutation_id = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND revision = ? AND committed_revision IS ? AND active_session_id IS NULL AND execution_revoked_at IS NULL AND deleted_at IS NULL').bind(current.document.name, mutation, time, id, this.ownerId, expectedRevision, expectedCommittedRevision),
      this.db.prepare(`INSERT INTO revisions (project_id, revision, document, source_files, label, created_at, kind, source_format)
        SELECT id, revision, ?, ?, 'History checkpoint', ?, 'manual', 'generated-v1' FROM projects WHERE id = ? AND mutation_id = ?`).bind(JSON.stringify(current.document), JSON.stringify(files), time, id, mutation),
    ]));
    if (result[0].meta.changes < 1) throw new StoreError(409, 'Another change arrived first. Working state was preserved.');
    await this.maintain(id);
    return this.load(id);
  }
  async revisions(id: string, before = Number.MAX_SAFE_INTEGER) {
    await this.project(id);
    return (await this.db.prepare("SELECT revision, label, created_at, kind FROM revisions WHERE project_id = ? AND revision < ? AND kind <> 'checkpoint' ORDER BY revision DESC LIMIT 50").bind(id, before).all<{ revision: number; label: string; created_at: string; kind: string }>()).results;
  }
  async listAssets(id: string) {
    await this.project(id);
    return (await this.db.prepare('SELECT id, filename, content_type, size, created_at, metadata_json FROM assets WHERE project_id = ? ORDER BY created_at DESC').bind(id).all<{ id: string; filename: string; content_type: string; size: number; created_at: string; metadata_json: string | null }>()).results.map(asset => ({ ...asset, metadata: asset.metadata_json ? JSON.parse(String(asset.metadata_json)) : null, metadata_json: undefined, url: projectAssetUrl(id, String(asset.id)) }));
  }
  /** The owner's assets across every listed project, newest first (read only), for the media library's All projects scope. */
  async ownerAssets(before: string | null = null) {
    return (await this.db.prepare(`SELECT a.id, a.project_id, p.title project_title, a.filename, a.content_type, a.size, a.created_at FROM assets a JOIN projects p ON p.id = a.project_id
      WHERE p.owner_id = ? AND p.deleted_at IS NULL AND p.execution_revoked_at IS NULL AND (SELECT mutations_enabled FROM store_maintenance WHERE id = 1) = 1 ${before ? 'AND a.created_at < ?' : ''}
      ORDER BY a.created_at DESC, a.id DESC LIMIT 200`).bind(this.ownerId, ...(before ? [before] : [])).all<{ id: string; project_id: string; project_title: string; filename: string; content_type: string; size: number; created_at: string }>()).results
      .map(asset => ({ ...asset, url: projectAssetUrl(asset.project_id, asset.id) }));
  }
  /** Copies one of the owner's assets into a project (the source project is unchanged) and returns the new asset. */
  async copyAsset(id: string, sourceProjectId: unknown, assetId: unknown) {
    if (typeof sourceProjectId !== 'string' || typeof assetId !== 'string') throw new StoreError(400, 'Name the asset to copy.');
    const original = (await this.listAssets(sourceProjectId)).find(asset => asset.id === assetId); if (!original) throw new StoreError(404, 'Asset not found.');
    if (sourceProjectId === id) return { ...original, url: projectAssetUrl(id, original.id) };
    const source = await this.getAsset(sourceProjectId, assetId);
    return this.putAsset(id, String(original.filename), source.contentType, await source.object.arrayBuffer());
  }
  async putAsset(id: string, filename: string, contentType: string, bytes: ArrayBuffer, generation?: SpeechProvenance) {
    contentType=normalizeAudioMime(contentType);
    await this.project(id);
    try { validateAsset(contentType, new Uint8Array(bytes)); } catch (e) { throw new StoreError(415, String(e)); }
    let metadata: string | null = null;
    if(isAudioType(contentType)) {
      try { const durationSeconds=audioDuration(contentType,new Uint8Array(bytes)); validateProvenance(generation,durationSeconds); metadata=JSON.stringify({durationSeconds,sha256:await sha256(new Uint8Array(bytes)),generation}); } catch { throw new StoreError(415,'Invalid audio container or generation metadata.'); }
    } else if(generation)throw new StoreError(400,'Generation metadata requires audio.');
    const assetId = crypto.randomUUID();
    const key = `${id}/${assetId}`;
    await tracked('save',this.ownerId,id,()=>this.beginTransfer(id, assetId, bytes.byteLength));
    try {
      this.authorize();
      await this.bucket.put(key, bytes, { httpMetadata: { contentType }, customMetadata: { owner: this.ownerId, project: id, transfer: assetId } });
      return await this.recordAsset(id,assetId,filename,contentType,bytes.byteLength,metadata);
    } catch (error) { await this.failedTransfer(assetId).catch(() => {}); throw error; }
  }
  async putAssetStream(id: string, filename: string, type: string, body: ReadableStream<Uint8Array>, lengthHeader: string | null) {
    type=normalizeAudioMime(type);
    await this.project(id);
    const length=lengthHeader===null?null:Number(lengthHeader);
    if(length!==null&&(!Number.isSafeInteger(length)||length<=0||length>assetLimit(type)))throw new StoreError(413,'Asset is too large or has an invalid length.');
    const reader=body.getReader();
    // Hosts without Content-Length use a bounded fallback; ordinary file uploads stream to R2.
    if(length===null || isAudioType(type)){
      const chunks:Uint8Array[]=[];let size=0;
      while(true){const next=await reader.read();if(next.done)break;size+=next.value.length;if(size>Math.min(assetLimit(type),32_000_000)){await reader.cancel();throw new StoreError(413,'Files over 32 MB require a Content-Length header.');}chunks.push(next.value);}
      const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
      if(length!==null && size!==length)throw new StoreError(400,'Audio length does not match declared length.');
      return this.putAsset(id,filename,type,bytes.buffer as ArrayBuffer);
    }
    const prefix:Uint8Array[]=[];let prefixSize=0;
    while(prefixSize<16){const next=await reader.read();if(next.done)break;prefix.push(next.value);prefixSize+=next.value.length;}
    const header=new Uint8Array(Math.min(16,prefixSize));let copied=0;for(const chunk of prefix){const part=chunk.subarray(0,header.length-copied);header.set(part,copied);copied+=part.length;}
    try{validateAsset(type,header);}catch(error){await reader.cancel();throw new StoreError(415,String(error));}
    const idAsset=crypto.randomUUID(),stream=new FixedLengthStream(length),writer=stream.writable.getWriter();
    await tracked('save',this.ownerId,id,()=>this.beginTransfer(id, idAsset, length));
    const stored=this.bucket.put(`${id}/${idAsset}`,stream.readable as unknown as WorkerReadableStream,{httpMetadata:{contentType:type},customMetadata:{owner:this.ownerId,project:id,transfer:idAsset}});
    const pump=(async()=>{try{for(const chunk of prefix)await writer.write(chunk);while(true){const next=await reader.read();if(next.done)break;await writer.write(next.value);}await writer.close();}catch(error){await writer.abort(error).catch(()=>{});await reader.cancel().catch(()=>{});throw error;}})();
    try{await Promise.all([stored,pump]);return await this.recordAsset(id,idAsset,filename,type,length);}catch(error){await writer.abort(error).catch(()=>{});await reader.cancel().catch(()=>{});await Promise.allSettled([stored,pump]);await this.failedTransfer(idAsset).catch(()=>{});if(error instanceof StoreError)throw error;throw new StoreError(400,'Asset transfer failed or its declared length did not match.');}
  }
  private async recordAsset(id:string,assetId:string,filename:string,contentType:string,size:number,metadata: string | null = null) {
    // Retain unreferenced bytes on an uncertain DB failure; never risk deleting a committed asset.
    const createdAt=new Date().toISOString();
    let accepted;
    this.authorize();
    try { accepted = await this.db.batch([
      this.db.prepare("UPDATE asset_transfers SET reserved_bytes = 0, state = 'accepting' WHERE id = ? AND owner_id = ?").bind(assetId,this.ownerId),
      this.db.prepare('INSERT INTO assets (id, project_id, filename, content_type, size, created_at, metadata_json) SELECT ?, id, ?, ?, ?, ?, ? FROM projects WHERE id = ? AND owner_id = ? AND deleted_at IS NULL AND execution_revoked_at IS NULL').bind(assetId, filename, contentType, size, createdAt, metadata, id, this.ownerId),
      this.db.prepare("UPDATE asset_transfers SET active = 0, state = CASE WHEN EXISTS (SELECT 1 FROM assets WHERE id = ?) THEN 'accepted' ELSE 'failed' END WHERE id = ? AND owner_id = ?").bind(assetId, assetId, this.ownerId),
    ]); } catch (error) {
      const found = await this.db.prepare('SELECT a.id FROM assets a JOIN projects p ON p.id = a.project_id WHERE a.id = ? AND p.id = ? AND p.owner_id = ? AND p.deleted_at IS NULL AND p.execution_revoked_at IS NULL AND a.size = ? AND a.content_type = ?').bind(assetId, id, this.ownerId, size, contentType).first();
      if (!found) throw error;
    }
    if (accepted && !accepted[1].meta.changes) throw new StoreError(404, 'Project was deleted or access was revoked during upload.');
    return { id: assetId, filename, created_at:createdAt, content_type:contentType, size, metadata:metadata?JSON.parse(metadata):null, url: projectAssetUrl(id, assetId) };
  }
  async getAsset(id: string, assetId: string, rangeHeader?: string | null) {
    await this.project(id);
    const metadata = await this.db.prepare('SELECT content_type FROM assets WHERE id = ? AND project_id = ?').bind(assetId, id).first<{ content_type: string }>();
    if (!metadata) throw new StoreError(404, 'Asset not found.');
    let object = await this.bucket.get(`${id}/${assetId}`);
    if (!object) throw new StoreError(503, 'Asset storage is temporarily unavailable.');
    const size = object.size, range = byteRange(rangeHeader, size);
    if (range === false) throw new StoreError(416, 'Invalid byte range.');
    if (range) object = await this.bucket.get(`${id}/${assetId}`, { range: { offset: range.start, length: range.end - range.start + 1 } });
    if (!object) throw new StoreError(503, 'Asset storage is temporarily unavailable.');
    return { object, contentType: metadata.content_type, size, range };
  }
  async assetInfo(id:string,assetId:string,generation?: SpeechProvenance) {
    await this.project(id);
    const asset=await this.db.prepare('SELECT content_type, metadata_json FROM assets WHERE id = ? AND project_id = ?').bind(assetId,id).first<{content_type:string;metadata_json:string|null}>();
    if(!asset)throw new StoreError(404,'Asset not found.');
    const metadata=asset.metadata_json?JSON.parse(asset.metadata_json):null;
    if(generation!==undefined) {
      if(!isAudioType(asset.content_type) || !metadata)throw new StoreError(400,'Provenance requires verified audio.');
      try{validateProvenance(generation,metadata.durationSeconds);}catch{throw new StoreError(400,'Invalid speech provenance.');}
      if(metadata.generation) {if(JSON.stringify(metadata.generation)!==JSON.stringify(generation))throw new StoreError(409,'Audio generation provenance is immutable.');return metadata;}
      metadata.generation=generation;
      this.authorize();
      await this.db.prepare('UPDATE assets SET metadata_json = ? WHERE id = ? AND project_id = ?').bind(JSON.stringify(metadata),assetId,id).run();
    }
    return metadata;
  }
  async setAssetImportMode(id: string, assetId: string, mode: unknown) {
    await this.project(id);
    if (!['video-only','with-audio','audio-only'].includes(String(mode)) || typeof mode !== 'string') throw new StoreError(400, 'Choose a supported video import mode.');
    const asset = await this.db.prepare('SELECT content_type, metadata_json FROM assets WHERE id = ? AND project_id = ?').bind(assetId,id).first<{content_type:string;metadata_json:string|null}>();
    if (!asset) throw new StoreError(404, 'Asset not found.');
    if (asset.content_type !== 'video/mp4') throw new StoreError(400, 'Import mode belongs to a video asset.');
    const metadata = { ...(asset.metadata_json ? JSON.parse(asset.metadata_json) : {}), importMode: mode };
    this.authorize();
    await this.db.prepare('UPDATE assets SET metadata_json = ? WHERE id = ? AND project_id = ?').bind(JSON.stringify(metadata),assetId,id).run();
    return metadata;
  }
  async verifyAssetReferences(document: CompositionDocument) {
    const references = new Map(documentAssets(document).map(asset => [`${asset.kind}:${asset.src}`, asset]));
    const expected = new Map<string, Set<string>>();
    for (const { src, kind } of references.values()) {
      const match = /^\/api\/projects\/([^/]+)\/assets\/([^/?#]+)$/.exec(src);
      if (!match || match[1] !== document.id) throw new StoreError(400, 'Upload each media file to this project before saving.');
      const kinds = expected.get(match[2]) ?? new Set<string>(); kinds.add(kind); expected.set(match[2], kinds);
    }
    const ids = [...expected.keys()];
    for (let offset = 0; offset < ids.length; offset += 90) {
      const batch = ids.slice(offset, offset + 90);
      const rows = (await this.db.prepare(`SELECT id, content_type FROM assets WHERE project_id = ? AND id IN (${batch.map(() => '?').join(',')})`)
        .bind(document.id, ...batch).all<{id:string;content_type:string}>()).results;
      if (rows.length !== batch.length || rows.some(asset => [...expected.get(asset.id)!].some(kind => kind === 'audio' ? !isAudioType(asset.content_type) : kind === 'video' ? asset.content_type !== 'video/mp4' : !asset.content_type.startsWith('image/'))))
        throw new StoreError(400, 'Media references a missing asset or incompatible media type.');
    }
  }
}
