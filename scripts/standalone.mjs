import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { sitesRuntime } from './sites-runtime.mjs';
import { startHeadlessExecutor } from './headless-executor.mjs';

const port = Number(process.env.EDDY_PORT || 4174);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('EDDY_PORT must be a TCP port number.');
const origin = `http://127.0.0.1:${port}`;
const host = new URL(origin).host;
const dataDirectory = path.resolve(process.env.EDDY_DATA_DIRECTORY || 'runtime-data');
const bindings = { EDDY_LOCAL_OWNER: 'local-owner' };
for (const key of ['ELEVENLABS_API_KEY', 'ELEVENLABS_MODEL_ID', 'ELEVENLABS_VOICES', 'MCP_FILE_HOSTS']) {
  if (process.env[key]) bindings[key] = process.env[key];
}

const runtime = await sitesRuntime(dataDirectory, 'drizzle', bindings);
const server = http.createServer(async (incoming, outgoing) => {
  const requestPath = incoming.url ?? '';
  const requestOrigin = incoming.headers.origin;
  const fetchSite = incoming.headers['sec-fetch-site'];
  const isMcp = requestPath.split('?')[0] === '/api/mcp';
  if (incoming.headers.host !== host || !requestPath.startsWith('/') ||
      requestPath.startsWith('//') || requestPath.includes('\\') ||
      (requestOrigin && requestOrigin !== origin) || fetchSite === 'cross-site' ||
      (isMcp && (requestOrigin || fetchSite))) {
    outgoing.writeHead(403).end();
    return;
  }

  try {
    const headers = new Headers(incoming.headers);
    // Authorization is kept: comparison runners present their scoped batch/run grants as Bearer tokens.
    headers.delete('oai-authenticated-user-email');
    const method = incoming.method ?? 'GET';
    const options = { method, headers };
    if (method !== 'GET' && method !== 'HEAD') {
      options.body = Readable.toWeb(incoming);
      options.duplex = 'half';
    }
    const response = await runtime.dispatchFetch(origin + requestPath, options);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing);
    else outgoing.end();
  } catch (error) {
    console.error(error);
    if (outgoing.headersSent) outgoing.destroy();
    else outgoing.writeHead(503).end('Eddy unavailable.');
  }
});

let stopExecutor;
function close() {
  server.close(async () => {
    await stopExecutor?.();
    await runtime.dispose();
    process.exit();
  });
  server.closeAllConnections();
}
process.once('SIGINT', close);
process.once('SIGTERM', close);
server.once('error', async error => {
  console.error(error.message);
  await runtime.dispose();
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log('Eddy editor: ' + origin + '/');
  console.log('Eddy data: ' + dataDirectory);
  if (process.env.EDDY_HEADLESS_EXECUTOR === 'off') return;
  stopExecutor = startHeadlessExecutor({ origin });
  console.log('Headless executor: on (opens a hidden editor tab for projects with an active agent run)');
});
