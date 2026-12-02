// Durable state: this browser's IndexedDB (every change, quickly) and the artifact's own store (shared by every
// device that opens the page).
//
// In the artifact store each project is its own unit (`projects/<id>`), and store-wide rows are one more
// (`eddy/shared`). A unit carries a version. A page saves a unit only if its version is still the one the page
// loaded, checked under a short lease on `locks/<unit>`; otherwise the page stops saving and keeps its changes in
// this browser. Only units whose rows changed are uploaded.
//
// Media is content-addressed: each distinct file's bytes are stored once (`objects/blob-<sha256>`), and each project
// object (`objects/<key hash>`) names the blob it uses, so copying media between projects adds a document, not bytes.
// A blob is removed with the last object that uses it. Objects saved before this keep their own parts and still load.
// A page loads object metadata at start and a project's media bytes when that project is first used.
//
// Stores written before units existed hold one SQLite snapshot in `eddy/state`. Such a store is read as before and
// converted on the first save by the editing page; the snapshot is left in place.
import type { SqlD1, SqlDatabase } from '../platform/d1';
import type { MemoryR2, StoredObject } from '../platform/r2';
import { SHARED, assemble, partition, serialize, sharedTables, titleOf, unitOf, type Migration, type Unit } from './projectRows';

type DocRef = { get(): Promise<{ exists: boolean; data(): any }>; set(data: object): Promise<void>; delete(): Promise<void>; acquire?(options: { holder: string; ttlMs: number }): Promise<{ acquired: boolean; expiresAt?: string }> };
type Db = { doc(path: string): DocRef; collection(path: string): any };
type Assets = { upload(blob: Blob, options?: { type?: string }): Promise<{ id: string }>; delete(id: string): Promise<unknown> };
export type Caps = { db: Db | null; assets: Assets | null };
export type SaveState = { status: 'saved' | 'pending' | 'saving' | 'error' | 'local' | 'readonly'; detail?: string };
type UnitDoc = { version: number; parts: string[]; savedAt: string; holder?: string; title?: string | null; bytes?: number; migrations?: number; deleted?: boolean; history?: { version: number; parts: string[]; savedAt: string }[] };
type LocalMeta = { format: 2; base: Record<string, number>; dirty: boolean; savedAt: string };

const partBytes = 10 * 1024 * 1024, lockMs = 30_000, keptVersions = 3;
// Only acknowledged project media is durable; executor signals and inspection frames are transport.
export const durableKey = (key: string) => /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key);
const sha = async (text: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('');
const docId = async (key: string) => (await sha(key)).slice(0, 40);
const bytesSha = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))].map(b => b.toString(16).padStart(2, '0')).join('');
const blobDoc = (sha256: string) => 'objects/blob-' + sha256.slice(0, 40);
const pipe = async (bytes: Uint8Array, stream: CompressionStream | DecompressionStream) => new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream as any)).arrayBuffer());
const base64 = (bytes: Uint8Array) => { let text = ''; for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(text); };
const unbase64 = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0));
export const unitPath = (unit: string) => unit === SHARED ? 'eddy/shared' : 'projects/' + unit;

/** A save refused because the store holds a newer copy of a unit than the one this page started from. */
export class StaleCopy extends Error { constructor(readonly unit: string, readonly title: string | null) { super(`${title ? `“${title}”` : unit === SHARED ? 'Eddy’s shared data' : 'A project'} was saved from another window or device since this page opened it.`); } }
class Busy extends Error { readonly code = 'busy'; }

function idb() {
  const opened = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('eddy', 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('kv'); request.result.createObjectStore('objects'); };
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  const run = async <T>(store: string, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>) => {
    const db = await opened;
    return new Promise<T>((resolve, reject) => { const tx = db.transaction(store, mode), request = work(tx.objectStore(store)); tx.oncomplete = () => resolve(request.result); tx.onerror = tx.onabort = () => reject(tx.error); });
  };
  return {
    get: (key: string) => run<any>('kv', 'readonly', s => s.get(key)), set: (key: string, value: unknown) => run('kv', 'readwrite', s => s.put(value, key)),
    objects: () => run<StoredObject[]>('objects', 'readonly', s => s.getAll()), putObject: (o: StoredObject) => run('objects', 'readwrite', s => s.put(o, o.key)), deleteObject: (k: string) => run('objects', 'readwrite', s => s.delete(k)), clearObjects: () => run('objects', 'readwrite', s => s.clear()),
  };
}

