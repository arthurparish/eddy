import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { speechEngine, transcriptionParameters } from '../src/shared/speechTranscription';
// @ts-expect-error Disposable runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-speech-retry-'));
let runtime: any;
try {
  runtime = await sitesRuntime(path.join(root, 'data'));
  const sdk = await readFile('src/editor/document.ts', 'utf8'), file = path.join(root, 'operations.mjs');
  await build({ entryPoints: ['sites-worker/browserOperations.ts'], outfile: file, bundle: true, format: 'esm', platform: 'node', plugins: [{ name: 'resources', setup(p) {
    p.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'resources', namespace: 'test' }));
    p.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `export const contract="",documentTypes=${JSON.stringify(sdk)},documentDeclarations=[];` }));
  } }] });
  const { BrowserOperations } = await import(pathToFileURL(file).href);
  const response = await runtime.dispatchFetch('http://local/api/composition/sessions', { method: 'POST', headers: { Origin: 'http://local', 'Content-Type': 'application/json', 'oai-authenticated-user-email': 'alice@example.test' }, body: JSON.stringify({ title: 'Speech retry', request: 'Disposable failed-receipt recovery' }) });
  const session = await response.json(); assert.ok(response.ok, JSON.stringify(session));
  const claim = await runtime.dispatchFetch(`http://local/api/composition/sessions/${session.id}/claim`, { method: 'POST', headers: { Origin: 'http://local', 'Content-Type': 'application/json', 'oai-authenticated-user-email': 'alice@example.test' }, body: JSON.stringify({ claimRequestId: 'a'.repeat(64) }) }); assert.ok(claim.ok, await claim.text());
  const db = await runtime.getD1Database('DB'), bucket = await runtime.getR2Bucket('BUCKET'), ops = new BrowserOperations(db, bucket, 'alice');
  const payload = { task: 'transcribe', asset: { id: 'fixture', url: '/fixture.mp4', identity: 'synthetic', size: 100 }, parameters: transcriptionParameters({}), engine: speechEngine };
  let id = await ops.create(session.id, 'analyze', payload); const ids = [id];
  // Inject only outcome statuses to test receipt recovery; this is not a transcription-quality provider.
  for (const status of ['provider-unavailable', 'failed', 'partial']) {
    await db.prepare("UPDATE browser_operations SET status='done', result=? WHERE id=?").bind(JSON.stringify({ analysis: { status }, releaseAfter: Date.now() + 86400000 }), id).run();
    const fresh = await ops.create(session.id, 'analyze', payload); assert.notEqual(fresh, id); id = fresh; ids.push(id);
    assert.equal(await ops.create(session.id, 'analyze', payload), id, 'Pending retry remains idempotent');
  }
  await db.prepare("UPDATE browser_operations SET status='done', result=? WHERE id=?").bind(JSON.stringify({ analysis: { status: 'ok' }, releaseAfter: Date.now() + 86400000 }), id).run();
  assert.equal(await ops.create(session.id, 'analyze', payload), id, 'Successful identical request retains its receipt');
  assert.equal(new Set(ids).size, 4);
  console.log('PASS speech provider-outage/failure/partial recovery and pending/success retry idempotency on disposable D1/R2');
} finally {
  await runtime?.dispose(); assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + 'eddy-speech-retry-')); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
