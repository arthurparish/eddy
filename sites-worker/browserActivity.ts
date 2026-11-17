import type { D1Database, R2Bucket, R2MultipartUpload, R2MultipartOptions } from '@cloudflare/workers-types';
import { StoreError } from './projectStore';

export const activityTiming = { leaseMs: 30_000, heartbeatMs: 10_000 };
type Lease = { until: number; upload?: { key: string; uploadId: string } };

// The existing payload holds exact leases; the counter and its holder change in one D1 statement.
// Unidentified pre-upgrade counters remain held. Expiry fences transport before it can return valid output.
export class BrowserActivity {
  readonly id = crypto.randomUUID();
  private path = `$.activities."${this.id}"`;
  private controller = new AbortController();
  readonly signal = this.controller.signal;
  private timer?: ReturnType<typeof setInterval>;
  private until = 0;
  private stopped = false;
  private renewing = false;
  private upload?: R2MultipartUpload;

  private constructor(private db: D1Database, private bucket: R2Bucket, private operation: string, private owner: string, private now: () => number) {
    this.signal.addEventListener('abort', () => clearInterval(this.timer), { once: true });
  }

  static async acquire(db: D1Database, bucket: R2Bucket, operation: string, owner: string, guard: string, values: unknown[], now = Date.now) {
    await BrowserActivity.recover(db, bucket, now(), operation);
    const activity = new BrowserActivity(db, bucket, operation, owner, now);
    const until = now() + activityTiming.leaseMs;
    const accepted = await activity.change(`UPDATE browser_operations SET active_uploads = active_uploads + 1,
      payload = json_set(payload, '$.activityVersion', 1, ?, json(?))
      WHERE id = ? AND owner_id = ? AND cleaned = 0 AND json_type(payload, ?) IS NULL
      AND ((active_uploads = 0 AND json_type(payload, '$.activities') IS NULL)
        OR (json_extract(payload, '$.activityVersion') = 1 AND active_uploads = (SELECT COUNT(*) FROM json_each(payload, '$.activities'))))
      AND (${guard})`, [activity.path, JSON.stringify({ until }), operation, owner, activity.path, ...values], { until });
    if (!accepted) throw new StoreError(409, 'Transport activity is unavailable or its authority changed.');
    activity.timer = setInterval(() => { void activity.heartbeat(); }, activityTiming.heartbeatMs);
    return activity;
  }

  private async heartbeat() {
    if (this.stopped) return;
    try { this.check(); } catch { return; } // Also fence a reader while an earlier D1 renewal is still pending.
    if (this.renewing) return;
    this.renewing = true;
    try { await this.renew(); }
    catch { try { this.check(); } catch { /* Abort only when the acknowledged lease expires; retry transient faults next tick. */ } }
    finally { this.renewing = false; }
  }

