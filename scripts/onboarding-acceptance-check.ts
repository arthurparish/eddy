import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { mcpOwner, mcpAuthorization } from '../sites-worker/mcpAuth';
import { ownerMapping, siteMapping, mcpMapping } from '../sites-worker/ownerMapping';
import { syntheticDocument } from '../tests/synthetic';
import { exampleManifest, parseManifestJson, preflightReport, validateManifest } from './onboarding-preflight';
// @ts-expect-error Shared disposable D1/R2 runtime.
import { sitesRuntime } from './sites-runtime.mjs';

assert.ok(process.argv.slice(2).every(arg => ['--record', '--additional-grants'].includes(arg)), 'Usage: npx tsx scripts/onboarding-acceptance-check.ts [--record] [--additional-grants]');
const additionalGrants = process.argv.includes('--additional-grants');
const results: { case: number; layer: string; outcome: 'PASS' | 'GAP'; detail: string }[] = [];
const report = (number: number, layer: string, condition: boolean, detail: string) => {
  results.push({ case: number, layer, outcome: condition ? 'PASS' : 'GAP', detail });
  console.log(`${condition ? 'PASS' : 'GAP'} ${number} [${layer}] ${detail}`);
};
const rejectManifest = (change: (manifest: ReturnType<typeof exampleManifest>) => void) => {
  const manifest = exampleManifest(); change(manifest); assert.throws(() => validateManifest(manifest));
};
const provision = exampleManifest(), validated = validateManifest(provision);
const revoke = { ...structuredClone(provision), before: structuredClone(provision.after) };
revoke.after.site = revoke.after.site.filter(grant => grant.owner !== 'owner-001');
revoke.after.mcp = revoke.after.mcp.filter(grant => grant.owner !== 'owner-001');
revoke.verifications = revoke.verifications.filter(pair => pair.owner !== 'owner-001');
revoke.revocations = ['owner-001'];
const revoked = validateManifest(revoke);
const ownerA = 'owner-001', ownerB = 'owner-002', siteA = 'one@example.test', siteB = 'two@example.test';
const privateMarker = 'offline-private-owner-one';
const origin = 'https://eddy.example.test', audience = origin + '/api/mcp';
const issuer = provision.after.issuer, otherIssuer = 'https://other-provider.example.test/';
const grantConfiguration = (configuration: typeof validated.configuration.after) => {
  if (!additionalGrants) return configuration;
  const split = (text: string, added: boolean) => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(text)).filter(([, owner]) => (owner === ownerA) === added)));
  return { ...configuration,
    SITE_USER_MAP: split(configuration.SITE_USER_MAP, false), SITE_USER_MAP_ADDITIONS: split(configuration.SITE_USER_MAP, true),
    MCP_USER_MAP: split(configuration.MCP_USER_MAP, false), MCP_USER_MAP_ADDITIONS: split(configuration.MCP_USER_MAP, true),
    MCP_USER_MAP_ADDITIONS_ISSUER: configuration.MCP_AUTH_ISSUER,
  };
};
const baseSite = '{"existing@example.test":"existing-owner"}', baseMcp = '{"existing":"existing-owner"}';
const addedSite = '{" NEW@example.test ":"new-owner"}', addedMcp = '{"new":"new-owner"}';
const additionalEnv = { SITE_USER_MAP: baseSite, SITE_USER_MAP_ADDITIONS: addedSite,
  MCP_USER_MAP: baseMcp, MCP_USER_MAP_ADDITIONS: addedMcp, MCP_AUTH_ISSUER: issuer, MCP_USER_MAP_ADDITIONS_ISSUER: issuer };
