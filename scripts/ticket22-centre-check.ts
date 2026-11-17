import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector';
import { performance } from 'node:perf_hooks';
import { scaleDocument } from '../tests/consolidation-fixtures';
import { makeTransition } from '../src/editor/document';
import { getCompositionVisualBounds, getCompositionVisualBoundsAsync, getCompositionVisualCenter } from '../src/editor/editorViewModel';

const output = process.argv.find(argument => argument.startsWith('--output='))?.slice(9);
const profile = process.argv.includes('--profile');
const results = [];
for (const frames of [900, 1800]) {
  const samples = [], warmSamples = [];
  for (let repetition = 0; repetition < 20; repetition++) {
    const document = scaleDocument(200, frames);
    document.elements = document.elements.map((element, index) => ({
      ...element,
      base: { ...element.base, x: index === 0 ? repetition : element.base.x },
      tracks: [{ property: 'x' as const, segments: [makeTransition('move', 1, frames - 2, 0, 100, [0.2, 0.8, 0.7, 0.1])] }],
    }));
    const session = profile && frames === 1800 && repetition === 0 ? new Session() : null;
    if (session) { session.connect(); await new Promise<void>((resolve, reject) => session.post('Profiler.enable', error => error ? reject(error) : resolve())); await new Promise<void>((resolve, reject) => session.post('Profiler.start', error => error ? reject(error) : resolve())); }
    const started = performance.now();
    const center = getCompositionVisualCenter(document);
    samples.push(performance.now() - started);
    const warmStarted = performance.now();
    const warmed = getCompositionVisualCenter(document);
    warmSamples.push(performance.now() - warmStarted);
    assert.deepEqual(warmed, center);
    assert.equal(center.y, 50);
    assert.ok(center.x >= 100 && center.x <= 101);
    if (session) {
      const cpu = await new Promise<any>((resolve, reject) => session.post('Profiler.stop', (error, value) => error ? reject(error) : resolve(value.profile)));
      if (output) await writeFile(output.replace(/\.json$/, '.cpuprofile'), JSON.stringify(cpu));
      session.disconnect();
    }
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sortedWarm = [...warmSamples].sort((a, b) => a - b);
  results.push({ objects: 200, frames, samples, warmSamples, medianMs: sorted[9], p95Ms: sorted[18], maxMs: sorted[19], warmP95Ms: sortedWarm[18] });
}
console.log(JSON.stringify(results.map(({ samples, warmSamples, ...summary }) => summary)));

const document = scaleDocument(200, 1800);
document.elements = document.elements.map((element, index) => ({ ...element, id: `async-${index}`, base: { ...element.base, x: index },
  tracks: [{ property: 'x' as const, segments: [makeTransition('move', 1, 1798, 0, 100, [0.2, 0.8, 0.7, 0.1])] }],
}));
const expected = getCompositionVisualCenter({ ...document, elements: document.elements.map(element => ({ ...element, id: `sync-${element.id}` })) });
const cancelled = new AbortController();
cancelled.abort();
assert.equal(await getCompositionVisualBoundsAsync(document, cancelled.signal), null);
const midScan = new AbortController();
const interrupted = getCompositionVisualBoundsAsync({ ...document, elements: document.elements.map(element => ({ ...element, name: `cancel-${element.name}` })) }, midScan.signal);
setTimeout(() => midScan.abort(), 1);
assert.equal(await interrupted, null, 'Centre must cancel during an exact frame scan');
let maxTimerDelay = 0, previousTick = performance.now();
const timer = setInterval(() => { const now = performance.now(); maxTimerDelay = Math.max(maxTimerDelay, now - previousTick); previousTick = now; }, 1);
const asyncStarted = performance.now();
const bounds = await getCompositionVisualBoundsAsync(document, new AbortController().signal);
const asyncMs = performance.now() - asyncStarted;
clearInterval(timer);
assert.ok(bounds);
assert.deepEqual({ x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 }, expected);
assert.deepEqual(await getCompositionVisualBoundsAsync(document, new AbortController().signal, true), getCompositionVisualBounds(document, true));
assert.ok(maxTimerDelay < 50, `Cold exact Centre blocked the event loop for ${maxTimerDelay} ms`);
console.log(JSON.stringify({ asyncMs, maxTimerDelay, exact: true, cancellation: true }));
if (output) await writeFile(output, JSON.stringify({ results, async: { asyncMs, maxTimerDelay, exact: true, cancellation: true } }, null, 2));
