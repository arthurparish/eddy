// Cloudflare R2's object API over an in-process map. `store` hooks let a host persist durable objects.
// A lazy object is known by its metadata (size, sha256) until its bytes are first read through `loader`.
export type StoredObject = { key: string; bytes: Uint8Array; etag: string; uploaded: number; httpMetadata: Record<string, string>; customMetadata: Record<string, string>; size?: number; sha256?: string; lazy?: boolean };
type Body = ArrayBuffer | ArrayBufferView | string | Blob | ReadableStream<Uint8Array> | null;
type PutOptions = { httpMetadata?: Record<string, string>; customMetadata?: Record<string, string>; onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } };

async function read(body: Body): Promise<Uint8Array> {
  if (body === null) return new Uint8Array();
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof ArrayBuffer) return new Uint8Array(body.slice(0));
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice();
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  const reader = body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  while (true) { const { value, done } = await reader.read(); if (done) break; chunks.push(value); length += value.byteLength; }
  return join(chunks, length);
}
function join(chunks: Uint8Array[], length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)) {
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
async function tag(bytes: Uint8Array) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))].slice(0, 16).map(byte => byte.toString(16).padStart(2, '0')).join('');
}
const describe = (object: StoredObject) => ({
  key: object.key, version: object.etag, size: object.lazy ? object.size ?? 0 : object.bytes.byteLength, etag: object.etag, httpEtag: `"${object.etag}"`, uploaded: new Date(object.uploaded),
  httpMetadata: { ...object.httpMetadata }, customMetadata: { ...object.customMetadata }, checksums: {}, storageClass: 'Standard',
  writeHttpMetadata(headers: Headers) { if (object.httpMetadata.contentType) headers.set('content-type', object.httpMetadata.contentType); },
});
function withBody(object: StoredObject, range?: { offset?: number; length?: number; suffix?: number }) {
  const size = object.bytes.byteLength;
  const offset = range?.suffix !== undefined ? Math.max(0, size - range.suffix) : range?.offset ?? 0;
  const bytes = object.bytes.subarray(offset, Math.min(size, offset + (range?.length ?? size - offset)));
  return {
    ...describe(object), range: range ? { offset, length: bytes.byteLength } : undefined, bodyUsed: false,
    get body() { return new Blob([bytes as BlobPart]).stream(); },
    arrayBuffer: async () => bytes.slice().buffer, text: async () => new TextDecoder().decode(bytes),
    json: async () => JSON.parse(new TextDecoder().decode(bytes)), blob: async () => new Blob([bytes as BlobPart], { type: object.httpMetadata.contentType }),
  };
}

export class MemoryR2 {
  objects = new Map<string, StoredObject>();
  private uploads = new Map<string, { key: string; options?: PutOptions; parts: Map<number, Uint8Array> }>();
  onPut: (object: StoredObject) => void = () => {};
  /** Fetches a lazy object's bytes; set by the host that stores media outside this map. */
  loader: ((key: string) => Promise<Uint8Array>) | null = null;
  private loading = new Map<string, Promise<StoredObject | undefined>>();
  /** The object with its bytes, loading them once if it is lazy. */
  async ensure(key: string): Promise<StoredObject | undefined> {
    const object = this.objects.get(key); if (!object?.lazy) return object;
    let pending = this.loading.get(key);
    if (!pending) {
      pending = (async () => {
        if (!this.loader) throw new Error(`Media ${key} is not loaded.`);
        const bytes = await this.loader(key), current = this.objects.get(key);
        if (current === object) this.objects.set(key, { ...object, bytes, size: bytes.byteLength, lazy: false });
        return this.objects.get(key);
      })().finally(() => this.loading.delete(key));
      this.loading.set(key, pending);
    }
    return pending;
  }
  onDelete: (key: string) => void = () => {};
  private async save(key: string, bytes: Uint8Array, options: PutOptions = {}) {
    const etag = await tag(bytes), existing = this.objects.get(key), guard = options.onlyIf;
    if (guard?.etagMatches !== undefined && existing?.etag !== guard.etagMatches) return null;
    if (guard?.etagDoesNotMatch !== undefined && existing && (guard.etagDoesNotMatch === '*' || existing.etag === guard.etagDoesNotMatch)) return null;
    const object: StoredObject = { key, bytes, etag, uploaded: Date.now(), httpMetadata: { ...options.httpMetadata }, customMetadata: { ...options.customMetadata } };
    this.objects.set(key, object); this.onPut(object);
    return describe(object);
  }
  async put(key: string, body: Body, options?: PutOptions) { return this.save(key, await read(body), options); }
  async head(key: string) { const object = this.objects.get(key); return object ? describe(object) : null; }
  async get(key: string, options?: { range?: { offset?: number; length?: number; suffix?: number } }) { const object = await this.ensure(key); return object ? withBody(object, options?.range) : null; }
  async delete(keys: string | string[]) { for (const key of [keys].flat()) if (this.objects.delete(key)) this.onDelete(key); }
  async list(options: { prefix?: string; cursor?: string; limit?: number; startAfter?: string; include?: string[] } = {}) {
    const limit = Math.min(options.limit ?? 1000, 1000), after = options.cursor ?? options.startAfter ?? '';
    const keys = [...this.objects.keys()].filter(key => key.startsWith(options.prefix ?? '') && key > after).sort();
    const page = keys.slice(0, limit), truncated = keys.length > limit;
    return { objects: page.map(key => describe(this.objects.get(key)!)), truncated, delimitedPrefixes: [] as string[], ...(truncated ? { cursor: page.at(-1)! } : {}) };
  }
  async createMultipartUpload(key: string, options?: PutOptions) {
    const uploadId = crypto.randomUUID(); this.uploads.set(uploadId, { key, options, parts: new Map() });
    return this.resumeMultipartUpload(key, uploadId);
  }
  resumeMultipartUpload(key: string, uploadId: string) {
    const current = () => { const upload = this.uploads.get(uploadId); if (!upload || upload.key !== key) throw new Error('NoSuchUpload: The specified multipart upload does not exist. (10024)'); return upload; };
    return {
      key, uploadId,
      uploadPart: async (partNumber: number, body: Body) => { current(); const bytes = await read(body); current().parts.set(partNumber, bytes); return { partNumber, etag: await tag(bytes) }; },
      abort: async () => { this.uploads.delete(uploadId); },
      complete: async (parts: { partNumber: number }[]) => { const upload = current(); const bytes = join([...parts].sort((a, b) => a.partNumber - b.partNumber).map(part => upload.parts.get(part.partNumber)!)); this.uploads.delete(uploadId); return this.save(key, bytes, upload.options); },
    };
  }
}

/** Workers runtime global used by ProjectStore's streamed uploads. */
export function installFixedLengthStream() {
  (globalThis as any).FixedLengthStream ??= class {
    readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array>;
    constructor(expected: number | bigint) {
      let written = 0; const limit = Number(expected);
      const stream = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) { written += chunk.byteLength; if (written > limit) throw new TypeError('Attempt to write too many bytes through a FixedLengthStream.'); controller.enqueue(chunk); },
        flush() { if (written !== limit) throw new TypeError('FixedLengthStream did not see all expected bytes before close().'); },
      });
      this.readable = stream.readable; this.writable = stream.writable;
    }
  };
}