assert.deepEqual(ownerMapping(siteMapping(additionalEnv), true), { 'existing@example.test': 'existing-owner', 'new@example.test': 'new-owner' });
assert.deepEqual(ownerMapping(mcpMapping(additionalEnv)), { existing: 'existing-owner', new: 'new-owner' });
assert.equal(additionalEnv.SITE_USER_MAP, baseSite); assert.equal(additionalEnv.MCP_USER_MAP, baseMcp);
assert.equal(siteMapping({ SITE_USER_MAP: baseSite }), baseSite);
assert.equal(mcpMapping({ MCP_USER_MAP: baseMcp }), baseMcp);
for (const text of ['', 'null', '[]', '"text"', '{"new":1}', '{"new":""}', '{"new":"a","new":"b"}']) {
  assert.throws(() => siteMapping({ ...additionalEnv, SITE_USER_MAP_ADDITIONS: text }));
  assert.throws(() => mcpMapping({ ...additionalEnv, MCP_USER_MAP_ADDITIONS: text }));
}
for (const owner of ['existing-owner', 'different-owner']) {
  assert.throws(() => siteMapping({ ...additionalEnv, SITE_USER_MAP_ADDITIONS: JSON.stringify({ ' EXISTING@example.test ': owner }) }));
  assert.throws(() => mcpMapping({ ...additionalEnv, MCP_USER_MAP_ADDITIONS: JSON.stringify({ existing: owner }) }));
}
assert.throws(() => siteMapping({ ...additionalEnv, SITE_USER_MAP: undefined }));
assert.throws(() => mcpMapping({ ...additionalEnv, MCP_USER_MAP: undefined }));
assert.throws(() => mcpMapping({ ...additionalEnv, MCP_USER_MAP_ADDITIONS_ISSUER: undefined }));
assert.throws(() => mcpMapping({ ...additionalEnv, MCP_AUTH_ISSUER: otherIssuer }));
assert.throws(() => siteMapping({ ...additionalEnv, SITE_USER_MAP_ADDITIONS: '{"new@example.test":"a"," NEW@example.test ":"b"}' }));
assert.deepEqual(ownerMapping(siteMapping({ ...additionalEnv, SITE_USER_MAP_ADDITIONS: '{}' }), true), ownerMapping(baseSite, true));
report(2, 'additional grants', true, 'Separate grants preserve base maps and reject malformed/overlapping identities, missing base configuration and unverified issuer replacement.');
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'offline-acceptance', alg: 'RS256', use: 'sig' };
// Synthetic signing material/tokens exist only in memory and are never printed or saved.
const token = (changes: Record<string, unknown> = {}) => {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: jwk.kid })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ iss: issuer, aud: audience, sub: 'subject-001', scope: 'eddy', exp: 4102444800, ...changes })).toString('base64url');
  return header + '.' + claims + '.' + sign('RSA-SHA256', Buffer.from(header + '.' + claims), privateKey).toString('base64url');
};
const bearerA = token(), bearerB = token({ sub: 'subject-002' });
const oauth = (bearer: string) => new Request(audience, { headers: { Authorization: 'Bearer ' + bearer } });
const nativeFetch = globalThis.fetch;
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-onboarding-'));
let runtime: any;
try {
  globalThis.fetch = async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    assert.ok([issuer + 'keys', otherIssuer + 'keys'].includes(url), 'The acceptance harness must never reach a network provider.');
    return Response.json({ keys: [jwk] });
  };
  const worker = (await import(pathToFileURL(path.resolve('dist/server/index.js')).href)).default;
  const env: Record<string, any> = { ...grantConfiguration(validated.configuration.after), MCP_AUTH_JWKS_URL: issuer + 'keys', MCP_AUTH_AUDIENCE: audience };
  const resetGrants = () => Object.assign(env, grantConfiguration(validated.configuration.after), { MCP_AUTH_JWKS_URL: issuer + 'keys' });
  const removeGrants = () => Object.assign(env, grantConfiguration(revoked.configuration.after));
  const site = (route: string, email = siteA, method = 'GET', data?: unknown) => worker.fetch(new Request(origin + route, {
    method, headers: { ...(email ? { 'oai-authenticated-user-email': email } : {}), Origin: origin, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  }), env) as Promise<Response>;
  const mcp = (name: string, args: unknown = {}, bearer = bearerA, bindings = env) => worker.fetch(new Request(audience, {
    method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'eddy_' + name, arguments: args } }),
  }), bindings) as Promise<Response>;
  const pausedPost = (route: string, data: unknown, extra: Record<string, string> = {}) => {
    let reached!: () => void, release!: () => void;
    const reading = new Promise<void>(resolve => { reached = resolve; }), barrier = new Promise<void>(resolve => { release = resolve; });
    const stream = new ReadableStream({ async pull(controller) {
      reached(); await barrier; controller.enqueue(new TextEncoder().encode(JSON.stringify(data))); controller.close();
    } }, { highWaterMark: 0 });
    const init = { method: 'POST', headers: { 'oai-authenticated-user-email': siteA, Origin: origin, 'Content-Type': 'application/json', ...extra }, body: stream, duplex: 'half' };
    const response = worker.fetch(new Request(origin + route, init), env) as Promise<Response>;
    const entered = Promise.race([reading, response.then(() => { throw new Error('Request finished before the revocation barrier.'); })]);
    return { reading: entered, release: () => release(), response };
  };
  const ok = async (response: Response) => { const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value; };
  const denied = async (response: Response, status: number) => {
    assert.equal(response.status, status);
    const value = await response.text(); assert.ok(!value.includes(ownerA) && !value.includes(ownerB) && !value.includes(privateMarker), 'Denials must not disclose another owner or private content.');
  };
  // Rejected identity/config cases must finish before any storage access.
  for (const binding of ['DB', 'BUCKET', 'ASSETS']) Object.defineProperty(env, binding, { configurable: true, get() { throw new Error('Storage reached before authorization.'); } });

  await denied(await site('/api/me', ''), 401);
  await denied(await site('/api/me', 'unmapped@example.test'), 403);
  await assert.rejects(mcpOwner(oauth(token({ sub: 'unmapped' })), env), (error: any) => error.status === 403);
  env.SITE_USER_MAP = ''; await denied(await site('/api/me'), 503);
  env.MCP_USER_MAP = ''; await assert.rejects(mcpOwner(oauth(bearerA), env), (error: any) => error.status === 503);
  resetGrants(); report(1, 'Worker + MCP auth', true, 'Anonymous/unmapped/missing mapping has no default owner.');

  for (const value of ['{', 'null', '[]', '42', '{"one@example.test":7}', '{"one@example.test":""}']) {
    env.SITE_USER_MAP = value; const response = await site('/api/me'); assert.ok([403, 503].includes(response.status));
  }
  for (const value of ['{', 'null', '42', '{"subject-001":7}', '{"subject-001":""}']) {
    env.MCP_USER_MAP = value; await assert.rejects(mcpOwner(oauth(bearerA), env));
  }
  for (const value of [null, [], { token: 'forbidden' }, { ...provision, before: null }]) assert.throws(() => validateManifest(value));
  resetGrants(); report(2, 'preflight + runtime', true, 'Missing/malformed mappings and unknown manifest fields reject.');
  env.MCP_USER_MAP = '["owner-001"]';
  const arrayMapAccepted = await mcpOwner(oauth(token({ sub: '0' })), env).then(() => true, () => false);
  env.MCP_USER_MAP = '"owner-001"';
  const stringMapAccepted = await mcpOwner(oauth(token({ sub: '0' })), env).then(() => true, () => false);
  report(2, 'runtime gap probe', !arrayMapAccepted && !stringMapAccepted, 'MCP mapping must reject array/string containers, including numeric subjects.');
  resetGrants();

  for (const value of ['{"one@example.test":"owner-001"," ONE@example.test ":"owner-002"}', '{"one@example.test":"owner-001","\\u006fne@example.test":"owner-002"}']) {
    env.SITE_USER_MAP = value; await denied(await site('/api/me'), 503);
  }
  env.MCP_USER_MAP = '{"subject-001":"owner-001","\\u0073ubject-001":"owner-002"}';
  await assert.rejects(mcpOwner(oauth(bearerA), env), (error: any) => error.status === 503);
  env.MCP_USER_MAP = '{"0":"owner-001"}';
  assert.equal(await mcpOwner(oauth(token({ sub: '0' })), env), ownerA, 'Numeric subjects are valid only in an explicit object mapping.');
  resetGrants();
  delete env.MCP_USER_MAP_ISSUER;
  await assert.rejects(mcpOwner(oauth(bearerA), env), (error: any) => error.status === 503);
  resetGrants();
  const authorization = await mcpAuthorization(oauth(bearerA), env);
  authorization.authorize();
  removeGrants(); assert.throws(authorization.authorize, (error: any) => error.status === 403);
  resetGrants(); env.MCP_AUTH_AUDIENCE = 'https://replacement.example.test/api/mcp';
  assert.throws(authorization.authorize, (error: any) => error.status === 401);
  env.MCP_AUTH_AUDIENCE = audience;
  const realNow = Date.now;
  try { Date.now = () => 4102444800000; assert.throws(authorization.authorize, (error: any) => error.status === 401); }
  finally { Date.now = realNow; }
  report(2, 'runtime regression', true, 'Escaped/normalized duplicates, missing issuer pin, changed trust and expired in-flight tokens reject.');

  // Authorized /api/me also checks the integrated restore fence.
  runtime = await sitesRuntime(path.join(root, 'data'), undefined, {}, { assets: undefined,
    outboundService: () => { throw new Error('No outbound network access is permitted.'); } });
  const db = await runtime.getD1Database('DB'), bucket = await runtime.getR2Bucket('BUCKET');
  for (const [name, value] of Object.entries({ DB: db, BUCKET: bucket })) Object.defineProperty(env, name, { configurable: true, writable: true, value });

  rejectManifest(m => { m.after.site.push({ principal: ' ONE@example.test ', owner: ownerB }); });
  rejectManifest(m => { m.after.mcp.push({ principal: 'subject-001', owner: ownerB }); });
  for (const raw of ['{"x":1,"x":2}', '{"x":1,"\\u0078":2}', '{"nested":{"x":1,"x":2}}']) assert.throws(() => parseManifestJson(raw));
  assert.deepEqual(parseManifestJson('{"a":{"x":1},"b":[{"x":2}],"quoted":"a\\\"b"}'), { a: { x: 1 }, b: [{ x: 2 }], quoted: 'a"b' });
  report(3, 'preflight', true, 'Duplicate/case-normalized principals and duplicate JSON keys fail closed.');
  env.SITE_USER_MAP = '{"one@example.test":"owner-001","one@example.test":"owner-002"}';
  const duplicateSiteAccepted = (await site('/api/me')).status === 200;
  env.MCP_USER_MAP = '{"subject-001":"owner-001","subject-001":"owner-002"}';
  const duplicateMcpAccepted = await mcpOwner(oauth(bearerA), env).then(() => true, () => false);
  report(3, 'runtime gap probe', !duplicateSiteAccepted && !duplicateMcpAccepted, 'Raw duplicate mapping keys must not silently select the last owner.');
  resetGrants();

  assert.deepEqual(await ok(await site('/api/me')), { id: ownerA });
  assert.deepEqual(await ok(await site('/api/me', siteB.toUpperCase())), { id: ownerB });
  report(4, 'Worker', true, 'Two authenticated synthetic Site principals map to distinct owners.');
  assert.equal(await mcpOwner(oauth(bearerA), env), ownerA); assert.equal(await mcpOwner(oauth(bearerB), env), ownerB);
  report(5, 'MCP auth', true, 'Two issuer+subject principals map to distinct owners.');
  rejectManifest(m => { m.verifications[0].owner = ownerB; });
  rejectManifest(m => { m.verifications = []; });
  rejectManifest(m => { m.before = structuredClone(m.after); m.after.site[0].owner = ownerB; });
  rejectManifest(m => { m.after.issuer = ' https://provider.example.test/'; });
  rejectManifest(m => { m.after.mcp[0].principal = 'sk-forbidden-credential'; });
  rejectManifest(m => { m.verifications[0].mcpEvidenceRef = 'eyJheader.claims.signature'; });
  report(6, 'preflight', true, 'Explicit verified pairs check convergence and reject silent owner transfer.');

  const noStorage = { ...env };
  for (const binding of ['DB', 'BUCKET', 'ASSETS']) Object.defineProperty(noStorage, binding, { get() { throw new Error('Storage reached before authorization.'); } });
  for (const [number, changes, detail] of [
    [7, { iss: otherIssuer }, 'Wrong issuer'], [8, { aud: 'https://wrong.example.test/api/mcp' }, 'Wrong audience'],
    [9, { scope: 'eddy-extra read' }, 'Wrong scope'], [10, { exp: 0 }, 'Expired token'], [11, { nbf: 4102444800 }, 'Not-yet-valid token'],
  ] as const) {
    await assert.rejects(mcpOwner(oauth(token(changes)), env), (error: any) => error.status === 401);
    const response = await mcp('list_projects', {}, token(changes), noStorage); assert.equal(response.status, 200);
    assert.equal((await response.json()).result.isError, true);
    report(number, 'MCP auth + Worker', true, detail + ' fails before storage.');
  }
  await assert.rejects(mcpOwner(oauth(bearerA.slice(0, -8)), env), (error: any) => error.status === 401);
  assert.equal(await mcpOwner(oauth(token({ aud: [audience, 'other'], scope: 'read eddy' })), env), ownerA);
  rejectManifest(m => { m.before = structuredClone(m.after); m.after.issuer = otherIssuer; });
  const explicitIssuerChange = structuredClone(provision); explicitIssuerChange.before = structuredClone(provision.after); explicitIssuerChange.after.issuer = otherIssuer;
  explicitIssuerChange.verifications = explicitIssuerChange.verifications.map(pair => ({ ...pair, mcpIssuer: otherIssuer, mcpEvidenceRef: pair.mcpEvidenceRef + '-new-issuer' }));
  validateManifest(explicitIssuerChange);
  const issuerReport = preflightReport(explicitIssuerChange);
  assert.notEqual(issuerReport.before.mcp[0].principal, issuerReport.after.mcp[0].principal, 'Redacted principals retain issuer namespaces.');
  report(12, 'preflight + fixed issuer', true, 'Issuer namespace changes require fresh explicit verification; other issuer tokens reject under current config.');
  Object.assign(env, { MCP_AUTH_ISSUER: otherIssuer, MCP_AUTH_JWKS_URL: otherIssuer + 'keys' });
  const inheritedOwner = await mcpOwner(oauth(token({ iss: otherIssuer })), env).catch(() => null);
  report(12, 'runtime gap probe', inheritedOwner !== ownerA, 'Changing configured issuer while retaining MCP_USER_MAP must not inherit identical subjects.');
  resetGrants();

  // Exercise the real store/Worker against the same disposable resources.
  const privateDocument = syntheticDocument(); privateDocument.name = privateMarker;
  const project = await ok(await site('/api/projects', siteA, 'POST', { document: privateDocument }));
  const projectId = project.document.id, projectRoute = '/api/projects/' + projectId;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lxoAAAAASUVORK5CYII=', 'base64');
  const asset = await ok(await worker.fetch(new Request(origin + projectRoute + '/assets', { method: 'POST',
    headers: { 'oai-authenticated-user-email': siteA, Origin: origin, 'Content-Type': 'image/png', 'x-filename': 'synthetic.png' }, body: png }), env));
  const session = await ok(await site('/api/composition/sessions', siteA, 'POST', { projectId, expectedRevision: 1, expectedCommittedRevision: 1, request: 'Offline revocation result', requestId: 'offline-revocation' }));
  const sessionRoute = '/api/composition/sessions/' + session.id;
  const claim = await ok(await site(sessionRoute + '/claim', siteA, 'POST', { claimRequestId: 'a'.repeat(64) }));
  const source = await ok(await site(sessionRoute + '/source?observer=1'));
  const buildResponse = await worker.fetch(new Request(origin + sessionRoute + '/build', { method: 'POST', headers: {
    'oai-authenticated-user-email': siteA, Origin: origin, 'Content-Type': 'application/json', 'x-composition-claim': claim.claimToken,
  }, body: JSON.stringify({ expectedVersion: claim.session.version, sourceHash: source.hash, sourceRevision: source.revision, document: syntheticDocument(projectId) }) }), env);
  const built = await ok(buildResponse);
  for (const route of [projectRoute + '/workspace', projectRoute + '/status', projectRoute + '/revisions', projectRoute + '/assets', asset.url, sessionRoute, sessionRoute + '/export']) await denied(await site(route, siteB), 404);
  await denied(await site(projectRoute + '/workspace', siteB, 'PUT', { expectedRevision: 1, document: project.document }), 404);
  await denied(await site(sessionRoute + '/claim', siteB, 'POST', {}), 404);
  assert.deepEqual((await ok(await site('/api/projects', siteB))).items, []);
  for (const [tool, args] of [['get_project', { projectId }], ['list_assets', { projectId }], ['session_status', { sessionId: session.id }], ['claim_session', { sessionId: session.id }], ['complete', { sessionId: session.id, claimToken: claim.claimToken, expectedVersion: built.session.version }]] as const) {
    const response = await mcp(tool, args, bearerB), result = (await ok(response)).result;
    assert.equal(result.isError, true); assert.ok(!JSON.stringify(result).includes(ownerA) && !JSON.stringify(result).includes(privateMarker));
    assert.equal(JSON.parse(result.content[0].text).status, 404);
  }
  report(13, 'Worker + real local D1/R2', true, 'Copied project/session/history/media IDs cannot read, write, claim or publish across owners.');

  const snapshot = async (snapshotDb = db, snapshotBucket = bucket) => ({
    project: await snapshotDb.prepare('SELECT * FROM projects WHERE id = ?').bind(projectId).first(),
    revisions: (await snapshotDb.prepare('SELECT * FROM revisions WHERE project_id = ? ORDER BY revision').bind(projectId).all()).results,
    session: await snapshotDb.prepare('SELECT * FROM composition_sessions WHERE id = ?').bind(session.id).first(),
    source: (await snapshotDb.prepare('SELECT * FROM source_snapshots WHERE session_id = ? ORDER BY revision').bind(session.id).all()).results,
    builds: (await snapshotDb.prepare('SELECT * FROM composition_builds WHERE session_id = ? ORDER BY id').bind(session.id).all()).results,
    events: (await snapshotDb.prepare('SELECT * FROM session_events WHERE session_id = ? ORDER BY id').bind(session.id).all()).results,
    assets: (await snapshotDb.prepare('SELECT * FROM assets WHERE project_id = ? ORDER BY id').bind(projectId).all()).results,
    media: Buffer.from(await (await snapshotBucket.get(`${projectId}/${asset.id}`)).arrayBuffer()),
  });
  const beforeRevocation = await snapshot(); removeGrants();
  for (const route of ['/api/me', projectRoute + '/workspace', asset.url, sessionRoute]) await denied(await site(route), 403);
  await denied(await mcp('list_projects'), 403);
  await assert.rejects(mcpOwner(oauth(bearerA), env), (error: any) => error.status === 403);
  assert.deepEqual(await ok(await site('/api/me', siteB)), { id: ownerB });
  assert.equal(await mcpOwner(oauth(bearerB), env), ownerB);
  report(14, 'Worker + MCP auth', true, 'Application mapping removal rejects subsequent requests with an otherwise valid provider token.');
  assert.deepEqual(await snapshot(), beforeRevocation);
  report(16, 'real local D1/R2', true, 'Mapping revocation preserves project, revision, source and asset rows and media bytes.');
  const impact = preflightReport(revoke).revocationImpact;
  assert.equal(impact[0].completeApplicationMappingRemoval, true); assert.equal(impact[0].remainingMcpGrants, 0);
  rejectManifest(m => { m.before = structuredClone(m.after); m.after.site = []; m.revocations = [ownerA]; });
  const partial = structuredClone(provision); partial.before = structuredClone(partial.after);
  partial.before.site.push({ principal: 'old-login@example.test', owner: ownerA });
  assert.equal(preflightReport(partial).revocationImpact[0].completeApplicationMappingRemoval, false);
  const singleUnlink = structuredClone(revoke); singleUnlink.after.mcp = structuredClone(provision.after.mcp); singleUnlink.revocations = [];
  const unlinkReport = preflightReport(singleUnlink);
  assert.equal(unlinkReport.revocationImpact[0].completeApplicationMappingRemoval, false);
  assert.equal(unlinkReport.revocationImpact[0].remainingMcpGrants, 1);
  assert.equal(unlinkReport.convergenceChecks.find(owner => owner.siteGrants === 0)?.allCurrentGrantsExplicitlyPaired, false);
  const redacted = JSON.stringify(preflightReport(provision));
  for (const secret of [siteA, siteB, issuer, 'subject-001', 'synthetic-admin', 'synthetic-site-001']) assert.ok(!redacted.includes(secret));
  assert.equal(preflightReport(provision, true).proposedConfiguration?.after.MCP_USER_MAP, validated.configuration.after.MCP_USER_MAP);
  const regrant = { ...structuredClone(provision), before: structuredClone(revoke.after) };
  regrant.verifications = regrant.verifications.map(pair => ({ ...pair, siteEvidenceRef: pair.siteEvidenceRef + '-regrant', mcpEvidenceRef: pair.mcpEvidenceRef + '-regrant' }));
  validateManifest(regrant); resetGrants(); // A separate explicit synthetic administrative regrant.

  // Revocation after an R2 upload must reject asset acceptance while releasing its reservation.
  let uploadRevoked = false;
  env.BUCKET = new Proxy(bucket, { get(target, key) {
    if (key === 'put') return async (...args: any[]) => {
      const value = await target.put(...args);
      if (String(args[0]).startsWith(projectId + '/')) { uploadRevoked = true; removeGrants(); }
      return value;
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  const lateUpload = await worker.fetch(new Request(origin + projectRoute + '/assets', { method: 'POST', headers: {
    'oai-authenticated-user-email': siteA, Origin: origin, 'Content-Type': 'image/png', 'x-filename': 'late.png',
  }, body: png }), env);
  assert.ok(uploadRevoked); await denied(lateUpload, 403);
  assert.deepEqual(await snapshot(), beforeRevocation);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM asset_transfers WHERE project_id = ? AND active <> 0').bind(projectId).first()).n, 0);
  env.BUCKET = bucket; resetGrants();
  report(15, 'asset acceptance', true, 'Revocation during upload rejects the asset row and releases its reservation without removing retained media.');

  // Pause a real MCP complete after initial authentication by intercepting the first session read.
  let revokedDuringRead = false;
  env.DB = new Proxy(db, { get(target, key) {
    if (key === 'prepare') return (sql: string) => {
      const wrap = (statement: any): any => new Proxy(statement, { get(s, method) {
        if (method === 'bind') return (...args: any[]) => wrap(s.bind(...args));
        if (method === 'first' && sql.startsWith('SELECT s.* FROM composition_sessions')) return async (...args: any[]) => {
          const value = await s.first(...args); if (!revokedDuringRead) { revokedDuringRead = true; removeGrants(); } return value;
        };
        const value = Reflect.get(s, method); return typeof value === 'function' ? value.bind(s) : value;
      } });
      return wrap(target.prepare(sql));
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  const lateMcp = await ok(await mcp('complete', { sessionId: session.id, claimToken: claim.claimToken, expectedVersion: built.session.version }));
  assert.ok(revokedDuringRead); assert.equal(lateMcp.result.isError, true); assert.deepEqual(await snapshot(), beforeRevocation);
  assert.equal(JSON.parse(lateMcp.result.content[0].text).status, 403);
  report(15, 'MCP publication', true, 'Already-authenticated MCP complete rechecks mapping and cannot publish after revocation.');
  env.DB = db; resetGrants();

  // Revoke after the Site has parsed its body and started validating the final build.
  let revokedDuringBuildRead = false;
  env.DB = new Proxy(db, { get(target, key) {
    if (key === 'prepare') return (sql: string) => {
      const wrap = (statement: any): any => new Proxy(statement, { get(s, method) {
        if (method === 'bind') return (...args: any[]) => wrap(s.bind(...args));
        if (method === 'first' && sql.includes('FROM composition_builds')) return async (...args: any[]) => {
          const value = await s.first(...args); if (!revokedDuringBuildRead) { revokedDuringBuildRead = true; removeGrants(); } return value;
        };
        const value = Reflect.get(s, method); return typeof value === 'function' ? value.bind(s) : value;
      } });
      return wrap(target.prepare(sql));
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  const lateValidatedSite = await worker.fetch(new Request(origin + sessionRoute + '/complete', { method: 'POST', headers: {
    'oai-authenticated-user-email': siteA, Origin: origin, 'Content-Type': 'application/json', 'x-composition-claim': claim.claimToken,
  }, body: JSON.stringify({ expectedVersion: built.session.version }) }), env);
  assert.ok(revokedDuringBuildRead); await denied(lateValidatedSite, 403);
  assert.deepEqual(await snapshot(), beforeRevocation);
  env.DB = db; resetGrants();
  report(15, 'Site publication acceptance', true, 'Revocation after body parsing and during build validation rejects before the publication transaction.');

  // Pause a Site completion body only AFTER the real Worker authenticated and read the session.
  const dispatched = pausedPost(sessionRoute + '/complete', { expectedVersion: built.session.version }, { 'x-composition-claim': claim.claimToken });
  await dispatched.reading; removeGrants(); dispatched.release();
  const lateSite = await dispatched.response, stateAfterLateSite = await snapshot();
  report(15, 'runtime gap probe', [401, 403, 404, 409].includes(lateSite.status) && JSON.stringify(stateAfterLateSite.revisions) === JSON.stringify(beforeRevocation.revisions), 'Site completion paused across mapping revocation must reject before revision publication.');
  assert.ok(stateAfterLateSite.project && stateAfterLateSite.source.length && stateAfterLateSite.assets.length);

  // Existing durable project fences are tested separately; removing a mapping does not set them.
  resetGrants();
  const sdkText = await readFile('src/editor/document.ts', 'utf8');
  const moduleFile = path.join(root, 'operations.mjs');
  await build({ stdin: { contents: 'export { BrowserOperations } from "./sites-worker/browserOperations";', resolveDir: process.cwd(), loader: 'ts' }, outfile: moduleFile, bundle: true, platform: 'node', format: 'esm', plugins: [{ name: 'resources', setup(p) {
    p.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'resources', namespace: 'test' }));
    p.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `export const contract="",documentTypes=${JSON.stringify(sdkText)},documentDeclarations=[];` }));
  } }] });
  const { BrowserOperations } = await import(pathToFileURL(moduleFile).href);
  const executionTime = Date.now(); // Keep incidental lease expiry out of the execution-fence assertions.
  const operations = new BrowserOperations(db, bucket, ownerA, () => executionTime);
  const executor = { executorId: 'offline-executor-0001', capabilities: ['build'], available: true };
  const dispatchedBuild = async (requestId: string) => {
    const session = await ok(await site('/api/composition/sessions', siteA, 'POST', { title: 'Offline late result', request: 'Synthetic pre-dispatched result', requestId }));
    await ok(await site('/api/composition/sessions/' + session.id + '/claim', siteA, 'POST', { claimRequestId: 'b'.repeat(64) }));
    const source = await ok(await site('/api/composition/sessions/' + session.id + '/source?observer=1'));
    const operationId = await operations.create(session.id, 'build', { files: source.files, sdk: sdkText });
    const assignment = await operations.claim(session.id, operationId, executor);
    assert.ok(assignment.payload);
    assert.equal((await operations.renew(session.id, operationId, executor.executorId, assignment.attempt)).status, 'working');
    return { session, operationId, assignment, result: { executorId: executor.executorId, attempt: assignment.attempt, document: syntheticDocument(session.projectId) } };
  };
  const { session: pendingSession, operationId, assignment, result } = await dispatchedBuild('offline-late-result');
  const operationRoute = '/api/composition/sessions/' + pendingSession.id + '/operation/' + operationId;
  const pendingResult = pausedPost(operationRoute, result);
  await pendingResult.reading; removeGrants(); pendingResult.release();
  const lateResult = await pendingResult.response;
  const acceptedBuild = await db.prepare('SELECT id FROM composition_builds WHERE id = ?').bind(operationId).first();
  report(15, 'runtime gap probe', [401, 403, 404, 409].includes(lateResult.status) && !acceptedBuild, 'Already-authenticated executor result must reject after mapping removal, before accepting a build.');
  await denied(await site(operationRoute, siteA, 'POST', { action: 'renew', executorId: executor.executorId, attempt: assignment.attempt }), 403);
  // A separate live assignment avoids rejection merely because the preceding result already completed.
  resetGrants();
  const fenced = await dispatchedBuild('offline-execution-fence');
  const beforeFence = await db.prepare('SELECT * FROM browser_operations WHERE id = ?').bind(fenced.operationId).first();
  assert.equal(beforeFence.status, 'claimed'); assert.equal(beforeFence.result, null);
  // Disposable SQL only: prove the existing execution fence, without pretending mapping removal applies it.
  await db.prepare('UPDATE projects SET execution_revoked_at = ? WHERE id = ?').bind('synthetic-local-fence', fenced.session.projectId).run();
  await assert.rejects(operations.renew(fenced.session.id, fenced.operationId, executor.executorId, fenced.assignment.attempt), (error: any) => error.status === 409);
  await assert.rejects(operations.submit(fenced.session.id, fenced.operationId, fenced.result), (error: any) => error.status === 404);
  assert.deepEqual(await db.prepare('SELECT * FROM browser_operations WHERE id = ?').bind(fenced.operationId).first(), beforeFence);
  assert.equal(await db.prepare('SELECT id FROM composition_builds WHERE id = ?').bind(fenced.operationId).first(), null);
  assert.ok(await db.prepare('SELECT id FROM projects WHERE id = ?').bind(fenced.session.projectId).first());
  removeGrants();
  report(15, 'existing durable project fence', true, 'A live assignment renews before an explicit local execution fence, then rejects renewal/results without accepting a build or deleting the project; mapping-to-fence integration remains unproved.');

  // Revoked grants remain absent on a disposable runtime restart; data does not disappear.
  await runtime.dispose(); runtime = await sitesRuntime(path.join(root, 'data'), undefined, { ...grantConfiguration(revoked.configuration.after), MCP_AUTH_JWKS_URL: issuer + 'keys', MCP_AUTH_AUDIENCE: audience }, { assets: undefined, outboundService: (request: Request) => {
    assert.equal(request.url, issuer + 'keys'); return Response.json({ keys: [jwk] });
  } });
  const restartedDb = await runtime.getD1Database('DB');
  assert.deepEqual(await snapshot(restartedDb, await runtime.getR2Bucket('BUCKET')), stateAfterLateSite);
  assert.equal((await runtime.dispatchFetch(origin + '/api/me', { headers: { 'oai-authenticated-user-email': siteA } })).status, 403);
  assert.equal((await runtime.dispatchFetch(audience, { method: 'POST', headers: { Authorization: 'Bearer ' + bearerA, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'eddy_list_projects', arguments: {} } }) })).status, 403);
  report(16, 'local restart', true, 'Retained project/history/drafts/media survive restart while removed Site/MCP grants stay removed.');

  const gaps = results.filter(result => result.outcome === 'GAP');
  console.log(JSON.stringify({ offlineOnly: true, additionalGrants, casesExercised: [...new Set(results.map(result => result.case))].sort((a, b) => a - b), runtimeGaps: gaps, ticket19Complete: false }, null, 2));
  if (gaps.length && !process.argv.includes('--record')) process.exitCode = 2;
} finally {
  globalThis.fetch = nativeFetch;
  await runtime?.dispose();
  const resolvedRoot = await realpath(root);
  assert.equal(path.dirname(resolvedRoot), await realpath(os.tmpdir()));
  assert.ok(path.basename(resolvedRoot).startsWith('eddy-onboarding-'));
  await rm(resolvedRoot, { recursive: true, force: true });
}
