import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { StoreError } from './projectStore';
import { operational, tracked } from './operational';

type Receipt = { project_id: string; owner_id: string; decision_id: string; keys_json: string; operations_json: string; sessions_json: string; state: string };
const receipt = (db: D1Database, owner: string, id: string) => db.prepare('SELECT * FROM project_deletions WHERE project_id = ? AND owner_id = ?').bind(id, owner).first<Receipt>();
export async function deleteProject(db: D1Database, bucket: R2Bucket, owner: string, id: string, confirmation: unknown, authorize = () => {}) {
  if (confirmation !== id) throw new StoreError(400, 'Confirm irreversible deletion of this Project. Neither you nor an administrator can recover it.');
  let accepted = await receipt(db, owner, id);
  if (!accepted) {
    const found = await db.prepare('SELECT id FROM projects WHERE id = ? AND owner_id = ? AND deleted_at IS NULL AND execution_revoked_at IS NULL').bind(id, owner).first();
    if (!found) throw new StoreError(404, 'Project not found.');
    authorize();
    try {
      await db.prepare(`INSERT OR IGNORE INTO project_deletions (project_id, owner_id, decision_id, keys_json, operations_json, sessions_json, state, created_at)
        SELECT p.id, p.owner_id, ?,
          (SELECT json_group_array(key) FROM (SELECT project_id || '/' || id key FROM assets WHERE project_id = p.id UNION SELECT key FROM asset_transfers WHERE project_id = p.id AND owner_id = p.owner_id)),
          (SELECT json_group_array(json_object('id', o.id, 'sessionId', s.id)) FROM browser_operations o JOIN composition_sessions s ON s.id = o.session_id WHERE s.project_id = p.id),
          (SELECT json_group_array(id) FROM composition_sessions WHERE project_id = p.id), 'pending', ?
        FROM projects p WHERE p.id = ? AND p.owner_id = ? AND p.deleted_at IS NULL AND p.execution_revoked_at IS NULL AND p.is_benchmark = 0
          AND NOT EXISTS (SELECT 1 FROM benchmark_runs WHERE project_id = p.id)
          -- A take in a set is kept until whole-set deletion exists: its comparison run still references the project.
          AND NOT EXISTS (SELECT 1 FROM comparison_runs WHERE project_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM composition_sessions WHERE project_id = p.id AND json_extract(data, '$.benchmark') = 1)
          AND NOT EXISTS (SELECT 1 FROM revisions r WHERE r.project_id <> p.id AND (r.source_session_id IN (SELECT id FROM composition_sessions WHERE project_id = p.id) OR r.document_build_id IN (SELECT b.id FROM composition_builds b JOIN composition_sessions s ON s.id = b.session_id WHERE s.project_id = p.id)))`)
        .bind(crypto.randomUUID(), new Date().toISOString(), id, owner).run();
    } catch (error) { accepted = await receipt(db, owner, id); if (!accepted) throw error; }
    accepted ??= await receipt(db, owner, id);
    if (!accepted) throw new StoreError(409, 'Project scope changed or protected benchmark evidence exists. Nothing was deleted.');
  }
  // A receipt is the irreversible point. Cleanup failure never invalidates semantic acceptance.
  try { await reclaimProject(db, bucket, owner, id); }
  catch { operational({operation:'reclamation',ownerId:owner,projectId:id,failure:'cleanup-pending',outcome:'pending'}); }
  return { deleted: true };
}

