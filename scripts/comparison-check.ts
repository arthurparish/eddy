import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { comparisonSplit, emptyComparisonInputs, emptyComparisonGroup, resolveComparisonInputs } from '../src/shared/comparison';
import { syntheticDocument } from '../tests/synthetic';
// @ts-expect-error Shared disposable runtime.
import { sitesRuntime } from './sites-runtime.mjs';
// @ts-expect-error Standalone Node runner implementation.
import { claudeCode } from './comparison-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-comparison-check-'));
const runtime = await sitesRuntime(path.join(root, 'site'));
const origin = 'https://eddy.test';
const request = (route: string, data?: unknown, owner = 'alice') => runtime.dispatchFetch(origin + route, { method: data === undefined ? 'GET' : 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'oai-authenticated-user-email': `${owner}@example.test` }, body: data === undefined ? undefined : JSON.stringify(data) });
const runner = (route: string, token: string, data?: unknown) => runtime.dispatchFetch(origin + route, { method: data === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
const ok = async (response: any) => { const value = await response.json(); assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`); return value; };
const tool = (id: string, token: string, name: string, args = {}) => runner(`/api/comparison-run/${id}/tool`, token, { name, arguments: args });
try {
  assert.deepEqual(comparisonSplit('4 / 5'), [4, 5]); assert.deepEqual(comparisonSplit('9'), [9]); assert.deepEqual(comparisonSplit('3 / 3 / 4'), [3, 3, 4]); assert.deepEqual(comparisonSplit('16'), [16]); assert.deepEqual(comparisonSplit('1'), [1]); assert.equal(comparisonSplit('9 / 8'), null); assert.equal(comparisonSplit('0'), null);
  const shared = { ...emptyComparisonInputs(), brief: 'Shared brief', context: 'Shared context', references: ['/api/projects/shared/assets/reference'], model: 'gpt-6.1-sol', thinking: 'high' };
  const group = { ...emptyComparisonGroup(), briefMode: 'append' as const, brief: 'Additional instruction', contextMode: 'none' as const, model: 'gpt-6-sol' };
  assert.deepEqual(resolveComparisonInputs(shared, group), { brief: 'Shared brief\n\nAdditional instruction', context: '', references: shared.references, model: 'gpt-6-sol', thinking: 'high' });
  const normal = await ok(await request('/api/projects', { document: syntheticDocument('unrelated-PRIVATE-COMPOSITION') }));
  const requestId = crypto.randomUUID();
  const drafts = await Promise.all([request('/api/comparisons', { requestId, name: 'Nine-way test' }), request('/api/comparisons', { requestId, name: 'Nine-way test' })].map(async response => ok(await response)));
  assert.equal(drafts[0].id, drafts[1].id);
  const draft = drafts[0], png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAFklEQVR4nGP4TyFgGDVg1IBRA4aLAQBdePwur/3haQAAAABJRU5ErkJggg==', 'base64');
  const asset = await ok(await runtime.dispatchFetch(`${origin}/api/comparisons/${draft.id}/assets`, { method: 'POST', headers: { Origin: origin, 'oai-authenticated-user-email': 'alice@example.test', 'Content-Type': 'image/png', 'X-Filename': 'test%20reference.png' }, body: png }));
  const definition = { name: 'Nine-way test', split: [4, 5], shared: { ...shared, references: [asset.url] }, groups: [emptyComparisonGroup(), { ...emptyComparisonGroup(), briefMode: 'replace', brief: 'Group B only', contextMode: 'none', referencesMode: 'none' }] };
  const preparation = await Promise.all([request(`/api/comparisons/${draft.id}/prepare`, definition), request(`/api/comparisons/${draft.id}/prepare`, definition)]);
  assert.ok(preparation.some(response => response.status === 200)); assert.ok(preparation.every(response => [200, 409].includes(response.status)));
  const batch = await ok(await request(`/api/comparisons/${draft.id}`)); assert.equal(batch.state, 'ready'); assert.equal(batch.runs.length, 9);
  assert.equal(new Set(batch.runs.map((run: any) => run.project_id)).size, 9); assert.equal(new Set(batch.runs.map((run: any) => run.session_id)).size, 9);
  assert.equal((await ok(await request('/api/projects'))).items.length, 1, 'All nine runs and reference staging stay out of the editing library.');
  assert.equal((await request(`/api/comparisons/${batch.id}`, undefined, 'bob')).status, 404);
  assert.equal((await request(`/api/comparisons/${batch.id}/prepare`, { ...definition, name: 'Mutated frozen input' })).status, 409);
  assert.equal((await request(`/api/comparisons/${batch.id}/assets`, {})).status, 409);
  const grant = await ok(await request(`/api/comparisons/${batch.id}/runner`, {}));
  const manifest = await ok(await runner(`/api/comparison-runner/${batch.id}/manifest`, grant.token));
  assert.equal(manifest.runs.length, 9); assert.ok(!JSON.stringify(manifest).includes('Shared brief'));
  const first = manifest.runs[0], second = manifest.runs[1];
  assert.equal((await runner(`/api/comparison-run/${second.id}/start`, first.token, { model: 'gpt-6.1-sol', thinking: 'high', runtime: 'synthetic' })).status, 401);
  assert.equal((await runner(`/api/comparison-runner/${batch.id}/manifest`, first.token)).status, 401);
  assert.equal((await tool(first.id, first.token, 'eddy_read_context')).status, 409);
  assert.equal((await runner(`/api/comparison-run/${first.id}/start`, first.token, { model: 'gpt-6.1-sol', thinking: 'low', runtime: 'synthetic' })).status, 409);
  const starts = await Promise.all([runner(`/api/comparison-run/${first.id}/start`, first.token, { model: 'gpt-6.1-sol', thinking: 'high', runtime: 'synthetic' }), runner(`/api/comparison-run/${first.id}/start`, first.token, { model: 'gpt-6.1-sol', thinking: 'high', runtime: 'synthetic' })]);
  assert.deepEqual(starts.map(response => response.status).sort(), [200, 409]);
  assert.equal((await request(`/api/comparisons/${batch.id}/runner`, {})).status, 409);
  for (const run of manifest.runs) {
    if (run.id !== first.id) await ok(await runner(`/api/comparison-run/${run.id}/start`, run.token, { model: 'gpt-6.1-sol', thinking: 'high', runtime: 'synthetic' }));
    const packet = await ok(await tool(run.id, run.token, 'eddy_read_context')), text = packet.result.content[0].text, context = JSON.parse(text);
    const visible = batch.runs.find((row: any) => row.id === run.id);
    assert.equal(context.session.projectId, visible.project_id);
    assert.equal(context.session.request, visible.group_index ? 'Group B only' : 'Shared brief');
    assert.equal(context.session.projectBrief, visible.group_index ? null : 'Shared context');
    for (const excluded of [batch.id, normal.document.id, grant.token, second.token, 'unrelated-PRIVATE-COMPOSITION']) assert.ok(!text.includes(excluded));
    assert.ok(!context.tools.includes('eddy.list_projects'));
    const assets = JSON.parse((await ok(await tool(run.id, run.token, 'eddy_list_assets'))).result.content[0].text);
    assert.equal(assets.length, visible.group_index ? 0 : 1);
    if (assets.length) {
      assert.ok(assets[0].url.includes(visible.project_id)); assert.notEqual(assets[0].url, asset.url);
      const image = await ok(await tool(run.id, run.token, 'eddy_reference_image', { assetId: assets[0].id })); assert.equal(image.result.content[0].data, png.toString('base64'));
    }
    assert.equal((await tool(run.id, run.token, 'eddy_list_projects')).status, 400);
    assert.equal((await tool(run.id, run.token, 'eddy_read_context', { sessionId: first.sessionId })).status, 400);
    assert.equal((await tool(run.id, run.token, 'eddy_reference_image', { assetId: asset.id })).status, 404);
  }
  console.log('PASS: nine independent inputs/assets, ownership, scoped tools, duplicate preparation/launch and immutable settings.');
  if (!process.argv.includes('--skip-runtime')) {
    const described = await claudeCode.describe().catch(() => null);
    if (!described) console.log('SKIP: Claude Code not found; set EDDY_COMPARISON_CLAUDE to qualify the default adapter.');
    else {
      const proof = await claudeCode.qualify({ tools: manifest.tools, model: 'claude-opus-5-5', thinking: 'high' }); assert.match(proof, /^[a-f0-9]{64}$/);
      console.log(`PASS: real ${described.runtime} loopback qualification: only assigned tools, no inherited CLAUDE.md/AGENTS.md or host context, applied model/effort, assigned PNG reaches model input. No inference performed.`);
    }
  }
  const db = await runtime.getD1Database('DB');
  assert.equal((await db.prepare('SELECT count(*) n FROM projects').first()).n, 11, 'No duplicate asset containers or run projects.');
  const retained = await db.prepare('SELECT sum(length(cast(inputs AS blob))) n FROM comparison_runs').first();
  assert.ok((await db.prepare("SELECT d1_bytes FROM storage_usage WHERE scope='owner' AND id='alice'").first()).d1_bytes >= retained.n);
  await db.prepare("INSERT INTO storage_limits(scope,id,retained_bytes,evidence) VALUES('owner','alice',0,'Synthetic cancellation under quota')").run();
  await ok(await request(`/api/comparisons/${batch.id}/cancel`, {}));
  const cancelled = await ok(await request(`/api/comparisons/${batch.id}`)); assert.ok(cancelled.runs.every((run: any) => run.status === 'cancelled'));
  assert.equal((await tool(first.id, first.token, 'eddy_read_context')).status, 403);
  assert.equal((await request(`/api/projects/${cancelled.runs[0].project_id}/delete`, { confirmation: cancelled.runs[0].project_id })).status, 409);
  console.log('PASS: retained storage accounting and quota-safe cancellation revoke all nine grants while preserving evidence.');
} finally { await runtime.dispose(); await rm(root, { recursive: true, force: true }); }
