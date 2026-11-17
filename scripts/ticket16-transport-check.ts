import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { deflateSync, crc32 } from 'node:zlib';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { build } from 'esbuild';
import { openBrowser } from '@remotion/renderer';
import { syntheticDocument } from '../tests/synthetic';
import { sourceForDocument, SOURCE_BYTE_LIMIT } from '../src/shared/compositionSession';
import { assetLimit } from '../src/shared/assets';
import { portableBlob, portableByteLimit, assertPortableSize, unpackAssets } from '../src/editor/portableAssets';
import { videoDocument } from './video-fixture';
// @ts-expect-error Local disposable stores.
import { sitesRuntime } from './sites-runtime.mjs';
// @ts-expect-error Deployment preflight module.
import { checkCleanupSchedule } from './cleanup-preflight.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-transport-'));
assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
// Miniflare's asset-routing facade has no scheduled handler; exercise the actual user Worker directly.
const runtime = await sitesRuntime(root, undefined, {}, { unsafeTriggerHandlers: true, assets: undefined });
let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
let proxy: http.Server | undefined;
try {
  const initialScheduled = await runtime.dispatchFetch('https://local.test/cdn-cgi/handler/scheduled');
  assert.equal(initialScheduled.status, 200, await initialScheduled.text());
  console.log('Independent scheduled handler passed on fresh local stores.');
  const sdk = await readFile('src/editor/document.ts', 'utf8');
  await build({ stdin: { contents: 'export * from "./sites-worker/browserOperations";', resolveDir: process.cwd(), loader: 'ts' }, outfile: path.join(root, 'operations.mjs'), bundle: true, platform: 'node', format: 'esm', plugins: [{ name: 'resources', setup(p) { p.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'r', namespace: 'r' })); p.onLoad({ filter: /.*/, namespace: 'r' }, () => ({ contents: `export const contract="",documentTypes=${JSON.stringify(sdk)},documentDeclarations=[];` })); } }] });
  const { BrowserOperations, executorTiming, transportTiming } = await import('file:///' + path.join(root, 'operations.mjs').replaceAll('\\', '/'));
  const db = await runtime.getD1Database('DB'), bucket = await runtime.getR2Bucket('BUCKET');
  let time = Date.now();
  const measurements: any[] = [];
  const metrics = { statements: 0, rowsRead: 0, rowsWritten: 0, d1ReturnedBytes: 0, r2: 0 };
  const record = (result: any) => { metrics.rowsRead += result.meta.rows_read; metrics.rowsWritten += result.meta.rows_written; metrics.d1ReturnedBytes += Buffer.byteLength(JSON.stringify(result.results)); return result; };
  const measured = { prepare(sql: string) { const wrap = (s: any): any => ({ raw: s, bind: (...args: any[]) => wrap(s.bind(...args)), async all() { metrics.statements++; return record(await s.all()); }, async run() { return this.all(); }, async first() { return (await this.all()).results[0] ?? null; } }); return wrap(db.prepare(sql)); }, async batch(statements: any[]) { metrics.statements += statements.length; return (await db.batch(statements.map(s => s.raw))).map(record); } };
  const measuredBucket = new Proxy(bucket, { get(target, key) {
    const value = Reflect.get(target, key); if (typeof value !== 'function') return value;
    const measureUpload = (upload: any) => new Proxy(upload, { get(u, method) { const fn = Reflect.get(u, method); return typeof fn === 'function' ? (...args: any[]) => { metrics.r2++; return fn.apply(u, args); } : fn; } });
    if (key === 'resumeMultipartUpload') return (...args: any[]) => measureUpload(value.apply(target, args)); // Local handle, no remote request.
    return (...args: any[]) => { metrics.r2++; const result = value.apply(target, args); return key === 'createMultipartUpload' ? result.then(measureUpload) : result; };
  } });
  const reset = () => Object.keys(metrics).forEach(key => { metrics[key as keyof typeof metrics] = 0; });
  const ops = new BrowserOperations(measured, measuredBucket, 'alice', () => time, async () => {});
  const who = { executorId: 'e'.repeat(20), available: true, capabilities: ['build', 'inspect'] };
  const api = async (route: string, value?: unknown, token?: string) => {
    const response = await runtime.dispatchFetch('https://local.test/api/composition/' + route, { method: value === undefined ? 'GET' : 'POST', headers: { 'oai-authenticated-user-email': 'alice@example.test', Origin: 'https://local.test', 'Content-Type': 'application/json', ...(token ? { 'x-composition-claim': token } : {}) }, body: value === undefined ? undefined : JSON.stringify(value) });
    const data = await response.json(); assert.ok(response.ok, JSON.stringify(data)); return data;
  };
  const fixture = async (frames = [0], benchmark = false, terminal = false) => {
    const s = await api('sessions', { title: 'Binary transport', request: 'Synthetic transport fixture', benchmark, requestId:crypto.randomUUID() });
    const claim = await api(`sessions/${s.id}/claim`, {}), source = await api(`sessions/${s.id}/source`);
    const built = await api(`sessions/${s.id}/build`, { expectedVersion: claim.session.version, sourceHash: source.hash, sourceRevision: source.revision, document: { ...syntheticDocument(s.projectId), width: 1920, height: 1080 } }, claim.claimToken);
    if (terminal) built.session = await api(`sessions/${s.id}/cancel`, { expectedVersion: built.session.version });
    const payload = { document: built.build.document, frames, buildId: built.build.id, sourceHash: built.build.sourceHash, documentHash: built.build.documentHash };
    const id = await ops.create(s.id, 'inspect', payload, terminal), assignment = await ops.claim(s.id, id, who);
    return { session: built.session, id, assignment, payload, token: claim.claimToken };
  };
  const operationBytes = async (id: string) => { const row = await db.prepare('SELECT * FROM browser_operations WHERE id = ?').bind(id).first(); return Object.values(row).reduce<number>((n, v) => n + (v === null ? 0 : Buffer.byteLength(String(v))), 0); };
  const chunk = (name: string, bytes: Buffer) => { const result = Buffer.alloc(bytes.length + 12); result.writeUInt32BE(bytes.length); result.write(name, 4); bytes.copy(result, 8); result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4); return result; };
  const header = Buffer.alloc(13); header.writeUInt32BE(1920); header.writeUInt32BE(1080, 4); header[8] = 8; header[9] = 6;
  const scanlines = randomBytes(1080 * (1920 * 4 + 1)); for (let y = 0; y < 1080; y++) scanlines[y * (1920 * 4 + 1)] = 0;
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0))]);
  assert.ok(png.length < transportTiming.frameBytes);
  const checksum = createHash('sha256').update(png).digest('hex');
  const upload = (f: any, index = 0, store = ops) => store.upload(f.session.id, f.id, index, who.executorId, f.assignment.attempt, async () => png);
  const submit = (f: any, images: any[]) => ops.submit(f.session.id, f.id, { executorId: who.executorId, attempt: f.assignment.attempt, images });
  const streamCheck = async (f: any, images: any[]) => {
    const response = await ops.inspectionResponse(f.session.id, f.id, 1, { frames: f.payload.frames });
    const reader = response.body!.getReader(); let transferred = 0, maxChunk = 0, image = -1;
    let digest = createHash('sha256');
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      transferred += next.value.byteLength; maxChunk = Math.max(maxChunk, next.value.byteLength);
      const part = new TextDecoder().decode(next.value);
      if (part.startsWith(',{"type":"text"')) { image++; assert.match(part, new RegExp(`Frame ${f.payload.frames[image]}"`)); digest = createHash('sha256'); }
      else if (/^[a-zA-Z0-9+/=]+$/.test(part)) digest.update(Buffer.from(part, 'base64'));
      else if (part === '"}') assert.equal(digest.digest('hex'), images[image].hash);
    }
    assert.equal(image + 1, images.length); assert.ok(maxChunk <= 64_000);
    return { transferred, maxChunk };
  };
  for (const frames of [[0], [11, 0, 4, 2, 8, 1, 10, 3, 9, 5, 7, 6]]) {
    reset(); const f = await fixture(frames), before = process.memoryUsage(), images = [];
    for (let index = 0; index < frames.length; index++) images.push(await upload(f, index));
    await submit(f, images);
    const streamed = await streamCheck(f, images);
    const objectList = await bucket.list({ prefix: `browser-operations/${f.id}/` });
    assert.equal(objectList.objects.length, frames.length);
    measurements.push({ scenario: `${frames.length} high-entropy 1080p frames`, rawBytes: png.length * frames.length, oldEncodedBytes: 4 * Math.ceil(png.length / 3) * frames.length, controlBytes: Buffer.byteLength(JSON.stringify({ executorId: who.executorId, attempt: f.assignment.attempt, images })), operationBytes: await operationBytes(f.id), r2Objects: objectList.objects.length, ...streamed, ...metrics, nodeMemoryBefore: before, nodeMemoryAfter: process.memoryUsage() });
    console.log(`${frames.length} high-entropy frames transferred and verified.`);
    assert.equal((await ops.reconcile(f.session.id, f.id, who.executorId, f.assignment.attempt)).status, 'done');
    await submit(f, images); // Accepted reconnect never uploads again.
  }
  const partial = await fixture([0, 1]); const partialImage = await upload(partial);
  await assert.rejects(submit(partial, [partialImage]), /invalid PNG frame references/);
  await api(`sessions/${partial.session.id}/cancel`, { expectedVersion: partial.session.version });
  await assert.rejects(upload(partial, 1), /authority/);
  await assert.rejects(submit(partial, [partialImage, partialImage]), /invalid|authority|changed/);
  const missing = await fixture(); const missingImage = await upload(missing);
  await bucket.delete(missingImage.key);
  await assert.rejects(submit(missing, [missingImage]), /unavailable/);
  const stale = await fixture(); const staleImage = await upload(stale);
  await db.prepare('UPDATE projects SET mutation_id = ? WHERE id = ?').bind('superseded', stale.session.projectId).run();
  await assert.rejects(submit(stale, [staleImage]), /authority/);
  const failedUpload = await fixture();
  await assert.rejects(ops.upload(failedUpload.session.id, failedUpload.id, 0, who.executorId, failedUpload.assignment.attempt, async () => { throw new Error('Cancelled partial HTTP body'); }), /Cancelled/);
  assert.equal((await db.prepare('SELECT active_uploads FROM browser_operations WHERE id = ?').bind(failedUpload.id).first()).active_uploads, 0);
  const acceptedMissing = await fixture(); const acceptedImage = await upload(acceptedMissing); await submit(acceptedMissing, [acceptedImage]);
  await bucket.delete(acceptedImage.key);
  await assert.rejects(ops.inspectionResponse(acceptedMissing.session.id, acceptedMissing.id, 1, {}), /unavailable/);
  assert.equal((await db.prepare('SELECT active_uploads FROM browser_operations WHERE id = ?').bind(acceptedMissing.id).first()).active_uploads, 0);
  const consuming = await fixture(); const consumingImage = await upload(consuming); await submit(consuming, [consumingImage]);
  const held = await ops.inspectionResponse(consuming.session.id, consuming.id, 1, {});
  const heldReader = held.body!.getReader(); await heldReader.read(); await heldReader.read(); await heldReader.read();
  await BrowserOperations.cleanup(db, bucket, time + 90_000_000);
  assert.ok(await bucket.head(consumingImage.key), 'Cleanup must protect an active stream.');
  await heldReader.cancel();
  const evidence = await fixture([0], true); const evidenceImage = await upload(evidence); await submit(evidence, [evidenceImage]);
  const terminal = await fixture([0], false, true);
  await submit(terminal, [await upload(terminal)]);

  // Maximum admitted source plus largest admitted ASCII build, including the source round-trip ceiling.
  const maximum = await api('sessions', { title: 'Maximum admitted transport', request: 'Maximum admitted transport' });
  const maxClaim = await api(`sessions/${maximum.id}/claim`, {});
  const files = { 'project.ts': '// ' }; files['project.ts'] += 'a'.repeat(SOURCE_BYTE_LIMIT - Buffer.byteLength(JSON.stringify(files)));
  const synced = await api(`sessions/${maximum.id}/source`, { expectedVersion: maxClaim.session.version, files }, maxClaim.claimToken);
  const source = await api(`sessions/${maximum.id}/source`);
  const document = syntheticDocument(maximum.projectId);
  document.elements = Array.from({ length: 10 }, (_, i) => ({ ...structuredClone(document.elements[0]), id: `text-${i}`, text: 'a'.repeat(88_000) }));
  let remaining = SOURCE_BYTE_LIMIT - Buffer.byteLength(JSON.stringify(sourceForDocument(document)));
  for (const element of document.elements) { const added = Math.min(remaining, 100_000 - element.text!.length); element.text += 'a'.repeat(added); remaining -= added; }
  assert.equal(remaining, 0);
  assert.equal(Buffer.byteLength(JSON.stringify(sourceForDocument(document))), SOURCE_BYTE_LIMIT);
  reset();
  const maxId = await ops.create(maximum.id, 'build', { files: source.files, sdk }), maxAssignment = await ops.claim(maximum.id, maxId, who);
  await ops.submit(maximum.id, maxId, { executorId: who.executorId, attempt: maxAssignment.attempt, document });
  const acceptedDocument = (await ops.result(maximum.id, maxId)).document;
  const oldPayload = JSON.stringify({ files: source.files, sdk }), oldResult = JSON.stringify({ document: acceptedDocument });
  const compactBytes = await operationBytes(maxId);
  measurements.push({ scenario: 'maximum admitted source/build', sourceBytes: Buffer.byteLength(JSON.stringify(files)), sdkBytes: Buffer.byteLength(sdk), documentBytes: Buffer.byteLength(JSON.stringify(acceptedDocument)), oldOperationContentBytes: Buffer.byteLength(oldPayload) + Buffer.byteLength(oldResult), operationBytes: compactBytes, ...metrics });
  assert.ok(compactBytes < 2000);
  console.log('Maximum admitted source/build references verified.');
  await api(`sessions/${maximum.id}/build`, { expectedVersion: synced.version, sourceRevision: source.revision, sourceHash: source.hash, document: acceptedDocument }, maxClaim.claimToken);
  const legacyId = 'legacy-transport-operation';
  const maxRow = await db.prepare('SELECT * FROM browser_operations WHERE id = ?').bind(maxId).first();
  await db.prepare("INSERT INTO browser_operations (id, session_id, owner_id, kind, payload, status, result, authority, expires_at, cleaned) VALUES (?, ?, 'alice', 'build', ?, 'done', ?, ?, 1, 1)").bind(legacyId, maximum.id, oldPayload, oldResult, maxRow.authority).run();
  const legacyBefore = await operationBytes(legacyId);

  // Local Chromium binary uploads: two concurrent 12-frame workflows, one frame allocated at a time.
  proxy = http.createServer(async (request, response) => {
    if (request.url === '/transport-probe') { response.end('<!doctype html><title>Disposable binary transport probe</title>'); return; }
    try {
      const headers = new Headers(); for (const [key, value] of Object.entries(request.headers)) if (value) headers.set(key, String(value));
      headers.set('oai-authenticated-user-email', 'alice@example.test');
      const forwarded = await runtime.dispatchFetch(`http://${request.headers.host}${request.url}`, { method: request.method, headers, body: ['GET', 'HEAD'].includes(request.method!) ? undefined : Readable.toWeb(request), duplex: 'half' });
      response.writeHead(forwarded.status, Object.fromEntries(forwarded.headers));
      if (forwarded.body) await pipeline(Readable.fromWeb(forwarded.body as any), response); else response.end();
    } catch (error) { if (response.headersSent) response.destroy(); else { response.writeHead(503); response.end(String(error)); } }
  });
  await new Promise<void>(resolve => proxy!.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(proxy.address() as any).port}`;
  browser = await openBrowser('chrome', { logLevel: 'error' });
  time = Date.now(); // Actual Worker HTTP calls use wall-clock time, unlike the deterministic store fixtures above.
  const concurrent = await Promise.all([fixture(Array.from({ length: 12 }, (_, i) => i)), fixture(Array.from({ length: 12 }, (_, i) => 11 - i))]);
  const browserResults = await Promise.all(concurrent.map(async f => {
    const page = await browser!.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} }); await page.goto({ url: origin + '/transport-probe', timeout: 30_000 });
    const result = await page.evaluate(`(async ({ sessionId, id, executorId, attempt, frames }) => {
      const canvas = document.createElement('canvas'); canvas.width = 1920; canvas.height = 1080;
      const context = canvas.getContext('2d'), images = []; let peakHeap = 0, rawBytes = 0, renewed = Date.now();
      for (let index = 0; index < frames.length; index++) {
        const pixels = context.createImageData(1920, 1080);
        for (let offset = 0; offset < pixels.data.length; offset += 65_536) crypto.getRandomValues(pixels.data.subarray(offset, offset + 65_536));
        context.putImageData(pixels, 0, 0);
        const blob = await new Promise(resolve => canvas.toBlob(value => resolve(value), 'image/png'));
        rawBytes += blob.size;
        const response = await fetch('/api/composition/sessions/' + sessionId + '/operation/' + id + '/frames/' + index, { method: 'PUT', headers: { 'Content-Type': 'image/png', 'X-Executor-Id': executorId, 'X-Executor-Attempt': attempt }, body: blob });
        const value = await response.json(); if (!response.ok) throw new Error(JSON.stringify(value)); images.push(value);
        if (Date.now() - renewed > 8000) {
          const renewal = await fetch('/api/composition/sessions/' + sessionId + '/operation/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'renew', executorId, attempt }) });
          if (!renewal.ok) throw new Error(await renewal.text()); renewed = Date.now();
        }
        peakHeap = Math.max(peakHeap, performance.memory?.usedJSHeapSize ?? 0);
      }
      const completed = await fetch('/api/composition/sessions/' + sessionId + '/operation/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ executorId, attempt, images }) });
      if (!completed.ok) throw new Error(await completed.text());
      return { images, rawBytes, peakHeap, browser: navigator.userAgent };
    })(${JSON.stringify({ sessionId: f.session.id, id: f.id, executorId: who.executorId, attempt: f.assignment.attempt, frames: f.payload.frames })})`);
    const streamed = await streamCheck(f, result.images);
    await page.close(); return { ...result, images: result.images.length, ...streamed };
  }));
  measurements.push({ scenario: 'two concurrent Chromium workflows / 12 frames each', browserResults });
  await browser.close({ silent: true }); browser = undefined;
  console.log('Two concurrent Chromium 12-frame workflows verified.');

  const timeAfter = time + 90_000_000;
  const failingBucket = new Proxy(bucket, { get(target, key) { if (key === 'delete') return async () => { throw new Error('Injected cleanup interruption'); }; const v = Reflect.get(target, key); return typeof v === 'function' ? v.bind(target) : v; } });
  await assert.rejects(BrowserOperations.cleanup(db, failingBucket, timeAfter), /Injected/);
  reset(); for (let i = 0; i < 4; i++) await BrowserOperations.cleanup(measured, measuredBucket, timeAfter);
  const protectedBuilds = await db.prepare('SELECT COUNT(*) count FROM composition_builds').first();
  await BrowserOperations.cleanup(db, bucket, timeAfter);
  assert.deepEqual(await db.prepare('SELECT COUNT(*) count FROM composition_builds').first(), protectedBuilds);
  assert.ok(await bucket.head(evidenceImage.key), 'Benchmark evidence remains protected.');
  assert.equal((await bucket.list({ prefix: `browser-operations/${partial.id}/` })).objects.length, 0);
  assert.ok(await operationBytes(legacyId) < 2000, 'Old full-content operation rows are compacted independently.');
  const retained = (await bucket.list()).objects;
  assert.equal(retained.filter((o: any) => o.key.startsWith('browser-operations/') && o.key !== evidenceImage.key).length, 0);
  time = timeAfter;
  assert.equal((await ops.reconcile(concurrent[0].session.id, concurrent[0].id, who.executorId, concurrent[0].assignment.attempt)).status, 'done');
  await assert.rejects(ops.result(concurrent[0].session.id, concurrent[0].id), /expired/);
  measurements.push({ scenario: 'cleanup / retry / retained receipt', transientR2Objects: 0, protectedEvidenceObjects: 1, legacyOperationBytesBefore: legacyBefore, legacyOperationBytesAfter: await operationBytes(legacyId), retainedOperationBytes: await operationBytes(concurrent[0].id), ...metrics });
  const freshInspection = await ops.create(terminal.session.id, 'inspect', terminal.payload, true);
  assert.notEqual(freshInspection, terminal.id, 'A new explicit inspection can render again after the delivery window.');
  assert.equal(await ops.create(terminal.session.id, 'inspect', terminal.payload, true), freshInspection, 'Retry retains the fresh inspection identity.');
  const deliveryTime = time;
  time = (Math.floor(time / 86_400_000) + 1) * 86_400_000 + 1;
  assert.equal(await ops.create(terminal.session.id, 'inspect', terminal.payload, true), freshInspection, 'Delivery retries retain identity across a calendar boundary.');
  time = deliveryTime;
  assert.equal((await ops.reconcile(terminal.session.id, terminal.id)).status, 'done', 'The original receipt is never rewritten.');
  reset(); await BrowserOperations.cleanup(measured, measuredBucket, timeAfter);
  const beforeReceipts = { ...metrics };
  for (let start = 0; start < 500; start += 50) await db.batch(Array.from({ length: 50 }, (_, i) => db.prepare("INSERT INTO browser_operations (id, session_id, owner_id, kind, payload, status, result, authority, expires_at, cleaned) VALUES (?, ?, 'alice', 'build', ?, 'done', ?, ?, 1, 1)").bind(`retained-${start + i}`, maximum.id, maxRow.payload, maxRow.result, maxRow.authority)));
  reset(); await BrowserOperations.cleanup(measured, measuredBucket, timeAfter);
  assert.ok(metrics.rowsRead <= beforeReceipts.rowsRead + 6, 'Cleanup lookup work stays bounded when completed receipts accumulate.');
  measurements.push({ scenario: 'cleanup lookup with 500 additional retained receipts', before: beforeReceipts, after: { ...metrics } });

  // Admission stays unchanged. A single 100 MB MP4 fits; two individually admitted files can fail.
  const rawMax = assetLimit('video/mp4'), oneEncoded = 4 * Math.ceil(rawMax / 3);
  assert.ok(oneEncoded < portableByteLimit);
  assert.throws(() => assertPortableSize(oneEncoded * 2), /150 MB/);
  const video = videoDocument('portable-boundary', 'a');
  video.elements.push({ ...structuredClone(video.elements[0]), id: 'second-video', videoAppearance: { ...video.elements[0].videoAppearance!, src: 'b' } });
  const boundaryEnvelope = { document: video, assets: [{ src: 'a', type: 'video/mp4', data: '' }, { src: 'b', type: 'video/mp4', data: '' }], padding: '' };
  boundaryEnvelope.padding = ' '.repeat((portableByteLimit - Buffer.byteLength(JSON.stringify(boundaryEnvelope, null, 2))) % 4);
  const overhead = Buffer.byteLength(JSON.stringify(boundaryEnvelope, null, 2));
  const dataBytes = portableByteLimit - overhead;
  const mediaHeader = Buffer.alloc(12); mediaHeader.writeUInt32BE(16); mediaHeader.write('ftypisom', 4);
  const prefix = mediaHeader.toString('base64');
  boundaryEnvelope.assets[0].data = prefix + 'A'.repeat(Math.floor(dataBytes / 8) * 4 - prefix.length);
  boundaryEnvelope.assets[1].data = prefix + 'A'.repeat(dataBytes - boundaryEnvelope.assets[0].data.length - prefix.length);
  const exact = portableBlob(boundaryEnvelope); assert.equal(exact.size, portableByteLimit); assertPortableSize(exact.size);
  const imported = JSON.parse(await exact.text()); let importedCount = 0, importedBytes = 0;
  const restored = await unpackAssets(imported.document, imported.assets, async file => { assert.ok(file.size <= rawMax); importedBytes += file.size; return `/imported/${++importedCount}`; });
  assert.equal(importedCount, 2); assert.equal(restored.elements[0].videoAppearance!.src, '/imported/1'); assert.equal(restored.elements.at(-1)!.videoAppearance!.src, '/imported/2');
  boundaryEnvelope.padding += ' ';
  assert.throws(() => portableBlob(boundaryEnvelope), /150 MB/);
  measurements.push({ scenario: 'portable boundary', admittedMp4Bytes: rawMax, oneMp4Base64Bytes: oneEncoded, twoMp4Base64Bytes: oneEncoded * 2, acceptedPackageBytes: exact.size, importedMediaBytes: importedBytes, rejectedPackageBytes: exact.size + 1 });

  const projectId = JSON.parse(await readFile('.openai/hosting.json', 'utf8')).project_id;
  assert.equal(checkCleanupSchedule(null, projectId).status, 'SKIPPED');
  const provisioned = { projectId, workerScript: 'disposable-eddy', capturedAt: new Date().toISOString(), schedules: { success: true, result: { schedules: [{ cron: '*/15 * * * *' }] } } };
  assert.equal(checkCleanupSchedule(provisioned, projectId).status, 'PASS');
  assert.equal(checkCleanupSchedule({ ...provisioned, schedules: { success: true, result: { schedules: [] } } }, projectId).status, 'SKIPPED');
  assert.equal(checkCleanupSchedule({ ...provisioned, projectId: 'another-site' }, projectId).status, 'SKIPPED');
  assert.equal(checkCleanupSchedule({ ...provisioned, capturedAt: '2020-01-01T00:00:00Z' }, projectId).status, 'SKIPPED');
  await writeFile('../output/ticket16-after.json', JSON.stringify(measurements, null, 2));
  await db.prepare('UPDATE browser_operations SET expires_at = 1 WHERE id = ?').bind(freshInspection).run();
  const scheduledResidue = `browser-operations/${freshInspection}/unaccepted/0`;
  await bucket.put(scheduledResidue, png);
  const scheduled = await runtime.dispatchFetch('https://local.test/cdn-cgi/handler/scheduled');
  assert.equal(scheduled.status, 200, await scheduled.text());
  assert.equal((await db.prepare('SELECT status FROM browser_operations WHERE id = ?').bind(freshInspection).first()).status, 'interrupted');
  assert.equal(await bucket.head(scheduledResidue), null, 'Independent scheduled delivery reclaims expired residue without create/claim traffic.');
  console.log(JSON.stringify(measurements, null, 2));
  console.log('Ticket 16 checks passed: binary frames, streamed MCP imagery, concurrency, cancellation, missing/partial transport, stale acceptance, reconnect, retry-safe lifecycle, retained evidence, maximum input/build, portable boundary and scheduling preflight.');
} finally {
  await browser?.close({ silent: true });
  await new Promise<void>(resolve => proxy ? proxy.close(() => resolve()) : resolve());
  await runtime.dispose(); await rm(root, { recursive: true, force: true });
}