export async function reclaimProject(db: D1Database, bucket: R2Bucket, owner: string, id: string) {
  const result=await reclamationLock(db, () => reclaimUnlocked(db, bucket, owner, id));
  operational({operation:'reclamation',ownerId:owner,projectId:id,outcome:result.state==='complete'?'accepted':result.state==='uncertain'?'uncertain':'pending'});return result;
}
async function reclamationLock<T>(db: D1Database, work: () => Promise<T>) {
  const path = '$.' + JSON.stringify(crypto.randomUUID());
  const change = async (holding: boolean) => {
    const sql = holding
      ? `UPDATE store_maintenance SET reclamations_active = reclamations_active + 1, reclamation_holders = json_set(reclamation_holders, ?, 1)
        WHERE id = 1 AND mutations_enabled = 1 AND json_type(reclamation_holders, ?) IS NULL`
      : `UPDATE store_maintenance SET reclamations_active = reclamations_active - 1, reclamation_holders = json_remove(reclamation_holders, ?)
        WHERE id = 1 AND reclamations_active > 0 AND json_extract(reclamation_holders, ?) = 1`;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { await db.prepare(sql).bind(path, path).run(); } catch { /* Reconcile this exact holder after an uncertain acknowledgement. */ }
      try {
        const row = await db.prepare('SELECT json_extract(reclamation_holders, ?) holder FROM store_maintenance WHERE id = 1').bind(path).first<{ holder: number | null }>();
        if (row && (holding ? row.holder === 1 : row.holder === null)) return true;
      } catch { /* Both guarded statements are safe to retry. */ }
    }
    return false;
  };
  try {
    if (!await change(true)) throw new StoreError(503, 'Storage is offline or reclamation registration could not be confirmed.');
    return await work();
  } finally {
    // Even uncertain acquisition can release only its own holder. Never expire an unresolved R2 cleanup.
    if (!await change(false)) throw new StoreError(503, 'Reclamation activity release is pending; verified recovery remains blocked.');
  }
}
async function reclaimUnlocked(db: D1Database, bucket: R2Bucket, owner: string, id: string) {
  const r = await receipt(db, owner, id); if (!r) throw new StoreError(404, 'Project deletion not found.');
  if (r.state === 'complete') return { state: 'complete' };
  const gate = await db.prepare('SELECT reclamation_enabled FROM store_maintenance WHERE id = 1').first<{ reclamation_enabled: number }>();
  if (!gate?.reclamation_enabled) return { state: 'pending' };
  const producers = await db.prepare(`SELECT
    (SELECT COUNT(*) FROM asset_transfers WHERE project_id = ? AND active > 0) +
    (SELECT COALESCE(SUM(o.active_uploads), 0) FROM browser_operations o JOIN composition_sessions s ON s.id = o.session_id WHERE s.project_id = ?) n`).bind(id, id).first<{ n: number }>();
  if (producers?.n) return { state: 'pending' };
  const keys = JSON.parse(r.keys_json) as string[];
  // Only metadata/transfer-proved keys are owned. An unexplained prefix object remains uncertain.
  for (const key of keys) await bucket.delete(key);
  const operations = JSON.parse(r.operations_json) as { id: string; sessionId: string }[];
  for (const op of operations) {
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix: `browser-operations/${op.id}/`, cursor, limit: 100 });
      if (page.objects.length) await bucket.delete(page.objects.map(o => o.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    await bucket.delete([`executor-signals/${encodeURIComponent(owner)}/${op.sessionId}/${op.id}`, `executor-outcomes/${encodeURIComponent(owner)}/${op.id}`]);
  }
  for (const session of JSON.parse(r.sessions_json) as string[]) await bucket.delete(`executor-state/${encodeURIComponent(owner)}/${session}`);
  const unexplained = (await bucket.list({ prefix: id + '/', limit: 1 })).objects.length > 0;
  const sessions = 'SELECT id FROM composition_sessions WHERE project_id = ?';
  await db.batch([
    db.prepare("SELECT json(CASE WHEN EXISTS (SELECT 1 FROM project_deletions WHERE project_id = ? AND owner_id = ? AND decision_id = ?) AND NOT EXISTS (SELECT 1 FROM asset_transfers WHERE project_id = ? AND active > 0) AND NOT EXISTS (SELECT 1 FROM browser_operations o JOIN composition_sessions s ON s.id = o.session_id WHERE s.project_id = ? AND o.active_uploads > 0) THEN 'null' ELSE 'Cleanup authority changed' END)").bind(id, owner, r.decision_id, id, id),
    // All Ticket 11 retained roots are released by this exact deletion scope.
    db.prepare('DELETE FROM revisions WHERE project_id = ?').bind(id),
    ...['browser_operations','session_events','session_summaries','source_snapshots','composition_builds'].map(table => db.prepare(`DELETE FROM ${table} WHERE session_id IN (${sessions})`).bind(id)),
    db.prepare('DELETE FROM composition_sessions WHERE project_id = ?').bind(id),
    db.prepare('DELETE FROM assets WHERE project_id = ?').bind(id),
    db.prepare('DELETE FROM asset_transfers WHERE project_id = ? AND active = 0').bind(id),
    db.prepare('DELETE FROM projects WHERE id = ? AND owner_id = ? AND deleted_at IS NOT NULL').bind(id, owner),
    db.prepare('UPDATE project_deletions SET state = ?, keys_json = \'[]\', operations_json = \'[]\', sessions_json = \'[]\' WHERE project_id = ? AND owner_id = ? AND decision_id = ?').bind(unexplained ? 'uncertain' : 'complete', id, owner, r.decision_id),
  ]);
  return { state: unexplained ? 'uncertain' : 'complete' };
}