export class Persistence {
  private local = idb();
  private timerLocal?: ReturnType<typeof setTimeout>; private timerCloud?: ReturnType<typeof setTimeout>;
  private pendingObjects = new Set<string>(); private deletedObjects = new Set<string>();
  /** Where each stored object's bytes are: its own parts (objects saved before blobs) or a blob by sha256. */
  private sources = new Map<string, { parts?: string[]; sha256?: string }>();
  /** Blob sha256 -> its parts. */
  private blobs = new Map<string, string[]>();
  /** Rows written since the last save (operation, table, rowid), so a save serialises only the units they touch. A save
   *  partitions the whole store when it cannot tell: the first save, a delete in a project table, a replaced database. */
  private touched: [string, string, number][] = []; private full = true; private hooked: SqlDatabase | null = null; private writes = 0;
  private dirty = false; private saving: Promise<void> | null = null; private localWorks = true; private failures = 0;
  /** Unit -> the stored version this page's rows derive from (0: not stored yet). */
  private base = new Map<string, number>();
  /** Unit -> hash of the rows last loaded or saved; a unit is uploaded when its rows hash differently. */
  private savedHash = new Map<string, string>();
  /** Units loaded from the store at the current schema, whose stored rows equal this page's rows until changed. */
  private fresh = new Set<string>();
  /** Units this page holds or wrote. Only these can be marked deleted when their rows disappear. */
  private known = new Set<string>();
  /** Set while the store still uses the single-snapshot layout. */
  private legacy: { generation: number } | null = null;
  readonly holder = tabHolder();
  writable = true;
  onState: (state: SaveState) => void = () => {};
  constructor(private db: SqlD1, private bucket: MemoryR2, private caps: Caps) {
    bucket.loader = async key => {
      const source = this.sources.get(key), parts = source?.parts ?? (source?.sha256 ? this.blobs.get(source.sha256) : undefined);
      if (!parts) throw new Error(`Stored media ${key} is unavailable.`);
      const bytes = await this.downloadBytes(parts), object = this.bucket.objects.get(key);
      // Keep loaded media in this browser too, so the next open needs no download.
      if (object && this.localWorks) void this.local.putObject({ ...object, bytes, size: bytes.byteLength, lazy: false }).catch(() => {});
      return bytes;
    };
  }
  /** Loads every media object of these projects (their bytes), so they render as soon as the projects open. */
  async ensureMedia(projectIds: Iterable<string>) {
    const prefixes = [...new Set(projectIds)].map(id => id + '/');
    const keys = [...this.bucket.objects.values()].filter(object => object.lazy && prefixes.some(prefix => object.key.startsWith(prefix))).map(object => object.key);
    for (let i = 0; i < keys.length; i += 4) await Promise.all(keys.slice(i, i + 4).map(key => this.bucket.ensure(key)));
  }
  get cloud() { return Boolean(this.caps.db && this.caps.assets); }

  private async uploadBytes(bytes: Uint8Array) {
    const parts: string[] = [];
    for (let offset = 0; offset < Math.max(1, bytes.length); offset += partBytes) {
      const body = JSON.stringify({ data: base64(bytes.subarray(offset, offset + partBytes)) });
      parts.push((await this.caps.assets!.upload(new Blob([body], { type: 'application/json' }), { type: 'application/json' })).id);
    }
    return parts;
  }
  private async downloadBytes(parts: string[]) {
    const chunks = await Promise.all(parts.map(async id => {
      const response = await fetch('/_blob/' + id); if (!response.ok) throw new Error(`Stored data part is unavailable (${response.status}).`);
      return unbase64((await response.json()).data);
    }));
    const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
  }
  private async readUnit(doc: UnitDoc): Promise<Unit> { return JSON.parse(new TextDecoder().decode(await pipe(await this.downloadBytes(doc.parts), new DecompressionStream('gzip')))); }

