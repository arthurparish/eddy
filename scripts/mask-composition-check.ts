import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { completeWebRendererLayers } from './web-renderer-source';
import { exec, ffmpeg } from './video-fixture';

const source = await readFile(new URL(import.meta.resolve('@remotion/web-renderer')), 'utf8');
assert.throws(() => completeWebRendererLayers(source.replace('const drawPrecomposedCanvas = () => {', 'const changedMerge = () => {')), /seam changed/);
assert.throws(() => completeWebRendererLayers(source.replace('const posMatch = remaining.match', 'const changedPosition = remaining.match')), /seam changed/);

await exec(process.execPath, ['--import', 'tsx', 'scripts/compositor-parity.ts',
  '--cases=mask-linear,mask-linear-inverse,mask-opacity,mask-parent-opacity,mask-blur,mask-scale,mask-rotate,mask-transformed',
  '--output=.cache/mask-composition-check', '--no-mp4'], { windowsHide: true });

const output = '.cache/mask-composition-stress';
try {
  await exec(process.execPath, ['--import', 'tsx', 'scripts/compositor-parity.ts',
    '--mask-regressions', `--output=${output}`, '--no-mp4'], { windowsHide: true });
} catch (error) {
  assert.equal((error as { code: number }).code, 2, String(error));
}
const report = JSON.parse(await readFile(`${output}/metrics.json`, 'utf8'));
assert.deepEqual(report.results.map((result: { id: string }) => result.id), ['mask-nested-rotate', 'mask-skew-inverse',
  'mask-entering-viewport', 'mask-large-scale', 'mask-tiny-scale', 'mask-child-parent-effects', 'mask-glow']);
const edgeResiduals = ['mask-nested-rotate', 'mask-skew-inverse', 'mask-glow'];
for (const result of report.results) {
  if (!edgeResiduals.includes(result.id)) assert.equal(result.classification, 'PASS', result.id);
  else assert.ok(result.failures.every((failure: string) => /native\/still differs$/.test(failure)), 'Only lossless edge residuals');
  const sample = result.samples[0];
  const pixels = async (name: string) => (await exec(ffmpeg, ['-v', 'error', '-i', `${output}/${result.id}/${name}-4-alpha.png`,
    '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { encoding: 'buffer', maxBuffer: 1_000_000, windowsHide: true })).stdout as Buffer;
  const native = await pixels('preview'), still = await pixels('still');
  const { inverse: [a, b, c, d, e, f], width, height } = sample.maskSpace;
  for (let y = 0; y < 240; y++) for (let x = 0; x < 320; x++) {
    const localX = a * (x + 0.5) + c * (y + 0.5) + e;
    const localY = b * (x + 0.5) + d * (y + 0.5) + f;
    const edgeDistance = Math.min(Math.abs(localX), Math.abs(localX - width)) / Math.hypot(a, c);
    const otherEdgeDistance = Math.min(Math.abs(localY), Math.abs(localY - height)) / Math.hypot(b, d);
    const index = (y * 320 + x) * 4;
    const error = Math.max(Math.abs(native[index + 3] - still[index + 3]), ...[0, 1, 2].map(channel =>
      Math.abs(native[index + channel] * native[index + 3] / 255 - still[index + channel] * still[index + 3] / 255)));
    // Raw qualification retains its strict FAIL; this gate rules out a lost affine mask interior.
    if (Math.min(edgeDistance, otherEdgeDistance) > 2) assert.ok(error <= 2, `${result.id} away from local edges`);
  }
  if (['mask-large-scale', 'mask-tiny-scale'].includes(result.id)) {
    for (const channel of [sample.opaque, sample.transparent]) {
      assert.deepEqual(channel.resources.surfaces.map(({ width, height }: { width: number; height: number }) => [width, height]), [[320, 240], [200, 140]]);
    }
  }
}
console.log('PASS canonical masks, affine interiors, child/parent effects, bounded extreme-scale surfaces and dependency guard; stress edge residuals remain raw qualification failures');
