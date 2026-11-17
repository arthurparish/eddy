import type { D1Database } from '@cloudflare/workers-types';
import type { SessionView } from '../src/sites/sessionProtocol';
import { cursor, page, pageSize } from './page';

export type SummaryRow = { id: string; project_id: string; status: SessionView['status']; version: number; lease_until: number; started_at: string; updated_at: string; request: string; title: string;
  first_at: string | null; last_at: string | null; terminal_at: string | null; terminal_event: string | null; event_count: number; counts: string; loops: number; self_passes: number;
  writes_after_inspection: number; builds_after_inspection: number; final_project_revision: number | null; final_source_bytes: number };
export const summaryColumns = `m.first_at, m.last_at, m.terminal_at, m.terminal_event, COALESCE(m.event_count, 0) event_count, COALESCE(m.counts, '{}') counts,
  COALESCE(m.loops, 0) loops, COALESCE(m.self_passes, 0) self_passes, COALESCE(m.writes_after_inspection, 0) writes_after_inspection,
  COALESCE(m.builds_after_inspection, 0) builds_after_inspection, m.final_project_revision, COALESCE(m.final_source_bytes, 2) final_source_bytes`;
export function summaryMetrics(row: SummaryRow) {
  const counts = JSON.parse(row.counts) as Record<string, number>, count = (event: string) => counts[event] ?? 0;
  const end = row.terminal_at ?? row.last_at;
  return { outcome: row.status, elapsedMs: row.event_count > 1 && row.first_at && end ? Math.max(0, Date.parse(end) - Date.parse(row.first_at)) : 0,
    eventCount: row.event_count, operationCounts: counts, editBuildInspectLoops: row.loops,
    sourceReads: count('source-read'), sourceWrites: count('source-write'), successfulBuilds: count('build-success'), failedBuilds: count('build-failure'),
    exactFrameInspections: count('preview-frame'), playbackInspections: count('preview-playback'), capabilityQueries: count('capability-query'), errors: count('error'),
    retries: count('retry'), completed: count('complete') > 0, cancelled: row.terminal_event === 'cancel',
    inspections: count('preview-frame') + count('preview-playback'), writesAfterInspection: row.writes_after_inspection,
    buildsAfterInspection: row.builds_after_inspection, selfRevisionPasses: row.self_passes, finalSourceBytes: row.final_source_bytes,
    finalProjectRevision: row.final_project_revision, hostUsage: null };
}
export async function listSessionSummaries(db: D1Database, owner: string, projectId?: string, before: string | null = null) {
  const point = cursor(before);
  const rows = (await db.prepare(`SELECT s.id, s.project_id, s.status, s.version, s.lease_until, s.started_at, s.updated_at,
    CASE WHEN length(json_extract(s.data, '$.request')) > 200 THEN substr(json_extract(s.data, '$.request'), 1, 199) || '…' ELSE json_extract(s.data, '$.request') END request, p.title, ${summaryColumns}
    FROM composition_sessions s JOIN projects p ON p.id = s.project_id LEFT JOIN session_summaries m ON m.session_id = s.id
    WHERE s.owner_id = ? AND p.owner_id = ? AND p.deleted_at IS NULL AND p.execution_revoked_at IS NULL AND (SELECT mutations_enabled FROM store_maintenance WHERE id = 1) = 1 ${projectId ? 'AND s.project_id = ?' : ''}
    ${point ? 'AND (s.started_at < ? OR (s.started_at = ? AND s.id < ?))' : ''}
    ORDER BY s.started_at DESC, s.id DESC LIMIT ?`)
    .bind(owner, owner, ...(projectId ? [projectId] : []), ...(point ? [point[0], point[0], point[1]] : []), pageSize + 1).all<SummaryRow>()).results;
  return page(rows.map(row => ({ id: row.id, projectId: row.project_id, title: row.title, status: row.status, version: row.version,
    leaseUntil: row.lease_until, startedAt: row.started_at, updatedAt: row.updated_at, request: row.request ?? '', metrics: summaryMetrics(row) })),
  row => [row.startedAt, row.id]);
}
