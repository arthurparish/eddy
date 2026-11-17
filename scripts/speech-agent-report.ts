import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { scoreSpeechSelection } from './speech-agent-cases';
import { validateDocument } from '../src/shared/documentValidation';

const output = path.resolve(process.argv.find(a => a.startsWith('--output='))?.slice(9) ?? '../output/brief-30-speech-transcription');
const matrix = JSON.parse(await readFile(path.join(output, 'agent-runs/qualification-matrix.json'), 'utf8'));
const sdk = await readFile('src/editor/document.ts', 'utf8');
const results = [];
for (const run of matrix) {
  const files = { ...run.source.at(-1).files, 'sdk/document.ts': sdk };
  const compiled = await build({ entryPoints: ['project.ts'], bundle: true, write: false, format: 'esm', platform: 'browser', plugins: [{ name: 'retained-source', setup(p) {
    p.onResolve({ filter: /.*/ }, args => {
      const name = path.posix.normalize(path.posix.join(args.importer ? path.posix.dirname(args.importer) : '.', args.path));
      const file = [name, name + '.ts', name + '.json'].find(f => f in files);
      if (!file) throw new Error('Unsupported retained source import ' + args.path);
      return { path: file, namespace: 'retained' };
    });
    p.onLoad({ filter: /.*/, namespace: 'retained' }, args => ({ contents: files[args.path], loader: args.path.endsWith('.json') ? 'json' : 'ts' }));
  } }] });
  const module = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
  const document = module.projectDefinition.createDocument(); validateDocument(document);
  const observation = { document, toolCalls: run.toolCalls, events: run.events, assetUrl: run.assetUrl, completed: run.completed, agentExitCode: run.agentExitCode };
  const scored = scoreSpeechSelection(run.id, observation);
  // The evaluator must reject fabricated success without actual transcript, mapping, rendering or editable timing.
  for (const name of ['eddy_transcribe_media', 'eddy_map_media_cues', 'eddy_preview_frame', 'eddy_preview_contact_sheet']) {
    const calls = name.startsWith('eddy_preview') ? run.toolCalls.filter((c: any) => !c.name.startsWith('eddy_preview')) : run.toolCalls.filter((c: any) => c.name !== name);
    assert.equal(scoreSpeechSelection(run.id, { ...observation, toolCalls: calls }).pass, false, 'Missing evidence accepted: ' + name);
  }
  assert.equal(scoreSpeechSelection(run.id, { ...observation, document: { ...document, elements: document.elements.filter((e: any) => e.kind === 'video') } }).pass, false);
  results.push({ ...scored, document, sessionId: run.sessionId, toolCalls: run.toolCalls, rawEvaluator: { pass: run.pass, failures: run.failures } });
}
const summary = { status: 'complete', cases: results.length, pass: results.filter(r => r.pass).length, fail: results.filter(r => !r.pass).length,
  runner: 'Actual independent codex exec sessions over disposable Site MCP and model-visible browser PNGs',
  evaluatorCorrection: 'Feature reveal uses the sentence discussing the collection; word emphasis uses the word. Ordinary parent-group animation and timed editable lifecycle emphasis are valid. The original runner evidence is retained in agent-runs.', runs: results };
await writeFile(path.join(output, 'agent-qualification-summary.json'), JSON.stringify(summary, null, 2) + '\n');
assert.equal(summary.cases, 3); assert.equal(summary.fail, 0, JSON.stringify(results.map(({ id, failures }) => ({ id, failures }))));
console.log('PASS three real speech composing agents; retained-source evaluator and missing-evidence controls');
