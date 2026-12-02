import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  isBenchmark: integer('is_benchmark').notNull().default(0),
  title: text('title').notNull(),
  revision: integer('revision').notNull(),
  committedRevision: integer('committed_revision'),
  workingRevision: integer('working_revision'),
  mutationId: text('mutation_id').notNull(),
  activeSessionId: text('active_session_id'),
  executionRevokedAt: text('execution_revoked_at'),
  archivedAt: text('archived_at'), deletedAt: text('deleted_at'),
  contextJson: text('context_json').notNull().default('{"projectBrief":null,"hardConstraints":{},"brandContext":null}'),
  updatedAt: text('updated_at').notNull(),
}, (table) => [index('idx_projects_owner_page').on(table.ownerId, table.isBenchmark, table.updatedAt, table.id),
  index('idx_projects_active_page').on(table.ownerId, table.isBenchmark, table.archivedAt, table.updatedAt, table.id),
]);

export const revisions = sqliteTable('revisions', {
  projectId: text('project_id').notNull().references(() => projects.id),
  revision: integer('revision').notNull(),
  document: text('document').notNull(),
  sourceFiles: text('source_files'),
  sourceFormat: text('source_format').notNull().default('inline'),
  sourceSessionId: text('source_session_id'),
  sourceRevision: integer('source_revision'),
  documentBuildId: text('document_build_id'),
  kind: text('kind').notNull().default('unclassified'),
  label: text('label').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [primaryKey({ columns: [table.projectId, table.revision] }), index('idx_revisions_history').on(table.projectId, table.revision).where(sql`kind <> 'checkpoint'`),
  index('idx_revisions_checkpoints').on(table.projectId, table.revision).where(sql`kind = 'checkpoint'`),
  index('idx_revisions_source_root').on(table.sourceSessionId, table.sourceRevision), index('idx_revisions_build_root').on(table.documentBuildId),
  index('idx_revisions_compaction').on(table.projectId, table.revision).where(sql`kind IN ('manual', 'agent') AND ((source_format = 'generated-v1' AND json_type(source_files, '$."baseline.json"') = 'text') OR (document_build_id IS NOT NULL AND document <> 'null') OR (source_session_id IS NOT NULL AND source_files IS NOT NULL))`),
]);

export const assets = sqliteTable('assets', {
  metadataJson: text('metadata_json'),
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id),
  filename: text('filename').notNull(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [index('idx_assets_project').on(table.projectId)]);

export const compositionSessions = sqliteTable('composition_sessions', {
  id: text('id').primaryKey(), projectId: text('project_id').notNull().references(() => projects.id),
  ownerId: text('owner_id'), startedAt: text('started_at'),
  requestKey: text('request_key'),
  retentionVersion: integer('retention_version').notNull().default(0),
  status: text('status').notNull(), version: integer('version').notNull(),
  leaseHash: text('lease_hash'), leaseUntil: integer('lease_until').notNull(),
  data: text('data').notNull(), updatedAt: text('updated_at').notNull(),
}, (table) => [index('idx_sessions_owner_started').on(table.ownerId, table.startedAt, table.id), index('idx_sessions_project_started').on(table.projectId, table.startedAt, table.id), uniqueIndex('idx_sessions_request_key').on(table.ownerId, table.requestKey)]);

export const sourceSnapshots = sqliteTable('source_snapshots', {
  sessionId: text('session_id').notNull().references(() => compositionSessions.id), revision: integer('revision').notNull(),
  files: text('files').notNull(), hash: text('hash').notNull(), createdAt: text('created_at').notNull(),
}, (table) => [primaryKey({ columns: [table.sessionId, table.revision] })]);

export const compositionBuilds = sqliteTable('composition_builds', {
  id: text('id').primaryKey(), sessionId: text('session_id').notNull().references(() => compositionSessions.id),
  sourceRevision: integer('source_revision').notNull(), sourceHash: text('source_hash').notNull(),
  document: text('document').notNull(), documentHash: text('document_hash').notNull(), createdAt: text('created_at').notNull(),
}, table => [index('idx_builds_session_order').on(table.sessionId, table.createdAt, table.id)]);

export const sessionEvents = sqliteTable('session_events', {
  id: integer('id').primaryKey({ autoIncrement: true }), sessionId: text('session_id').notNull().references(() => compositionSessions.id),
  at: text('at').notNull(), event: text('event').notNull(), sourceRevision: integer('source_revision').notNull(), buildId: text('build_id'), details: text('details').notNull(),
}, table => [index('idx_events_session_order').on(table.sessionId, table.id), index('idx_events_build_failure').on(table.sessionId, table.buildId, table.event)]);
export const sessionSummaries = sqliteTable('session_summaries', {
  sessionId: text('session_id').primaryKey(),
  firstAt: text('first_at'), lastAt: text('last_at'), terminalAt: text('terminal_at'), terminalEvent: text('terminal_event'),
  eventCount: integer('event_count').notNull().default(0), counts: text('counts').notNull().default('{}'),
  wrote: integer('wrote').notNull().default(0), built: integer('built').notNull().default(0),
  inspected: integer('inspected').notNull().default(0), wroteSinceInspection: integer('wrote_since_inspection').notNull().default(0),
  writesAfterInspection: integer('writes_after_inspection').notNull().default(0), buildsAfterInspection: integer('builds_after_inspection').notNull().default(0),
  loops: integer('loops').notNull().default(0), selfPasses: integer('self_passes').notNull().default(0),
  finalProjectRevision: integer('final_project_revision'), finalSourceBytes: integer('final_source_bytes').notNull().default(2),
});
export const storeGeneration = sqliteTable('store_generation', { generation: integer('generation').primaryKey() });
export const storeMaintenance = sqliteTable('store_maintenance', {
  id: integer('id').primaryKey(), mutationsEnabled: integer('mutations_enabled').notNull().default(1),
  retentionEnabled: integer('retention_enabled').notNull().default(0), restoreEvidence: text('restore_evidence'),
  reclamationEnabled: integer('reclamation_enabled').notNull().default(0),
  reclamationsActive: integer('reclamations_active').notNull().default(0),
  reclamationHolders: text('reclamation_holders').notNull().default('{}'),
});
export const projectDeletions = sqliteTable('project_deletions', {
  projectId: text('project_id').primaryKey(), ownerId: text('owner_id').notNull(), decisionId: text('decision_id').notNull(),
  keysJson: text('keys_json').notNull(), operationsJson: text('operations_json').notNull(), sessionsJson: text('sessions_json').notNull(),
  state: text('state').notNull(), createdAt: text('created_at').notNull(),
}, t => [index('idx_project_deletions_pending').on(t.state, t.ownerId)]);
export const assetTransfers = sqliteTable('asset_transfers', {
  id: text('id').primaryKey(), projectId: text('project_id').notNull(), ownerId: text('owner_id').notNull(), key: text('key').notNull(),
  state: text('state').notNull(), active: integer('active').notNull().default(1), createdAt: text('created_at').notNull(),
  reservedBytes: integer('reserved_bytes').notNull().default(0), operationId: text('operation_id'),
}, t => [index('idx_asset_transfers_project').on(t.projectId, t.active),index('idx_asset_transfers_operation').on(t.operationId).where(sql`operation_id IS NOT NULL`)]);
// Creation retries remain fenced after the accepted Project and its sessions are reclaimed.
export const deletedSessionRequests = sqliteTable('deleted_session_requests', {
  ownerId: text('owner_id').notNull(), requestKey: text('request_key').notNull(), projectId: text('project_id').notNull(),
}, t => [primaryKey({columns:[t.ownerId,t.requestKey]})]);

// Payload/accounted-object bytes, excluding physical SQLite overhead, backups and unknown objects.
export const storageUsage = sqliteTable('storage_usage', {
  scope: text('scope').notNull(), id: text('id').notNull(), ownerId: text('owner_id').notNull(),
  d1Bytes: integer('d1_bytes').notNull().default(0), r2Bytes: integer('r2_bytes').notNull().default(0),
  historyCount: integer('history_count').notNull().default(0), mediaBytes: integer('media_bytes').notNull().default(0), mediaCount: integer('media_count').notNull().default(0),
  activeRuns: integer('active_runs').notNull().default(0), activeOperations: integer('active_operations').notNull().default(0), transientBytes: integer('transient_bytes').notNull().default(0),
  releasing: integer('releasing').notNull().default(0),
}, t => [primaryKey({columns:[t.scope,t.id]})]);
export const storageLimits = sqliteTable('storage_limits', {
  scope: text('scope').notNull(), id: text('id').notNull(), evidence: text('evidence').notNull(),
  retainedBytes: integer('retained_bytes'), historyCount: integer('history_count'), mediaBytes: integer('media_bytes'), mediaCount: integer('media_count'),
  activeRuns: integer('active_runs'), activeOperations: integer('active_operations'), transientBytes: integer('transient_bytes'),
}, t => [primaryKey({columns:[t.scope,t.id]})]);

export const browserOperations = sqliteTable('browser_operations', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull().references(() => compositionSessions.id),
  ownerId: text('owner_id').notNull(),
  kind: text('kind').notNull(),
  payload: text('payload').notNull(),
  status: text('status').notNull(),
  result: text('result'),
  expiresAt: integer('expires_at').notNull(),
  activeUploads: integer('active_uploads').notNull().default(0),
  authority: text('authority'), executorId: text('executor_id'), attempt: text('attempt'),
  leaseUntil: integer('lease_until').notNull().default(0), attempts: integer('attempts').notNull().default(0), cleaned: integer('cleaned').notNull().default(0),
}, (table) => [index('idx_browser_operations_session').on(table.ownerId, table.sessionId, table.status), index('idx_browser_operations_expiry').on(table.cleaned, table.expiresAt),
  index('idx_operations_legacy_transport').on(table.expiresAt).where(sql`${table.authority} is not null and json_extract(${table.payload}, '$.transportVersion') is null`),
  index('idx_operations_transport_expiry').on(table.cleaned, table.expiresAt).where(sql`${table.authority} is not null and json_extract(${table.payload}, '$.transportVersion') = 1`),
]);

export const benchmarkCampaigns = sqliteTable('benchmark_campaigns', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(), name: text('name').notNull(),
  disposable: integer('disposable').notNull().default(0),
  type: text('type').notNull(), casesJson: text('cases_json').notNull(), repeats: integer('repeats').notNull(),
  hostModel: text('host_model'), notes: text('notes').notNull().default(''), createdAt: text('created_at').notNull(),
}, table => [index('idx_campaigns_owner_page').on(table.ownerId, table.createdAt, table.id)]);