export async function reclaimStaging(db: D1Database, bucket: R2Bucket) {
  return reclamationLock(db, () => stagingUnlocked(db, bucket));
}
async function stagingUnlocked(db: D1Database, bucket: R2Bucket) {
  const rows = (await db.prepare("SELECT t.* FROM asset_transfers t WHERE active = 0 AND state = 'failed' AND (operation_id IS NULL OR EXISTS (SELECT 1 FROM browser_operations o WHERE o.id=t.operation_id AND o.status IN ('done','failed','interrupted') AND o.active_uploads=0 AND (o.result IS NULL OR json_valid(o.result)))) AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.id = t.id) AND NOT EXISTS (SELECT 1 FROM browser_operations o, json_each(CASE WHEN json_valid(o.result) THEN o.result ELSE 'null' END, '$.images') image WHERE o.id = t.operation_id AND json_extract(CASE WHEN image.type='object' THEN image.value ELSE 'null' END,'$.key') = t.key) ORDER BY created_at LIMIT 20").all<{ id: string; project_id: string; owner_id: string; key: string }>()).results;
  for (const t of rows) {
    await tracked('reclamation',t.owner_id,t.project_id,async()=>{
      await bucket.delete(t.key);
      await db.prepare("DELETE FROM asset_transfers WHERE id = ? AND owner_id = ? AND state = 'failed' AND active = 0 AND NOT EXISTS (SELECT 1 FROM assets WHERE id = ?)").bind(t.id, t.owner_id, t.id).run();
    });
  }
  // Scoped disposable-benchmark deletion receipts also release orphaned transfer reservations.
  const released=(await db.prepare("SELECT t.* FROM asset_transfers t WHERE active=0 AND EXISTS(SELECT 1 FROM benchmark_deletions d WHERE d.project_id=t.project_id AND d.owner_id=t.owner_id AND d.state='complete') AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.id=t.project_id) ORDER BY created_at LIMIT 20").all<{id:string;key:string;owner_id:string;project_id:string}>()).results;
  for(const t of released) await tracked('reclamation',t.owner_id,t.project_id,async()=>{await bucket.delete(t.key);await db.prepare('DELETE FROM asset_transfers WHERE id=? AND active=0').bind(t.id).run();});
}
export async function cleanupProjects(db: D1Database, bucket: R2Bucket) {
  const gate = await db.prepare('SELECT reclamation_enabled FROM store_maintenance WHERE id = 1').first<{ reclamation_enabled: number }>();
  if (!gate?.reclamation_enabled) return;
  for (const r of (await db.prepare("SELECT project_id, owner_id FROM project_deletions WHERE state <> 'complete' ORDER BY created_at LIMIT 10").all<{ project_id: string; owner_id: string }>()).results) {
    try { await reclaimProject(db, bucket, r.owner_id, r.project_id); }
    catch { operational({operation:'reclamation',ownerId:r.owner_id,projectId:r.project_id,failure:'cleanup-pending',outcome:'pending'}); }
  }
  await reclaimStaging(db, bucket);
}
