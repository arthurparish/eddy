import { randomBytes } from 'node:crypto';
import http from 'node:http';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];

// One loopback Streamable HTTP MCP server per comparison run. It exposes only the run's assigned tools and
// forwards calls through `call`, which holds the run grant. The agent sees a secret local URL, never a credential.
export async function startRunBridge({ tools, call, name = 'eddy' }) {
  const secret = randomBytes(24).toString('hex'), route = `/${secret}/mcp`;
  const assigned = new Map(tools.map(tool => [tool.name, tool]));
  const server = http.createServer(async (request, response) => {
    const reply = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(value === undefined ? undefined : JSON.stringify(value)); };
    // Browsers never talk to the bridge; agents send no Origin header.
    if (request.url !== route || request.headers.origin) return reply(404, { error: 'Not found.' });
    if (request.method !== 'POST') { response.writeHead(405, { Allow: 'POST' }).end(); return; }
    let rpc;
    try {
      let bytes = 0; const chunks = [];
      for await (const chunk of request) { bytes += chunk.length; if (bytes > 4_000_000) throw new Error('too large'); chunks.push(chunk); }
      rpc = JSON.parse(Buffer.concat(chunks));
    } catch { return reply(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON.' } }); }
    if (rpc.id === undefined) return reply(202);
    const result = value => reply(200, { jsonrpc: '2.0', id: rpc.id, result: value });
    if (rpc.method === 'initialize') return result({ protocolVersion: versions.includes(rpc.params?.protocolVersion) ? rpc.params.protocolVersion : versions[0], capabilities: { tools: {} }, serverInfo: { name, version: '1.0.0' } });
    if (rpc.method === 'ping') return result({});
    if (rpc.method === 'tools/list') return result({ tools: [...assigned.values()].map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    if (rpc.method !== 'tools/call') return reply(200, { jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found.' } });
    if (!assigned.has(rpc.params?.name)) return result({ isError: true, content: [{ type: 'text', text: 'Tool call is outside this assignment.' }] });
    try {
      const value = await call(rpc.params.name, rpc.params.arguments ?? {});
      return result({ isError: Boolean(value.isError), content: value.content });
    } catch (error) { return result({ isError: true, content: [{ type: 'text', text: String(error?.message ?? 'Assigned tool failed.') }] }); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}${route}`,
    close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
  };
}
