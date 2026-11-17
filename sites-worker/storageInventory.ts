import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import type { CompositionDocument } from '../src/editor/document';
import { documentAssets } from '../src/shared/documentAssets';
import { retentionPlan } from './historyRetention';
import { recoveryAvailabilityKey } from './storeAvailability';

// Operator-only, read-only inventory. Release evidence is an input to a report, never an executor.
export type Release = { key: string; rule: 'Ticket 03: explicit project Delete released this project scope' | 'Ticket 03: proven failed/never-acknowledged staging transfer released after reconciliation' | 'Ticket 03: browser transport purpose ended with no producer, consumer or evidence dependency'; ownerId: string | null; projectId: string | null; rootsChecked: string[]; proof: string };
export type Item = {
  id: string; ownerId: string | null; projectId: string | null; dataClass: string;
  store: 'D1' | 'R2'; location: string; bytes: number | null;
  disposition: 'keep' | 'reclaim' | 'uncertain'; certainty: 'certain' | 'ambiguous';
  classification?: 'keep' | 'reclaimable' | 'uncertain';
  reclaimableBytes?: number;
  rule: string; rootsChecked: string[];
};
type Row = Record<string, string | number | null>;
export const inventoryRoots = ['project/history', 'recovery', 'sessions/source/builds/events', 'assets/imports', 'benchmark', 'browser operations', 'R2 metadata'];
const payloadBytes = (columns: string[]) => columns.map(column => `coalesce(length(cast(${column} as blob)),0)`).join(' + ') || '0';

async function rows(db: D1Database, table: string, columns: string[], payload: string[]) {
  const result: Row[] = [];
  let after = 0;
  for (;;) {
    const page = (await db.prepare(`SELECT rowid AS _rowid, ${columns.join(', ')}, ${payloadBytes(payload)} AS _bytes FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 100`).bind(after).all<Row>()).results;
    result.push(...page);
    if (page.length < 100) return result;
    after = Number(page.at(-1)!._rowid);
  }
}

