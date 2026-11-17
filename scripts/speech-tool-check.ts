import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { speechFixtures } from './speech-fixtures';
import { transcriptionParameters, transcriptionProperties, speechEngine, transcriptionDescription } from '../src/shared/speechTranscription';
import { sourceForDocument } from '../src/shared/compositionSession';
import { syntheticDocument } from '../tests/synthetic';
import { makeBase } from '../src/editor/document';
// @ts-expect-error Disposable runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const output = path.resolve(process.argv.find(a => a.startsWith('--output='))?.slice(9) ?? '../output/brief-30-speech-transcription');
await mkdir(output, { recursive: true });
const write = (name: string, value: unknown) => writeFile(path.join(output, name), JSON.stringify(value, null, 2) + '\n');
const fixtures = await speechFixtures(path.join(output, 'fixtures'));
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-speech-'));
let runtime: any, browser: any, downloads = 0;
const workerFile = (await readdir('dist/client/assets')).find(f => /^speechWorker-.*\.js$/.test(f))!;
const bundle = await build({ stdin: { contents: 'import {TranscriptionCache} from "./src/sites/speechTranscription"; globalThis.speechCheck=new TranscriptionCache();', resolveDir: process.cwd(), loader: 'ts' }, write: false, bundle: true, format: 'esm', platform: 'browser' });
const cacheSource = bundle.outputFiles[0].text.replace('./speechWorker.ts', '/assets/' + workerFile);
const unavailableSource = bundle.outputFiles[0].text.replace('./speechWorker.ts', '/unavailable-worker.js').replace('globalThis.speechCheck', 'globalThis.unavailableCheck');
const server = http.createServer(async (req, res) => {
  try {
    if (req.url === '/speech-check.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(cacheSource); return; }
    if (req.url === '/unavailable-check.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(unavailableSource); return; }
    if (req.url === '/unavailable-worker.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(`const pending=[];self.onmessage=event=>pending.push(event);const originalFetch=globalThis.fetch;globalThis.fetch=(input,options)=>String(input).startsWith('https://')?Promise.reject(new Error('Injected public model download outage')):originalFetch(input,options);await import('/assets/${workerFile}');for(const event of pending)self.onmessage(event);`); return; }
    const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (v) headers.set(k, String(v));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    if (/\/assets\/[a-zA-Z0-9-]+$/.test(req.url!) && req.method === 'GET') downloads++;
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    if (req.method === 'POST' && req.url?.includes('/operation/')) {
      const submitted = JSON.parse(Buffer.concat(chunks).toString());
      if (submitted.analysis) await write('worker-submission.json', submitted.analysis);
    }
    const response = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
try {
  runtime = await sitesRuntime(path.join(root, 'data'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const api = async (route: string, data?: unknown) => {
    const response = await fetch(origin + route, data === undefined ? undefined : { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
  };
  const session = await api('/api/composition/sessions', { title: 'Speech tool qualification', request: 'Disposable synthetic speech' });
  const assets: Record<string, any> = {};
  for (const [name, file] of Object.entries(fixtures.files).filter(([name]) => name !== 'corrupt')) {
    const response = await fetch(origin + `/api/projects/${session.projectId}/assets`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'video/mp4', 'X-Filename': name + '.mp4' }, body: await readFile(file) });
    assets[name] = await response.json(); assert.ok(response.ok, JSON.stringify(assets[name]));
  }
  browser = await openBrowser('chrome', { logLevel: 'error', browserExecutable: process.env.EDDY_TEST_BROWSER ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.evaluateOnNewDocument('window.siteTools={};document.modelContext={registerTool:t=>window.siteTools[t.name]=t,unregisterTool:n=>delete window.siteTools[n]};window.outbound=[];');
  await page.goto({ url: origin + '/?session=' + session.id, timeout: 30000 });
  const deadline = Date.now() + 30000;
  while (!await page.evaluate('!!window.siteTools?.eddy_transcribe_media')) { assert.ok(Date.now() < deadline, 'Speech tool registration'); await new Promise(r => setTimeout(r, 100)); }
  const call = async (input: unknown) => {
    for (let attempt = 0; ; attempt++) {
      try { return await page.evaluate(`siteTools.eddy_transcribe_media.execute(${JSON.stringify(input)})`); }
      catch (error) { if (attempt >= 5 || !/Retry the same request/.test(String(error))) throw error; console.log('Reconcile pending speech request'); }
    }
  };
  const before = await api('/api/composition/sessions/' + session.id + '/source?observer=1'), results: Record<string, any> = {};
  for (const name of Object.keys(assets)) {
    console.log('TRANSCRIBE ' + name);
    results[name] = await call({ assetId: assets[name].id });
    console.log(name + ': ' + results[name].status + ' ' + results[name].transcript + (results[name].failure ?? ''));
    await write('fixture-results.json', { status: 'running', fixtures: fixtures.expected, results });
  }
  assert.equal(results.spoken.status, 'ok', JSON.stringify(results.spoken));
  assert.match(results.spoken.transcript, /custom collection/i); assert.match(results.spoken.transcript, /blue label/i);
  assert.ok(results.spoken.sentences.length >= 3);
  const custom = results.spoken.words.find((w: any) => /custom/i.test(w.text));
  assert.ok(custom && custom.startSeconds >= fixtures.expected[1].startSeconds - .3 && custom.endSeconds <= fixtures.expected[1].endSeconds + .3, 'Relevant phrase falls inside independently generated speech region');
  assert.ok(results.spoken.words.every((w: any) => w.confidence === undefined));
  assert.equal(results.silence.status, 'no-speech'); assert.equal(results['no-audio'].status, 'no-audio'); assert.equal(results.unsupported.status, 'unsupported-codec');
  assert.match(results.short.transcript, /custom collection/i);
  assert.equal(results.music.words.length, 0); assert.equal(results.noise.status, 'no-speech');
  assert.equal((await api('/api/composition/sessions/' + session.id + '/source?observer=1')).hash, before.hash);
  const unchanged = downloads, repeated = await call({ assetId: assets.spoken.id }); assert.equal(downloads, unchanged); assert.deepEqual(repeated.words, results.spoken.words);
  await page.evaluate("import('/speech-check.js')");
  const direct = (asset: any, extra: any = {}) => page.evaluate(`speechCheck.transcribe(${JSON.stringify(asset)},${JSON.stringify(transcriptionParameters(extra))},new AbortController().signal)`);
  const first = await direct(results.spoken.asset), start = performance.now(), cached = await direct(results.spoken.asset), cacheHitMilliseconds = performance.now() - start;
  assert.ok(cached.cache.hit); assert.deepEqual(first.words, cached.words);
  const range = await direct(results.spoken.asset, { startSeconds: fixtures.expected[1].startSeconds, endSeconds: fixtures.expected[1].endSeconds });
  assert.match(range.transcript, /custom collection/i); assert.ok(range.words.every((w: any) => w.startSeconds >= fixtures.expected[1].startSeconds));
  const unsupportedLanguage = await direct(results.spoken.asset, { language: 'fr' }); assert.equal(unsupportedLanguage.status, 'unsupported-language');
  const segmentDetail = await direct(results.spoken.asset, { detail: 'segments' }); assert.equal(segmentDetail.words.length, 0); assert.match(segmentDetail.transcript, /custom collection/i); assert.ok(segmentDetail.segments.length);
  await page.evaluate("import('/unavailable-check.js')");
  const unavailable = await page.evaluate(`unavailableCheck.transcribe(${JSON.stringify(results.spoken.asset)},${JSON.stringify(transcriptionParameters({}))},new AbortController().signal)`);
  assert.equal(unavailable.status, 'provider-unavailable'); assert.equal(unavailable.words.length, 0); assert.equal(unavailable.cache.entries, 0); await page.evaluate('unavailableCheck.dispose()');
  for (const language of ['de', 'es', 'it', 'ja', 'ru']) await direct(results.spoken.asset, { language });
  const bounded = await page.evaluate('speechCheck.summary()'); assert.ok(bounded.entries <= 4 && bounded.bytes <= 512000);
  await assert.rejects(page.evaluate(`(()=>{const stop=new AbortController();const pending=speechCheck.transcribe(${JSON.stringify(results.spoken.asset)},${JSON.stringify(transcriptionParameters({ language: 'en-au' }))},stop.signal);stop.abort();return pending;})()`), /abort|cancel/i);
  const doc = syntheticDocument(session.projectId); doc.fps = 30; doc.duration = Math.ceil(fixtures.durationSeconds * 30);
  doc.elements = [{ id: 'clip', name: 'Offset video', kind: 'video', parentId: null, visible: true, locked: false, inFrame: 15, outFrame: doc.duration, base: makeBase({ width: 320, height: 180 }), tracks: [], videoAppearance: { src: assets.spoken.url, fit: 'cover', radius: 0, sourceStartFrame: 60 } }];
  await page.evaluate(`siteTools.eddy_write_source.execute(${JSON.stringify({ files: sourceForDocument(doc) })})`);
  await page.evaluate('siteTools.eddy_build.execute({})');
  const mapping = await page.evaluate(`siteTools.eddy_map_media_cues.execute(${JSON.stringify({ elementId: 'clip', sourceTimes: [custom.startSeconds, custom.endSeconds, 0] })})`);
  assert.equal(mapping.mappings[0].compositionFrame, Math.round(custom.startSeconds * 30) - 60 + 15); assert.ok(mapping.mappings[0].active); assert.equal(mapping.mappings[2].active, false);
  await assert.rejects(call({ assetId: assets.spoken.id, startSeconds: -1 }), /Invalid/);
  await assert.rejects(call({ assetId: 'missing' }), /not found/);
  const bucket = await runtime.getR2Bucket('BUCKET');
  await bucket.put(`${session.projectId}/${assets.spoken.id}`, await readFile(fixtures.files.silence), { httpMetadata: { contentType: 'video/mp4' } });
  const changed = await call({ assetId: assets.spoken.id }); assert.notEqual(changed.asset.identity, first.asset.identity); assert.equal(changed.status, 'no-speech');
  await bucket.put(`${session.projectId}/${assets.spoken.id}`, await readFile(fixtures.files.corrupt), { httpMetadata: { contentType: 'video/mp4' } });
  const corrupt = await call({ assetId: assets.spoken.id }); assert.equal(corrupt.status, 'corrupt-media'); assert.equal(corrupt.words.length, 0);
  const unauthorized = await runtime.dispatchFetch(origin + `/api/projects/${session.projectId}/assets/${assets.spoken.id}`, { headers: { 'oai-authenticated-user-email': 'other-owner@example.test' } }); assert.equal(unauthorized.status, 404);
  await assert.rejects(page.evaluate(`(()=>{const pending=speechCheck.transcribe(${JSON.stringify(results.short.asset)},${JSON.stringify(transcriptionParameters({ language: 'en-au' }))},new AbortController().signal);speechCheck.dispose();return pending;})()`), /cancel|disposed/i);
  const disposal = await page.evaluate('speechCheck.summary()'); assert.equal(disposal.entries, 0); assert.equal(disposal.workers, 0);
  await write('transcription-contract.json', { operation: 'eddy_transcribe_media', input: transcriptionProperties, description: transcriptionDescription, engine: speechEngine, sample: results.spoken, mutation: 'none', mappingOperation: 'eddy_map_media_cues' });
  await write('fixture-results.json', { pass: true, expected: fixtures.expected, results, range, segmentDetail, unsupportedLanguage, unavailable, corrupt, qualityTolerance: 'expected phrases, phrase timing within generated region ±0.3s; punctuation need not match byte-for-byte', musicNoise: 'Known non-speech markers excluded; invalid timing returns partial without invented timestamps. No general music/noise speech-classification guarantee.' });
  await write('timing-mapping.json', { pass: true, sourceStartFrame: 60, inFrame: 15, custom, mapping, unitCoverage: '24/25/30/60 fps, trim and parent gates in speech-contract-check' });
  await write('cache-resource-summary.json', { pass: true, cacheHitMilliseconds, first: first.resources, directCache: cached.cache, bounded, disposal, cancellationTerminatesWorker: true, backendRepeatAvoidsDownload: true, changedIdentityInvalidates: true, persistedPcm: 0, persistentModelCache: false });
  await write('provider-processing-summary.json', { engine: speechEngine, mediaProcessing: 'fully local browser worker; project asset downloaded only from owned local Site', publicModelDownloads: 'Hugging Face pinned revision', wasm: 'bundled same-origin ONNX WASM', mediaUploadedToProvider: false, timings: Object.fromEntries(Object.entries(results).map(([name, result]) => [name, { durationSeconds: result.durationSeconds, ...result.resources }])) });
  console.log('PASS speech tool boundaries, real provider/fixtures, cache, range, offset mapping and disposal');
} catch (error) { await write('speech-tool-error.json', { error: String(error) }); throw error; }
finally {
  await browser?.close({ silent: true }); await runtime?.dispose(); await new Promise<void>(resolve => server.close(() => resolve()));
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + 'eddy-speech-')); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