  /**
   * Opens the store this page should run on: the artifact store's units, this browser's unsaved copy, or (for a
   * store not yet converted) the single snapshot. `open` makes an empty or image-backed SQLite database.
   */
  async load(choose: (question: string, options: string[]) => Promise<string>, open: (image?: Uint8Array) => SqlDatabase, migrations: Migration[]): Promise<SqlDatabase> {
    let meta: LocalMeta | undefined, image: Uint8Array | undefined;
    try { meta = await this.local.get('meta2'); image = await this.local.get('image2'); } catch { this.localWorks = false; }
    const db = this.caps.db, layout = db ? await db.doc('eddy/meta').get() : null;
    if (!db || !layout?.exists || layout.data().format !== 2) return this.loadLegacy(choose, open, image, meta);

    const docs = new Map<string, UnitDoc>();
    for (const doc of (await db.collection('projects').limit(1000).get()).docs as { id: string; data(): UnitDoc }[]) docs.set(doc.id, doc.data());
    const shared = await db.doc('eddy/shared').get(); if (shared.exists) docs.set(SHARED, shared.data());
    const remoteVersion = (unit: string) => docs.get(unit)?.version ?? 0;

    if (image && meta?.format === 2 && meta.dirty) {
      const units = new Set([...Object.keys(meta.base), ...[...docs].filter(([, d]) => !d.deleted).map(([u]) => u)]);
      const behind = [...units].filter(u => (meta!.base[u] ?? 0) !== remoteVersion(u));
      let useLocal = behind.length === 0;
      if (!useLocal) {
        const names = behind.map(u => docs.get(u)?.title ?? (u === SHARED ? 'shared data' : u)).join(', ');
        const answer = await choose(`This browser has changes that never reached your saved copy, and another window or device saved since (${names}). Which should Eddy open?`, ['Open the saved copy', 'Open this browser’s changes']);
        useLocal = answer !== 'Open the saved copy';
        // Whichever is not opened stays recoverable in this browser.
        if (!useLocal) await this.local.set('image2-backup', { image, meta });
      }
      if (useLocal) {
        for (const object of await this.local.objects()) this.bucket.objects.set(object.key, object);
        // Choosing this browser's changes replaces the saved copies that moved on: start from their versions.
        for (const unit of units) this.base.set(unit, behind.includes(unit) ? remoteVersion(unit) : meta.base[unit] ?? 0);
        this.dirty = true; for (const key of this.bucket.objects.keys()) if (durableKey(key)) this.pendingObjects.add(key);
        await this.loadObjects(true);
        return open(image);
      }
    }

    const live = [...docs].filter(([, d]) => !d.deleted);
    const units = await Promise.all(live.map(([, d]) => this.readUnit(d)));
    const store = open();
    assemble(store, units, migrations);
    for (const [unit, doc] of docs) this.base.set(unit, doc.version);
    // Units saved under fewer migrations are rewritten under the current ones; the rest are already stored as is.
    for (const unit of units) if (unit.migrations.length === migrations.length) this.fresh.add(unit.unit);
    await this.loadObjects(false);
    await this.cacheLocally(store);
    return store;
  }
  /** Records what this page holds, once migrations have run on the loaded store. */
  async settle() {
    for (const [unit, value] of partition(this.db.sql)) { this.known.add(unit); if (this.fresh.has(unit)) this.savedHash.set(unit, await sha(serialize(value))); }
    this.fresh.clear();
  }

