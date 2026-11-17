import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { openBrowser } from '@remotion/renderer';
import { completeWebRendererLayers } from './web-renderer-source';
import { exec, ffmpeg } from './video-fixture';

const source = await readFile(new URL(import.meta.resolve('@remotion/web-renderer')), 'utf8');
assert.throws(() => completeWebRendererLayers(source.replace('ctx.clip(path2d, parsed.fillRule);', 'ctx.fill(path2d);')), /clip seam changed/);

const cases = ['clip-rect', 'clip-ellipse', 'clip-inverted', 'clip-blur', 'clip-rotate', 'clip-transformed'];
const output = '.cache/clip-composition-check';
await exec(process.execPath, ['--import', 'tsx', 'scripts/compositor-parity.ts',
  `--cases=${cases.join(',')}`, `--output=${output}`, '--no-mp4', '--no-instrument'], { windowsHide: true });
const report = JSON.parse(await readFile(`${output}/metrics.json`, 'utf8'));
assert.deepEqual(report.results.map((result: { id: string }) => result.id), cases);
for (const result of report.results) assert.equal(result.classification, 'PASS', result.id);

const pixels = async (file: string) => (await exec(ffmpeg, ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
  { encoding: 'buffer', maxBuffer: 1_000_000, windowsHide: true })).stdout as Buffer;
const browser = await openBrowser('chrome', { logLevel: 'error' });
try {
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  const client = page._client();
  await client.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 480, deviceScaleFactor: 1, mobile: false });
  await client.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  for (const id of cases.slice(4)) {
    // This inset contains the full white blur plateau; an equivalent native rectangle isolates clip coverage.
    const nested = id === 'clip-transformed';
    const child = `<div style="position:absolute;left:70px;top:60px;width:140px;height:100px;background:white;transform:rotateX(0deg) rotateY(0deg) rotateZ(12deg) scale(${nested ? 0.8 : 1});transform-style:preserve-3d;opacity:${nested ? 0.5 : 1}"></div>`;
    const html = `<body style="margin:0;background:transparent">${nested ? `<div style="position:absolute;left:21px;top:13px;width:280px;height:180px;transform:rotateX(0deg) rotateY(0deg) rotateZ(0deg) scale(.85);transform-style:preserve-3d;opacity:.5">${child}</div>` : child}</body>`;
    await page.goto({ url: 'data:text/html,' + encodeURIComponent(html), timeout: 20000 });
    await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const shot = await client.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 320, height: 240, scale: 1 } });
    const file = `${output}/${id}/equivalent-native.png`;
    await writeFile(file, Buffer.from(shot.value.data, 'base64'));
    const expected = await pixels(file), actual = await pixels(`${output}/${id}/still-4-alpha.png`);
    assert.equal(actual.length, expected.length);
    const alphaErrors = [], rgbErrors = [];
    for (let i = 0; i < actual.length; i += 4) {
      alphaErrors.push(Math.abs(actual[i + 3] - expected[i + 3]));
      for (let c = 0; c < 3; c++) rgbErrors.push(Math.abs(actual[i + c] * actual[i + 3] / 255 - expected[i + c] * expected[i + 3] / 255));
    }
    const metrics = [];
    for (const errors of [alphaErrors, rgbErrors]) {
      errors.sort((a, b) => a - b);
      const mean = errors.reduce((sum, error) => sum + error, 0) / errors.length;
      const p99 = errors[Math.floor(errors.length * 0.99)], max = errors.at(-1)!;
      assert.ok(mean <= 0.75 && p99 <= 4 && max <= 8, `${id} independent equivalent`);
      metrics.push({ mean, p99, max });
    }
    await writeFile(`${output}/${id}/equivalent-metrics.json`, JSON.stringify({ alpha: metrics[0], rgb: metrics[1] }, null, 2));
  }
} finally { await browser.close({ silent: true }); }
console.log('PASS ellipse/path/inset/blur and rotated/nested clip parity against canonical and independent native equivalents');
