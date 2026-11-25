import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { emptyComparisonGroup, emptyComparisonInputs } from '../src/shared/comparison';
import { sourceForDocument } from '../src/shared/compositionSession';
import { syntheticDocument } from '../tests/synthetic';
// @ts-expect-error Node orchestration module.
import { headlessComparison, openComparisonSite } from './comparison-headless.mjs';
// @ts-expect-error Node orchestration module.
import { syntheticAdapter } from './comparison-synthetic-adapter.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-headless-check-'));
const output = path.join(root, 'campaign');
let failure: unknown;
const adapter = syntheticAdapter({ sourceFor: (projectId: string) => sourceForDocument(syntheticDocument(projectId)) });
try {
  await writeFile(path.join(root, 'reference.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2B6kAAAAASUVORK5CYII=', 'base64'));
  const definition = { name: 'Headless lifecycle check', split: [8, 1], shared: { ...emptyComparisonInputs(), brief: 'Synthetic motion', references: ['asset:reference'], model: 'synthetic-model', thinking: 'high' }, groups: [emptyComparisonGroup(), { ...emptyComparisonGroup(), briefMode: 'replace', brief: 'Deliberately omit completion' }] };
  const result = await headlessComparison({ definition, assets: { reference: 'reference.png' }, baseDirectory: root, output, adapter });
  if (failure) throw failure;
  assert.equal(result.outcome.failed, 1); assert.equal(adapter.stats.inspected, 8); assert.equal(adapter.stats.projects.size, 9);
  const reportText = await readFile(path.join(output, 'results.json'), 'utf8'), report = JSON.parse(reportText);
  assert.equal(report.outcome.adapter, 'synthetic'); assert.equal(report.outcome.runs.length, 9);
  assert.equal(report.outcome.runs.filter((run: any) => run.status === 'completed').length, 8);
  assert.match(report.outcome.runs.find((run: any) => run.status === 'failed').error, /without completing/);
  assert.equal(report.artifacts.length, 9); assert.equal(report.samples.length, 3);
  assert.equal(report.visualReview.status, 'captured');
  const review = JSON.parse(await readFile(path.join(output, report.visualReview.manifest), 'utf8'));
  assert.equal(review.runs.filter((run: any) => run.reviewStatus === 'captured').length, 8);
  assert.ok(review.runs.filter((run: any) => run.reviewStatus === 'captured').every((run: any) => run.coverage.complete));
  const exported = JSON.parse(await readFile(path.join(output, report.artifacts[0].file), 'utf8'));
  assert.equal(exported.assetManifest.length, 1);
  assert.ok(new Set(report.samples.map((sample: any) => sample.sha256)).size > 1, 'Rendered samples must reflect different timeline positions.');
  assert.ok(report.outcome.runs.every((run: any) => run.wallClockMs > 0 && run.tools.length > 0));
  assert.equal(report.outcome.cost, null);
  assert.ok(!reportText.includes('Bearer ') && !reportText.includes('"token"'));
  await assert.rejects(headlessComparison({ definition, output }), /EEXIST/);
  await assert.rejects(headlessComparison({ definition, output: path.resolve('dist/recursive-copy') }), /outside the built application/);
  const site = await openComparisonSite(output);
  try {
    assert.equal((await fetch(site.origin + '/api/comparisons', { headers: { Origin: 'https://hostile.example' } })).status, 403);
    const foreignHost = await new Promise<number | undefined>((resolve, reject) => {
      const req = http.get(site.origin + '/api/comparisons', { headers: { Host: 'hostile.example' } }, response => { response.resume(); resolve(response.statusCode); }); req.on('error', reject);
    });
    assert.equal(foreignHost, 403);
    const reopened = await (await fetch(site.origin + `/api/comparisons/${result.batch.id}`)).json();
    assert.equal(reopened.runs.filter((run: any) => run.status === 'completed').length, 8);
    assert.equal((await (await fetch(site.origin + '/api/projects')).json()).items.length, 0);
  } finally { await site.close(); }
  const invalidOutput = path.join(root, 'unsupported');
  await assert.rejects(headlessComparison({ definition: { ...definition, shared: { ...definition.shared, references: [], model: 'not-a-real-model' } }, output: invalidOutput, adapter }), /Unsupported model/);
  const invalid = JSON.parse(await readFile(path.join(invalidOutput, 'batch.json'), 'utf8'));
  assert.ok(invalid.runs.every((run: any) => run.status === 'cancelled' && !run.execution));
  if (process.env.EDDY_HEADLESS_CHECK_RECEIPT) await writeFile(process.env.EDDY_HEADLESS_CHECK_RECEIPT, reportText);
  console.log('PASS: headless production build, nine isolated agents through per-run MCP bridges, eight real compiler/PNG/completions plus retained failure, measured outcomes, blind rendered samples, artifact retention/reopen, loopback boundary, unsupported-model cancellation and no overwritten evidence. No inference performed.');
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
