import { readFile, writeFile } from 'node:fs/promises';
// Generate the repetitive native accounting triggers from the same migration's frozen column manifest.
const file='drizzle/0013_aggregate_limits.sql';
const schema=JSON.parse(await readFile('drizzle/meta/0013_snapshot.json','utf8'));
let sql=(await readFile(file,'utf8')).split('-- Accounting generated from 0013_snapshot.json')[0].replace(/\s*--> statement-breakpoint\s*$/,'');
let first=true;
const append=(statement:string)=>{sql+='\n--> statement-breakpoint\n'+(first?'-- Accounting generated from 0013_snapshot.json\n':'')+statement+';\n';first=false;};
const dimensions=['d1_bytes','r2_bytes','history_count','media_bytes','media_count','active_runs','active_operations','transient_bytes'];
const owned=['projects','revisions','assets','composition_sessions','source_snapshots','composition_builds','session_events','session_summaries','browser_operations','asset_transfers','benchmark_campaigns','benchmark_runs'];
const identity=(table:string,r:string)=>{
  const project=table==='projects'?`${r}.id`:table==='benchmark_campaigns'?'NULL':['revisions','assets','composition_sessions','asset_transfers','benchmark_runs'].includes(table)?`${r}.project_id`:`(SELECT project_id FROM composition_sessions WHERE id=${r}.session_id)`;
  const owner=['projects','asset_transfers','benchmark_campaigns'].includes(table)?`${r}.owner_id`:`(SELECT owner_id FROM projects WHERE id=${project})`;
  return {project,owner};
};
const values=(table:string,r:string)=>{
  const payload=Object.keys(schema.tables[table].columns).map(c=>`coalesce(length(cast(${r}.${c} AS blob)),0)`).join('+');
  const fields:Record<string,string>={d1_bytes:payload};
  if(table==='revisions')fields.history_count=`(${r}.kind <> 'checkpoint')`;
  if(table==='assets')Object.assign(fields,{r2_bytes:`${r}.size`,media_bytes:`${r}.size`,media_count:'1'});
  if(table==='composition_sessions')fields.active_runs=`(${r}.status NOT IN ('completed','cancelled'))`;
  if(table==='browser_operations')fields.active_operations=`(${r}.status IN ('pending','claimed'))`;
  if(table==='asset_transfers')Object.assign(fields,{transient_bytes:`${r}.reserved_bytes`,media_bytes:`CASE WHEN ${r}.operation_id IS NULL THEN ${r}.reserved_bytes ELSE 0 END`,media_count:`(${r}.operation_id IS NULL AND ${r}.state IN ('staging','failed'))`});
  return dimensions.map(d=>fields[d]??'0');
};
append(`INSERT INTO asset_transfers (id, project_id, owner_id, key, state, active, created_at, reserved_bytes, operation_id)
 SELECT 'retained-transport/'||o.id||'/'||image.key, s.project_id, p.owner_id, json_extract(CASE WHEN image.type='object' THEN image.value ELSE 'null' END,'$.key'), 'transport', 0, coalesce(s.started_at,s.updated_at), json_extract(CASE WHEN image.type='object' THEN image.value ELSE 'null' END,'$.bytes'), o.id
 FROM browser_operations o JOIN composition_sessions s ON s.id=o.session_id JOIN projects p ON p.id=s.project_id, json_each(CASE WHEN json_valid(o.result) THEN o.result ELSE 'null' END,'$.images') image
 WHERE json_extract(CASE WHEN json_valid(o.result) THEN o.result ELSE 'null' END,'$.releasedAt') IS NULL AND json_type(CASE WHEN image.type='object' THEN image.value ELSE 'null' END,'$.key')='text' AND json_type(CASE WHEN image.type='object' THEN image.value ELSE 'null' END,'$.bytes')='integer' AND json_extract(CASE WHEN image.type='object' THEN image.value ELSE 'null' END,'$.bytes')>=0
 AND NOT EXISTS (SELECT 1 FROM asset_transfers t WHERE t.key=json_extract(CASE WHEN image.type='object' THEN image.value ELSE 'null' END,'$.key'))`);
