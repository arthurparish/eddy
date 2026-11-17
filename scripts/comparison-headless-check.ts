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

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-headless-check-'));
const output = path.join(root, 'campaign');
let failure: unknown, inspected = 0;
const projects = new Set<string>();
const provider = http.createServer(async (incoming, outgoing) => {
  try {
    const chunks = []; for await (const chunk of incoming) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.ok(!incoming.headers.authorization, 'Synthetic provider must not receive account authentication.');
    const outputs = body.input.filter((item: any) => item.type === 'function_call_output');
    const context = outputs.length ? JSON.parse(typeof outputs[0].output === 'string' ? outputs[0].output : outputs[0].output.find((item: any) => item.type === 'input_text').text) : null;
    const document = context ? syntheticDocument(context.session.projectId) : null;
    if (context) {
      projects.add(context.session.projectId);
      for (const sibling of projects) if (sibling !== context.session.projectId) assert.ok(!JSON.stringify(body).includes(sibling));
    }
    const stopEarly = context?.session.request === 'Deliberately omit completion';
    const names = ['read_context', 'write_source', 'build', 'preview_frame', 'complete'];
    const args = [{}, { files: document ? sourceForDocument(document) : {} }, {}, { frame: 20 }, {}];
    if (outputs.length === 4) { assert.ok(outputs[3].output.some((item: any) => item.type === 'input_image')); inspected++; }
    const item = outputs.length < 5 && !stopEarly
      ? { id: 'tool_' + outputs.length, type: 'function_call', status: 'completed', call_id: 'tool_' + outputs.length, namespace: 'eddy', name: names[outputs.length], arguments: JSON.stringify(args[outputs.length]) }
      : { id: 'done', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Synthetic outcome.', annotations: [] }] };
    outgoing.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const event of [{ type: 'response.created', response: { id: 'synthetic' } }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response: { id: 'synthetic', status: 'completed', output: [item], usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } }]) outgoing.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    outgoing.end();
  } catch (error) { failure = error; outgoing.writeHead(400); outgoing.end('{"error":{"message":"Synthetic headless check failed"}}'); }
});
try {
  await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
  await writeFile(path.join(root, 'reference.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2B6kAAAAASUVORK5CYII=', 'base64'));
  const definition = { name: 'Headless lifecycle check', split: [8, 1], shared: { ...emptyComparisonInputs(), brief: 'Synthetic motion', references: ['asset:reference'], model: 'gpt-6.1-sol', thinking: 'high' }, groups: [emptyComparisonGroup(), { ...emptyComparisonGroup(), briefMode: 'replace', brief: 'Deliberately omit completion' }] };
  const mockProvider = `{name="Synthetic headless acceptance",base_url="http://127.0.0.1:${(provider.address() as { port: number }).port}/v1",wire_api="responses",requires_openai_auth=false,supports_websockets=false,request_max_retries=0,stream_max_retries=0}`;
  const result = await headlessComparison({ definition, assets: { reference: 'reference.png' }, baseDirectory: root, output, home: path.join(root, 'profile'), provider: mockProvider });
  if (failure) throw failure;
  assert.equal(result.outcome.failed, 1); assert.equal(inspected, 8);
  const reportText = await readFile(path.join(output, 'results.json'), 'utf8'), report = JSON.parse(reportText);
  assert.equal(report.outcome.inference, 'synthetic'); assert.equal(report.outcome.runs.length, 9);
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
  assert.equal(report.outcome.cost, null); assert.equal(report.outcome.usage, null);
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
  await assert.rejects(headlessComparison({ definition: { ...definition, shared: { ...definition.shared, references: [], model: 'not-a-real-model' } }, output: invalidOutput, home: path.join(root, 'profile'), provider: mockProvider }), /Unsupported model/);
  const invalid = JSON.parse(await readFile(path.join(invalidOutput, 'batch.json'), 'utf8'));
  assert.ok(invalid.runs.every((run: any) => run.status === 'cancelled' && !run.execution));
  if (process.env.EDDY_HEADLESS_CHECK_RECEIPT) await writeFile(process.env.EDDY_HEADLESS_CHECK_RECEIPT, reportText);
  console.log('PASS: headless production build, nine isolated CLI processes, eight real compiler/PNG/completions plus retained failure, measured outcomes, blind rendered samples, artifact retention/reopen, loopback boundary, unsupported-model cancellation and no overwritten evidence. No inference performed.');
} finally {
  provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve));
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
