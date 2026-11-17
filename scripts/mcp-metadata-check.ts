import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { protectedResource } from '../sites-worker/mcpAuth';
import { StoreError } from '../sites-worker/projectStore';

const origin = 'https://eddy.test';
const issuer = 'https://auth.test/';
const audience = `${origin}/api/mcp`;
const configured = { MCP_AUTH_ISSUER: issuer, MCP_USER_MAP_ISSUER: issuer, MCP_AUTH_AUDIENCE: audience };
assert.deepEqual(protectedResource(configured), { resource: audience, authorization_servers: [issuer], scopes_supported: ['eddy'] });

for (const [env, message] of [
  [{ MCP_AUTH_AUDIENCE: audience }, 'missing'],
  [{ ...configured, MCP_AUTH_ISSUER: 'null' }, 'valid HTTPS'],
] as const) {
  assert.throws(() => protectedResource(env), (error) => error instanceof StoreError && error.status === 503 && new RegExp(message).test(error.message));
}

// Exercise the built Worker route as well as the metadata function.
const worker = (await import(new URL('../dist/server/index.js', import.meta.url).href) as {
  default: { fetch: (request: Request, env: Record<string, string>) => Promise<Response> };
}).default;
const request = (path: string, env: Record<string, string>) => worker.fetch(new Request(origin + path), env);
const valid = await request('/.well-known/oauth-protected-resource', configured);
assert.equal(valid.status, 200);
assert.deepEqual(await valid.json(), protectedResource(configured));
for (const env of [{ MCP_AUTH_AUDIENCE: audience }, { ...configured, MCP_AUTH_ISSUER: 'null' }]) {
  const response = await request('/.well-known/oauth-protected-resource', env);
  assert.equal(response.status, 503);
  assert.equal((await response.json() as { error: string }).error.includes('MCP_AUTH_ISSUER'), true);
}
const challenge = await request('/api/mcp', { ...configured, MCP_AUTH_JWKS_URL: `${issuer}.well-known/jwks.json`, MCP_USER_MAP: '{}' });
assert.equal(challenge.status, 401);
assert.match(challenge.headers.get('www-authenticate') ?? '', /oauth-protected-resource/);
assert.match(challenge.headers.get('content-type') ?? '', /application\/json/);
const guarded = new Proxy({ ...configured, MCP_AUTH_JWKS_URL: `${issuer}.well-known/jwks.json`, MCP_USER_MAP: '{}' }, { get(target, key) {
  if (['DB', 'BUCKET', 'ASSETS'].includes(String(key))) throw new Error(`Storage reached during MCP discovery: ${String(key)}`);
  return Reflect.get(target, key);
} });
const probe = (headers: Record<string, string> = {}, body = '') => worker.fetch(new Request(`${origin}/api/mcp`, {
  method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...headers }, body,
}), guarded);
const emptyProbe = await probe({ 'Content-Length': '0' });
assert.equal(emptyProbe.status, 401);
assert.equal(emptyProbe.headers.get('www-authenticate'), `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource", scope="eddy"`);
assert.equal((await probe()).status, 401);
for (const headers of [{ 'MCP-Protocol-Version': '2025-11-25' }, { 'Mcp-Method': 'initialize' }, { 'Mcp-Name': 'eddy_list_projects' }, { 'Mcp-Session-Id': 'session' }, { Authorization: 'Bearer invalid' }]) {
  assert.equal((await probe(headers)).status, 400);
}
assert.equal((await probe({}, 'not JSON')).status, 400);
assert.equal((await probe({ 'Content-Length': '0' }, 'not JSON')).status, 400);
const rpc = async (method: string, params: unknown = {}, id?: number) => worker.fetch(new Request(`${origin}/api/mcp`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method, params }),
}), guarded);
const initialized = await rpc('initialize', { protocolVersion: '2025-11-25' }, 1);
assert.equal(initialized.status, 200);
const initialization = (await initialized.json() as any).result;
assert.equal(initialization.serverInfo.name, 'Eddy');
assert.ok(initialization.instructions.includes(origin), 'MCP supplies its configured editor origin instead of making the agent guess a domain.');
assert.match(initialization.instructions, /do not ask the user to copy workspace links/);
assert.match(initialization.instructions, /Before the first build, send the returned projectUrl/);
const ping = await rpc('ping', {}, 2);
assert.equal(ping.status, 200);
assert.deepEqual((await ping.json() as any).result, {});
const listed = await rpc('tools/list', {}, 3);
assert.equal(listed.status, 200);
const tools = (await listed.json() as any).result.tools;
const expectedTools = [...(await readFile('sites-worker/mcp.ts', 'utf8')).matchAll(/^  \['([a-z_]+)',/gm)].map(match => 'eddy_' + match[1]);
assert.deepEqual(tools.map((tool: { name: string }) => tool.name), expectedTools, 'Built MCP discovery matches the actual canonical definitions');
for (const name of ['eddy_analyze_media', 'eddy_transcribe_media', 'eddy_map_media_cues', 'eddy_list_speech_providers', 'eddy_generate_speech']) assert.ok(expectedTools.includes(name));
assert.ok(tools.every((tool: { name: string }) => tool.name.startsWith('eddy_')));
assert.ok(tools.every((tool: { name: string }) => !/kinemotion/i.test(tool.name)), 'The final MCP interface must not advertise former tool identifiers.');
for (const tool of tools) assert.deepEqual(tool.securitySchemes, [{ type: 'oauth2', scopes: ['eddy'] }]);
assert.equal((await rpc('notifications/initialized')).status, 202);
const unauthenticatedCall = await rpc('tools/call', { name: 'eddy_list_projects', arguments: {} }, 4);
assert.equal(unauthenticatedCall.status, 200);
const result = (await unauthenticatedCall.json() as any).result;
assert.equal(result.isError, true);
assert.match(result._meta['mcp/www_authenticate'][0], /^Bearer resource_metadata="https:\/\/eddy\.test\/\.well-known\/oauth-protected-resource", error="invalid_token", error_description="[^"]+"$/);
console.log('MCP metadata, exact empty OAuth probe, anonymous discovery, tool challenge and storage boundary checks passed.');
