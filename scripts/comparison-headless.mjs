import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { openBrowser } from '@remotion/renderer';
import { sitesRuntime } from './sites-runtime.mjs';
import { digest } from './comparison-runtime.mjs';

const json = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n');
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));

// This adapter is local only. It never supplies identity to the hosted Site.
export async function openComparisonSite(directory) {
  const runtime = await sitesRuntime(path.join(directory, 'data'), path.join(directory, 'migrations'), {}, { outputDirectory: path.join(directory, 'app'), modulesRoot: path.join(directory, 'app/server') });
  let origin;
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      if (incoming.headers.host !== new URL(origin).host || incoming.headers.origin && incoming.headers.origin !== origin) {
        outgoing.writeHead(403); outgoing.end('Loopback comparison origin required.'); return;
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(incoming.headers)) if (value) headers.set(key, String(value));
      headers.set('oai-authenticated-user-email', 'local-preview-owner@example.test');
      const chunks = []; for await (const chunk of incoming) chunks.push(chunk);
      const response = await runtime.dispatchFetch(origin + incoming.url, { method: incoming.method, headers,
        body: ['GET', 'HEAD'].includes(incoming.method) ? undefined : Buffer.concat(chunks) });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch { outgoing.writeHead(503); outgoing.end('Local comparison unavailable. Evidence remains on disk.'); }
  });
  try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); }); }
  catch (error) { await runtime.dispose(); throw error; }
  origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await runtime.dispose(); } };
}

