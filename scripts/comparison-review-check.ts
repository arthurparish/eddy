import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { openEddyBrowser } from './eddy-browser.mjs';
import { blankDocument, sourceForDocument } from '../src/shared/compositionSession';
import { makeBase, makeTransition, type CompositionElement } from '../src/editor/document';
// @ts-expect-error Node orchestration modules.
import { openComparisonSite } from './comparison-headless.mjs';
// @ts-expect-error Node orchestration module.
import { comparisonReview } from './comparison-review.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-review-check-'));
const campaign = path.join(root, 'campaign');
await mkdir(campaign); await cp('dist', path.join(campaign, 'app'), { recursive: true }); await cp('dist/comparison-migrations', path.join(campaign, 'migrations'), { recursive: true });
const site = await openComparisonSite(campaign);
let browser: Awaited<ReturnType<typeof openEddyBrowser>> | undefined;
const api = async (route: string, data?: unknown, token?: string) => {
  const response = await fetch(site.origin + route, { method: data === undefined ? 'GET' : 'POST', headers: { Origin: site.origin, 'Content-Type': 'application/json', ...(token ? { 'X-Composition-Claim': token } : {}) }, body: data === undefined ? undefined : JSON.stringify(data) });
  const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
};
try {
  const session = await api('/api/composition/sessions', { title: 'Review calibration', request: 'Synthetic one-frame flash and moving marker', benchmark: true });
  const route = `/api/composition/sessions/${session.id}`;
  const shape = (id: string, fill: string, x: number, y: number, width: number, height: number): CompositionElement => ({ id, name: id, kind: 'shape', parentId: null, visible: true, locked: false, inFrame: 0, outFrame: 12, base: makeBase({ x, y, width, height }), tracks: [], shapeAppearance: { fill, borderColor: 'transparent', borderWidth: 0, radius: 0 } });
  const flash = shape('flash', '#ff0000', 0, 0, 20, 20); flash.inFrame = 7; flash.outFrame = 8;
  const marker = shape('marker', '#00ff00', 12, 40, 3, 3); marker.tracks = [{ property: 'x', segments: [makeTransition('move', 0, 11, 12, 67, [0, 0, 1, 1])] }];
  const document = { ...blankDocument(session.projectId, 'Calibration'), width: 160, height: 90, fps: 30, duration: 12, background: '#112233', elements: [flash, marker] };
  const writer = await api(route + '/claim', { claimRequestId: randomBytes(32).toString('hex') });
  const synced = await api(route + '/source', { expectedVersion: writer.session.version, files: sourceForDocument(document) }, writer.claimToken);
  const source = await api(route + '/source');
  const built = await api(route + '/build', { expectedVersion: synced.version, sourceRevision: source.revision, sourceHash: source.hash, document }, writer.claimToken);
  await api(route + '/complete', { expectedVersion: built.session.version }, writer.claimToken);
  const exported = await api(route + '/export'), identity = await api('/benchmark-build.json');
  const batch = { id: 'synthetic-review', application: { build: identity }, runs: [{ id: 'synthetic-run', slot: 0, project_id: session.projectId, session_id: session.id, build_id: built.build.id, status: 'completed', error: null }, { id: 'failed-run', slot: 1, status: 'cancelled', error: 'Synthetic failure' }] };
  await writeFile(path.join(campaign, 'batch.json'), JSON.stringify(batch));
  await writeFile(path.join(campaign, 'run-synthetic-run.json'), JSON.stringify(exported));
  const output = path.join(root, 'review'), before = await api(route);
  const review = await comparisonReview({ campaign, output, origin: site.origin });
  assert.equal(review.runs[0].reviewStatus, 'captured'); assert.equal(review.runs[1].reviewStatus, 'not-reviewed');
  assert.equal(review.runs[0].coverage.complete, true); assert.equal(review.runs[0].captures.length, 12);
  assert.equal(review.runs[0].captures[7].receipt.frame, 7); assert.equal(review.runs[0].captures[7].receipt.buildId, built.build.id);
  for (const artifact of [...review.runs[0].captures, ...review.runs[0].sheets]) assert.equal(artifact.sha256, createHash('sha256').update(await readFile(path.join(output, 'result-01', artifact.file))).digest('hex'));
  assert.equal((await api(route)).version, before.version); assert.equal((await api(route + '/source')).hash, source.hash);
  await assert.rejects(comparisonReview({ campaign, output, origin: site.origin }), /EEXIST/);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(comparisonReview({ campaign, output: path.join(root, 'aborted'), origin: site.origin, signal: aborted.signal }), /aborted/);
  const stopped = JSON.parse(await readFile(path.join(root, 'aborted/manifest.json'), 'utf8'));
  assert.ok(stopped.error); assert.equal(stopped.runs.length, 0); assert.equal(stopped.expectedResults, 2);
  browser = await openEddyBrowser({ logLevel: 'error' });
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  for (const frame of [0, 6, 7, 8, 11]) {
    const png = (await readFile(path.join(output, 'result-01/frames', `f${String(frame).padStart(6, '0')}.png`))).toString('base64');
    const pixels = await page.evaluate(`(async()=>{const i=new Image();i.src='data:image/png;base64,${png}';await i.decode();const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d');x.drawImage(i,0,0);return{width:i.width,height:i.height,flash:[...x.getImageData(5,5,1,1).data],marker:[...x.getImageData(${13 + 5 * frame},41,1,1).data],corner:[...x.getImageData(159,89,1,1).data]};})()`);
    assert.equal(pixels.width, 160); assert.equal(pixels.height, 90);
    assert.deepEqual(pixels.flash, frame === 7 ? [255, 0, 0, 255] : [17, 34, 51, 255], `one-frame flash at ${frame}`);
    assert.deepEqual(pixels.marker, [0, 255, 0, 255], `correct-frame marker at ${frame}`);
    assert.deepEqual(pixels.corner, [17, 34, 51, 255], 'native crop excludes editor border and chrome');
  }
  await writeFile(path.join(campaign, 'batch.json'), JSON.stringify({ ...batch, application: { build: { clientBuildId: 'wrong-build' } } }));
  await assert.rejects(comparisonReview({ campaign, output: path.join(root, 'mismatch'), origin: site.origin }), /does not match/);
  console.log('PASS: native original-app frame receipts; pixel-verified one-frame flash and moving frame marker; full composition crop, labelled sheets, failed-slot retention, unchanged source/version, append-only review and wrong-build rejection.');
} finally { await browser?.close({ silent: true }); await site.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
