import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import type { openBrowser } from '@remotion/renderer';
import path from 'node:path';
import { exec, ffmpeg } from './video-fixture';

const W = 320, H = 240;

// This signature belongs only to the canonical integer-positioned .5-opacity Video.
export function isNativeVideoPaintHistory(warm: Buffer, cold: Buffer, still: Buffer, transparent = true) {
  if ([warm, cold, still].some(image => image.length !== W * H * 4)) return false;
  let edgePixels = 0;
  let rgbEdgePixels = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (Math.abs(cold[i + 3] - still[i + 3]) > 1) return false;
    const edge = y === 164 && x >= 45 && x < 225;
    if (Math.abs(warm[i + 3] - cold[i + 3]) > 8) {
      if (!edge || warm[i + 3] !== 87 || still[i + 3] !== 128) return false;
      edgePixels++;
    }
    let rgbEdge = false;
    for (let c = 0; c < 3; c++) {
      const error = Math.abs(warm[i + c] * warm[i + 3] / 255 - cold[i + c] * cold[i + 3] / 255);
      if (error > 8 && !edge) return false;
      if (transparent && edge && Math.abs(warm[i + c] - cold[i + c]) > 8) return false;
      rgbEdge ||= error > 8;
    }
    if (rgbEdge) rgbEdgePixels++;
  }
  return transparent ? edgePixels === 180 : rgbEdgePixels === 180;
}

