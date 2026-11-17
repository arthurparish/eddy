import type { D1Database } from '@cloudflare/workers-types';
import { sourceForDocument } from '../src/shared/compositionSession';
import { StoreError } from './projectStore';

// One protected checkpoint per live root; no age/count limit on meaningful or ambiguous history.
const ordinary = `p.is_benchmark = 0 AND NOT EXISTS (SELECT 1 FROM benchmark_runs WHERE project_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM composition_sessions WHERE project_id = p.id AND json_extract(data, '$.benchmark') = 1)`;
const managed = `s.retention_version = 1 AND COALESCE(json_extract(s.data, '$.benchmark'), 0) = 0`;
const bytes = (alias: string, columns: string[]) => columns.map(c => `COALESCE(length(CAST(${alias}.${c} AS blob)), 0)`).join(' + ');
export const retentionQueries = {
  revisions: `SELECT r.revision id, ${bytes('r', ['project_id','revision','document','source_files','kind','label','created_at','source_format','source_session_id','source_revision','document_build_id'])} bytes
    FROM revisions r JOIN projects p ON p.id = r.project_id WHERE p.id = ? AND ${ordinary} AND r.kind = 'checkpoint'
    AND r.revision <> p.revision AND r.revision IS NOT p.working_revision AND r.revision IS NOT p.committed_revision
    AND NOT EXISTS (SELECT 1 FROM composition_sessions s WHERE s.project_id = p.id AND
      (r.revision = json_extract(s.data, '$.baseProjectRevision') OR r.revision = json_extract(s.data, '$.committedBaselineRevision') OR r.revision = json_extract(s.data, '$.baseWorkingRevision')))
    ORDER BY r.revision`,
  source_snapshots: `SELECT src.session_id, src.revision id, ${bytes('src', ['session_id','revision','files','hash','created_at'])} bytes
    FROM source_snapshots src JOIN composition_sessions s ON s.id = src.session_id JOIN projects p ON p.id = s.project_id
    WHERE p.id = ? AND ${ordinary} AND ${managed} AND src.revision <> 0
    AND src.revision <> json_extract(s.data, '$.sourceRevision') AND src.revision IS NOT json_extract(s.data, '$.builtSourceRevision')
    AND NOT EXISTS (SELECT 1 FROM revisions r WHERE r.source_session_id = src.session_id AND r.source_revision = src.revision)
    AND NOT EXISTS (SELECT 1 FROM composition_builds b WHERE b.session_id = src.session_id AND b.source_revision = src.revision AND
      (b.id = json_extract(s.data, '$.buildId') OR EXISTS (SELECT 1 FROM revisions r WHERE r.document_build_id = b.id)))
    AND NOT EXISTS (SELECT 1 FROM browser_operations o WHERE o.session_id = s.id AND o.cleaned = 0 AND json_extract(o.authority, '$.sourceRevision') = src.revision)
    ORDER BY src.session_id, src.revision`,
  composition_builds: `SELECT b.id, ${bytes('b', ['id','session_id','source_revision','source_hash','document','document_hash','created_at'])} bytes FROM composition_builds b
    JOIN composition_sessions s ON s.id = b.session_id JOIN projects p ON p.id = s.project_id
    WHERE p.id = ? AND ${ordinary} AND ${managed} AND b.id IS NOT json_extract(s.data, '$.buildId')
    AND NOT EXISTS (SELECT 1 FROM revisions r WHERE r.document_build_id = b.id)
    AND NOT EXISTS (SELECT 1 FROM browser_operations o WHERE o.session_id = s.id AND o.cleaned = 0 AND
      (o.id = b.id OR json_extract(o.authority, '$.buildId') = b.id OR json_extract(o.result, '$.buildId') = b.id)) ORDER BY b.id`,
  session_events: `SELECT e.id, ${bytes('e', ['id','session_id','at','event','source_revision','build_id','details'])} bytes FROM session_events e
    JOIN composition_sessions s ON s.id = e.session_id JOIN projects p ON p.id = s.project_id
    WHERE p.id = ? AND ${ordinary} AND ${managed}
    AND e.event IN ('claim','source-read','source-write','build-start','build-success','build-failure','render-failure','preview-frame','preview-playback','capability-query','error','retry','update')
    AND EXISTS (SELECT 1 FROM session_events newer WHERE newer.session_id = e.session_id AND newer.event = e.event AND newer.id > e.id)
    AND (e.event <> 'render-failure' OR e.build_id IS NOT json_extract(s.data, '$.buildId') OR
      EXISTS (SELECT 1 FROM session_events newer WHERE newer.session_id = e.session_id AND newer.event = e.event AND newer.build_id IS e.build_id AND newer.id > e.id))
    ORDER BY e.id`,
};
// Includes writer/operation changes and physical row changes, including another compactor.
const stamp = `json_array(p.revision, p.mutation_id, p.active_session_id, p.working_revision, p.committed_revision, p.execution_revoked_at,
  (SELECT json_group_array(v) FROM (SELECT id || ':' || version v FROM composition_sessions WHERE project_id = p.id ORDER BY id)),
  (SELECT json_group_array(v) FROM (SELECT o.id || ':' || o.status || ':' || o.active_uploads || ':' || o.cleaned || ':' || o.attempts v FROM browser_operations o JOIN composition_sessions s ON s.id = o.session_id WHERE s.project_id = p.id ORDER BY o.id)),
  (SELECT COUNT(*) FROM revisions WHERE project_id = p.id),
  (SELECT COUNT(*) FROM session_events e JOIN composition_sessions s ON s.id = e.session_id WHERE s.project_id = p.id),
  (SELECT COUNT(*) FROM source_snapshots src JOIN composition_sessions s ON s.id = src.session_id WHERE s.project_id = p.id),
  (SELECT COUNT(*) FROM composition_builds b JOIN composition_sessions s ON s.id = b.session_id WHERE s.project_id = p.id))`;
