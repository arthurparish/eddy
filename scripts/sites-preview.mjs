import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { sitesRuntime } from './sites-runtime.mjs';
const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'eddy-sites-preview-'));
const runtime = await sitesRuntime(dataDirectory);
console.log(`Eddy Sites preview data: ${dataDirectory} (D1 projects/revisions, R2 assets)`);
const server = http.createServer(async (incoming, outgoing) => {
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(incoming.headers)) if (value) headers.set(key, Array.isArray(value) ? value.join(',') : value);
    // This loopback-only development adapter never enters the hosted Worker bundle.
    headers.set('oai-authenticated-user-email', 'local-preview-owner@example.test');
    const chunks = []; for await (const chunk of incoming) chunks.push(chunk);
    const response = await runtime.dispatchFetch(`http://127.0.0.1:4174${incoming.url}`, { method: incoming.method, headers, body: ['GET','HEAD'].includes(incoming.method) ? undefined : Buffer.concat(chunks) });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { console.error(error); outgoing.writeHead(503); outgoing.end('Preview unavailable.'); }
});
server.listen(4174, '127.0.0.1', () => console.log('Eddy Sites preview: http://127.0.0.1:4174/'));
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => server.close(() => { void runtime.dispose().then(() => rm(dataDirectory, { recursive: true, force: true })).then(() => process.exit(0)); }));
