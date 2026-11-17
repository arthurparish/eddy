import assert from 'node:assert/strict';
import { scaleDocument, imageFillDocument, fixturePng } from '../tests/consolidation-fixtures';
import { sourceForDocument, validateSourceFiles } from '../src/shared/compositionSession';
import { validateDocument } from '../src/shared/documentValidation';
import { packAssets, unpackAssets } from '../src/editor/portableAssets';
import { documentAssets } from '../src/shared/documentAssets';
import { assertWebRenderSupported } from '../src/shared/webRenderSupport';
import { ProjectStore } from '../sites-worker/projectStore';

const failures: string[] = [];
async function check(name: string, test: () => unknown | Promise<unknown>) {
  try { await test(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error}`); }
}
await check('F06 saved document fits its source round trip', () => {
  const document = scaleDocument(1200); validateDocument(document);
  const files = validateSourceFiles(sourceForDocument(document));
  assert.deepEqual(JSON.parse(files['baseline.json']), document);
});
await check('F12 non-group parent rejected', () => {
  const document = scaleDocument(2); document.elements[1].parentId = document.elements[0].id;
  assert.throws(() => validateDocument(document));
});
await check('F04 shape fill checked for project ownership', async () => {
  const document = imageFillDocument(); document.id = 'different-project';
  const store = new ProjectStore(new Proxy({} as any, { get() { throw new Error('Unexpected database access'); } }), {} as any, 'owner');
  await assert.rejects(store.verifyAssetReferences(document), /Upload each media/);
});
await check('F04 shape fill packaged and remapped', async () => {
  const document = imageFillDocument(), source = '/api/projects/consolidation/assets/image';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(Buffer.from(fixturePng, 'base64'), { headers: { 'Content-Type': 'image/png' } });
  // The existing portable encoder uses the browser FileReader contract.
  const originalReader = globalThis.FileReader;
  globalThis.FileReader = class { result = ''; onload?: () => void; onerror?: () => void;
    readAsDataURL(blob: Blob) { void blob.arrayBuffer().then(bytes => { this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`; this.onload?.(); }); }
  } as unknown as typeof FileReader;
  try {
    const assets = await packAssets(document); assert.equal(assets.length, 1); assert.equal(assets[0].src, source);
    const imported = await unpackAssets(document, assets, async () => '/api/projects/new/assets/copied');
    assert.match(imported.elements[0].shapeAppearance!.fill, /\/new\/assets\/copied/);
    assert.match(document.elements[0].shapeAppearance!.fill, /\/consolidation\/assets\/image/);
  } finally { globalThis.fetch = originalFetch; globalThis.FileReader = originalReader; }
});
await check('F04 masks and alternate fills share reference accounting', () => {
  const document = imageFillDocument(), appearance = document.elements[0].shapeAppearance!;
  appearance.maskImage = 'url("/api/projects/consolidation/assets/mask")';
  appearance.fillTo = 'url("/api/projects/consolidation/assets/second") center / 100% 100% no-repeat';
  assert.equal(documentAssets(document).length, 3);
  for (const asset of documentAssets(document)) asset.replace(asset.src.replace('/consolidation/', '/new/'));
  assert.equal(documentAssets(document).filter(asset => asset.src.includes('/new/')).length, 3);
  appearance.maskImage = 'var(--external-mask)';
  assert.throws(() => documentAssets(document), /Unsupported CSS/);
});
await check('F09 masks and cross-group z-index fail; contained layers remain supported', () => {
  const document = imageFillDocument(); assert.doesNotThrow(() => assertWebRenderSupported(document));
  document.elements[0].shapeAppearance!.maskImage = 'radial-gradient(black, transparent)';
  assert.throws(() => assertWebRenderSupported(document), /mask unsupported/);
  document.elements[0].shapeAppearance!.maskImage = 'none';
  document.elements[0].parentId = 'group'; document.elements[0].zIndex = 4;
  assert.throws(() => assertWebRenderSupported(document), /cross-group z-index/);
  document.elements.push({ ...scaleDocument(1).elements[0], id: 'group', kind: 'group', parentId: null });
  assert.doesNotThrow(() => assertWebRenderSupported(document), 'Root group isolates nested layers.');
  document.elements.push({ ...scaleDocument(1).elements[0], id: 'outer', kind: 'group', parentId: null });
  document.elements[1].parentId = 'outer';
  assert.throws(() => assertWebRenderSupported(document), /cross-group z-index/);
  document.elements[1].zIndex = 0;
  assert.doesNotThrow(() => assertWebRenderSupported(document), 'Explicit parent z-index contains nested overrides.');
});
await check('F06 oversize source rejected at document admission', () => {
  const document = scaleDocument(20); document.elements.forEach(element => { element.text = 'x'.repeat(50_000); });
  assert.throws(() => validateDocument(document), /900 KB/);
});
assert.deepEqual(failures, [], 'Consolidation regressions remain.');