type Action = { location: string; table: keyof typeof retentionQueries | 'representation'; id: string | number; sessionId?: string; bytes: number; document?: string; sourceFiles?: string | null };
export async function retentionPlan(db: D1Database, ownerId: string, projectId: string) {
  // ponytail: deliberate project metadata scan; incremental maintenance if measured save latency exceeds its budget.
  const readStamp = () => db.prepare(`SELECT ${stamp} stamp FROM projects p WHERE p.id = ? AND p.owner_id = ?`).bind(projectId, ownerId).first<{ stamp: string }>();
  const before = await readStamp(); if (!before) throw new StoreError(404, 'Project not found.');
  const actions: Action[] = [];
  for (const [table, sql] of Object.entries(retentionQueries)) {
    const rows = (await db.prepare(sql).bind(projectId).all<{ id: string | number; session_id?: string; bytes: number }>()).results;
    for (const row of rows) actions.push({ table: table as keyof typeof retentionQueries, id: row.id, ...(row.session_id ? { sessionId: row.session_id } : {}), location: `${table}/${table === 'revisions' ? projectId + '/' : row.session_id ? row.session_id + '/' : ''}${row.id}`, bytes: row.bytes });
  }
  // The explicit format/link was recorded by the accepting writer; legacy names/hashes never classify authorship.
  let after = 0;
  for (;;) {
    const rows = (await db.prepare(`SELECT r.*, b.document build_document, src.files source_files_snapshot FROM revisions r
      JOIN projects p ON p.id = r.project_id LEFT JOIN composition_builds b ON b.id = r.document_build_id
      LEFT JOIN source_snapshots src ON src.session_id = r.source_session_id AND src.revision = r.source_revision
      WHERE p.id = ? AND ${ordinary} AND r.revision > ? AND r.kind IN ('manual', 'agent')
      AND ((r.source_format = 'generated-v1' AND json_type(r.source_files, '$."baseline.json"') = 'text') OR (r.document_build_id IS NOT NULL AND r.document <> 'null') OR (r.source_session_id IS NOT NULL AND r.source_files IS NOT NULL))
      ORDER BY r.revision LIMIT 1`).bind(projectId, after).all<any>()).results;
    if (!rows.length) break;
    const r = rows[0]; after = r.revision;
    let document = r.document, files = r.source_files;
    if (r.document_build_id && r.build_document === document) document = 'null';
    if (r.source_session_id && r.source_files_snapshot === files) files = null;
    else if (r.source_format === 'generated-v1' && files) {
      const original = JSON.parse(files), doc = JSON.parse(r.build_document ?? r.document);
      if (JSON.stringify(original) === JSON.stringify(sourceForDocument(doc))) files = JSON.stringify({ 'project.ts': original['project.ts'] });
    }
    if (document !== r.document || files !== r.source_files) actions.push({ table: 'representation', id: r.revision, location: `revisions/${projectId}/${r.revision}/duplicate-payload`, document, sourceFiles: files, bytes: new TextEncoder().encode(r.document + (r.source_files ?? '')).length - new TextEncoder().encode(document + (files ?? '')).length });
  }
  if ((await readStamp())?.stamp !== before.stamp) throw new StoreError(409, 'Retention roots changed. Recompute the dry run.');
  return { policy: 'semantic-v1', ownerId, projectId, stamp: before.stamp, actions, reclaimableBytes: actions.reduce((sum, a) => sum + a.bytes, 0) };
}
export async function compactProject(db: D1Database, ownerId: string, projectId: string, expected?: Awaited<ReturnType<typeof retentionPlan>>) {
  const plan = await retentionPlan(db, ownerId, projectId);
  if (expected && JSON.stringify(expected) !== JSON.stringify(plan)) throw new StoreError(409, 'Retention plan changed. Recompute the dry run.');
  const gate = await db.prepare('SELECT retention_enabled FROM store_maintenance WHERE id = 1').first<{ retention_enabled: number }>();
  if (!gate?.retention_enabled) throw new StoreError(503, 'Compaction is disabled until restore rehearsal approval.');
  if (!plan.actions.length) return plan;
  await db.batch([
    db.prepare(`SELECT json(CASE WHEN (SELECT ${stamp} FROM projects p WHERE p.id = ? AND p.owner_id = ?) = ?
      AND (SELECT retention_enabled FROM store_maintenance WHERE id = 1) = 1 THEN 'null' ELSE 'Stale retention roots or disabled compaction' END)`).bind(projectId, ownerId, plan.stamp),
    ...plan.actions.map(a => a.table === 'representation'
      ? db.prepare('UPDATE revisions SET document = ?, source_files = ? WHERE project_id = ? AND revision = ?').bind(a.document!, a.sourceFiles ?? null, projectId, a.id)
      : a.table === 'revisions' ? db.prepare('DELETE FROM revisions WHERE project_id = ? AND revision = ?').bind(projectId, a.id)
      : a.table === 'source_snapshots' ? db.prepare('DELETE FROM source_snapshots WHERE session_id = ? AND revision = ?').bind(a.sessionId!, a.id)
      : db.prepare(`DELETE FROM ${a.table} WHERE id = ?`).bind(a.id)),
  ]);
  return plan;
}