/** Framework-free native paint control: no media, Player, or exporter. */
export async function qualifyNativeCanvasPaint(browser: Awaited<ReturnType<typeof openBrowser>>, root: string) {
  await mkdir(root, { recursive: true });
  const html = `<html><body style="margin:0;background:transparent"><script>
const paint=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
window.precursor=async mode=>{
 document.body.innerHTML='<div style="position:absolute;left:40px;top:40px;width:200px;height:140px;background:white"></div>';
 const e=document.body.firstChild;
 if(mode==='rotated-x')e.style.transform='rotateX(12deg)';
 else if(mode==='rotated-2d')e.style.transform='rotate(12deg)';
 else if(mode.includes('rotated'))e.style.transform='rotateX(0deg) rotate(12deg)';
 if(mode==='scaled')e.style.transform='scale(.8)';
 if(mode==='masked-rotated')e.style.maskImage='linear-gradient(to right,#000,transparent)';
 if(mode==='clipped-rotated')e.style.clipPath='inset(20px 30px)';
 await paint();
};
window.target=async(desynchronized,oneToOne)=>{
 document.body.innerHTML='<canvas width="64" height="36" style="position:absolute;left:45px;top:45px;width:180px;height:120px;opacity:.5"></canvas>';
 const e=document.querySelector('canvas');if(oneToOne){e.width=180;e.height=120;}
 const c=e.getContext('2d',{desynchronized});c.fillStyle='white';c.fillRect(0,0,e.width,e.height);await paint();
 return {rect:e.getBoundingClientRect().toJSON(),width:e.width,height:e.height,context:c.getContextAttributes()};
};
</script></body></html>`;
  await writeFile(path.join(root, 'repro.html'), html.replace('</body>', '<script type="module">await window.precursor("rotated-x");await window.target(true,false);</script></body>'));
  const controls = [];
  const images = new Map<string, Buffer>();
  for (const [mode, desynchronized, capturePrecursor, oneToOne] of [
    ['cold', true, false, false], ['ordinary', true, true, false],
    ['rotated', true, true, false], ['rotated-sync', false, true, false],
    ['rotated-x', true, true, false], ['rotated-2d', true, true, false],
    ['scaled', true, true, false], ['masked-rotated', true, true, false],
    ['clipped-rotated', true, true, false], ['rotated-no-capture', true, false, false],
    ['rotated-1to1', true, true, true],
  ] as const) {
    const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
    try {
      const client = page._client();
      await client.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 480, deviceScaleFactor: 1, mobile: false });
      await client.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
      await page.goto({ url: 'data:text/html,' + encodeURIComponent(html), timeout: 20000 });
      const capture = async (name: string) => {
        const shot = await client.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } });
        const file = path.join(root, name + '.png');
        await writeFile(file, Buffer.from(shot.value.data, 'base64'));
        return file;
      };
      if (mode !== 'cold') {
        const precursor = ['rotated-sync', 'rotated-no-capture', 'rotated-1to1'].includes(mode) ? 'rotated' : mode;
        await page.evaluate(`window.precursor(${JSON.stringify(precursor)})`);
        if (capturePrecursor) await capture(mode + '-precursor');
      }
      const dom = await page.evaluate(`window.target(${desynchronized},${oneToOne})`);
      assert.equal(dom.rect.x, 45); assert.equal(dom.rect.y, 45);
      assert.equal(dom.rect.width, 180); assert.equal(dom.rect.height, 120);
      const file = await capture(mode);
      const { stdout } = await exec(ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { encoding: 'buffer', maxBuffer: W * H * 8, windowsHide: true });
      const pixels = stdout as Buffer;
      assert.equal(pixels.length, W * H * 4);
      const sourceOpaque = await page.evaluate(`Array.from(document.querySelector('canvas').getContext('2d').getImageData(0,0,${dom.width},${dom.height}).data).every(v=>v===255)`);
      assert.ok(sourceOpaque, 'White source canvas is opaque at every pixel');
      let maxAlphaError = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const expected = x >= 45 && x < 225 && y >= 45 && y < 165 ? 128 : 0;
        maxAlphaError = Math.max(maxAlphaError, Math.abs(pixels[(y * W + x) * 4 + 3] - expected));
      }
      controls.push({ mode, desynchronized, capturePrecursor, sourceOpaque, dom, maxAlphaError, bottomAlpha: pixels[(164 * W + 100) * 4 + 3] });
      images.set(mode, pixels);
    } finally { await page.close(); }
  }
  const expected = Buffer.alloc(W * H * 4);
  for (let y = 45; y < 165; y++) for (let x = 45; x < 225; x++) {
    const i = (y * W + x) * 4; expected.fill(255, i, i + 3); expected[i + 3] = 128;
  }
  const clean = ['cold', 'ordinary', 'rotated-sync', 'rotated-2d', 'scaled', 'rotated-1to1'];
  const warm = ['rotated', 'rotated-x', 'masked-rotated', 'clipped-rotated', 'rotated-no-capture'];
  const reproduced = controls.filter(c => clean.includes(c.mode)).every(c => c.maxAlphaError <= 1)
    && warm.every(mode => isNativeVideoPaintHistory(images.get(mode)!, images.get('cold')!, expected));
  // Regression for the qualification guard: an exporter error must never be excused.
  const damaged = Buffer.from(expected); damaged[(100 * W + 100) * 4 + 3] = 64;
  assert.equal(isNativeVideoPaintHistory(images.get('rotated')!, images.get('cold')!, damaged), false);
  const wrongInterior = Buffer.from(images.get('rotated')!); wrongInterior[(100 * W + 100) * 4] = 0;
  assert.equal(isNativeVideoPaintHistory(wrongInterior, images.get('cold')!, expected), false);
  const unknownEdge = Buffer.from(images.get('rotated')!); unknownEdge[(164 * W + 100) * 4 + 3] = 86;
  assert.equal(isNativeVideoPaintHistory(unknownEdge, images.get('cold')!, expected), false);
  const wrongEdgeColour = Buffer.from(images.get('rotated')!); wrongEdgeColour[(164 * W + 100) * 4] = 0;
  assert.equal(isNativeVideoPaintHistory(wrongEdgeColour, images.get('cold')!, expected), false);
  assert.equal(isNativeVideoPaintHistory(expected, expected, expected), false);
  const protocol = browser.connection as unknown as { send(method: string): Promise<{ value: any }> };
  const version = (await protocol.send('Browser.getVersion')).value;
  const gpu = (await protocol.send('SystemInfo.getInfo')).value.gpu.auxAttributes;
  const backend = { version, glRenderer: gpu.glRenderer, displayType: gpu.displayType, skiaBackendType: gpu.skiaBackendType };
  const result = { reproduced, backend, controls };
  await writeFile(path.join(root, 'metrics.json'), JSON.stringify(result, null, 2));
  return result;
}