  private async change(sql: string, values: unknown[], expected?: Lease) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.db.prepare(sql).bind(...values).run();
      } catch (error) {
        if (error instanceof StoreError && error.status === 429) throw error;
        /* Reconcile the exact holder before retrying an uncertain D1 acknowledgement. */
      }
      try {
        const row = await this.db.prepare('SELECT json_extract(payload, ?) lease FROM browser_operations WHERE id = ? AND owner_id = ?')
          .bind(this.path, this.operation, this.owner).first<{ lease: string | null }>();
        const lease: Lease | undefined = row?.lease ? JSON.parse(row.lease) : undefined;
        if (expected ? lease && lease.until >= expected.until && lease.until > this.now()
          && (!expected.upload || lease.upload?.key === expected.upload.key && lease.upload?.uploadId === expected.upload.uploadId) : !lease) {
          if (lease) this.until = lease.until;
          return true;
        }
      } catch { /* The same guarded statement is safe to retry. */ }
    }
    return false;
  }

  check() {
    if (this.signal.aborted) throw this.signal.reason;
    if (this.stopped || this.until <= this.now()) {
      const error = new StoreError(409, 'Transport activity expired. Retry the operation.');
      this.controller.abort(error); throw error;
    }
  }

  async renew() {
    this.check();
    const until = this.now() + activityTiming.leaseMs;
    // An older delayed renewal cannot shorten a newer acknowledged lease.
    const renewed = await this.change(`UPDATE browser_operations SET payload = json_set(payload, ?, ?)
      WHERE id = ? AND owner_id = ? AND cleaned = 0 AND json_extract(payload, ?) > ? AND json_extract(payload, ?) < ?`,
      [this.path + '.until', until, this.operation, this.owner, this.path + '.until', this.now(), this.path + '.until', until], { until });
    if (!renewed) throw new StoreError(503, 'Transport activity could not be renewed.');
  }

  async write(key: string, bytes: Uint8Array, options: R2MultipartOptions) {
    this.check();
    this.upload = await this.bucket.createMultipartUpload(key, options);
    this.check();
    const upload = { key, uploadId: this.upload.uploadId };
    // No bytes are sent before the abortable remote identity is durably acknowledged.
    const recorded = await this.change(`UPDATE browser_operations SET payload = json_set(payload, ?, json(?))
      WHERE id = ? AND owner_id = ? AND cleaned = 0 AND json_extract(payload, ?) > ?`,
      [this.path + '.upload', JSON.stringify(upload), this.operation, this.owner, this.path + '.until', this.now()], { until: this.until, upload });
    if (!recorded) throw new StoreError(503, 'Upload activity could not be recorded.');
    this.check();
    const part = await this.upload.uploadPart(1, bytes);
    this.check();
    await this.upload.complete([part]);
    this.upload = undefined; // Confirmed completion is already quiescent; no extra remote abort is needed.
    this.check();
  }

  async release() {
    this.stopped = true;
    clearInterval(this.timer);
    // The Workers R2 API treats missing uploads as already aborted. Other failures keep the durable holder.
    if (this.upload) { try { await this.upload.abort(); } catch { return false; } }
    // No local "released" flag precedes confirmation. Duplicate releases cannot subtract another holder.
    return this.change(`UPDATE browser_operations SET active_uploads = active_uploads - 1, payload = json_remove(payload, ?)
      WHERE id = ? AND owner_id = ? AND active_uploads > 0 AND json_type(payload, ?) IS NOT NULL
      AND json_extract(payload, '$.activityVersion') = 1
      AND active_uploads = (SELECT COUNT(*) FROM json_each(payload, '$.activities'))`,
      [this.path, this.operation, this.owner, this.path]);
  }

  static async recover(db: D1Database, bucket: R2Bucket, time: number, operation?: string) {
    const rows = (await db.prepare(`SELECT o.id, o.owner_id, o.payload FROM browser_operations o
      WHERE o.cleaned <= 0 AND o.authority IS NOT NULL
      AND o.active_uploads > 0 AND json_extract(o.payload, '$.activityVersion') = 1 ${operation ? 'AND o.id = ?' : ''}
      AND EXISTS (SELECT 1 FROM json_each(o.payload, '$.activities') WHERE json_extract(value, '$.until') <= ?)
      ORDER BY o.expires_at LIMIT 20`).bind(...(operation ? [operation] : []), time).all<{ id: string; owner_id: string; payload: string }>()).results;
    for (const row of rows) for (const [id, lease] of Object.entries(JSON.parse(row.payload).activities) as [string, Lease][]) {
      if (lease.until > time) continue;
      const path = '$.activities.' + JSON.stringify(id);
      // Fence renewal/registration before aborting R2. A delayed complete cannot recreate cleaned content.
      const fenced = await db.prepare(`UPDATE browser_operations SET payload = json_set(payload, ?, 0)
        WHERE id = ? AND owner_id = ? AND active_uploads > 0
        AND active_uploads = (SELECT COUNT(*) FROM json_each(payload, '$.activities')) AND json_extract(payload, ?) <= ?`)
        .bind(path + '.until', row.id, row.owner_id, path + '.until', time).run();
      if (!fenced.meta.changes) continue;
      if (lease.upload) {
        try { await bucket.resumeMultipartUpload(lease.upload.key, lease.upload.uploadId).abort(); }
        catch { continue; } // No proof of remote quiescence: keep the holder and retry on the next sweep.
      }
      await db.prepare(`UPDATE browser_operations SET active_uploads = active_uploads - 1, payload = json_remove(payload, ?)
        WHERE id = ? AND owner_id = ? AND active_uploads > 0 AND json_extract(payload, '$.activityVersion') = 1
        AND active_uploads = (SELECT COUNT(*) FROM json_each(payload, '$.activities')) AND json_extract(payload, ?) <= ?`)
        .bind(path, row.id, row.owner_id, path + '.until', 0).run();
    }
  }
}
