// Entrance / In / Out in the real inspector: choosing a style writes its tracks, typing Out adds the exit after the
// pause, each change is one Undo step, and the fields read back from the tracks.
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
  function Harness(){const noop=()=>{};return <div className="sites-editor"><App workspaceId="entrance" previewHandle={window.editor} server={{initialWorkspace:{document:initial,workspaceRevision:1,sourceRevision:1,committedRevision:1,workingRevision:1,currentRunId:null,workingDirty:false},userId:'local',readOnly:false,onExit:noop,onLockLost:noop,onWorkspaceRevisionChange:noop,onSaveStateChange:noop,onNewProject:noop,onCompose:noop,onSaveVersion:noop}} /></div>}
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
  const fps = (await read()).fps;
  const shorthand = async () => Object.fromEntries((await polygon()).tracks.flatMap((track: any) => track.segments.filter((segment: any) => /^(entrance|exit)-/.test(segment.id)).map((segment: any) => [segment.id, segment.end - segment.start])));
  const undo = () => page.evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Undo').click()`).then(() => sleep(150));
  assert.equal(await value('select[aria-label="Entrance"]'), 'none');

  await page.evaluate(`(()=>{const s=document.querySelector('select[aria-label="Entrance"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'fade-up');s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await sleep(150);
  const inFrames = Math.round(fps * 0.4);
  assert.deepEqual(await shorthand(), { 'entrance-opacity': inFrames, 'entrance-y': inFrames }, 'Fade up writes opacity and y tracks at 0.4 s.');
  assert.equal(Number(await value('.summary-entrance input[aria-label="In"]')), Number((inFrames / fps).toFixed(2)));
  checks.push('choosing Fade up writes its opacity and y segments and In reads 0.4 s');

  await focus('.summary-entrance input[aria-label="Out"]'); await type('0.3'); await settle();
  const outFrames = Math.round(fps * 0.3);
  assert.deepEqual(await shorthand(), { 'entrance-opacity': inFrames, 'entrance-y': inFrames, 'exit-opacity': outFrames, 'exit-y': outFrames }, 'Typing Out adds the exit after the pause.');
  await page.evaluate('document.activeElement.blur()'); await sleep(100);
  assert.ok(await page.evaluate(`[...document.querySelectorAll('.summary-section[data-section=animation] .summary-row span')].some(s=>s.textContent==='4 transitions')`), 'The segments are ordinary transitions.');
  await mkdir('.cache/entrance', { recursive: true });
  const clip = await page.evaluate(`(()=>{const r=document.querySelector('.selection-summary').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,scale:2}})()`);
  const shot = await page._client().send('Page.captureScreenshot', { format: 'png', clip } as any);
  await writeFile('.cache/entrance/inspector.png', Buffer.from(shot.value.data, 'base64'));
  checks.push('typing Out applies the exit without Enter');

  await undo();
  assert.deepEqual(Object.keys(await shorthand()).sort(), ['entrance-opacity', 'entrance-y'], 'One Undo removes the typed Out.');
  await undo();
  assert.deepEqual(await shorthand(), {}, 'A second Undo removes the entrance.');
  assert.equal(await value('select[aria-label="Entrance"]'), 'none');
  checks.push('Out and the style are one Undo step each');
  console.log(`PASS: ${checks.join('; ')}`);
} finally {
  await browser.close({}).catch(() => {});
  server.close();
}
