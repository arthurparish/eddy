import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sourceForDocument } from '../src/shared/compositionSession';
import { syntheticDocument } from '../tests/synthetic';
import { exec, ffmpeg } from './video-fixture';
// @ts-expect-error Disposable local Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

assert.ok(process.env.EDDY_TEST_BROWSER, 'Set EDDY_TEST_BROWSER to a modern full Chrome/Edge executable; Headless Shell does not model real tab visibility.');
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-background-'));
const runtime = await sitesRuntime(path.join(root, 'data'));
// Match ordinary browser scheduling; Remotion's launcher disables background timer throttling.
const { HeadlessBrowser } = await import(pathToFileURL(path.resolve('node_modules/@remotion/renderer/dist/browser/Browser.js')).href);
const profile = path.join(root, 'chrome-profile');
const browser = await HeadlessBrowser.create({ defaultViewport: { width: 1280, height: 720, deviceScaleFactor: 1 }, timeout: 60_000, userDataDir: profile,
  args: ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, 'about:blank'],
  executablePath: process.env.EDDY_TEST_BROWSER, logLevel: 'error', indent: false });
const traffic: string[] = [];
const proxy = http.createServer(async (req, res) => {
  try {
    traffic.push(req.url!);
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const headers = new Headers(); for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const response = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
try {
  const sdk = await readFile('src/editor/document.ts', 'utf8');
  await build({ entryPoints: ['sites-worker/browserOperations.ts'], outfile: path.join(root, 'operations.mjs'), bundle: true, platform: 'node', format: 'esm', plugins: [{ name: 'resources', setup(p) {
    p.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'resources', namespace: 'test' }));
    p.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `export const contract="",documentTypes=${JSON.stringify(sdk)},documentDeclarations=[];` }));
  } }] });
  const { BrowserOperations } = await import(pathToFileURL(path.join(root, 'operations.mjs')).href);
  const ops = new BrowserOperations(await runtime.getD1Database('DB'), await runtime.getR2Bucket('BUCKET'), 'browser-check');
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const api = async (route: string, data?: unknown, token?: string) => {
    const response = await fetch(origin + '/api/composition/' + route, data === undefined ? undefined : { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { 'X-Composition-Claim': token } : {}) }, body: JSON.stringify(data) });
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
  };
  const wait = async (test: () => Promise<boolean>, detail: () => Promise<unknown>, timeout = 45_000) => {
    const until = Date.now() + timeout;
    while (!await test()) { assert.ok(Date.now() < until, JSON.stringify(await detail())); await new Promise(resolve => setTimeout(resolve, 100)); }
  };
  const newPage = () => browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  const session = await api('sessions', { title: 'Background MCP regression', request: 'Render and publish the same project while the user reads chat.' });
  const claim = await api(`sessions/${session.id}/claim`, {});
  await api(`sessions/${session.id}/source`, { expectedVersion: claim.session.version, files: sourceForDocument({ ...syntheticDocument(session.projectId), background: '#172338' }) }, claim.claimToken);
  const source = await api(`sessions/${session.id}/source?observer=1`);
  const editor = await newPage();
  await editor._client().send('Network.enable');
  await editor._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
  await editor.goto({ url: origin + '/?project=' + session.projectId, timeout: 30_000 });
  await wait(async () => await editor.evaluate("!!document.querySelector('[aria-label=\"Executor state\"]')"), async () => 'Editor failed to load');
  const chat = await newPage(); await chat.goto({ url: 'about:blank', timeout: 10_000 }); await chat._client().send('Page.bringToFront');
  assert.equal(await editor.evaluate('document.visibilityState'), 'hidden', 'The fixture must use an actual background tab, not a mocked visibility getter.');
  const diagnostics = async () => ({ state: await editor.evaluate("document.querySelector('[aria-label=\"Executor state\"]')?.textContent"), visibility: await editor.evaluate('document.visibilityState'), requests: traffic.slice(-12) });
  const queued = await ops.create(session.id, 'build', { files: source.files, sdk });
  await wait(async () => (await ops.reconcile(session.id, queued)).status === 'done', diagnostics);
  const built = await api(`sessions/${session.id}/build`, { expectedVersion: (await api(`sessions/${session.id}`)).version, sourceRevision: source.revision, sourceHash: source.hash, document: (await ops.result(session.id, queued)).document }, claim.claimToken);
  const inspection = await ops.create(session.id, 'inspect', { document: built.build.document, frames: [0], buildId: built.build.id, sourceHash: built.build.sourceHash, documentHash: built.build.documentHash });
  await wait(async () => (await ops.reconcile(session.id, inspection)).status === 'done', diagnostics);
  const images = (await ops.result(session.id, inspection)).images;
  assert.equal(images.length, 1); assert.ok(images[0].bytes > 100, 'Background inspection returns actual PNG data.');
  const image = await (await runtime.getR2Bucket('BUCKET')).get(images[0].key);
  const png = path.join(root, 'background-frame.png'); await writeFile(png, Buffer.from(await image.arrayBuffer()));
  const { stdout: pixels } = await exec(ffmpeg, ['-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 1_000_000, windowsHide: true });
  let white = 0, dark = 0;
  for (let i = 0; i < pixels.length; i += 3) { if (pixels[i] > 220 && pixels[i + 1] > 220 && pixels[i + 2] > 220) white++; if (pixels[i] < 80 && pixels[i + 1] < 80 && pixels[i + 2] < 100) dark++; }
  assert.ok(white > 20 && dark > 1000, 'The actual hidden render must contain the white title on its dark background, not a blank frame.');
  const completed = await api(`sessions/${session.id}/complete`, { expectedVersion: (await api(`sessions/${session.id}`)).version }, claim.claimToken);
  assert.equal(completed.status, 'completed');
  assert.equal(await editor.evaluate('document.visibilityState'), 'hidden', 'The editor was never foregrounded to make the test pass.');
  // A second run created while the editor remains hidden must be discovered in the same project tab.
  const followup = await api('sessions', { projectId: session.projectId, expectedRevision: 1, expectedCommittedRevision: 1, request: 'Second background revision' });
  const followupClaim = await api(`sessions/${followup.id}/claim`, {});
  const followupSource = await api(`sessions/${followup.id}/source?observer=1`);
  const followupOperation = await ops.create(followup.id, 'build', { files: followupSource.files, sdk });
  await wait(async () => (await ops.reconcile(followup.id, followupOperation)).status === 'done', diagnostics);
  assert.equal(await editor.evaluate('document.visibilityState'), 'hidden');
  const report = { browser: await editor.evaluate('navigator.userAgent'), launch: 'standard Chrome scheduling; no background throttling overrides', visibility: 'hidden', initialBuild: true, actualPng: true, whitePixels: white, darkPixels: dark, publication: true, followupDiscovered: true };
  const output = process.argv.find(arg => arg.startsWith('--output='))?.slice(9); if (output) await writeFile(output, JSON.stringify(report, null, 2));
  console.log('PASS actual background-tab build, PNG inspection, publication and same-tab follow-up discovery', JSON.stringify(report));
} finally {
  await browser.close({ silent: true }); if (proxy.listening) await new Promise<void>(resolve => proxy.close(() => resolve())); await runtime.dispose(); await rm(root, { recursive: true, force: true });
}
