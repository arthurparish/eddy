import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { documentAssets } from '../src/shared/documentAssets';
import { validateDocument } from '../sites-worker/validation';
import { recoveryAvailabilityKey } from '../sites-worker/storeAvailability';

// Disposable operator rehearsal only. Configuration/decisions are captured separately at frozen cutover.
const tables = ['projects','revisions','composition_sessions','source_snapshots','composition_builds','session_events','session_summaries','assets','browser_operations','benchmark_campaigns','benchmark_runs','asset_transfers','project_deletions','benchmark_deletions','deleted_session_requests'] as const;
type Row = Record<string, any>;
type ObjectCopy = { key: string; data: string; hash: string; size: number; httpMetadata: Row; customMetadata: Row };
export type Backup = { id: string; at: string; application: string; migrations: { name: string; hash: string }[]; rows: Record<string, Row[]>; objects: ObjectCopy[]; hash: string };
export type Authority = { complete: boolean; cutoverId: string; owners: string[]; siteMap: Record<string,string>; mcpMap: Record<string,string>; trust: {issuer:string;audience:string;jwksUrl:string}; configuration: string; deletions: Row[]; deletedRequests: Row[]; revocations: Row[]; policies:Row[]; hash: string };
export const checksum = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const sealedHash = (value: any) => checksum(JSON.stringify(Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'hash'))));
export async function freeze(db: any, bucket: any) {
  const id = randomUUID();
  await bucket.put(recoveryAvailabilityKey,JSON.stringify({verified:false}));
  await db.prepare('UPDATE store_maintenance SET mutations_enabled = 0, restore_evidence = ? WHERE id = 1 AND mutations_enabled = 1').bind(id).run();
  assert.equal((await db.prepare('SELECT * FROM store_maintenance WHERE id = 1').first()).restore_evidence, id, 'Already frozen: reconcile the existing capture before restarting.');
  return id;
}
async function frozen(db: any, id: string) {
  const gate = await db.prepare('SELECT * FROM store_maintenance WHERE id = 1').first();
  assert.equal(gate.mutations_enabled, 0, 'Capture/restore requires a frozen store.');
  assert.equal(gate.restore_evidence, id, 'Cutover evidence does not cover this freeze.');
}
export async function capture(db: any, bucket: any, id: string, application: string): Promise<Backup> {
  await frozen(db, id);
  const rows: Record<string, Row[]> = {};
  // ponytail: frozen offline export scans all retained rows; use paged provider export for a measured larger store.
  for (const table of tables) rows[table] = (await db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results;
  const migrations = [];
  for (const { name } of (await db.prepare('SELECT name FROM local_migrations ORDER BY name').all()).results) migrations.push({ name, hash: checksum(await readFile(`drizzle/${name}.sql`)) });
  const objects: ObjectCopy[] = []; let cursor: string | undefined;
  do {
    const page = await bucket.list({ cursor, limit: 100 });
    for (const listed of page.objects) {
      if(listed.key===recoveryAvailabilityKey) continue; // Recovery control is never replayed from backup bytes.
      const object = await bucket.get(listed.key); assert.ok(object, 'Object changed during frozen capture.');
      const bytes = Buffer.from(await object.arrayBuffer());
      objects.push({ key: listed.key, data: bytes.toString('base64'), hash: checksum(bytes), size: bytes.length, httpMetadata: object.httpMetadata ?? {}, customMetadata: object.customMetadata ?? {} });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  await frozen(db, id);
  const value = { id, at: new Date().toISOString(), application, migrations, rows, objects, hash: '' }; value.hash = sealedHash(value); return value;
}
export async function authority(db: any, id: string, config: Pick<Authority, 'owners'|'siteMap'|'mcpMap'|'trust'|'configuration'|'complete'>): Promise<Authority> {
  await frozen(db, id);
  const value = { ...config, cutoverId: id, deletions: (await db.prepare('SELECT * FROM project_deletions ORDER BY project_id').all()).results,
    deletedRequests:(await db.prepare('SELECT * FROM deleted_session_requests ORDER BY owner_id,request_key').all()).results,
    revocations: (await db.prepare('SELECT id, owner_id, execution_revoked_at FROM projects WHERE execution_revoked_at IS NOT NULL ORDER BY id').all()).results,
    policies:(await db.prepare('SELECT * FROM storage_limits ORDER BY scope,id').all()).results, hash: '' };
  value.hash = sealedHash(value); return value;
}
const insert = (db: any, table: string, row: Row, replace = false) => {
  const columns = Object.keys(row); return db.prepare(`INSERT ${replace ? 'OR REPLACE ' : ''}INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).bind(...columns.map(c => row[c]));
};
const reconciledDeletions = (backup:Backup,current:Authority) => current.deletions.map(d=>{
  const sessions=backup.rows.composition_sessions.filter(s=>s.project_id===d.project_id).map(s=>s.id);
  const operations=backup.rows.browser_operations.filter(o=>sessions.includes(o.session_id)).map(o=>({id:o.id,sessionId:o.session_id}));
  const keys=[...new Set([...JSON.parse(d.keys_json),...backup.rows.assets.filter(a=>a.project_id===d.project_id).map(a=>`${a.project_id}/${a.id}`),...backup.rows.asset_transfers.filter(t=>t.project_id===d.project_id).map(t=>t.key)])];
  return {...d,keys_json:JSON.stringify(keys),operations_json:JSON.stringify(operations),sessions_json:JSON.stringify(sessions),state:keys.length||sessions.length?'pending':d.state};
});
export async function restore(db: any, bucket: any, backup: Backup, current: Authority) {
  // Freeze before validating inputs: a failed/interrupted restore remains inaccessible.
  await bucket.put(recoveryAvailabilityKey,JSON.stringify({verified:false}));
  await db.prepare('UPDATE store_maintenance SET mutations_enabled = 0, retention_enabled = 0, reclamation_enabled = 0, restore_evidence = ? WHERE id = 1').bind(backup.id).run();
  assert.equal(backup.hash, sealedHash(backup), 'Backup manifest integrity failed.');
  assert.equal(current.hash, sealedHash(current), 'Current authority integrity failed.');
  assert.ok(current.complete && current.cutoverId && current.configuration, 'Complete independent cutover decisions/configuration are required.');
  const owners = new Set(backup.rows.projects.map(p => p.owner_id));
  assert.ok([...owners].every(o => current.owners.includes(o)), 'Logical owner mapping evidence is incomplete.');
  assert.ok([...Object.values(current.siteMap), ...Object.values(current.mcpMap)].every(o => current.owners.includes(o)), 'Configuration cannot assign an unverified owner.');
  for (const m of backup.migrations) {
    assert.ok(await db.prepare('SELECT name FROM local_migrations WHERE name = ?').bind(m.name).first(), 'Missing compatible migration.');
    assert.equal(checksum(await readFile(`drizzle/${m.name}.sql`)), m.hash, 'Migration identity mismatch.');
  }
  for (const table of tables) assert.equal((await db.prepare(`SELECT COUNT(*) n FROM ${table}`).first()).n, 0, 'Restore requires isolated empty resources.');
  for (const object of backup.objects) {
    if(object.key===recoveryAvailabilityKey) continue;
    const bytes = Buffer.from(object.data, 'base64'); assert.equal(bytes.length, object.size); assert.equal(checksum(bytes), object.hash, 'Object manifest integrity failed.');
    await bucket.put(object.key, bytes, { httpMetadata: object.httpMetadata, customMetadata: object.customMetadata });
  }
  const writes = [db.prepare('UPDATE store_maintenance SET mutations_enabled = 1 WHERE id = 1')];
  for (const table of tables) for (const row of backup.rows[table]) writes.push(insert(db, table, row, ['session_summaries','deleted_session_requests'].includes(table)));
  const activeOwners = new Set([...Object.values(current.siteMap), ...Object.values(current.mcpMap)]);
  for (const p of backup.rows.projects) if (!p.deleted_at) {
    const revoked = current.revocations.find(r => r.id === p.id && r.owner_id === p.owner_id);
    writes.push(db.prepare('UPDATE projects SET mutation_id = ?, execution_revoked_at = coalesce(?, execution_revoked_at) WHERE id = ?').bind(randomUUID(), revoked?.execution_revoked_at ?? (!activeOwners.has(p.owner_id) ? new Date().toISOString() : null), p.id));
  }
  // Keep immutable provenance, invalidate every recovered lease and assignment, preserve terminal states.
  writes.push(db.prepare("UPDATE composition_sessions SET lease_hash = NULL, lease_until = 0, version = version + 1, status = CASE WHEN status = 'active' THEN 'pending' ELSE status END"));
  writes.push(db.prepare("UPDATE browser_operations SET executor_id = NULL, attempt = NULL, lease_until = 0, status = CASE WHEN status IN ('pending','claimed') THEN 'interrupted' ELSE status END"));
  for (const d of reconciledDeletions(backup,current)) {
    const p = backup.rows.projects.find(p => p.id === d.project_id);
    assert.ok(!p || p.owner_id === d.owner_id, 'Deletion ledger owner mismatch.');
    // Newer opaque decisions also release any old payload reintroduced by the recovery point.
    writes.push(insert(db, 'project_deletions', d, true));
  }
  for(const request of current.deletedRequests) writes.push(insert(db,'deleted_session_requests',request,true));
  for(const policy of current.policies)writes.push(insert(db,'storage_limits',policy));
  writes.push(db.prepare('UPDATE store_maintenance SET mutations_enabled = 0 WHERE id = 1'));
  await db.batch(writes); // Privileged import's brief open gate is invisible outside this atomic transaction.
  return verify(db, bucket, backup, current);
}
export async function verify(db: any, bucket: any, backup: Backup, current: Authority) {
  await frozen(db, backup.id);
  await bucket.put(recoveryAvailabilityKey,JSON.stringify({verified:false}));
  assert.equal(backup.hash,sealedHash(backup)); assert.equal(current.hash,sealedHash(current)); assert.ok(current.complete);
  const failures: { projectId: string; failure: string }[] = [], quarantined: string[] = [];
  const sessions = new Map(backup.rows.composition_sessions.map(s => [s.id, s.project_id]));
  const decisions=new Map([...backup.rows.project_deletions,...reconciledDeletions(backup,current)].map(d=>[d.project_id,d]));
  const deleted = new Set(decisions.keys());
  const sources = new Map(backup.rows.source_snapshots.map(s => [`${s.session_id}/${s.revision}`, s]));
  const objects = new Map(backup.objects.map(o => [o.key, o]));
  const required = new Set<string>();
  const fail = (projectId: string, failure: string) => failures.push({ projectId, failure });
  const canonical=(rows:Row[])=>JSON.stringify(rows.map(r=>Object.fromEntries(Object.entries(r).sort(([a],[b])=>a.localeCompare(b)))).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
  for (const table of tables) {
    const actual = (await db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results;
    let expected=structuredClone(backup.rows[table]);
    if(table==='projects') for(const p of expected) {
      const d=decisions.get(p.id), revoked=current.revocations.find(r=>r.id===p.id && r.owner_id===p.owner_id);
      if(!p.deleted_at) {
        const granted=[...Object.values(current.siteMap),...Object.values(current.mcpMap)].includes(p.owner_id);
        p.execution_revoked_at=revoked?.execution_revoked_at ?? p.execution_revoked_at;
        if(!granted && !p.execution_revoked_at) {
          p.execution_revoked_at=actual.find((r:Row)=>r.id===p.id)?.execution_revoked_at;
          if(!p.execution_revoked_at) fail(p.id,'missing-owner-revocation');
        }
        if(d) {p.deleted_at=d.created_at;p.execution_revoked_at=d.created_at;p.revision++;p.active_session_id=null;}
      }
    }
    if(table==='composition_sessions') for(const s of expected) {
      s.version++;s.lease_hash=null;s.lease_until=0;
      if(s.status==='active')s.status='pending';
      if(current.deletions.some(d=>d.project_id===s.project_id) && ['pending','active'].includes(s.status)){s.status='cancelled';s.version++;}
    }
    if(table==='browser_operations') for(const o of expected){o.executor_id=null;o.attempt=null;o.lease_until=0;if(['pending','claimed'].includes(o.status))o.status='interrupted';}
    if(table==='project_deletions')expected=[...decisions.values()];
    if(table==='deleted_session_requests') {
      const requests=[...expected,...current.deletedRequests,...backup.rows.composition_sessions.filter(s=>deleted.has(s.project_id)&&s.request_key).map(s=>({owner_id:backup.rows.projects.find(p=>p.id===s.project_id)!.owner_id,request_key:s.request_key,project_id:s.project_id}))];
      expected=[...new Map(requests.map(r=>[JSON.stringify([r.owner_id,r.request_key]),r])).values()];
    }
    const normalize=(r:Row)=>Object.fromEntries(Object.entries(r).filter(([k])=>table!=='projects'||k!=='mutation_id'));
    if(canonical(actual.map(normalize))!==canonical(expected.map(normalize)))fail('store','restored-metadata-'+table);
  }
  if(canonical((await db.prepare('SELECT * FROM storage_limits').all()).results)!==canonical(current.policies))fail('store','restored-current-limits');
  for (const p of backup.rows.projects) if (!deleted.has(p.id)) {
    const restored = await db.prepare('SELECT * FROM projects WHERE id = ?').bind(p.id).first();
    if (!restored || restored.owner_id!==p.owner_id || restored.revision!==p.revision || restored.active_session_id!==p.active_session_id) fail(p.id,'project-identity-head');
    if(restored?.mutation_id===p.mutation_id)fail(p.id,'stale-project-authority');
    for (const revision of [p.committed_revision,p.working_revision]) if (revision!==null && !backup.rows.revisions.some(r=>r.project_id===p.id && r.revision===revision)) fail(p.id,'missing-head-or-working');
  }
  for (const s of backup.rows.composition_sessions) if (!deleted.has(s.project_id)) {
    const data=JSON.parse(s.data);
    if(s.owner_id!==null && s.owner_id!==backup.rows.projects.find(p=>p.id===s.project_id)?.owner_id)fail(s.project_id,'session-ownership');
    if (!sources.has(`${s.id}/${data.sourceRevision}`) || data.buildId && !backup.rows.composition_builds.some(b=>b.id===data.buildId && b.session_id===s.id)) fail(s.project_id,'draft-provenance');
  }
  for (const s of backup.rows.source_snapshots) if (checksum(s.files) !== s.hash) fail(sessions.get(s.session_id)!, 'source-integrity');
  for (const b of backup.rows.composition_builds) {
    if (checksum(b.document) !== b.document_hash || sources.get(`${b.session_id}/${b.source_revision}`)?.hash !== b.source_hash) fail(sessions.get(b.session_id)!, 'build-provenance');
    if(JSON.parse(b.document).id!==sessions.get(b.session_id))fail(sessions.get(b.session_id)!,'build-ownership');
  }
  const assets = new Set(backup.rows.assets.map(a => `${a.project_id}/${a.id}`));
  for (const r of (await db.prepare('SELECT v.*, r.source_session_id, r.source_revision, r.document_build_id, r.document inline_document, r.source_files inline_source_files FROM revision_contents v JOIN revisions r USING(project_id,revision)').all()).results) {
    if (deleted.has(r.project_id)) continue;
    try {
      const document = JSON.parse(r.document); validateDocument(document); assert.equal(document.id, r.project_id);
      for (const a of documentAssets(document)) {const key=a.src.replace('/api/projects/', '').replace('/assets/', '/');assert.ok(key.startsWith(r.project_id+'/')&&assets.has(key),'Missing or foreign retained media linkage.');}
      if (r.source_session_id) assert.ok(sessions.get(r.source_session_id)===r.project_id && sources.has(`${r.source_session_id}/${r.source_revision}`), 'Missing or foreign historical authored source.');
      if(r.source_session_id && r.inline_source_files!==null)assert.equal(r.inline_source_files,sources.get(`${r.source_session_id}/${r.source_revision}`)!.files,'Conflicting historical source representations.');
      if(r.document_build_id) {const b=backup.rows.composition_builds.find(b=>b.id===r.document_build_id);assert.ok(b && sessions.get(b.session_id)===r.project_id && (!r.source_session_id || b.session_id===r.source_session_id && b.source_revision===r.source_revision),'Missing or foreign historical build.');if(r.inline_document!=='null')assert.equal(r.inline_document,b.document,'Conflicting historical document representations.');}
    } catch { fail(r.project_id, 'revision-dependency'); }
  }
  for (const a of backup.rows.assets) if (!deleted.has(a.project_id)) required.add(`${a.project_id}/${a.id}`);
  for (const o of backup.rows.browser_operations) {
    const result = o.result ? JSON.parse(o.result) : null;
    if (!result?.releasedAt && !deleted.has(sessions.get(o.session_id))) for (const image of result?.images ?? []) required.add(image.key);
  }
  for (const key of required) {
    const expected = objects.get(key), object = await bucket.get(key);
    const projectId = backup.rows.assets.find(a => `${a.project_id}/${a.id}` === key)?.project_id ?? sessions.get(backup.rows.browser_operations.find(o => key.startsWith(`browser-operations/${o.id}/`))?.session_id);
    if (!expected || !object || checksum(Buffer.from(await object.arrayBuffer())) !== expected.hash) fail(projectId!, 'media-unavailable-or-corrupt');
    else if (backup.rows.assets.find(a => `${a.project_id}/${a.id}` === key)?.size !== undefined && object.size !== backup.rows.assets.find(a => `${a.project_id}/${a.id}` === key)!.size) fail(projectId!, 'media-size');
  }
  for (const o of backup.objects) if (!required.has(o.key) && !o.key.startsWith('executor-') && !current.deletions.some(d => JSON.parse(d.keys_json).includes(o.key))) quarantined.push(o.key);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM composition_sessions WHERE lease_hash IS NOT NULL OR lease_until <> 0').first()).n, 0);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM browser_operations WHERE executor_id IS NOT NULL OR attempt IS NOT NULL OR status = 'claimed'").first()).n, 0);
  const mappingHash = (map: Record<string,string>) => checksum(JSON.stringify(Object.entries(map).sort(([a],[b])=>a.localeCompare(b))));
  const result = { backupId: backup.id, manifest: backup.hash, cutoverId: current.cutoverId, authority: current.hash, siteMappingHash:mappingHash(current.siteMap),mcpMappingHash:mappingHash(current.mcpMap),trustHash:checksum(JSON.stringify(current.trust)), failures, quarantined, verified: failures.length === 0 };
  if (result.verified) {
    await db.prepare('UPDATE store_maintenance SET mutations_enabled = 1, restore_evidence = ? WHERE id = 1').bind(JSON.stringify(result)).run();
    await bucket.put(recoveryAvailabilityKey,JSON.stringify({verified:true,siteMappingHash:result.siteMappingHash}));
  }
  return result;
}
