import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { blankDocument } from '../src/shared/compositionSession';
import { validateDocument } from '../src/shared/documentValidation';
import { makeBase, addEffect, authorTransition, effectProperty, makeTransition, resolveProperty, reorderEffect, removeEffect, type CompositionDocument } from '../src/editor/document';
import { mapMediaCue, makeCue } from '../src/shared/mediaCues';
import { mediaEffectsCases, scoreMediaEffectSelection } from './media-effects-agent-case';
import type { Observation } from './capability-selection-cases';

const results = [];
for (const fps of [24, 25, 30, 60]) {
  let document: CompositionDocument = { ...blankDocument('offset-effect', 'Offset effect'), fps, duration: 10 * fps, elements: [
    { id: 'g', name: 'Gate', kind: 'group', parentId: null, visible: true, locked: false, inFrame: 2 * fps, outFrame: 4 * fps, base: makeBase(), tracks: [] },
    { id: 'v', name: 'Trimmed Video', kind: 'video', parentId: 'g', visible: true, locked: false, inFrame: fps, outFrame: 5 * fps, base: makeBase(), tracks: [], videoAppearance: { src: '/source.mp4', fit: 'cover', radius: 0, sourceStartFrame: 2 * fps } },
    { id: 's', name: 'Editable treatment', kind: 'shape', parentId: 'g', visible: true, locked: false, inFrame: fps, outFrame: 5 * fps, base: makeBase(), tracks: [], shapeAppearance: { fill: '#646464', borderColor: 'none', borderWidth: 0, radius: 0 } },
  ] };
  const cue = makeCue('audio-onset', 3.14, 1, .9), mapping = mapMediaCue(document, 'v', cue.sourceTimeSeconds), frame = mapping.compositionFrame;
  assert.ok(mapping.active); assert.equal(frame, Math.round(3.14 * fps) - fps);
  assert.equal(mapMediaCue(document, 'v', 1).active, false, 'Source trim excludes early cues');
  assert.equal(mapMediaCue(document, 'v', 5).active, false, 'Parent outFrame remains an exclusive activity gate');
  document = addEffect(document, 's', { id: 'response', type: 'brightness', enabled: true, multiplier: 1 });
  const property = effectProperty('response', 'multiplier');
  document = authorTransition(document, 's', property, makeTransition('rise', frame - 2, frame, 1, 2));
  document = authorTransition(document, 's', property, makeTransition('settle', frame, frame + 4, 2, 1));
  validateDocument(document);
  const target = document.elements[2];
  assert.ok(Math.abs(resolveProperty(target, property, frame) - 2) < 1e-9);
  assert.equal(resolveProperty(target, property, Math.round(cue.sourceTimeSeconds * fps)), 1, 'Raw source frame must not trigger the effect');
  const reload = JSON.parse(JSON.stringify(document)); validateDocument(reload); assert.deepEqual(reload, document);
  assert.deepEqual(reorderEffect(document, 's', 'response', 0).elements[2].tracks, target.tracks);
  assert.equal(removeEffect(document, 's', 'response').elements[2].tracks.length, 0);
  const candidates = [cue, makeCue('scene-cut', 4.2, 1, .9), makeCue('audio-onset', 5, 1, .9)];
  const observation: Observation = { document, assetUrl: '/source.mp4', agentExitCode: 0, completed: true,
    events: [{ event: 'build-success' }], toolCalls: [
      { name: 'eddy_query_capabilities', arguments: { query: 'effects, media-timing-analysis' }, result: [{ id: 'effects' }, { id: 'media-timing-analysis' }] },
      { name: 'eddy_analyze_media', arguments: {}, result: { cues: candidates } },
      { name: 'eddy_map_media_cues', arguments: { sourceTimes: [cue.sourceTimeSeconds] }, result: { mappings: [mapping] } },
      { name: 'eddy_preview_contact_sheet', arguments: { frames: [frame - 2, frame, frame + 4] }, imageCount: 3 },
    ] as Observation['toolCalls'] };
  assert.equal(scoreMediaEffectSelection(observation, [document, reload]).pass, true);
  for (const removed of ['eddy_analyze_media', 'eddy_map_media_cues', 'eddy_query_capabilities', 'eddy_preview_contact_sheet'])
    assert.equal(scoreMediaEffectSelection({ ...observation, toolCalls: observation.toolCalls.filter(c => c.name !== removed) }, [document]).pass, false, removed);
  const rawTiming = structuredClone(document); rawTiming.elements[2].tracks.forEach(track => track.segments.forEach(s => { s.start += fps; s.end += fps; }));
  assert.equal(scoreMediaEffectSelection({ ...observation, document: rawTiming }, [rawTiming]).pass, false, 'Reject raw-source-frame authoring');
  const renamed = structuredClone(document); renamed.elements[2].effects![0].id = 'renamed';
  assert.equal(scoreMediaEffectSelection(observation, [document, renamed]).pass, false, 'Reject unstable IDs');
  assert.equal(scoreMediaEffectSelection({ ...observation, document: { ...document, sync: {} } as CompositionDocument }, [document]).pass, false);
  const onlySelected = observation.toolCalls.map(c => c.name === 'eddy_analyze_media' ? { ...c, result: { cues: [cue] } } : c);
  assert.equal(scoreMediaEffectSelection({ ...observation, toolCalls: onlySelected }, [document]).pass, false, 'Reject mechanical use of every cue');
  results.push({ fps, cue, mapping, rawSourceFrame: Math.round(cue.sourceTimeSeconds * fps), effect: target.effects![0], property, document, pass: true });
}
assert.ok(!/\d/.test(mediaEffectsCases[0].request));
const output = path.resolve(process.argv.find(a => a.startsWith('--output='))?.slice(9) ?? '../output/brief-20-integrated-effects-media-sync');
await mkdir(output, { recursive: true });
await writeFile(path.join(output, 'timing-effect-mapping.json'), JSON.stringify({ pass: true, cases: results, scorerControls: true, meaning: 'Deterministic integration and evaluator controls; real-agent evidence is recorded separately.' }, null, 2) + '\n');
console.log('PASS offset/trim + typed effect at 24/25/30/60 fps, ordinary tracks, stable IDs, parent gates, portability and qualification scoring controls');
