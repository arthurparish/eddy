import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { blendFixtures } from './blend-fixtures';
import { audioFixtures } from './audio-speech-fixtures';
import { makeAudioAppearance, makeBase, makeLinearMask, makeRadialMask, makeTransition, type CompositionDocument } from '../src/editor/document';
import { getCompositionVisualBounds } from '../src/editor/editorViewModel';
import { isCanvasVisibilityEligible } from '../src/editor/visibility';
import { validateDocument } from '../src/shared/documentValidation';
import { assertWebRenderSupported } from '../src/shared/webRenderSupport';
import { sourceForDocument } from '../src/shared/compositionSession';
import { ProjectStore } from '../sites-worker/projectStore';
// @ts-expect-error Disposable local D1/R2 runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const output = path.resolve(process.argv.find(arg => arg.startsWith('--output='))?.slice(9) ?? '.cache/audio-visual');
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-audio-visual-'));
const runtime = await sitesRuntime(root);
try {
  const fixture = audioFixtures(root), store = new ProjectStore(await runtime.getD1Database('DB'), await runtime.getR2Bucket('BUCKET'), 'isolation');
  const project = await store.create({ ...blendFixtures()[0].document, elements: [] });
  const audio = await store.putAsset(project.document.id, 'isolation.wav', 'audio/wav', (await fixture).wav.buffer.slice(0) as ArrayBuffer);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lxoAAAAASUVORK5CYII=', 'base64');
  const image = await store.putAsset(project.document.id, 'isolation.png', 'image/png', png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer);
  const shape = blendFixtures().find(f => f.id === 'multiply-flat')!.document.elements;
  const polygon = blendFixtures().find(f => f.id === 'normal-polygon')!.document.elements[1];
  const filled = blendFixtures().find(f => f.id === 'normal-filled-path')!.document.elements[1];
  const visual: CompositionDocument = { ...project.document, width: 320, height: 240, duration: 12, background: '#000000', elements: [
    shape[0], { ...shape[1], effects: [{ id: 'light', type: 'brightness', enabled: true, multiplier: .75 }], mask: makeLinearMask(160, 120), tracks: [{ property: 'x', segments: [makeTransition('move', 0, 11, 70, 90)] }] },
    { ...polygon, id: 'polygon', base: makeBase({ x: 10, y: 10, width: 50, height: 50 }), points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }] },
    { ...filled, id: 'filled', base: makeBase({ x: 240, y: 20, width: 60, height: 50 }), segments: [{ type: 'move', x: 0, y: 0 }, { type: 'cubic', c1x: 20, c1y: 0, c2x: 40, c2y: 0, x: 60, y: 0 }, { type: 'line', x: 60, y: 50 }, { type: 'line', x: 0, y: 50 }, { type: 'close' }], mask: makeRadialMask(60, 50) },
    { ...shape[0], id: 'image', kind: 'image', shapeAppearance: undefined, base: makeBase({ x: 250, y: 180, width: 35, height: 35 }), imageAppearance: { src: image.url, fit: 'cover', radius: 0 } },
  ] };
  const document: CompositionDocument = JSON.parse(JSON.stringify({ ...visual, script: { segments: [{ id: 'stable-script', text: 'Independent optional script.', audioSrc: audio.url }] }, elements: [...visual.elements, {
    id: 'sound', name: 'Independent Audio', kind: 'audio', parentId: null, visible: true, locked: false, inFrame: 0, outFrame: 12,
    base: makeBase({ x: 99999, y: -99999, width: 9999, height: 9999 }), tracks: [], audioAppearance: { ...makeAudioAppearance(audio.url), gain: .75, fadeInFrames: 2, fadeOutFrames: 3 },
  }] }));
  validateDocument(document); assertWebRenderSupported(document);
  assert.deepEqual(getCompositionVisualBounds(document), getCompositionVisualBounds(visual));
  assert.deepEqual(getCompositionVisualBounds({ ...document, elements: document.elements.map(e => e.kind === 'audio' ? { ...e, base: makeBase({ x: -12345, y: 67890 }) } : e) }), getCompositionVisualBounds(visual));
  assert.equal(isCanvasVisibilityEligible(document, document.elements.at(-1)!, 4), false);
  assert.deepEqual(JSON.parse(JSON.stringify(document)), document);
  assert.deepEqual(JSON.parse(sourceForDocument(document)['baseline.json']), document);
  await store.save(document.id, project.workspaceRevision, document);
  assert.deepEqual((await store.load(document.id)).document, document);
  const renderable = (doc: CompositionDocument) => ({ ...doc, elements: doc.elements.map(e => e.imageAppearance ? { ...e, imageAppearance: { ...e.imageAppearance, src: '/image.png' } } : e) });
  await writeFile(path.join(output, 'documents.json'), JSON.stringify([
    { id: 'integrated-visual-control', expectation: 'Native editable visuals with animation, Effects, linear/radial masks and multiply.', document: renderable(visual), frames: [4, 9], probes: [] },
    { id: 'integrated-audio-script', expectation: 'Identical visual pixels with independent durable Audio and Script.', document: renderable(document), frames: [4, 9], probes: [] },
  ], null, 2));
  await writeFile(path.join(output, 'summary.json'), JSON.stringify({ status: 'PASS', checks: ['Audio contributes no camera geometry; Audio geometry edits leave bounds unchanged', 'Audio excluded from canvas selection', 'JSON and SDK source round trip', 'Durable D1/R2 save/reload'], document }, null, 2));
  console.log('PASS integrated Audio/Script/vector/Image/Effect/mask/blend document: bounds, JSON/source and durable reload.');
} finally {
  await runtime.dispose(); assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + 'eddy-audio-visual-')); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