export const benchmarkRuns = sqliteTable('benchmark_runs', {
  id: text('id').primaryKey(), campaignId: text('campaign_id').notNull().references(() => benchmarkCampaigns.id),
  blindId: text('blind_id').notNull(), briefId: text('brief_id').notNull(), repeat: integer('repeat').notNull(),
  projectId: text('project_id').notNull().references(() => projects.id),
  sessionId: text('session_id').notNull().references(() => compositionSessions.id),
  baselineDocumentHash: text('baseline_document_hash'), baselineSourceHash: text('baseline_source_hash'),
  evaluationJson: text('evaluation_json'),
}, table => [index('idx_benchmark_runs_project').on(table.projectId), index('idx_benchmark_runs_campaign_order').on(table.campaignId, table.briefId, table.repeat, table.id)]);

// Only explicitly disposable benchmarks can enter reclamation. Receipts outlive their deleted rows.
export const benchmarkDeletions = sqliteTable('benchmark_deletions', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(), campaignId: text('campaign_id').notNull(),
  projectId: text('project_id'), sessionId: text('session_id'),
  keysJson: text('keys_json').notNull(), operationsJson: text('operations_json').notNull(),
  state: text('state').notNull(), createdAt: text('created_at').notNull(),
}, table => [index('idx_benchmark_deletions_campaign').on(table.ownerId, table.campaignId, table.state),index('idx_benchmark_deletions_project').on(table.projectId,table.ownerId)]);

