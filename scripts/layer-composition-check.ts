import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { completeWebRendererLayers } from './web-renderer-source';
import { exec } from './video-fixture';

const source = await readFile(new URL(import.meta.resolve('@remotion/web-renderer')), 'utf8');
assert.throws(() => completeWebRendererLayers(''), /seam changed/);
assert.throws(() => completeWebRendererLayers(completeWebRendererLayers(source)), /seam changed/);

const cases = ['opacity-overlap', 'opacity-nested', 'opacity-child', 'parent-blur-seam', 'nested-blur',
  'parent-blur-child-glow', 'parent-glow-opacity', 'fill-border-blur', 'nested-transform', 'lifecycle-animation'];
const output = '.cache/layer-composition-check';
await exec(process.execPath, ['--import', 'tsx', 'scripts/compositor-parity.ts',
  `--cases=${cases.join(',')}`, `--output=${output}`, '--no-mp4', '--no-instrument'], { windowsHide: true });
const report = JSON.parse(await readFile(`${output}/metrics.json`, 'utf8'));
assert.deepEqual(report.results.map((result: { id: string }) => result.id), cases);
for (const result of report.results) {
  assert.equal(result.classification, 'PASS', result.id);
  if (result.id === 'lifecycle-animation') {
    for (const sample of result.samples) {
      for (const rgba of [sample.lifecycle.preview, sample.lifecycle.still]) {
        assert.ok(Math.abs(rgba[3] - sample.lifecycle.expectedAlpha) <= 3, 'Completed animated layer alpha');
      }
    }
  }
}
console.log('PASS completed-layer RGB/alpha, blur/glow order, fill/border, fractional transforms, animated opacity/lifecycle and dependency seam guards');
