import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';

// Exercise the production sync timer and receiver with a frozen background Player.
const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
const preview = await readFile(new URL('../src/editor/DetachedPreview.tsx', import.meta.url), 'utf8');
const tree = ts.createSourceFile('App.tsx', app, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let effect = '';
function visit(node: ts.Node) {
  if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useEffect'
    && node.getText(tree).includes("type: 'sync'")) effect = node.arguments[0].getText(tree);
  ts.forEachChild(node, visit);
}
visit(tree);
assert.ok(effect, 'Production sync effect exists');
const transported = preview.match(/const transportedFrame = ([\s\S]*?);/)?.[1];
assert.ok(transported, 'Production receiver clock exists');
const syncBody = preview.match(/if \(message.type === 'sync'\) \{([\s\S]*?)\n      \}/)?.[1];
assert.ok(syncBody, 'Production sync receiver exists');
const js = (source: string) => ts.transpileModule(source, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
const sync = new Function('window', 'detached', 'playing', 'channelRef', 'popupRef', 'playerRef',
  'frameRef', 'frameSampledAtRef', 'previewPlaybackRateRef', 'DETACHED_SYNC_INTERVAL_MS', 'markDiagnostic', 'Date',
  js(`(${effect})();`));
const receive = new Function('Date', js(`return (${transported});`));
const correct = new Function('message', 'stateRef', 'playerRef', 'frameRef', 'paintTransportFrame',
  'markDiagnostic', 'transportedFrame', js(syncBody));
const applySync = (message: unknown, current: number, transportedFrame: unknown) => {
  let corrected = current;
  correct(message, {current: {composition: {fps: 30}}},
    {current: {getCurrentFrame: () => current, seekTo: (frame: number) => {corrected = frame;}}},
    {current}, () => {}, () => {}, transportedFrame);
  return corrected;
};
for (const rate of [0.5, 1, 1.5, 2]) {
  let now = 10_000;
  const sampleAt = now;
  let timer: () => void = () => {throw new Error('Timer was not installed');};
  let message: {frame: number; sentAt: number; rate: number} | undefined;
  const clock = {now: () => now};
  sync({setInterval: (callback: () => void) => {timer = callback; return 1;}, clearInterval: () => {}},
    true, true, {current: {postMessage: (value: typeof message) => {message = value;}}},
    {current: {closed: false}}, {current: {getCurrentFrame: () => 0}},
    {current: 0}, {current: sampleAt}, {current: rate}, 2000, () => {}, clock);
  const expectedFrame = receive(clock) as (frame: number, sentAt: number, fps: number, rate: number) => number;
  for (const elapsed of [2000, 4000, 6000]) {
    now = sampleAt + elapsed;
    timer();
    assert.ok(message);
    const current = elapsed / 1000 * 30 * rate;
    assert.equal(expectedFrame(message.frame, message.sentAt, 30, message.rate), current,
      'A frozen frame retains its original sample timestamp');
    const corrected = applySync(message, current, expectedFrame);
    assert.ok(Math.abs(corrected - current) <= 2,
      `At ${elapsed}ms (${rate}x), stale editor sync moved the preview from frame ${current} to ${corrected}`);
  }
  // Even a freshly painted editor frame may lag the separate preview Player.
  const current = 180 * rate;
  const corrected = applySync({type: 'sync', frame: current / 2, sentAt: now, playing: true, rate}, current, expectedFrame);
  assert.equal(corrected, current, 'A slower editor must not rewind an advancing detached Player');
  assert.equal(applySync({type: 'sync', frame: 10, sentAt: now, playing: false, rate}, current, expectedFrame), 10,
    'Paused frame synchronization still moves backwards');
  assert.equal(applySync({type: 'sync', frame: current + 20, sentAt: now, playing: true, rate}, current, expectedFrame), current + 20,
    'An advancing editor can still bring a lagging preview forward');
}
console.log('PASS: frozen and slower editor syncs never rewind playback; paused and forward syncs remain exact at all four speeds');
