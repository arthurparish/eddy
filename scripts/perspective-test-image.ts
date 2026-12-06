import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

/** Flat artwork for the perspective checks: `--image=<png>` if given, else a generated 320×240 checker with gradients. */
export async function perspectiveTestImage(): Promise<Buffer> {
  const supplied = process.argv.find(arg => arg.startsWith('--image='))?.slice(8);
  if (supplied) return readFile(supplied);
  const width = 320, height = 240, pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 3;
    pixels[i] = ((x >> 5) + (y >> 5)) % 2 ? 230 : 40;
    pixels[i + 1] = Math.round(x * 255 / (width - 1));
    pixels[i + 2] = Math.round(y * 255 / (height - 1));
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
}