  private async loadLegacy(choose: (question: string, options: string[]) => Promise<string>, open: (image?: Uint8Array) => SqlDatabase, image2?: Uint8Array, meta2?: LocalMeta): Promise<SqlDatabase> {
    // No artifact store in this view: run on this browser's copy.
    if (!this.caps.db) {
      if (image2) { for (const object of await this.local.objects().catch(() => [])) this.bucket.objects.set(object.key, object); return open(image2); }
    }
    let meta: { generation: number; dirty: boolean; savedAt: string } | undefined, image: Uint8Array | undefined;
    try { meta = await this.local.get('meta'); image = await this.local.get('sqlite'); } catch { this.localWorks = false; }
    const state = this.caps.db ? (await this.caps.db.doc('eddy/state').get()) : null;
    const remote = state?.exists ? state.data() as { generation: number; parts: string[]; savedAt: string } : null;
    this.legacy = { generation: remote?.generation ?? 0 };
    let useLocal = Boolean(image) && (!remote || meta!.generation === remote.generation);
    if (image && remote && meta!.dirty && meta!.generation !== remote.generation) {
      const answer = await choose(`This browser has changes that never reached your saved copy, and another device saved since (${new Date(remote.savedAt).toLocaleString()}). Which should Eddy open?`, ['Open the saved copy', 'Open this browser’s changes']);
      useLocal = answer !== 'Open the saved copy';
      if (!useLocal) await this.local.set('sqlite-backup', { image, meta });
    }
    if (useLocal) {
      for (const object of await this.local.objects()) this.bucket.objects.set(object.key, object);
      if (meta!.dirty || !remote) { this.dirty = true; for (const key of this.bucket.objects.keys()) if (durableKey(key)) this.pendingObjects.add(key); }
      if (remote) await this.loadObjects(true);
      return open(image!);
    }
    if (!remote) { this.dirty = Boolean(this.caps.db); return open(image2); }
    const bytes = await pipe(await this.downloadBytes(remote.parts), new DecompressionStream('gzip'));
    await this.loadObjects(false);
    return open(bytes);
  }
  /** Reads object metadata only; bytes load per project (ensureMedia) or on first read (the bucket's loader). */
  private async loadObjects(onlyMissing: boolean) {
    const docs = (await this.caps.db!.collection('objects').limit(1000).get()).docs.map((doc: { data(): any }) => doc.data());
    for (const data of docs) if (data.blob) this.blobs.set(data.sha256, data.parts);
    for (const data of docs) {
      if (data.blob) continue;
      const { parts, sha256, size, ...object } = data;
      this.sources.set(object.key, parts ? { parts } : { sha256 });
      const present = this.bucket.objects.get(object.key);
      if (onlyMissing && present) { this.pendingObjects.delete(object.key); if (sha256) present.sha256 ??= sha256; continue; }
      this.bucket.objects.set(object.key, { ...object, bytes: new Uint8Array(0), size, sha256, lazy: true });
    }
  }
  private async cacheLocally(store: SqlDatabase) {
    if (!this.localWorks) return;
    try {
      await this.local.clearObjects(); for (const object of this.bucket.objects.values()) if (!object.lazy) await this.local.putObject(object);
      const image = store.export(); store.run('PRAGMA foreign_keys = ON');
      await this.local.set('image2', image); await this.local.set('meta2', this.localMeta());
    } catch { this.localWorks = false; }
  }
  private localMeta(): LocalMeta { return { format: 2, base: Object.fromEntries(this.base), dirty: this.dirty || Boolean(this.legacy), savedAt: new Date().toISOString() }; }