export const comparisonBatches = sqliteTable('comparison_batches', {
  id: text('id').primaryKey(), ownerId: text('owner_id').notNull(), creatorEmail: text('creator_email').notNull(), requestId: text('request_id').notNull(),
  name: text('name').notNull(), state: text('state').notNull(), definition: text('definition').notNull(), inputHash: text('input_hash'),
  assetsProjectId: text('assets_project_id').notNull().references(() => projects.id), application: text('application').notNull(),
  runnerHash: text('runner_hash'), runnerUntil: integer('runner_until').notNull().default(0), createdAt: text('created_at').notNull(),
  preparation: text('preparation'), preparingUntil: integer('preparing_until').notNull().default(0),
  // Take tree (0019): a round belongs to a set (its first round's id); a fork round records the run it came from.
  setId: text('set_id'), kind: text('kind').notNull().default('scratch'), parentRunId: text('parent_run_id'), direction: text('direction'), spread: real('spread'),
}, table => [uniqueIndex('idx_comparison_request').on(table.ownerId, table.requestId), index('idx_comparison_owner').on(table.ownerId, table.createdAt, table.id), index('idx_comparison_set').on(table.ownerId, table.setId)]);
export const comparisonRuns = sqliteTable('comparison_runs', {
  id: text('id').primaryKey(), batchId: text('batch_id').notNull().references(() => comparisonBatches.id),
  slot: integer('slot').notNull(), groupIndex: integer('group_index').notNull(), repeat: integer('repeat').notNull(),
  sessionId: text('session_id').notNull().references(() => compositionSessions.id), projectId: text('project_id').notNull().references(() => projects.id),
  inputs: text('inputs').notNull(), inputHash: text('input_hash').notNull(), assetManifest: text('asset_manifest').notNull(),
  runHash: text('run_hash'), execution: text('execution'), error: text('error'), favourite: integer('favourite').notNull().default(0),
}, table => [uniqueIndex('idx_comparison_slot').on(table.batchId, table.slot), uniqueIndex('idx_comparison_session').on(table.sessionId)]);

// The owner's default model and effort for rounds that name none (0019).
export const ownerPreferences = sqliteTable('owner_preferences', {
  ownerId: text('owner_id').primaryKey(), defaultModel: text('default_model'), defaultEffort: text('default_effort'),
});
