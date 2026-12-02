// Local stand-in for the Claude artifact viewer: serves dist-artifact with in-memory db/assets/downloads and no
// /api/ routes. It enforces the
// content-security policy recorded from a live artifact (external hosts removed) and a sandbox without popups, modals or downloads.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.png': 'image/png' };
const policy = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' blob:; worker-src 'self' blob:; form-action 'self'; frame-src 'self' blob: data:; object-src 'none'; webrtc 'block'; base-uri 'self'; sandbox allow-scripts allow-same-origin allow-forms";
const shim = `<script>(() => {
  const call = (op, body) => fetch('/mock/' + op, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
  const snap = d => ({ id: d.id, exists: d.data !== null, data: () => d.data === null ? undefined : d.data, metadata: {} });
  const doc = p => ({ id: p.split('/').at(-1), path: p, get: async () => snap(await call('get', { path: p })), set: async data => { if (JSON.stringify(data).length > 262144) throw Object.assign(new Error('too big'), { code: 'invalid_argument' }); await call('set', { path: p, data }); }, delete: () => call('del', { path: p }), acquire: o => call('acquire', { path: p, ...o }) });
  const collection = (p, where = []) => ({ doc: id => doc(p + '/' + id), where: (f, o, v) => collection(p, [...where, [f, o, v]]), limit: () => collection(p, where),
    get: async () => { const docs = (await call('list', { path: p, where })).map(snap); return { docs, size: docs.length, empty: !docs.length }; },
    onSnapshot(f) { let last = ''; const t = setInterval(async () => { if (window.__eddyDeafListeners) return; const s = await this.get(), k = JSON.stringify(s.docs.map(d => [d.id, d.data()])); if (k !== last) { last = k; f(s); } }, 300); return () => clearInterval(t); } });
  window.__saved = [];
  const caps = { db: { doc, collection }, assets: { upload: async (blob, o) => { if (blob.size > 20971520) throw Object.assign(new Error('too large'), { code: 'too_large' }); return (await fetch('/mock/upload', { method: 'POST', headers: { 'x-type': o?.type ?? blob.type }, body: blob })).json(); }, delete: id => call('unblob', { id }) },
    downloads: { save: async r => { window.__saved.push({ filename: r.filename, size: r.data.size, data: r.data }); return { status: 'saved' }; } } };
  window.claude = { use: async name => caps[name] ?? null };
  window.confirm = () => false; window.open = () => null;
})()</script>`;
export async function artifactViewer({ port = 0, root = 'dist-artifact', extra = {} } = {}) {
  const docs = new Map(), blobs = new Map(), leases = new Map(), apiHits = [], blobReads = [], viewer = { useScript: '' };
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://x'), send = (value, type = 'application/json') => { response.writeHead(200, { 'Content-Type': type, ...(type === 'text/html' ? { 'Content-Security-Policy': policy } : {}) }); response.end(Buffer.isBuffer(value) || type !== 'application/json' ? value : JSON.stringify(value)); };
    const chunks = []; for await (const chunk of request) chunks.push(chunk); const body = Buffer.concat(chunks);
    // Live pages are served under /_f/<version>/; only /_blob/ is at the root.
    if (url.pathname === '/') { response.writeHead(302, { Location: '/_f/1/' }).end(); return; }
    if (url.pathname.startsWith('/_f/1/')) url.pathname = url.pathname.slice(5);
    if (url.pathname.startsWith('/api/') || url.pathname === '/source-compiler.js') { apiHits.push(url.pathname); response.writeHead(404).end(); return; }
    if (url.pathname.startsWith('/_blob/')) { blobReads.push(url.pathname.slice(7)); const blob = blobs.get(url.pathname.slice(7)); if (!blob) { response.writeHead(404).end(); return; } response.writeHead(200, { 'Content-Type': blob.type }); response.end(blob.body); return; }
    if (url.pathname === '/mock/upload') { const id = crypto.randomUUID().replaceAll('-', ''); blobs.set(id, { type: request.headers['x-type'], body }); return send({ id, url: '/_blob/' + id }); }
    if (url.pathname.startsWith('/mock/')) {
      const input = JSON.parse(body), op = url.pathname.slice(6), id = input.path?.split('/').at(-1);
      if (op === 'get') return send({ id, data: docs.get(input.path) ?? null });
      if (op === 'set') { docs.set(input.path, input.data); return send({}); }
      if (op === 'del') { docs.delete(input.path); return send({}); }
      if (op === 'unblob') { blobs.delete(input.id); return send({}); }
      if (op === 'acquire') { const held = leases.get(input.path); if (held && held.holder !== input.holder && held.until > Date.now()) return send({ acquired: false }); leases.set(input.path, { holder: input.holder, until: Date.now() + input.ttlMs }); return send({ acquired: true }); }
      if (op === 'list') return send([...docs].filter(([p, data]) => p.startsWith(input.path + '/') && input.where.every(([f, , v]) => data[f] === v)).map(([p, data]) => ({ id: p.split('/').at(-1), data })));
    }
    try {
      if (url.pathname === '/') return send('<!doctype html><html><head><meta charset=utf8></head><body>' + shim + (viewer.useScript ? '<script>' + viewer.useScript + '</script>' : '') + await readFile('artifact/page.html', 'utf8') + '</body></html>', 'text/html');
      const name = decodeURIComponent(url.pathname.slice(1)), file = extra[name] ?? (name === 'source-compiler.txt' ? 'dist/client/source-compiler.js' : path.join(root, name));
      await stat(file); send(await readFile(file), types[path.extname(name)] ?? 'application/octet-stream');
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  Object.assign(viewer, { origin: `http://127.0.0.1:${server.address().port}`, docs, blobs, leases, apiHits, blobReads, close: () => { server.closeAllConnections(); return new Promise(r => server.close(r)); } }); return viewer;
}
