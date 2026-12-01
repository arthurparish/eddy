// Durable state: this browser's IndexedDB (every change, quickly) and the artifact's own store (shared by every
// device that opens the page). The SQLite image is one snapshot; media objects are stored once each.
import type { SqlD1 } from '../platform/d1';
import type { MemoryR2, StoredObject } from '../platform/r2';

type Db = { doc(path: string): { get(): Promise<{ exists: boolean; data(): any }>; set(data: object): Promise<void>; delete(): Promise<void>; acquire?(options: { holder: string; ttlMs: number }): Promise<{ acquired: boolean }> }; collection(path: string): any };
type Assets = { upload(blob: Blob, options?: { type?: string }): Promise<{ id: string }>; delete(id: string): Promise<unknown> };
export type Caps = { db: Db | null; assets: Assets | null };
export type SaveState = { status: 'saved' | 'pending' | 'saving' | 'error' | 'local' | 'readonly'; detail?: string };

const partBytes = 10 * 1024 * 1024;
// Only acknowledged project media is durable; executor signals and inspection frames are transport.
export const durableKey = (key: string) => /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key);
const docId = async (key: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
const pipe = async (bytes: Uint8Array, stream: CompressionStream | DecompressionStream) => new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream as any)).arrayBuffer());
const base64 = (bytes: Uint8Array) => { let text = ''; for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(text); };
const unbase64 = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0));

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
  private generation = 0; private dirty = false; private saving: Promise<void> | null = null; private localWorks = true; private failures = 0;
  readonly holder = tabHolder();
  writable = true;
  onState: (state: SaveState) => void = () => {};
  constructor(private db: SqlD1, private bucket: MemoryR2, private caps: Caps) {}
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

  /** Returns the SQLite image to open, or null for a fresh store. */
  async load(choose: (question: string, options: string[]) => Promise<string>): Promise<Uint8Array | null> {
    let meta: { generation: number; dirty: boolean; savedAt: string } | undefined, image: Uint8Array | undefined;
    try { meta = await this.local.get('meta'); image = await this.local.get('sqlite'); } catch { this.localWorks = false; }
    const state = this.caps.db ? (await this.caps.db.doc('eddy/state').get()) : null;
    const remote = state?.exists ? state.data() as { generation: number; parts: string[]; savedAt: string } : null;
    let useLocal = Boolean(image) && (!remote || meta!.generation === remote.generation);
    if (image && remote && meta!.dirty && meta!.generation !== remote.generation) {
      const answer = await choose(`This browser has changes that never reached your saved copy, and another device saved since (${new Date(remote.savedAt).toLocaleString()}). Which should Eddy open?`, ['Open the saved copy', 'Open this browser’s changes']);
      useLocal = answer !== 'Open the saved copy';
      // Whichever is not opened stays recoverable in this browser.
      if (!useLocal) await this.local.set('sqlite-backup', { image, meta });
    }
    this.generation = remote?.generation ?? meta?.generation ?? 0;
    if (useLocal) {
      for (const object of await this.local.objects()) this.bucket.objects.set(object.key, object);
      if (meta!.dirty || !remote) { this.dirty = true; for (const key of this.bucket.objects.keys()) if (durableKey(key)) this.pendingObjects.add(key); }
      if (remote) await this.loadObjects(true);
      return image!;
    }
    if (!remote) return null;
    const bytes = await pipe(await this.downloadBytes(remote.parts), new DecompressionStream('gzip'));
    await this.loadObjects(false);
    if (this.localWorks) { await this.local.clearObjects(); for (const object of this.bucket.objects.values()) await this.local.putObject(object); await this.local.set('sqlite', bytes); await this.local.set('meta', { generation: this.generation, dirty: false, savedAt: remote.savedAt }); }
    return bytes;
  }
  private async loadObjects(onlyMissing: boolean) {
    const docs = (await this.caps.db!.collection('objects').limit(1000).get()).docs;
    for (const doc of docs) {
      const { parts, ...object } = doc.data() as any;
      if (onlyMissing && this.bucket.objects.has(object.key)) { this.pendingObjects.delete(object.key); continue; }
      this.bucket.objects.set(object.key, { ...object, bytes: await this.downloadBytes(parts) });
    }
  }

  start() {
    this.db.onWrite = () => this.changed();
    this.bucket.onPut = object => { if (!durableKey(object.key)) return; this.deletedObjects.delete(object.key); this.pendingObjects.add(object.key); if (this.localWorks) void this.local.putObject(object).catch(() => {}); this.changed(); };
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
    try { await this.local.set('sqlite', this.image()); await this.local.set('meta', { generation: this.generation, dirty: this.dirty, savedAt: new Date().toISOString() }); } catch { this.localWorks = false; }
  }
  async flush(): Promise<void> {
    if (!this.cloud || !this.writable) return;
    if (this.saving) { await this.saving; if (this.dirty) return this.flush(); return; }
    if (!this.dirty) return;
    this.saving = this.saveCloud().finally(() => { this.saving = null; });
    return this.saving;
  }
  private async saveCloud() {
    this.onState({ status: 'saving' });
    const db = this.caps.db!, objects = [...this.pendingObjects], removed = [...this.deletedObjects];
    this.dirty = false;
    try {
      const stateRef = db.doc('eddy/state'), current = await stateRef.get(), previous = current.exists ? current.data() : null;
      if ((previous?.generation ?? 0) !== this.generation) {
        this.writable = false; this.dirty = true;
        this.onState({ status: 'readonly', detail: 'Another device saved a newer copy. Reload to continue; this browser keeps its own unsaved changes.' });
        if (this.localWorks) await this.local.set('meta', { generation: this.generation, dirty: true, savedAt: new Date().toISOString() });
        return;
      }
      // Media first: a snapshot never refers to media that is not stored.
      for (const key of objects) {
        const object = this.bucket.objects.get(key); if (!object) continue;
        const { bytes, ...rest } = object;
        await db.doc('objects/' + await docId(key)).set({ ...rest, size: bytes.byteLength, parts: await this.uploadBytes(bytes) });
        this.pendingObjects.delete(key);
      }
      const parts = await this.uploadBytes(await pipe(this.image(), new CompressionStream('gzip')));
      const history = [...(previous?.history ?? []), ...(previous ? [{ generation: previous.generation, parts: previous.parts, savedAt: previous.savedAt }] : [])];
      const keep = history.slice(-3), drop = history.slice(0, -3);
      await stateRef.set({ generation: this.generation + 1, parts, savedAt: new Date().toISOString(), history: keep });
      this.generation++; this.failures = 0;
      for (const key of removed) {
        const ref = db.doc('objects/' + await docId(key)), doc = await ref.get();
        if (doc.exists) { const stored = doc.data().parts as string[]; await ref.delete(); for (const id of stored) await this.caps.assets!.delete(id).catch(() => {}); }
        this.deletedObjects.delete(key);
      }
      for (const entry of drop) for (const id of entry.parts) await this.caps.assets!.delete(id).catch(() => {});
      await this.saveLocal();
      this.onState({ status: this.dirty ? 'pending' : 'saved' });
    } catch (error: any) {
      this.dirty = true; this.failures++;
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
      setInterval(() => { if (this.writable) void acquire().catch(() => {}); }, 20_000);
      const opened = Date.now();
      this.caps.db!.collection('handover').onSnapshot((snapshot: any) => {
        const request = snapshot.docs.find((d: any) => d.id === 'request')?.data();
        if (this.writable && request && request.holder !== this.holder && request.at > opened) void this.handOver(request.at);
      }, () => {});
    } catch { /* A store without leases falls back to the generation check. */ }
    return true;
  }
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