async function request(origin, route, data) {
  const response = await fetch(origin + route, { method: data === undefined ? 'GET' : 'POST', redirect: 'error',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  const value = await response.json(); if (!response.ok) throw new Error(`${response.status}: ${value.error ?? 'Comparison request failed.'}`); return value;
}
async function wait(page, expression, signal, timeout = 30_000) {
  const until = Date.now() + timeout;
  while (!await page.evaluate(expression)) {
    signal?.throwIfAborted(); if (Date.now() > until) throw new Error('Comparison browser did not become ready: ' + await page.evaluate('document.body.innerText'));
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

export async function headlessComparison({ definition, assets = {}, baseDirectory = process.cwd(), output, dist = 'dist', home, provider, signal, log = console.log }) {
  if (!output) throw new Error('Choose a new output directory to retain this batch.');
  output = path.resolve(output); dist = path.resolve(dist);
  const relativeOutput = path.relative(dist, output);
  if (!relativeOutput || !path.isAbsolute(relativeOutput) && relativeOutput !== '..' && !relativeOutput.startsWith('..' + path.sep)) throw new Error('Keep comparison output outside the built application directory.');
  const application = await readJson(path.join(dist, 'build-provenance.json'));
  const client = await readJson(path.join(dist, 'client/benchmark-build.json'));
  await readJson(path.join(dist, 'comparison-migrations/meta/_journal.json')).catch(() => { throw new Error('Rebuild the application to include its canonical headless comparison migrations.'); });
  if (!application.clientBuildId || application.clientBuildId !== client.clientBuildId) throw new Error('Build the production application before comparing.');
  const harnessSha256 = digest(await readFile(new URL(import.meta.url)));
  log(`Production application ${application.clientBuildId}; source ${application.sourceCommit}${application.dirtyTree ? ' (recorded dirty tree)' : ''}`);
  await mkdir(path.dirname(output), { recursive: true });
  await mkdir(output); // Never reuse or overwrite a previous campaign.
  await cp(dist, path.join(output, 'app'), { recursive: true });
  await cp(path.join(dist, 'comparison-migrations'), path.join(output, 'migrations'), { recursive: true });
  await json(path.join(output, 'request.json'), { definition, assets });
  const began = Date.now(); let site, browser, batch, outcome, failure, visualReview;
  const artifacts = [], samples = [];
  try {
    site = await openComparisonSite(output);
    batch = await request(site.origin, '/api/comparisons', { requestId: randomUUID(), name: definition.name });
    const references = new Map();
    if (!assets || typeof assets !== 'object' || Array.isArray(assets) || Object.keys(assets).length > 8) throw new Error('Supply at most eight local reference assets.');
    for (const [key, file] of Object.entries(assets)) {
      if (typeof file !== 'string' || !key) throw new Error('Map each reference key to a local file.');
      const source = path.resolve(baseDirectory, file), bytes = await readFile(source);
      const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4' }[path.extname(source).toLowerCase()];
      if (!mime || bytes.length > 16_000_000) throw new Error('Use PNG/JPEG/WebP/MP4 references of at most 16 MB.');
      const response = await fetch(`${site.origin}/api/comparisons/${batch.id}/assets`, { method: 'POST', headers: { Origin: site.origin, 'Content-Type': mime, 'X-Filename': encodeURIComponent(path.basename(source)) }, body: bytes });
      const asset = await response.json(); if (!response.ok) throw new Error(asset.error ?? 'Reference upload failed.');
      references.set(`asset:${key}`, asset.url);
    }
    const resolveReferences = inputs => ({ ...inputs, references: inputs.references.map(ref => { if (!references.has(ref)) throw new Error(`Unresolved local reference: ${ref}`); return references.get(ref); }) });
    const resolved = { ...definition, shared: resolveReferences(definition.shared), groups: definition.groups.map(resolveReferences) };
    batch = await request(site.origin, `/api/comparisons/${batch.id}/prepare`, resolved);
    await json(path.join(output, 'batch.json'), batch);
    browser = await openBrowser('chrome', { logLevel: 'error', chromiumOptions: { headless: true } });
    const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
    await page.goto({ url: `${site.origin}/?comparisons=${batch.id}`, timeout: 30_000 });
    await wait(page, `document.body.innerText.includes(${JSON.stringify(batch.name)}) && document.visibilityState === 'visible'`, signal);
    const browserIdentity = await page._client().send('Browser.getVersion');
    await json(path.join(output, 'environment.json'), { browser: browserIdentity.value, os: { platform: os.platform(), release: os.release(), arch: os.arch(), cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, memoryBytes: os.totalmem() },
      viewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }, rendering: 'Remotion headless Chromium; installed renderer launch defaults; GPU mode not independently qualified', agentConcurrency: 9, browserOperationConcurrency: 2, application });
    const ticket = await request(site.origin, `/api/comparisons/${batch.id}/runner`, {});
    // Use the runner bundled with the retained application, rather than mutable checkout code.
    const { runComparison } = await import(pathToFileURL(path.join(output, 'app/client/comparison-runner.mjs')).href);
    log(`Headless batch ${batch.id}; evidence: ${output}`);
    outcome = await runComparison({ url: `${site.origin}/api/comparison-runner/${batch.id}`, token: ticket.token }, { home, provider, signal, log });
    batch = await request(site.origin, `/api/comparisons/${batch.id}`);
    for (const run of batch.runs) {
      const exported = await request(site.origin, `/api/composition/sessions/${run.session_id}/export`);
      const file = `run-${run.id}.json`; await json(path.join(output, file), exported);
      artifacts.push({ file, sha256: digest(await readFile(path.join(output, file))) });
    }
    const completed = batch.runs.filter(run => run.status === 'completed').length;
    if (completed) {
      await page.goto({ url: `${site.origin}/?comparisons=${batch.id}`, timeout: 30_000 });
      await wait(page, `Array.from(document.querySelectorAll('button')).filter(e => e.textContent === 'Enlarge').length === ${completed}`, signal);
      for (const position of [0.25, 0.5, 0.75]) {
        await page.evaluate(`(() => { const input = document.querySelector('[aria-label="Shared playback position"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${position * 1000}); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await wait(page, `document.querySelector('[aria-label="Shared playback position"]').value === '${position * 1000}'`, signal);
        // Let two browser paint cycles finish after the Player seek.
        await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        const file = `grid-${position * 100}.png`, capture = await page._client().send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
        await writeFile(path.join(output, file), Buffer.from(capture.value.data, 'base64'));
        samples.push({ file, relativePosition: position, sha256: digest(await readFile(path.join(output, file))) });
      }
    }
    await json(path.join(output, 'batch.json'), batch);
    const reviewBegan = Date.now();
    try {
      const { comparisonReview } = await import('./comparison-review.mjs');
      await comparisonReview({ campaign: output, origin: site.origin, signal, log });
      visualReview = { status: 'captured', manifest: 'visual-review/manifest.json', sha256: digest(await readFile(path.join(output, 'visual-review/manifest.json'))), wallClockMs: Date.now() - reviewBegan };
    } catch (error) { visualReview = { status: 'failed', error: error.message, wallClockMs: Date.now() - reviewBegan }; log(`Visual review capture failed: ${error.message}`); }
  } catch (error) { failure = error; }
  finally {
    if (site && batch) {
      try {
        if (failure) await request(site.origin, `/api/comparisons/${batch.id}/cancel`, {});
        batch = await request(site.origin, `/api/comparisons/${batch.id}`); await json(path.join(output, 'batch.json'), batch);
      } catch (error) { failure ??= error; }
    }
    const report = { schema: 1, environment: 'disposable local production build', startedAt: new Date(began).toISOString(), endedAt: new Date().toISOString(), wallClockMs: Date.now() - began,
      application, harnessSha256, batchId: batch?.id ?? null, definitionHash: digest(definition), outcome: outcome ?? null, error: failure?.message ?? null, artifacts, samples, visualReview, judgment: 'Not scored. Review exact-frame sheets, native images and playback; automated completion is not visual quality.' };
    try { await json(path.join(output, 'results.json'), report); }
    finally { try { await browser?.close({ silent: true }); } finally { await site?.close(); } }
  }
  if (failure) throw failure;
  return { output, batch, outcome, samples, visualReview };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const controller = new AbortController(); process.once('SIGINT', () => controller.abort()); process.once('SIGTERM', () => controller.abort());
  try {
    const { values } = parseArgs({ options: { definition: { type: 'string' }, output: { type: 'string' }, dist: { type: 'string' }, review: { type: 'string' }, help: { type: 'boolean' } } });
    if (values.help) console.log('Run: node scripts/comparison-headless.mjs --definition <json> --output <new-directory> [--dist <built-app>]\nReview: node scripts/comparison-headless.mjs --review <retained-directory>');
    else if (values.review) {
      const directory = path.resolve(values.review), batch = await readJson(path.join(directory, 'batch.json'));
      const site = await openComparisonSite(directory);
      console.log(`Review retained batch: ${site.origin}/?comparisons=${batch.id}`);
      if (!controller.signal.aborted) await new Promise(resolve => controller.signal.addEventListener('abort', resolve, { once: true }));
      await site.close();
    } else {
      if (!values.definition || !values.output) throw new Error('Supply --definition and --output; use --help for usage.');
      const file = path.resolve(values.definition), config = await readJson(file);
      const result = await headlessComparison({ definition: config.definition, assets: config.assets, baseDirectory: path.dirname(file), output: values.output, dist: values.dist, signal: controller.signal });
      if (result.outcome.failed || result.visualReview?.status === 'failed') process.exitCode = 1;
    }
  } catch (error) { console.error(error.message ?? 'Headless comparison failed.'); process.exitCode = 1; }
}
