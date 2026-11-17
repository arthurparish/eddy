import assert from 'node:assert/strict';
import path from 'node:path';
import { openBrowser } from '@remotion/renderer';
import { qualifyNativeCanvasPaint } from './native-canvas-paint';

const root = path.resolve(process.argv.find(arg => arg.startsWith('--output='))?.slice(9) ?? '.cache/native-canvas-paint');
const browser = await openBrowser('chrome', { logLevel: 'error' });
try {
  const result = await qualifyNativeCanvasPaint(browser, root);
  assert.ok(result.reproduced || result.controls.every(control => control.maxAlphaError <= 1), 'Unrecognized native paint error; investigate rather than exempt it');
  console.log(JSON.stringify({ classification: result.reproduced ? 'BROWSER NATIVE PAINT REPRODUCED' : 'PASS — browser condition absent', backend: result.backend, controls: result.controls.map(({ mode, maxAlphaError, bottomAlpha }) => ({ mode, maxAlphaError, bottomAlpha })) }, null, 2));
} finally { await browser.close({ silent: true }); }
