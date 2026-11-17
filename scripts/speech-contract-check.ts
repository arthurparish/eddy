import assert from 'node:assert/strict';
import { transcriptionParameters, groupSpeech, speechEngine, timedSpeech } from '../src/shared/speechTranscription';
import { build } from 'esbuild';
import { mapMediaCue } from '../src/shared/mediaCues';
import { syntheticDocument } from '../tests/synthetic';
import { makeBase } from '../src/editor/document';

const module = await build({ entryPoints: ['sites-worker/speechTranscription.ts'], bundle: true, write: false, format: 'esm', platform: 'node', plugins: [{ name: 'agent-resources', setup(p) { p.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'resources', namespace: 'test' })); p.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const contract="",documentTypes="",documentDeclarations=[];' })); } }] });
const { validateTranscription } = await import('data:text/javascript;base64,' + Buffer.from(module.outputFiles[0].text).toString('base64'));

assert.equal(transcriptionParameters({}).detail, 'words');
for (const input of [{ startSeconds: NaN }, { startSeconds: -1 }, { endSeconds: 121 }, { startSeconds: 2, endSeconds: 1 }, { language: 'English' }, { detail: 'fake' }, { detail: ['words'] }]) assert.throws(() => transcriptionParameters(input), /Invalid/);
const words = [{ text: 'Hello.', startSeconds: .2, endSeconds: .6 }, { text: 'Custom', startSeconds: 1.3, endSeconds: 1.7 }, { text: 'collection.', startSeconds: 1.7, endSeconds: 2.3 }];
const silenceRegions = [{ startSeconds: .65, endSeconds: 1.2 }], grouped = groupSpeech(words, silenceRegions);
assert.equal(grouped.sentences.length, 2); assert.equal(grouped.spokenRegions.length, 2); assert.equal(grouped.silenceSeparatedRegions.length, 2);
for (const text of ['[Music]', '♪', '[static]', '(phone ringing)']) assert.deepEqual(timedSpeech({ text, chunks: [{ text, timestamp: [null, null] }] }, 0, 2), { transcript: '', words: [], incompleteTiming: false });
const partial = timedSpeech({ text: 'Hello world.', chunks: [{ text: 'Hello', timestamp: [0, .4] }, { text: 'world.', timestamp: [.4, null] }] }, 3, 5);
assert.equal(partial.transcript, 'Hello world.'); assert.equal(partial.incompleteTiming, true); assert.equal(partial.words.length, 1); assert.equal(partial.words[0].startSeconds, 3);
const payload = { asset: { id: 'fixture', url: '/fixture.mp4', identity: 'etag', size: 100 }, parameters: transcriptionParameters({}) };
const value = { status: 'ok', transcript: 'Hello. Custom collection.', ...grouped, words, silenceRegions, asset: { ...payload.asset, sha256: 'a'.repeat(64) }, durationSeconds: 3,
  language: { code: 'en', detected: false }, provenance: { engine: speechEngine, parameters: payload.parameters, sourceRange: { startSeconds: 0, endSeconds: 3 }, completedRanges: [{ startSeconds: 0, endSeconds: 3 }], mediaUploadedToProvider: false, wordTiming: 'estimated-attention-alignment' }, limitations: [], failure: null };
assert.equal(validateTranscription(value, payload), value);
assert.throws(() => validateTranscription({ ...value, status: 'no-speech', transcript: '', words: [], segments: [] }, payload), /invalid/);
for (const change of [{ words: [{ ...words[0], confidence: .9 }] }, { words: [{ ...words[0], endSeconds: 4 }] }, { status: 'no-speech' }, { asset: { ...value.asset, identity: 'wrong' } }, { provenance: { ...value.provenance, mediaUploadedToProvider: true } }]) assert.throws(() => validateTranscription({ ...value, ...change }, payload), /invalid/);
for (const fps of [24, 25, 30, 60]) {
  const doc = syntheticDocument('speech-mapping'); doc.fps = fps; doc.duration = 10 * fps;
  doc.elements = [{ id: 'gate', name: 'Gate', kind: 'group', parentId: null, visible: true, locked: false, inFrame: fps, outFrame: 4 * fps, base: makeBase(), tracks: [] },
    { id: 'clip', name: 'Video', kind: 'video', parentId: 'gate', visible: true, locked: false, inFrame: Math.floor(fps / 2), outFrame: 6 * fps, base: makeBase(), tracks: [], videoAppearance: { src: '/fixture.mp4', fit: 'cover', radius: 0, sourceStartFrame: 2 * fps } }];
  const mapped = mapMediaCue(doc, 'clip', 3.14);
  assert.equal(mapped.compositionFrame, Math.round(3.14 * fps) - 2 * fps + Math.floor(fps / 2)); assert.ok(mapped.active);
  assert.equal(mapMediaCue(doc, 'clip', 1).active, false); assert.equal(mapMediaCue(doc, 'clip', 6).active, false);
}
console.log('PASS speech parameters, grouping, provenance/word trust boundary and canonical offset/trim/parent mapping at 24/25/30/60 fps.');
