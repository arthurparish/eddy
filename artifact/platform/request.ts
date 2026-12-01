// Browser Request objects drop forbidden headers (Origin, Content-Length), which the Worker's guards read.
// This carries the same surface the Worker uses, with unguarded Headers.
export type WorkerRequestInit = { method?: string; headers?: HeadersInit; body?: BodyInit | null; signal?: AbortSignal | null };
export function workerRequest(url: string, init: WorkerRequestInit = {}): Request {
  const method = (init.method ?? 'GET').toUpperCase(), headers = new Headers(init.headers);
  const payload = init.body === undefined || init.body === null || ['GET', 'HEAD'].includes(method) ? null : new Response(init.body as BodyInit);
  const type = payload?.headers.get('content-type');
  if (type && !headers.has('content-type')) headers.set('content-type', type);
  const size = init.body instanceof Blob ? init.body.size : init.body instanceof ArrayBuffer ? init.body.byteLength : ArrayBuffer.isView(init.body) ? init.body.byteLength
    : typeof init.body === 'string' ? new TextEncoder().encode(init.body).byteLength : undefined;
  if (size !== undefined && !headers.has('content-length')) headers.set('content-length', String(size));
  const make = (source: Response | null): any => ({
    url, method, headers, signal: init.signal ?? new AbortController().signal, redirect: 'follow',
    get body() { return source?.body ?? null; }, get bodyUsed() { return source?.bodyUsed ?? false; },
    clone: () => make(source?.clone() ?? null), text: async () => source ? source.text() : '', json: async () => source!.json(), arrayBuffer: async () => source ? source.arrayBuffer() : new ArrayBuffer(0),
  });
  return make(payload);
}