  private hook() {
    const sql = this.db.sql as SqlDatabase & { updateHook?: (callback: ((operation: string, database: string, table: string, rowid: number) => void) | null) => void; export(): Uint8Array };
    if (this.hooked === sql) return;
    this.full = true; this.touched = []; this.hooked = null;
    if (typeof sql.updateHook !== 'function') return;
    const install = () => sql.updateHook!((operation, _database, table, rowid) => { if (this.touched.length >= 20_000) this.full = true; else if (!this.full) this.touched.push([String(operation).toLowerCase(), table, rowid]); });
    // sql.js reopens the connection in export(), which drops the hook: put it back after every export.
    const exportImage = sql.export.bind(sql);
    sql.export = () => { try { return exportImage(); } finally { install(); } };
    install(); this.hooked = sql;
  }
  /** The units the writes since the last save touched, or undefined when only a full partition is safe. */
  private touchedUnits(touched: [string, string, number][]): Set<string> | undefined {
    // Writes the hook did not see (it was lost) cannot be attributed: partition everything.
    if (this.full || this.hooked !== this.db.sql || this.writes > 0 && !touched.length) return undefined;
    const units = new Set<string>();
    for (const [operation, table, rowid] of touched) {
      if (sharedTables.has(table)) { units.add(SHARED); continue; }
      if (operation === 'delete') return undefined;
      const unit = unitOf(this.db.sql, table, rowid); if (unit === undefined) return undefined;
      units.add(unit);
    }
    return units;
  }
  start() {
    this.hook();
    this.db.onWrite = () => { this.writes++; this.changed(); };
    this.bucket.onPut = object => { if (!durableKey(object.key)) return; object.sha256 = undefined; this.deletedObjects.delete(object.key); this.pendingObjects.add(object.key); if (this.localWorks) void this.local.putObject(object).catch(() => {}); this.changed(); };
    this.bucket.onDelete = key => { if (!durableKey(key)) return; this.pendingObjects.delete(key); this.deletedObjects.add(key); if (this.localWorks) void this.local.deleteObject(key).catch(() => {}); this.changed(); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { void this.saveLocal(); void this.flush(); } });
    if (this.dirty) this.changed(); else this.onState({ status: this.cloud ? 'saved' : 'local' });
  }
  private changed() {
    if (!this.writable) return;
    this.dirty = true; this.onState({ status: this.cloud ? 'pending' : 'local' });
    this.timerLocal ??= setTimeout(() => { this.timerLocal = undefined; void this.saveLocal(); }, 400);
    this.timerCloud ??= setTimeout(() => { this.timerCloud = undefined; void this.flush(); }, 6_000);
  }
  /** export() resets connection pragmas, so restore foreign keys before another statement runs. */
  private image() { const bytes = this.db.sql.export(); this.db.sql.run('PRAGMA foreign_keys = ON'); return bytes; }
  private async saveLocal() {
    if (!this.localWorks || !this.writable) return;
    try { await this.local.set('image2', this.image()); await this.local.set('meta2', this.localMeta()); } catch { this.localWorks = false; }
  }
  async flush(): Promise<void> {
    if (!this.cloud || !this.writable) return;
    if (this.saving) { await this.saving; if (this.dirty) return this.flush(); return; }
    if (!this.dirty) return;
    this.saving = this.saveCloud().finally(() => { this.saving = null; });
    return this.saving;
  }

  /** Takes the unit's lease, so the version check and the write are not interleaved with another page's save. */
  private async lease(unit: string) {
    const lock = this.caps.db!.doc('locks/' + (unit === SHARED ? 'shared' : unit));
    if (!lock.acquire) return Date.now() + lockMs;
    const result = await lock.acquire({ holder: this.holder, ttlMs: lockMs });
    if (!result.acquired) throw new Busy('Another window is saving the same project; Eddy will try again shortly.');
    return result.expiresAt ? Date.parse(result.expiresAt) : Date.now() + lockMs;
  }
  private async writeUnit(unit: string, value: Unit | null, text: string | null, hash: string | null, retired: string[]) {
    const ref = this.caps.db!.doc(unitPath(unit)), title = value ? titleOf(value) : null;
    let until = await this.lease(unit);
    const current = await ref.get(), previous = current.exists ? current.data() as UnitDoc : null, version = previous?.version ?? 0;
    if (version !== (this.base.get(unit) ?? 0)) throw new StaleCopy(unit, previous?.title ?? title);
    const parts = text === null ? previous?.parts ?? [] : await this.uploadBytes(await pipe(new TextEncoder().encode(text), new CompressionStream('gzip')));
    const history = [...(previous?.history ?? []), ...(previous && text !== null ? [{ version: previous.version, parts: previous.parts, savedAt: previous.savedAt }] : [])];
    // Uploads can outlast the lease; renew it (same holder) before the write that the check protects.
    if (Date.now() > until - 5_000) { until = await this.lease(unit); const again = await ref.get(); if ((again.exists ? again.data().version : 0) !== version) throw new StaleCopy(unit, title); }
    const next: UnitDoc = { version: version + 1, parts, savedAt: new Date().toISOString(), holder: this.holder, title: title ?? previous?.title ?? null, bytes: text?.length ?? previous?.bytes ?? 0, migrations: value?.migrations.length ?? previous?.migrations ?? 0, history: history.slice(-keptVersions) };
    if (text === null) next.deleted = true;
    await ref.set(next);
    this.base.set(unit, version + 1);
    if (hash === null) { this.savedHash.delete(unit); this.known.delete(unit); } else { this.savedHash.set(unit, hash); this.known.add(unit); }
    for (const entry of history.slice(0, -keptVersions)) retired.push(...entry.parts);
  }

  private async saveCloud() {
    this.onState({ status: 'saving' });
    const db = this.caps.db!, objects = [...this.pendingObjects], removed = [...this.deletedObjects], retired: string[] = [];
    this.dirty = false;
    try {
      const converting = this.legacy;
      if (converting) {
        // Converting the single snapshot happens once, by one page, from the snapshot it loaded.
        await this.lease('migration');
        const layout = await db.doc('eddy/meta').get(), state = await db.doc('eddy/state').get();
        if (layout.exists && layout.data().format === 2) throw new StaleCopy(SHARED, null);
        if ((state.exists ? state.data().generation : 0) !== converting.generation) throw new StaleCopy(SHARED, null);
        // Units left by a conversion that stopped part way are replaced: the snapshot is still the saved copy.
        for (const doc of (await db.collection('projects').limit(1000).get()).docs) this.base.set(doc.id, doc.data().version);
        const shared = await db.doc('eddy/shared').get(); if (shared.exists) this.base.set(SHARED, shared.data().version);
      }
      // Media first: a unit never refers to media that is not stored. Bytes already stored (the same file in another
      // project, or a copy) are not uploaded again.
      for (const key of objects) {
        const object = this.bucket.objects.get(key); if (!object || object.lazy) continue;
        const { bytes, lazy: _lazy, size: _size, sha256: _sha, ...rest } = object, sha256 = await bytesSha(bytes);
        if (!this.blobs.has(sha256)) {
          const stored = await db.doc(blobDoc(sha256)).get();
          if (stored.exists && stored.data().sha256 === sha256) this.blobs.set(sha256, stored.data().parts);
          else { const parts = await this.uploadBytes(bytes); await db.doc(blobDoc(sha256)).set({ blob: true, sha256, size: bytes.byteLength, parts }); this.blobs.set(sha256, parts); }
        }
        const previous = this.sources.get(key);
        await db.doc('objects/' + await docId(key)).set({ ...rest, size: bytes.byteLength, sha256 });
        object.sha256 = sha256; this.sources.set(key, { sha256 });
        if (previous?.parts) retired.push(...previous.parts);
        this.pendingObjects.delete(key);
      }
      if (this.hooked !== this.db.sql) this.hook();
      const touched = this.touched, only = converting ? undefined : this.touchedUnits(touched); this.touched = []; this.full = false; this.writes = 0;
      const units = partition(this.db.sql, only), present = new Set(units.keys());
      // Shared rows last: they hold store-wide totals over the projects.
      for (const unit of [...[...units.keys()].filter(u => u !== SHARED), ...(units.has(SHARED) ? [SHARED] : [])]) {
        const value = units.get(unit)!, text = serialize(value), hash = await sha(text);
        if (this.savedHash.get(unit) !== hash) await this.writeUnit(unit, value, text, hash, retired);
      }
      // A project whose rows are gone keeps its last saved copy, marked deleted.
      for (const unit of [...(only ?? this.known)]) if (this.known.has(unit) && !present.has(unit) && unit !== SHARED) await this.writeUnit(unit, null, null, null, retired);
      if (converting) {
        await db.doc('eddy/meta').set({ format: 2, convertedAt: new Date().toISOString(), convertedFromGeneration: converting.generation, holder: this.holder });
        const state = await db.doc('eddy/state').get();
        // Pages still running the snapshot code see a newer generation and stop saving; the snapshot itself is kept.
        if (state.exists) await db.doc('eddy/state').set({ ...state.data(), generation: converting.generation + 1, movedTo: 'projects', movedAt: new Date().toISOString() });
        this.legacy = null;
      }
      this.failures = 0;
      for (const key of removed) {
        const ref = db.doc('objects/' + await docId(key)), doc = await ref.get();
        if (doc.exists) {
          const { parts, sha256 } = doc.data() as { parts?: string[]; sha256?: string };
          await ref.delete(); this.sources.delete(key);
          for (const id of parts ?? []) await this.caps.assets!.delete(id).catch(() => {});
          // The last object using a blob takes it along. The store is asked too, since this page may not list every object.
          if (sha256 && ![...this.bucket.objects.values()].some(object => object.sha256 === sha256)
            && (await db.collection('objects').where('sha256', '==', sha256).limit(3).get()).docs.every((other: { data(): any }) => other.data().blob)) {
            const blob = db.doc(blobDoc(sha256)), stored = await blob.get();
            if (stored.exists) { await blob.delete(); for (const id of stored.data().parts as string[]) await this.caps.assets!.delete(id).catch(() => {}); }
            this.blobs.delete(sha256);
          }
        }
        this.deletedObjects.delete(key);
      }
      for (const id of retired) await this.caps.assets!.delete(id).catch(() => {});
      await this.saveLocal();
      this.onState({ status: this.dirty ? 'pending' : 'saved' });
    } catch (error: any) {
      this.dirty = true; this.full = true;
      if (error instanceof StaleCopy) {
        // Never overwrite newer work. This browser keeps its copy; a reload opens the saved one or offers this one.
        this.writable = false;
        if (this.localWorks) { try { await this.local.set('image2', this.image()); await this.local.set('meta2', this.localMeta()); } catch { /* keep going */ } }
        this.onState({ status: 'readonly', detail: `${error.message} Eddy stopped saving here so nothing is overwritten. Reload to continue; this browser keeps its own changes.` });
        return;
      }
      this.failures++;
      this.onState({ status: 'error', detail: `${error?.code ? error.code + ': ' : ''}${error?.message ?? error}` });
      this.timerCloud ??= setTimeout(() => { this.timerCloud = undefined; void this.flush(); }, Math.min(120_000, 10_000 * 2 ** this.failures));
    }
  }
  /**
   * One page edits at a time. The holder id lives in the tab, so reloading keeps the claim. A page that cannot claim
   * opens read only and can ask the current editor to hand over.
   */
  async claim(): Promise<boolean> {
    const ref = this.caps.db?.doc('eddy/editor');
    if (!ref?.acquire) return true;
    const acquire = () => ref.acquire!({ holder: this.holder, ttlMs: 45_000 });
    try {
      const handed = takeFlag('eddy.takeover');
      if (!(await acquire()).acquired && !handed) { this.watchForRelease(acquire); return false; }
      setInterval(() => {
        if (!this.writable) return;
        void acquire().then(result => {
          // The lease lapsed (a sleeping laptop, a lost connection) and another page took it: stop saving.
          if (!result.acquired && this.writable) { this.writable = false; this.onState({ status: 'readonly', detail: 'Eddy is now being edited in another window or device. Reload to continue; this browser keeps its own changes.' }); void this.keepLocal(); }
        }).catch(() => {});
      }, 20_000);
      const opened = Date.now();
      this.caps.db!.collection('handover').onSnapshot((snapshot: any) => {
        const request = snapshot.docs.find((d: any) => d.id === 'request')?.data();
        if (this.writable && request && request.holder !== this.holder && request.at > opened) void this.handOver(request.at);
      }, () => {});
    } catch { /* A store without leases falls back to the version check. */ }
    if (this.legacy && this.cloud) this.changed();
    return true;
  }
  private async keepLocal() { if (this.localWorks) { try { await this.local.set('image2', this.image()); await this.local.set('meta2', { ...this.localMeta(), dirty: true }); } catch { /* best effort */ } } }
  private watchForRelease(acquire: () => Promise<{ acquired: boolean }>) {
    const timer = setInterval(() => void acquire().then(result => { if (result.acquired) { clearInterval(timer); location.reload(); } }).catch(() => {}), 10_000);
  }
  private async handOver(at: number) {
    await this.flush().catch(() => {});
    if (this.dirty) return; // Never give up editing while work is unsaved.
    this.writable = false;
    try { sessionStorage.removeItem('eddy.holder'); } catch { /* A fresh id is used on reload. */ }
    this.onState({ status: 'readonly', detail: 'Editing moved to another window.' });
    await this.caps.db!.doc('handover/granted').set({ at });
  }
  async takeOver() {
    const at = Date.now();
    await this.caps.db!.doc('handover/request').set({ holder: this.holder, at });
    for (let i = 0; i < 40; i++) {
      await new Promise(resolve => setTimeout(resolve, 500));
      const granted = await this.caps.db!.doc('handover/granted').get();
      if (granted.exists && granted.data().at === at) break;
    }
    try { sessionStorage.setItem('eddy.takeover', '1'); } catch { /* The lease expires shortly instead. */ }
    location.reload();
  }
}
function takeFlag(key: string) { try { const value = sessionStorage.getItem(key); sessionStorage.removeItem(key); return value === '1'; } catch { return false; } }
function tabHolder() { try { const id = sessionStorage.getItem('eddy.holder') ?? crypto.randomUUID(); sessionStorage.setItem('eddy.holder', id); return id; } catch { return crypto.randomUUID(); } }