export async function storageInventory(db: D1Database, bucket: R2Bucket, options: { now: number; releases?: Release[]; referenceScan?: boolean } ) {
  const releases = new Map((options.releases ?? []).map(release => [release.key, release]));
  const observedRoots = ['D1 project/revision metadata', 'D1 session/source/build/event metadata', 'D1 asset metadata', 'D1 benchmark metadata', 'D1 browser-operation metadata', 'R2 object listing', ...(options.referenceScan === false ? [] : ['saved document media references'])];
  const sessionColumns = new Set((await db.prepare('PRAGMA table_info(composition_sessions)').all<{ name: string }>()).results.map(row => row.name));
  const projectColumns = (await db.prepare('PRAGMA table_info(projects)').all<{ name: string }>()).results.map(row => row.name);
  const operationColumns = (await db.prepare('PRAGMA table_info(browser_operations)').all<{ name: string }>()).results.map(row => row.name);
  const campaignColumns = (await db.prepare('PRAGMA table_info(benchmark_campaigns)').all<{ name: string }>()).results.map(row => row.name);
  const revisionColumns = (await db.prepare('PRAGMA table_info(revisions)').all<{ name: string }>()).results.map(row => row.name);
  const data = await Promise.all([
    rows(db, 'projects', ['id', 'owner_id', 'revision'], projectColumns),
    rows(db, 'revisions', ['project_id', 'revision', ...(revisionColumns.includes('kind') ? ['kind'] : [])], revisionColumns),
    rows(db, 'assets', ['id', 'project_id', 'size'], ['id', 'project_id', 'filename', 'content_type', 'size', 'created_at', 'metadata_json']),
    rows(db, 'composition_sessions', ['id', 'project_id', 'status'], [...sessionColumns]),
    rows(db, 'session_events', ['id', 'session_id', 'event', 'details', 'build_id'], ['id', 'session_id', 'at', 'event', 'source_revision', 'build_id', 'details']),
    rows(db, 'source_snapshots', ['session_id', 'revision'], ['session_id', 'revision', 'files', 'hash', 'created_at']),
    rows(db, 'composition_builds', ['id', 'session_id'], ['id', 'session_id', 'source_revision', 'source_hash', 'document', 'document_hash', 'created_at']),
    rows(db, 'browser_operations', ['id', 'session_id', 'owner_id', 'kind', 'status', 'expires_at', ...(operationColumns.includes('active_uploads') ? ['active_uploads'] : []),...(operationColumns.includes('result')?['result']:[])], operationColumns),
    rows(db, 'benchmark_campaigns', ['id', 'owner_id'], campaignColumns),
    rows(db, 'benchmark_runs', ['id', 'campaign_id', 'project_id', 'session_id'], ['id', 'campaign_id', 'blind_id', 'brief_id', 'repeat', 'project_id', 'session_id', 'baseline_document_hash', 'baseline_source_hash', 'evaluation_json']),
  ]);
  const [projects, revisions, assets, sessions, events, sources, builds, operations, campaigns, runs] = data;
  const lifecycleTables = new Set((await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('project_deletions', 'asset_transfers', 'deleted_session_requests')").all<{ name: string }>()).results.map(r => r.name));
  const deletions = lifecycleTables.has('project_deletions') ? await rows(db, 'project_deletions', ['project_id','owner_id','keys_json','operations_json','sessions_json','state'], ['project_id','owner_id','decision_id','keys_json','operations_json','sessions_json','state','created_at']) : [];
  const deletedRequests = lifecycleTables.has('deleted_session_requests') ? await rows(db,'deleted_session_requests',['owner_id','request_key','project_id'],['owner_id','request_key','project_id']) : [];
  const transferColumns=lifecycleTables.has('asset_transfers')?(await db.prepare('PRAGMA table_info(asset_transfers)').all<{name:string}>()).results.map(r=>r.name):[];
  const transfers = lifecycleTables.has('asset_transfers') ? await rows(db, 'asset_transfers', ['id','project_id','owner_id','key','state','active',...(transferColumns.includes('operation_id')?['operation_id']:[])], transferColumns) : [];
  const deleted = new Map(deletions.map(d => [String(d.project_id), d]));
  const transferKeys = new Map(transfers.map(t => [String(t.key), t]));
  const deletionKeys = new Map(deletions.flatMap(d => (JSON.parse(String(d.keys_json)) as string[]).map(key => [key, d] as const)));
  const deletionOperations = new Map(deletions.flatMap(d => (JSON.parse(String(d.operations_json)) as { id: string; sessionId: string }[]).map(op => [op.id, d] as const)));
  for (const d of deletions) {
    for (const op of JSON.parse(String(d.operations_json)) as { id: string; sessionId: string }[]) {
      deletionKeys.set(`executor-signals/${encodeURIComponent(String(d.owner_id))}/${op.sessionId}/${op.id}`, d);
      deletionKeys.set(`executor-outcomes/${encodeURIComponent(String(d.owner_id))}/${op.id}`, d);
    }
    for (const id of JSON.parse(String(d.sessions_json)) as string[]) deletionKeys.set(`executor-state/${encodeURIComponent(String(d.owner_id))}/${id}`, d);
  }
  const compactionPlans = revisionColumns.includes('source_format') ? await Promise.all(projects.map(p => retentionPlan(db, String(p.owner_id), String(p.id)))) : [];
  const candidates = new Map(compactionPlans.flatMap(plan => plan.actions.map(a => [a.location, a] as const)));
  const project = new Map(projects.map(row => [String(row.id), row]));
  const session = new Map(sessions.map(row => [String(row.id), row]));
  const operation = new Map(operations.map(row => [String(row.id), row]));
  const acknowledgedTransport=new Set<string>(),uncertainOperations=new Set<string>();
  for(const op of operations)try{for(const image of JSON.parse(String(op.result??'null'))?.images??[])if(typeof image.key==='string')acknowledgedTransport.add(image.key);}catch{uncertainOperations.add(String(op.id));}
  const campaign = new Map(campaigns.map(row => [String(row.id), row]));
  const comparisonTables = new Set((await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('comparison_batches','comparison_runs')").all<{ name: string }>()).results.map(row => row.name));
  const comparisonRows = async (table: string, columns: string[]) => comparisonTables.has(table) ? rows(db, table, columns, (await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>()).results.map(row => row.name)) : [];
  const comparisonBatches = await comparisonRows('comparison_batches', ['id', 'owner_id', 'assets_project_id']);
  const comparisonRuns = await comparisonRows('comparison_runs', ['id', 'project_id', 'session_id']);
  const benchmarkProjects = new Set([...runs.map(row => String(row.project_id)), ...comparisonRuns.map(row => String(row.project_id)), ...comparisonBatches.map(row => String(row.assets_project_id))]);
  const benchmarkSessions = new Set([...runs.map(row => String(row.session_id)), ...comparisonRuns.map(row => String(row.session_id))]);
  const committed = new Set<string>();
  for (const event of events) if (event.event === 'complete' && event.details) {
    const s = session.get(String(event.session_id));
    if (s?.status !== 'completed') continue;
    try {
      const detail = JSON.parse(String(event.details)) as { projectRevision?: number };
      if (Number.isSafeInteger(detail.projectRevision)) committed.add(`${s.project_id}/${detail.projectRevision}`);
    } catch { /* Unclassified history stays protected. */ }
  }
  const assetRows = new Map(assets.map(row => [`${row.project_id}/${row.id}`, row]));
  const linked = (projectId: string | null) => projectId ? project.get(projectId) : null;
  const owner = (projectId: string | null) => linked(projectId)?.owner_id as string | null ?? (projectId ? deleted.get(projectId)?.owner_id as string | null : null) ?? null;
  const benchmark = (projectId: string | null, sessionId?: string) => !!projectId && (benchmarkProjects.has(projectId) || !!sessionId && benchmarkSessions.has(sessionId));
  const findings: { kind: string; ownerId: string | null; projectId: string | null; location: string; detail: string }[] = [];
  const headAssets = new Set<string>(), historicalAssets = new Set<string>();
  if (options.referenceScan !== false) {
    let after = 0;
    for (;;) {
      const page = (await db.prepare(revisionColumns.includes('document_build_id')
        ? 'SELECT r.rowid AS _rowid, r.project_id, r.revision, v.document FROM revisions r JOIN revision_contents v ON v.project_id = r.project_id AND v.revision = r.revision WHERE r.rowid > ? ORDER BY r.rowid LIMIT 20'
        : 'SELECT rowid AS _rowid, project_id, revision, document FROM revisions WHERE rowid > ? ORDER BY rowid LIMIT 20').bind(after).all<{ _rowid: number; project_id: string; revision: number; document: string }>()).results;
      for (const row of page) {
        try {
          const references = documentAssets(JSON.parse(row.document) as CompositionDocument);
          const target = row.revision === project.get(row.project_id)?.revision ? headAssets : historicalAssets;
          for (const reference of references) target.add(reference.src);
        } catch {
          findings.push({ kind: 'unreadable revision references', ownerId: owner(row.project_id), projectId: row.project_id, location: `revisions/${row.project_id}/${row.revision}`, detail: 'Document reference scan failed; affected assets remain protected.' });
        }
      }
      if (page.length < 20) break;
      after = page.at(-1)!._rowid;
    }
  }
  const items: Item[] = [];
  const add = (dataClass: string, store: 'D1' | 'R2', location: string, bytes: number | null, projectId: string | null, ownerId: string | null, rule: string, uncertain = false, releaseKey = location) => {
    const release = releases.get(releaseKey);
    const applicable = release?.rule === 'Ticket 03: proven failed/never-acknowledged staging transfer released after reconciliation' && dataClass === 'R2-only object'
      || release?.rule === 'Ticket 03: browser transport purpose ended with no producer, consumer or evidence dependency' && dataClass === 'browser-operation/inspection residue' && uncertain
      || release?.rule === 'Ticket 03: explicit project Delete released this project scope' && dataClass === 'R2-only object' && !!projectId && !linked(projectId);
    const matched = applicable && release && release.projectId === projectId && release.ownerId === ownerId && release.proof && release.rootsChecked.length === inventoryRoots.length && inventoryRoots.every(root => release.rootsChecked.includes(root));
    const classified = matched && release.rule === 'Ticket 03: proven failed/never-acknowledged staging transfer released after reconciliation' ? 'failed/staging upload residue' : matched && release.rule === 'Ticket 03: explicit project Delete released this project scope' ? 'deleted project residue' : dataClass;
    const d = projectId ? deleted.get(projectId) : null;
    const busy = projectId && (transfers.some(t => t.project_id === projectId && Number(t.active) > 0) || operations.some(o => session.get(String(o.session_id))?.project_id === projectId && Number(o.active_uploads) > 0));
    const scopedDelete = d && d.owner_id === ownerId && !busy && !['project deletion receipt','deleted session request'].includes(dataClass) && (store === 'D1' || deletionKeys.has(location) || location.startsWith('browser-operations/') && deletionOperations.get(location.split('/')[1]) === d);
    const staging=transferKeys.get(location),producer=staging?.operation_id?operation.get(String(staging.operation_id)):null;
    const failedStage = store === 'R2' && staging?.state === 'failed' && Number(staging.active) === 0 && !assetRows.has(location) && !acknowledgedTransport.has(location) && (!staging.operation_id || producer && !uncertainOperations.has(String(producer.id)) && ['done','failed','interrupted'].includes(String(producer.status)) && Number(producer.active_uploads)===0);
    const reclaimable = matched || candidates.has(location) || scopedDelete || failedStage;
    const duplicate=candidates.get(location+'/duplicate-payload');
    items.push({ id: location, ownerId, projectId, dataClass: classified, store, location, bytes,
      disposition: reclaimable ? 'reclaim' : uncertain ? 'uncertain' : 'keep',
      classification: reclaimable ? 'reclaimable' : uncertain ? 'uncertain' : 'keep', certainty: reclaimable || !uncertain ? 'certain' : 'ambiguous',
      reclaimableBytes:reclaimable?(candidates.get(location)?.bytes??bytes??0):(duplicate?.bytes??0),
      rule: matched ? `${release.rule}; evidence: ${release.proof}` : scopedDelete ? 'Ticket 12: accepted deletion receipt releases this exact scope after producer reconciliation.' : failedStage ? 'Ticket 12: completed, never-acknowledged staging transfer releases this exact key.' : candidates.has(location) ? 'Ticket 11: verified semantic compaction candidate.' : duplicate ? rule+' The attached plan reclaims only verified duplicate payload; the logical revision remains retained.' : rule, rootsChecked: matched ? release.rootsChecked : observedRoots });
  };
  for (const d of deletions) add('project deletion receipt', 'D1', `project_deletions/${d.project_id}`, Number(d._bytes), String(d.project_id), String(d.owner_id), 'Irreversible deletion authority survives payload cleanup and older backup restoration.');
  for (const row of comparisonBatches) add('comparison-retained evidence', 'D1', `comparison_batches/${row.id}`, Number(row._bytes), String(row.assets_project_id), String(row.owner_id), 'Frozen assignments, input/application provenance and private runner authority remain protected.');
  for (const row of comparisonRuns) add('comparison-retained evidence', 'D1', `comparison_runs/${row.id}`, Number(row._bytes), String(row.project_id), owner(String(row.project_id)), 'Independent run inputs, asset hashes, applied runtime and human picks remain protected.');
  for (const r of deletedRequests) add('deleted session request', 'D1', `deleted_session_requests/${r.owner_id}/${r.request_key}`, Number(r._bytes), String(r.project_id), String(r.owner_id), 'Accepted creation identity remains fenced after irreversible Project cleanup.');
  for (const t of transfers) add('asset transfer', 'D1', `asset_transfers/${t.id}`, Number(t._bytes), String(t.project_id), String(t.owner_id), Number(t.active) > 0 ? 'An active producer blocks cleanup.' : t.state === 'accepted' || t.state === 'transport' ? 'Acknowledged asset/retained transport provenance and byte reservation remain protected.' : 'Failed staging is eligible only after producer completion and acceptance reconciliation.', t.state === 'staging');
  for (const row of projects) add('project', 'D1', `projects/${row.id}`, Number(row._bytes), String(row.id), String(row.owner_id), 'Project identity and current authoring context are retained.');
  for (const row of revisions) {
    const id = String(row.project_id), current = linked(id), historical = Number(row.revision) !== Number(current?.revision);
    const provedCommit = row.kind === 'manual' || row.kind === 'agent' || committed.has(`${id}/${row.revision}`);
    add(provedCommit ? 'meaningful committed revision' : row.kind === 'checkpoint' ? 'recovery checkpoint' : historical ? 'existing/unclassified history' : 'current saved revision/recovery', 'D1', `revisions/${id}/${row.revision}`, Number(row._bytes), id, owner(id),
      provedCommit ? 'Ticket 01: explicit committed kind or accepted completion proves meaningful history.' : row.kind === 'checkpoint' ? 'Ticket 11: explicit recovery checkpoint; current state and captured run baselines remain protected.' : historical ? 'Ticket 01: unclassified history remains protected.' : 'Current saved head and recovery state remain protected.', !provedCommit && row.kind !== 'checkpoint' && (historical || !current));
    if (historical && !provedCommit && row.kind !== 'checkpoint') findings.push({ kind: 'ambiguous pre-contract revision history', ownerId: owner(id), projectId: id, location: `revisions/${id}/${row.revision}`, detail: 'Physical row may be a meaningful commit or a recovery checkpoint; preserve.' });
  }
  for (const row of sessions) {
    const id = String(row.project_id);
    add(benchmark(id, String(row.id)) ? 'benchmark-retained evidence' : 'composition run/session', 'D1', `composition_sessions/${row.id}`, Number(row._bytes), id, owner(id), benchmark(id, String(row.id)) ? 'Benchmark evidence retained pending Ticket 08 disposition.' : 'Saved run intent, draft/final state and provenance remain protected.', !linked(id));
  }
  for (const [table, rows, category] of [
    ['session_events', events, 'session event'], ['source_snapshots', sources, 'source snapshot'], ['composition_builds', builds, 'build'],
  ] as const) for (const row of rows) {
    const s = session.get(String(row.session_id)), id = s ? String(s.project_id) : null;
    const suffix = table === 'source_snapshots' ? `${row.session_id}/${row.revision}` : row.id;
    add(benchmark(id, String(row.session_id)) ? 'benchmark-retained evidence' : category, 'D1', `${table}/${suffix}`, Number(row._bytes), id, owner(id),
      benchmark(id, String(row.session_id)) ? 'Benchmark evidence retained pending Ticket 08 disposition.' : 'Ticket 11: retained source/build/provenance root or verified intermediate compaction candidate.', !s || !linked(id));
  }
  for (const row of campaigns) add('benchmark-retained evidence', 'D1', `benchmark_campaigns/${row.id}`, Number(row._bytes), null, String(row.owner_id), 'Benchmark campaign is a durable evidence root.');
  for (const row of runs) {
    const id = String(row.project_id), c = campaign.get(String(row.campaign_id));
    add('benchmark-retained evidence', 'D1', `benchmark_runs/${row.id}`, Number(row._bytes), id, owner(id) ?? c?.owner_id as string | null ?? null, 'Benchmark assignment/evaluation is retained pending Ticket 08 disposition.', !c || !linked(id));
  }
  const optional = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('session_summaries', 'store_generation', 'local_migrations', 'benchmark_deletions','store_maintenance','storage_usage','storage_limits')").all<{ name: string }>()).results;
  const present = new Set(optional.map(row => row.name));
  for(const table of ['store_maintenance','storage_usage','storage_limits'])if(present.has(table)) {
    const columns=(await db.prepare(`PRAGMA table_info(${table})`).all<{name:string}>()).results.map(r=>r.name);
    for(const row of await rows(db,table,columns,columns))add('technical store metadata','D1',`${table}/${row.scope??''}/${row.id}`,Number(row._bytes),null,null,'Maintenance, usage counters and approved operational policy are system control state.');
  }
  if (present.has('benchmark_deletions')) for (const row of await rows(db, 'benchmark_deletions', ['id', 'owner_id', 'project_id'], ['id', 'owner_id', 'campaign_id', 'project_id', 'session_id', 'keys_json', 'operations_json', 'state', 'created_at']))
    add('benchmark deletion receipt', 'D1', `benchmark_deletions/${row.id}`, Number(row._bytes), row.project_id === null ? null : String(row.project_id), String(row.owner_id), 'Durable disposable-benchmark deletion authority and retry receipt survive reclaimed project/run rows.');
  if (present.has('session_summaries')) for (const row of await rows(db, 'session_summaries', ['session_id'], ['session_id', 'first_at', 'last_at', 'terminal_at', 'terminal_event', 'event_count', 'counts', 'wrote', 'built', 'inspected', 'wrote_since_inspection', 'writes_after_inspection', 'builds_after_inspection', 'loops', 'self_passes', 'final_project_revision', 'final_source_bytes'])) {
    const s = session.get(String(row.session_id)), id = s ? String(s.project_id) : null;
    add(benchmark(id, String(row.session_id)) ? 'benchmark-retained evidence' : 'session summary metadata', 'D1', `session_summaries/${row.session_id}`, Number(row._bytes), id, owner(id), 'Derived run summary is retained with the session for current query behavior.', !s);
  }
  if (present.has('store_generation')) for (const row of await rows(db, 'store_generation', ['generation'], ['generation']))
    add('technical store metadata', 'D1', `store_generation/${row.generation}`, Number(row._bytes), null, null, 'Store generation is required to interpret this D1 store.');
  if (present.has('local_migrations')) for (const row of await rows(db, 'local_migrations', ['name'], ['name']))
    add('technical store metadata', 'D1', `local_migrations/${row.name}`, Number(row._bytes), null, null, 'Disposable preview migration journal is required to interpret this local store.');
  for (const row of operations) {
    const s = session.get(String(row.session_id)), id = s ? String(s.project_id) : null;
    const expired = Number(row.expires_at) < options.now;
    add('browser-operation/inspection residue', 'D1', `browser_operations/${row.id}`, Number(row._bytes), id, String(row.owner_id),
      expired ? 'Expired operation: investigate consumer/producer and benchmark roots before release; expiry alone is insufficient.' : 'Unexpired browser transport/inspection operation.', expired || !s);
    if (expired) findings.push({ kind: 'expired browser operation', ownerId: String(row.owner_id), projectId: id, location: `browser_operations/${row.id}`, detail: 'Expiry alone does not prove the consumer or producer is finished.' });
  }
  for (const row of assets) {
    const id = String(row.project_id);
    const url = `/api/projects/${id}/assets/${row.id}`;
    if (options.referenceScan !== false && historicalAssets.has(url) && !headAssets.has(url)) {
      findings.push({ kind: 'historical media absent from current head', ownerId: owner(id), projectId: id, location: `assets/${row.id}`, detail: 'A retained historical document references this acknowledged original upload.' });
      findings.push({ kind: 'replaced/removed acknowledged asset', ownerId: owner(id), projectId: id, location: `assets/${row.id}`, detail: 'Historical document use ended in the current head; the row cannot distinguish replacement from removal. Collection and history still protect it.' });
    } else if (options.referenceScan !== false && !headAssets.has(url)) findings.push({ kind: 'acknowledged asset absent from current head', ownerId: owner(id), projectId: id, location: `assets/${row.id}`, detail: 'It may be unused or replaced; the current document cannot decide. It remains a project asset.' });
    add(benchmark(id) ? 'benchmark-retained evidence' : 'ordinary project asset', 'D1', `assets/${row.id}`, Number(row._bytes), id, owner(id),
      linked(id) ? 'Ticket 03: acknowledged upload remains a project asset through replacement and historical use.' : 'Missing project root; ownership/deletion outcome unresolved.', !linked(id));
  }
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ cursor, limit: 1000 });
    for (const object of page.objects) {
      const parts = object.key.split('/');
      if (parts[0] === 'browser-operations') {
        const op = operation.get(parts[1]);
        const proof = deletionOperations.get(parts[1]);
        const s = op ? session.get(String(op.session_id)) : null, id = s ? String(s.project_id) : proof ? String(proof.project_id) : null;
        add('browser-operation/inspection residue', 'R2', object.key, object.size, id, op ? String(op.owner_id) : proof ? String(proof.owner_id) : null,
          op ? 'Inspection bytes retained while operation outcome/consumer remains unresolved.' : 'R2-only inspection object: missing operation metadata; investigate.', !op || Number(op.expires_at) < options.now);
      } else if (object.key === 'executor-cleanup/cursor') {
        add('technical store metadata', 'R2', object.key, object.size, null, null, 'System-owned bounded cleanup cursor; replaced or removed each scheduled pass.');
      } else if(object.key===recoveryAvailabilityKey) {
        add('technical store metadata','R2',object.key,object.size,null,null,'Trusted recovery availability control; never replayed from backup or released with a Project.');
      } else if (['executor-state', 'executor-signals', 'executor-outcomes'].includes(parts[0])) {
        const op = operation.get(parts[0] === 'executor-signals' ? parts[3] : parts[2]);
        const s = session.get(parts[0] === 'executor-outcomes' ? String(op?.session_id) : parts[2]);
        const id = s ? String(s.project_id) : null, linkedOwner = owner(id);
        const matched = linkedOwner !== null && parts[1] === encodeURIComponent(linkedOwner)
          && (parts[0] === 'executor-state' ? parts.length === 3 : !!op && op.owner_id === linkedOwner && op.session_id === s?.id && parts.length === (parts[0] === 'executor-signals' ? 4 : 3));
        const proof = deletionKeys.get(object.key);
        add('executor metadata', 'R2', object.key, object.size, matched ? id : proof ? String(proof.project_id) : null, matched ? linkedOwner : proof ? String(proof.owner_id) : null,
          matched ? 'Executor wake/state/outcome metadata retained with its D1 run and operation provenance.' : 'Executor hint has missing or mismatched D1 provenance; preserve and investigate.', !matched);
      } else {
        const asset = assetRows.get(object.key), release = releases.get(object.key), proved = deletionKeys.get(object.key) ?? transferKeys.get(object.key);
        const id = asset ? String(asset.project_id) : proved ? String(proved.project_id) : release?.projectId ?? null;
        const objectOwner = asset ? owner(id) : proved ? String(proved.owner_id) : release?.ownerId ?? null;
        const mismatch = !!asset && Number(asset.size) !== object.size;
        add(asset ? benchmark(id) ? 'benchmark-retained evidence' : 'ordinary project asset' : 'R2-only object', 'R2', object.key, object.size, id, objectOwner,
          asset ? mismatch ? 'D1 asset size differs from listed R2 size; preserve and investigate integrity.' : 'Ticket 03: acknowledged upload remains protected, even when replaced or absent from current head.' : 'No proven matching durable metadata; failed/staging upload or restore mismatch possible.', !asset || mismatch);
        if (!asset) findings.push({ kind: 'R2-only object / possible failed staging upload', ownerId: objectOwner, projectId: id, location: object.key, detail: 'No durable asset row. Transfer acknowledgement and missing-metadata outcome are unresolved unless separately reconciled.' });
        if (mismatch) findings.push({ kind: 'asset byte-size mismatch', ownerId: objectOwner, projectId: id, location: object.key, detail: 'Listed R2 size differs from acknowledged D1 metadata.' });
        if (release?.rule === 'Ticket 03: explicit project Delete released this project scope') findings.push({ kind: 'deleted project residue', ownerId: objectOwner, projectId: id, location: object.key, detail: 'External Delete evidence supplied; no deletion marker exists in the current D1 schema to verify it independently.' });
      }
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const objects = new Set(items.filter(item => item.store === 'R2').map(item => item.location));
  for (const row of assets) if (!objects.has(`${row.project_id}/${row.id}`)) {
    const id = String(row.project_id);
    add('D1 metadata with missing R2 bytes', 'R2', `${id}/${row.id}`, null, id, owner(id), 'Metadata is retained; investigate missing/unreadable original bytes.', true);
    findings.push({ kind: 'D1-only asset metadata', ownerId: owner(id), projectId: id, location: `assets/${row.id}`, detail: 'Original R2 bytes were not listed; this is a degraded or uncertain storage state.' });
  }
  const revisionCount = new Map<string, number>(), unusedAssets = new Set<string>();
  for (const row of revisions) revisionCount.set(String(row.project_id), (revisionCount.get(String(row.project_id)) ?? 0) + 1);
  for (const row of assets) if (!headAssets.has(`/api/projects/${row.project_id}/assets/${row.id}`)) unusedAssets.add(String(row.project_id));
  for (const row of projects) {
    const id = String(row.id);
    if (options.referenceScan !== false && (revisionCount.get(id) ?? 0) <= 1 && unusedAssets.has(id))
      findings.push({ kind: 'possible partial/abandoned import', ownerId: String(row.owner_id), projectId: id, location: `projects/${id}`, detail: 'Initial/stripped project with uploaded assets can also be an ordinary unused upload; no import acknowledgement marker exists.' });
  }
  const totals = (field: 'ownerId' | 'projectId') => Object.values(items.reduce<Record<string, { id: string; d1Rows: number; d1PayloadBytes: number; r2Objects: number; r2Bytes: number; unknownBytes: number; reclaimBytes: number }>>((acc, item) => {
    const id = item[field] ?? 'unknown', total = acc[id] ??= { id, d1Rows: 0, d1PayloadBytes: 0, r2Objects: 0, r2Bytes: 0, unknownBytes: 0, reclaimBytes: 0 };
    if (item.bytes === null) total.unknownBytes++;
    else if (item.store === 'D1') { total.d1Rows++; total.d1PayloadBytes += item.bytes; }
    else { total.r2Objects++; total.r2Bytes += item.bytes; }
    total.reclaimBytes += item.reclaimableBytes??(item.disposition==='reclaim'?item.bytes??0:0);
    return acc;
  }, {})).sort((a, b) => a.id.localeCompare(b.id));
  return { observedAt: new Date(options.now).toISOString(), compactionPlans, items: items.sort((a, b) => a.location.localeCompare(b.location) || a.store.localeCompare(b.store)), findings: findings.sort((a,b) => a.location.localeCompare(b.location) || a.kind.localeCompare(b.kind)),
    owners: totals('ownerId'), projects: totals('projectId'), gaps: ['D1 payload bytes exclude row/index/page/WAL overhead; SQLite physical bytes cannot be assigned accurately per row.', 'R2 listed sizes are object bytes, not billed metadata or backup copies.', 'D1 and R2 scans are not an atomic snapshot; use a quiesced copy and revalidate before any later execution.', 'Pre-contract intent and unproved missing ownership/linkage remain uncertain. Semantic roots and transfer/deletion receipts do not authorize age/head/hash inference.'] };
}
