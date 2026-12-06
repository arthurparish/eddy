// The motion path in the real editor: Path… opens X/Y animation as one route; dragging a key moves both axes at
// that frame, as one Undo step; Done closes it.
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { openEddyBrowser } from './eddy-browser.mjs';
import { polygonFixture } from '../tests/polygon-fixtures';
import { TYPING_GRACE_MS } from '../src/editor/typingGrace';
import { mkdir, writeFile } from 'node:fs/promises';

const bundle = await build({ stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {App} from './src/App';
  import './src/styles.css';import './src/sites/sites.css';import './src/editor/editorShell.css';import './src/sites/takes.css';import './src/editor/uiScale.css';
  window.editor=React.createRef();const initial=${JSON.stringify(polygonFixture)};
  function Harness(){const noop=()=>{};return <div className="sites-editor"><App workspaceId="motion" previewHandle={window.editor} server={{initialWorkspace:{document:initial,workspaceRevision:1,sourceRevision:1,committedRevision:1,workingRevision:1,currentRunId:null,workingDirty:false},userId:'local',readOnly:false,onExit:noop,onLockLost:noop,onWorkspaceRevisionChange:noop,onSaveStateChange:noop,onNewProject:noop,onCompose:noop,onSaveVersion:noop}} /></div>}
  createRoot(document.getElementById('app')).render(<Harness/>);`, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, outdir: 'out', format: 'esm', jsx: 'automatic',
  loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl' }, define: { 'process.env.NODE_ENV': '"production"' } });
const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text, css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
const server = http.createServer((req, res) => {
  if (req.url === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(js); }
  else if (req.url === '/style.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
  else if (req.url?.startsWith('/api/')) { res.setHeader('Content-Type', 'application/json'); res.end('{}'); }
  else { res.setHeader('Content-Type', 'text/html'); res.end('<html><head><link rel="stylesheet" href="/style.css"></head><body><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>'); }
});
const browser = await openEddyBrowser({ logLevel: 'error' });
const checks: string[] = [];
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.goto({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, timeout: 20000 });
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const wait = async (expression: string) => { const end = Date.now() + 10000; while (!await page.evaluate(expression)) { if (Date.now() > end) throw new Error('Timed out ' + expression); await sleep(30); } };
  const read = () => page.evaluate('window.editor.current.document') as Promise<any>;
  const polygon = async () => (await read()).elements.find((element: any) => element.id === 'polygon');
  const value = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).value`) as Promise<string>;
  const focus = (selector: string) => page.evaluate(`(()=>{const i=document.querySelector(${JSON.stringify(selector)});i.focus();i.select();})()`);
  const type = async (text: string, gap = 60) => { for (const character of text) { await page._client().send('Input.insertText', { text: character }); await sleep(gap); } };
  const settle = () => sleep(TYPING_GRACE_MS + 250);
  await wait('!!window.editor?.current');
  await page.evaluate('document.querySelector("[data-element-id=polygon] .timeline-layer-select").click()');
  await wait('!!document.querySelector(\'select[aria-label="Entrance"]\')');
  const undo = () => page.evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Undo').click()`).then(() => sleep(150));
  const segments = async (axis: string) => ((await polygon()).tracks.find((track: any) => track.property === axis)?.segments ?? []).map((s: any) => ({ id: s.id, start: s.start, end: s.end, from: s.from, to: s.to }));
  // Slide left animates X: the layer now has a motion path, and Path… appears.
  await page.evaluate(`(()=>{const s=document.querySelector('select[aria-label="Entrance"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'slide-left');s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait('!!document.querySelector(\'[aria-label="Edit motion path"]\')');
  await page.evaluate('document.querySelector(\'[aria-label="Edit motion path"]\').click()');
  await wait('!!document.querySelector(".focused-motion [data-motion-key]") && document.querySelector(".stage-panel").classList.contains("is-geometry-focused")');
  checks.push('Path… opens the motion path over the canvas');

  const beforeX = await segments('x'), beforeY = await segments('y');
  const keys = await page.evaluate('document.querySelectorAll(".focused-motion [data-motion-key]").length');
  assert.ok(keys >= 2, 'The entrance gives at least two keys.');
  // Drag the last key 40 screen px right and 30 down.
  const point = await page.evaluate(`(()=>{const c=[...document.querySelectorAll('.focused-motion [data-motion-key]')].at(-1).getBoundingClientRect();return {x:c.x+c.width/2,y:c.y+c.height/2}})()`) as { x: number; y: number };
  const scale = await page.evaluate(`(()=>{const m=document.querySelector('[data-motion-editor]').getScreenCTM();return Math.hypot(m.a,m.b)})()`) as number;
  const mouse = (type: string, x: number, y: number) => page._client().send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await mouse('mousePressed', point.x, point.y);
  for (let step = 1; step <= 8; step++) { await mouse('mouseMoved', point.x + 5 * step, point.y + 3.75 * step); await sleep(20); }
  await mouse('mouseReleased', point.x + 40, point.y + 30); await sleep(200);
  const afterX = await segments('x'), afterY = await segments('y');
  const lastFrame = Math.max(...beforeX.map((s: any) => s.end));
  const xAt = (list: any[]) => list.find((s: any) => s.end === lastFrame)!.to;
  assert.ok(Math.abs(xAt(afterX) - xAt(beforeX) - 40 / scale) < 1.5, `X at the key moved by the drag (${xAt(afterX) - xAt(beforeX)} vs ${40 / scale}).`);
  const yKey = afterY.find((s: any) => s.end === lastFrame);
  assert.ok(yKey, 'Y gained a segment ending at the key.');
  const yBefore = beforeY.find((s: any) => s.end === lastFrame)?.to ?? (await polygon()).base.y;
  assert.ok(Math.abs(yKey.to - yBefore - 30 / scale) < 1.5, `Y at the key moved by the drag (${yKey.to - yBefore} vs ${30 / scale}).`);
  checks.push('dragging a key moves X and Y together at that frame');

  await mkdir('.cache/motion-path', { recursive: true });
  const shot = await page._client().send('Page.captureScreenshot', { format: 'png' });
  await writeFile('.cache/motion-path/editor.png', Buffer.from(shot.value.data, 'base64'));

  // Arrow keys nudge the focused key; the whole drag was one Undo step.
  await undo();
  assert.deepEqual(await segments('x'), beforeX); assert.deepEqual(await segments('y'), beforeY);
  checks.push('the drag is one Undo step');
  await page.evaluate('[...document.querySelectorAll(".focused-motion button")].find(b=>b.textContent.startsWith("Done")).click()');
  await wait('!document.querySelector(".focused-motion") && !document.querySelector(".stage-panel").classList.contains("is-geometry-focused")');
  checks.push('Done closes it');
  console.log(`PASS: ${checks.join('; ')}`);
} finally {
  await browser.close({}).catch(() => {});
  server.close();
}
