import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {audioFixtures} from './audio-speech-fixtures';
import { videoFixture, ffmpeg, exec } from './video-fixture';
// @ts-expect-error Local D1/R2 preview runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-attachments-'));
const origin = 'https://eddy.test', issuer = 'https://auth.test', audience = origin + '/api/mcp';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'attachments', alg: 'RS256', use: 'sig' };
const token = (sub = 'tester') => {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: jwk.kid })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ iss: issuer, aud: audience, sub, scope: 'eddy', exp: Date.now() / 1000 + 600 })).toString('base64url');
  return header + '.' + claims + '.' + sign('RSA-SHA256', Buffer.from(header + '.' + claims), privateKey).toString('base64url');
};
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lxoAAAAASUVORK5CYII=', 'base64');
let runtime: any;
let checks = 0;
const check = (label: string) => { checks++; console.log('PASS ' + label); };
try {
  const media = new Map<string, { bytes: Buffer; type: string }>();
  media.set('png', { bytes: png, type: 'image/png' });
  media.set('mp4', { bytes: await readFile(await videoFixture(root)), type: 'video/mp4' });
  for (const [ext, type] of [['jpg', 'image/jpeg'], ['webp', 'image/webp']]) {
    const output = path.join(root, 'image.' + ext);
    await exec(ffmpeg, ['-y', '-i', path.join(root, 'source.mp4'), '-frames:v', '1', output], { windowsHide: true });
    media.set(ext, { bytes: await readFile(output), type });
  }
  const audio=await audioFixtures(root);
  for(const [ext,type,bytes] of [['wav','audio/wav',audio.wav],['mp3','audio/mpeg',audio.mp3],['m4a','audio/mp4',audio.m4a]] as const)media.set(ext,{type,bytes});
  const downloads: string[] = [];
  let duringDownload: (() => Promise<void>) | undefined;
  const start = async (hosts?: string) => sitesRuntime(root, undefined, {
    MCP_AUTH_ISSUER: issuer, MCP_USER_MAP_ISSUER: issuer, MCP_AUTH_JWKS_URL: issuer + '/keys', MCP_AUTH_AUDIENCE: audience,
    MCP_USER_MAP: JSON.stringify({ tester: 'mcp-owner', other: 'other-owner' }),
    ...(hosts === undefined ? {} : { MCP_FILE_HOSTS: hosts }),
  }, { outboundService: async (request: Request) => {
    const url = new URL(request.url);
    if (url.origin === issuer) return Response.json({ keys: [jwk] });
    downloads.push(request.url);
    assert.ok(['files.oaiusercontent.com', 'files.oaiusercontent.com.', 'attachments.test'].includes(url.hostname), 'Unapproved hosts must never be fetched.');
    await duringDownload?.();
    if (url.pathname === '/redirect') return new Response(null, { status: 302, headers: { Location: url.searchParams.get('to')! } });
    if (url.pathname === '/loop') return new Response(null, { status: 302, headers: { Location: '/loop' } });
    if (url.pathname === '/expired') return new Response('Expired', { status: 403 });
    const fixture = media.get(url.pathname.split('.').at(-1)!) ?? media.get('png')!;
    const headers = new Headers({ 'Content-Type': fixture.type, 'Content-Length': String(fixture.bytes.length) });
    if (url.searchParams.has('type')) headers.set('Content-Type', url.searchParams.get('type')!);
    if (url.searchParams.has('length')) headers.set('Content-Length', url.searchParams.get('length')!);
    if (url.searchParams.has('noType')) headers.delete('Content-Type');
    if (url.searchParams.has('noLength')) {
      headers.delete('Content-Length');
      let size = Number(url.searchParams.get('size') ?? fixture.bytes.length);
      return new Response(new ReadableStream({ pull(controller) {
        const chunk = size === fixture.bytes.length ? fixture.bytes : Buffer.alloc(Math.min(size, 1_000_000));
        controller.enqueue(chunk); size -= chunk.length; if (!size) controller.close();
      } }), { headers });
    }
    return new Response(fixture.bytes, { headers });
  } });
  // No hostname in this fixture is claimed to be an observed production attachment.
  // This config reproduces the original exact rejection before DNS normalization.
  runtime = await start(' FILES.OAIUSERCONTENT.COM.,\n attachments.test,127.0.0.1,[::1],localhost,asset.local,*.oaiusercontent.com,https://origin.test');
  const raw = async (name: string, args: unknown, bearer = token()) => {
    const response = await runtime.dispatchFetch(audience, { method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'eddy_' + name, arguments: args } }) });
    const rpc = await response.json();
    assert.equal(response.status, 200);
    return rpc;
  };
  const call = async (name: string, args: unknown) => {
    const rpc = await raw(name, args);
    assert.ok(rpc.result && !rpc.result.isError, JSON.stringify(rpc));
    return JSON.parse(rpc.result.content[0].text);
  };
  const session = await call('create_session', { title: 'Disposable attachment check', request: 'Import synthetic media only.' });
  const claim = await call('claim_session', { sessionId: session.id });
  const writer = { sessionId: session.id, claimToken: claim.claimToken, expectedVersion: claim.session.version };
  const file = (url = 'https://files.oaiusercontent.com/image.png?sig=synthetic', extra = {}) => ({ download_url: url, file_id: 'file_synthetic', ...extra });
  const site = (route: string, owner = 'mcp-owner', headers = {}) => runtime.dispatchFetch(origin + route, { headers: { 'oai-authenticated-user-email': owner + '@example.test', ...headers } });
  const reject = async (input: unknown, status: number, pattern: RegExp, overrides = {}, bearer = token()) => {
    const rpc = await raw('import_asset', { ...writer, file: input, ...overrides }, bearer);
    assert.equal(rpc.result?.isError, true, JSON.stringify(rpc));
    const error = JSON.parse(rpc.result.content[0].text);
    assert.equal(error.status, status, JSON.stringify(error)); assert.match(error.error, pattern);
    assert.ok(!error.error.includes('sig=synthetic'), 'Errors must not expose signed URL queries.');
  };
  const accepted: { id: string; filename: string; url: string }[] = [];
  const importFile = async (input: ReturnType<typeof file>, fixture = media.get('png')!) => {
    const asset = await call('import_asset', { ...writer, file: input });
    assert.match(asset.url, new RegExp('^/api/projects/' + session.projectId + '/assets/'));
    const response = await site(asset.url);
    assert.equal(response.status, 200); assert.equal(response.headers.get('Content-Type'), fixture.type);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), fixture.bytes);
    assert.equal((await site(asset.url, 'other-owner')).status, 404);
    accepted.push(asset); return asset;
  };
  for (const [ext, fixture] of media) {
    const extra = ext === 'png' ? {} : { mime_type: fixture.type, file_name: 'source.' + ext };
    const asset = await importFile(file('https://files.oaiusercontent.com/image.' + ext + '?sig=synthetic', extra), fixture);
    assert.equal(asset.filename, ext === 'png' ? 'attachment' : 'source.' + ext);
    if (ext === 'mp4') {
      const range = await site(asset.url, 'mcp-owner', { Range: 'bytes=0-15' });
      assert.equal(range.status, 206); assert.deepEqual(Buffer.from(await range.arrayBuffer()), fixture.bytes.subarray(0, 16));
    }
    check(ext + ' imported into normal owner-scoped D1/R2 asset storage and served byte-for-byte');
  }
  await importFile(file('https://FILES.OAIUSERCONTENT.COM.:443/image.png', { file_name: 'x'.repeat(210), mime_type: ' IMAGE/PNG; charset=binary ' }));
  assert.equal(accepted.at(-1)!.filename.length, 200);
  check('case, whitespace, final DNS dot, standard port, MIME parameters and filename limit');
  await importFile(file('https://files.oaiusercontent.com/image.png?noLength=1'));
  check('bounded download without Content-Length');
  for (const target of ['/image.png', 'https://attachments.test/image.png']) {
    await importFile(file('https://files.oaiusercontent.com/redirect?to=' + encodeURIComponent(target)));
  }
  check('relative and explicitly approved cross-host redirects');
  for (const target of [
    'https://evil.test/image.png', 'https://sub.files.oaiusercontent.com/image.png',
    'https://files.oaiusercontent.com.evil.test/image.png', 'https://origin.test/image.png',
    'http://files.oaiusercontent.com/image.png', 'https://files.oaiusercontent.com:8443/image.png',
    'https://user:password@files.oaiusercontent.com/image.png', 'https://files.oaiusercontent.com@evil.test/image.png',
    'https://127.0.0.1/image.png', 'https://2130706433/image.png', 'https://0x7f000001/image.png',
    'https://[::1]/image.png', 'https://[::ffff:127.0.0.1]/image.png', 'https://169.254.169.254/image.png',
    'https://10.0.0.1/image.png', 'https://localhost/image.png', 'https://asset.local/image.png',
  ]) {
    const before = downloads.length;
    await reject(file(target), 400, /Attachment URL host is not configured for downloads/);
    assert.equal(downloads.length, before);
    await reject(file('https://files.oaiusercontent.com/redirect?to=' + encodeURIComponent(target)), 400, /Attachment URL host is not configured for downloads/);
    assert.equal(downloads.length, before + 1, 'Rejected redirect destination must never be fetched.');
  }
  check('17 unapproved, wildcard, origin, private IP, hostname trick, scheme, port and userinfo targets rejected before fetch, including redirects');
  const beforeLoop = downloads.length;
  await reject(file('https://files.oaiusercontent.com/loop'), 400, /Too many attachment redirects/);
  assert.equal(downloads.length, beforeLoop + 4);
  await reject(file('https://files.oaiusercontent.com/expired'), 400, /download failed or expired/);
  await reject(file('https://files.oaiusercontent.com/redirect?to=https%3A%2F%2F%5B'), 400, /valid HTTPS attachment/);
  check('redirect limit, expired downloads and malformed redirect URLs');
  for (const input of [file('not a URL'), file('https://[')]) await reject(input, 400, /valid HTTPS attachment/);
  for (const input of [{}, file(undefined, { file_id: '' }), file(undefined, { mime_type: 123 }), file(undefined, { file_name: null }), file(undefined, { size: 1 }), file(undefined, { host: 'files.oaiusercontent.com' })]) {
    await reject(input, 400, /ChatGPT file parameter/);
  }
  check('malformed file inputs and unsupported size/host fields');
  await reject(file(undefined, { mime_type: 'image/svg+xml', file_name: 'looks-valid.png' }), 415, /valid PNG, JPEG, WebP.*MP4/);
  await reject(file('https://files.oaiusercontent.com/image.jpg', { mime_type: 'image/png', file_name: 'looks-valid.png' }), 415, /valid PNG, JPEG, WebP.*MP4/);
  await reject(file('https://files.oaiusercontent.com/image.png?noType=1'), 415, /valid PNG, JPEG, WebP.*MP4/);
  check('unsupported MIME, content-signature mismatch and missing MIME rejected by shared asset validation');
  await reject(file('https://files.oaiusercontent.com/image.png?length=10000001'), 413, /too large/);
  await reject(file('https://files.oaiusercontent.com/source.mp4?length=100000001'), 413, /too large/);
  await reject(file('https://files.oaiusercontent.com/image.png?noLength=1&size=10000001'), 413, /32 MB require/);
  await reject(file('https://files.oaiusercontent.com/source.mp4?noLength=1&size=32000001'), 413, /32 MB require/);
  check('10 MB image / 100 MB MP4 limits and 32 MB headerless cap');
  const beforeAuth = downloads.length;
  await reject(file(), 404, /session not found/, {}, token('other'));
  await reject(file(), 423, /current session claim/, { claimToken: 'wrong' });
  await reject(file(), 409, /Session changed/, { expectedVersion: writer.expectedVersion + 1 });
  assert.equal(downloads.length, beforeAuth);
  const anonymous = await raw('import_asset', { ...writer, file: file() }, '');
  assert.equal(anonymous.result.isError, true); assert.ok(anonymous.result._meta['mcp/www_authenticate']);
  const missingSession = await raw('import_asset', { file: file() });
  assert.equal(missingSession.error.code, -32602);
  const db = await runtime.getD1Database('DB');
  const beforeState = await db.prepare('SELECT * FROM composition_sessions WHERE id = ?').bind(session.id).first();
  duringDownload = async () => { await db.prepare('UPDATE composition_sessions SET lease_until = 0 WHERE id = ?').bind(session.id).run(); };
  await reject(file(), 423, /current session claim/);
  duringDownload = undefined;
  await db.prepare('UPDATE composition_sessions SET lease_until = ? WHERE id = ?').bind(beforeState.lease_until, session.id).run();
  assert.deepEqual(await db.prepare('SELECT * FROM composition_sessions WHERE id = ?').bind(session.id).first(), beforeState);
  check('OAuth, ownership, claim, CAS and post-download lease recheck preserved; session contract retained');
  const listed = await call('list_assets', { projectId: session.projectId });
  assert.deepEqual(listed.map((asset: any) => asset.id).sort(), accepted.map(asset => asset.id).sort());
  assert.deepEqual(await (await site('/api/projects/' + session.projectId + '/assets')).json(), listed);
  for (const asset of listed) {
    assert.equal(asset.filename, accepted.find(item => item.id === asset.id)!.filename);
    const object = await (await runtime.getR2Bucket('BUCKET')).get(session.projectId + '/' + asset.id);
    assert.equal(object.httpMetadata.contentType, asset.content_type); assert.equal(object.size, asset.size);
  }
  assert.equal((await db.prepare('SELECT id FROM browser_operations').all()).results.length, 0);
  assert.equal((await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'mcp%'").all()).results.length, 0);
  check('normal Site/MCP listing and R2 metadata; no browser/composition build or MCP-specific storage');
  await runtime.dispose(); runtime = await start();
  await importFile(file());
  await reject(file('https://attachments.test/image.png'), 400, /Host: attachments.test/);
  check('default exact host accepted and unconfigured alternative rejected after runtime restart');
  await runtime.dispose(); runtime = await start('attachments.test');
  await importFile(file('https://attachments.test/image.png'));
  await reject(file(), 400, /Host: files.oaiusercontent.com/);
  check('explicit host list replaces defaults and is read from current environment');
  await runtime.dispose(); runtime = await start(' , ');
  await reject(file(), 400, /Attachment URL host is not configured/);
  check('explicit empty host list remains deny-all');
  console.log(`MCP attachment checks passed: ${checks} groups; all downloads mocked, disposable local D1/R2, no browser or production access.`);
} finally {
  await runtime?.dispose();
  await rm(root, { recursive: true, force: true });
}
