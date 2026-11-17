import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { protectedResource } from '../sites-worker/mcpAuth';

const origin = 'https://eddy-engineering-preview.igs-group-4819.chatgpt.site';
const issuer = 'https://dev-zssts2dtxrv46kuc.us.auth0.com/';
const env = {
  MCP_AUTH_ISSUER: issuer,
  MCP_AUTH_AUDIENCE: `${origin}/api/mcp`,
  MCP_AUTH_JWKS_URL: `${issuer}.well-known/jwks.json`,
  MCP_USER_MAP: '{}',
  SITE_USER_MAP: JSON.stringify({ 'approved@example.test': 'existing-owner' }),
};
const worker = (await import(pathToFileURL(path.resolve(process.env.EDDY_TEST_DIST ?? 'dist', 'server/index.js')).href) as {
  default: { fetch: (request: Request, env: Record<string, unknown>) => Promise<Response> };
}).default;
const guarded = new Proxy(env, { get(target, key) {
  if (['DB', 'BUCKET', 'ASSETS'].includes(String(key))) throw new Error(`Storage reached before authorization: ${String(key)}`);
  return Reflect.get(target, key);
} });
const request = (path: string, headers: Record<string, string> = {}) => worker.fetch(new Request(origin + path, { headers }), guarded);

const metadata = await request('/.well-known/oauth-protected-resource');
assert.equal(metadata.status, 200);
assert.match(metadata.headers.get('content-type') ?? '', /application\/json/);
assert.deepEqual(await metadata.json(), { resource: `${origin}/api/mcp`, authorization_servers: [issuer], scopes_supported: ['eddy'] });
assert.deepEqual(protectedResource(env), { resource: `${origin}/api/mcp`, authorization_servers: [issuer], scopes_supported: ['eddy'] });

const mcp = await request('/api/mcp');
assert.equal(mcp.status, 401);
assert.match(mcp.headers.get('content-type') ?? '', /application\/json/);
assert.match(mcp.headers.get('www-authenticate') ?? '', /^Bearer .*oauth-protected-resource/);
assert.ok(!(await mcp.text()).includes('Sign in required'));

for (const path of ['/api/projects', '/api/composition/sessions', '/api/me', '/assets/private.png']) {
  const anonymous = await request(path);
  assert.equal(anonymous.status, 401, path);
  assert.ok(!(await anonymous.text()).includes('existing-owner'));
  const unapproved = await request(path, { 'oai-authenticated-user-email': 'other@example.test' });
  assert.equal(unapproved.status, 403, path);
  assert.ok(!(await unapproved.text()).includes('existing-owner'));
}
let availability:string|null=null;
const approved = { ...env, DB:{prepare:()=>({first:async()=>({generation:1,ready:1,evidence:null})})}, BUCKET:{get:async()=>availability===null?null:{text:async()=>availability},put:async(_key:string,value:string)=>{availability=value;}} };
assert.deepEqual(await (await worker.fetch(new Request(origin+'/api/me',{headers:{'oai-authenticated-user-email':'APPROVED@example.test'}}),approved)).json(), { id: 'existing-owner' });
assert.equal((await request('/api/me', { 'oai-authenticated-user-id': 'existing-owner' })).status, 401);
const signedOut = await request('/');
assert.equal(signedOut.status, 200);
assert.match(signedOut.headers.get('x-robots-tag') ?? '', /noindex, nofollow, noarchive/);
assert.match(await signedOut.text(), /signin-with-chatgpt/);
const robots = await request('/robots.txt');
assert.equal(robots.status, 200);
assert.equal(await robots.text(), 'User-agent: *\nDisallow: /\n');
const index = await readFile('dist/client/index.html', 'utf8');
assert.match(index, /name="robots" content="noindex,nofollow,noarchive"/);
assert.match(index, /Sign in with ChatGPT/);
assert.doesNotMatch(index, /authenticatedMain-/, 'The public static entry must not eagerly load the editor.');
console.log('Site auth boundary checks passed: public metadata, early MCP/API rejection, explicit Site mapping, and crawler controls.');