for(const t of owned)for(const scope of ['project','owner']) {
  const i=identity(t,'r'), id=scope==='project'?i.project:i.owner;
  append(`INSERT INTO storage_usage (scope,id,owner_id,${dimensions.join(',')}) SELECT '${scope}',${id},${i.owner},${values(t,'r').map(v=>`SUM(${v})`).join(',')} FROM ${t} r WHERE ${id} IS NOT NULL AND ${i.owner} IS NOT NULL GROUP BY ${id},${i.owner} ON CONFLICT(scope,id) DO UPDATE SET ${dimensions.map(d=>`${d}=${d}+excluded.${d}`).join(',')}`);
}
for (const [d,label] of Object.entries({retained_bytes:'retained storage',history_count:'retained history',media_bytes:'uploaded media bytes',media_count:'uploaded media count',active_runs:'concurrent authoring runs',active_operations:'concurrent browser operations',transient_bytes:'transient storage'})) {
  const next=d==='retained_bytes'?'NEW.d1_bytes+NEW.r2_bytes+NEW.transient_bytes':`NEW.${d}`, old=d==='retained_bytes'?'OLD.d1_bytes+OLD.r2_bytes+OLD.transient_bytes':`OLD.${d}`;
  append(`CREATE TRIGGER limit_${d} BEFORE UPDATE ON storage_usage WHEN NEW.releasing=0 AND ${next}>${old} AND EXISTS (SELECT 1 FROM storage_limits q WHERE q.scope=NEW.scope AND q.id=NEW.id AND q.${d} IS NOT NULL AND ${next}>q.${d}) BEGIN SELECT RAISE(ABORT,'Quota reached: ${label}. Saved work is unchanged; release eligible storage/work or contact the workspace administrator.'); END`);
}
for (const t of owned) for (const action of ['INSERT','UPDATE','DELETE']) {
  const r=action==='DELETE'?'OLD':'NEW', i=identity(t,r), v=values(t,r), prior=values(t,'OLD');
  const delta=v.map((n,k)=>action==='DELETE'?`-(${n})`:action==='UPDATE'?`(${n})-(${prior[k]})`:`(${n})`);
  // Bounded safety/placement bookkeeping must still release authority while payload admission is full.
  const bookkeeping=action!=='UPDATE'?'0':t==='composition_sessions'?"(NEW.status='cancelled' AND OLD.status<>'cancelled' AND NEW.data=OLD.data)":t==='browser_operations'?"(NEW.payload=OLD.payload AND ((NEW.status IN ('done','failed','interrupted') AND OLD.status IN ('pending','claimed')) OR (NEW.cleaned<>OLD.cleaned AND NEW.result IS OLD.result)))":t==='projects'?"(NEW.revision=OLD.revision AND NEW.context_json=OLD.context_json AND NEW.title=OLD.title AND NEW.active_session_id IS OLD.active_session_id AND (NEW.execution_revoked_at IS NOT NULL OR NEW.archived_at IS NOT OLD.archived_at))":'0';
  const statements=[];
  for(const scope of ['project','owner']) {
    const id=scope==='project'?i.project:i.owner;
    statements.push(`INSERT OR IGNORE INTO storage_usage (scope,id,owner_id) SELECT '${scope}',${id},${i.owner} WHERE ${id} IS NOT NULL AND ${i.owner} IS NOT NULL`);
    statements.push(`UPDATE storage_usage SET ${dimensions.map((d,k)=>`${d}=${d}+(${delta[k]})`).join(',')}, releasing=EXISTS(SELECT 1 FROM project_deletions WHERE project_id=${i.project} AND owner_id=${i.owner}) OR EXISTS(SELECT 1 FROM benchmark_deletions WHERE project_id=${i.project} AND owner_id=${i.owner}) OR ${bookkeeping} WHERE scope='${scope}' AND id=${id}`);
  }
  append(`CREATE TRIGGER account_${t}_${action} AFTER ${action} ON ${t} BEGIN ${statements.join('; ')}; END`);
}
for(const table of ['storage_limits','storage_usage'])for(const action of ['INSERT','UPDATE','DELETE'])append(`CREATE TRIGGER restore_gate_${table}_${action} BEFORE ${action} ON ${table} WHEN coalesce((SELECT mutations_enabled FROM store_maintenance WHERE id=1),0)<>1 BEGIN SELECT RAISE(ABORT,'Storage is offline for verified recovery'); END`);
for(const action of ['INSERT','UPDATE'])append(`CREATE TRIGGER valid_limits_${action} BEFORE ${action} ON storage_limits WHEN NEW.scope NOT IN ('owner','project') OR length(trim(NEW.evidence))=0 OR ${['retained_bytes','history_count','media_bytes','media_count','active_runs','active_operations','transient_bytes'].map(d=>`(NEW.${d} IS NOT NULL AND (typeof(NEW.${d})<>'integer' OR NEW.${d}<0))`).join(' OR ')} BEGIN SELECT RAISE(ABORT,'Limits require nonnegative integer ceilings and approved measurement evidence'); END`);
await writeFile(file,sql);
// Keep 0013 immutable; replace only its transport UPDATE trigger in the additive review migration.
const reviewFile='drizzle/0014_deleted_session_requests.sql', marker='-- Verified transport release accounting';
let review=(await readFile(reviewFile,'utf8')).split(marker)[0].replace(/\s*--> statement-breakpoint\s*$/,'');
const transportTrigger=sql.match(/CREATE TRIGGER account_browser_operations_UPDATE[^\n]+/)![0];
const release=" OR CASE WHEN json_valid(NEW.result) AND json_valid(OLD.result) THEN (OLD.cleaned=-1 AND NEW.cleaned=1 AND NEW.status=OLD.status AND OLD.status IN ('done','failed','interrupted') AND json_type(NEW.result,'$.releasedAt') IN ('integer','real') AND json_extract(NEW.result,'$.releasedAt')>=0 AND json_extract(NEW.result,'$.releasedAt')=cast(json_extract(NEW.result,'$.releasedAt') AS integer) AND NEW.result=json_set(OLD.result,'$.releasedAt',json_extract(NEW.result,'$.releasedAt'))) ELSE 0 END";
const revised=transportTrigger.replaceAll('(NEW.cleaned<>OLD.cleaned AND NEW.result IS OLD.result)', '(NEW.cleaned<>OLD.cleaned AND NEW.result IS OLD.result)'+release);
review+='\n--> statement-breakpoint\n'+marker+'\nDROP TRIGGER account_browser_operations_UPDATE;\n--> statement-breakpoint\n'+revised+'\n';
await writeFile(reviewFile,review);
