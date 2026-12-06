// Typed fields apply themselves once typing pauses: no Enter needed, slow typing is never cut off, partial numbers wait,
// Escape restores, and a change from elsewhere (Undo) replaces the box. Runs the real editor against a local harness.
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { openEddyBrowser } from './eddy-browser.mjs';
import { polygonFixture } from '../tests/polygon-fixtures';
import { TYPING_GRACE_MS } from '../src/editor/typingGrace';

const bundle = await build({ stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {App} from './src/App';
  import './src/styles.css';import './src/sites/sites.css';import './src/editor/editorShell.css';import './src/sites/takes.css';import './src/editor/uiScale.css';
  window.editor=React.createRef();const initial=${JSON.stringify(polygonFixture)};
  function Harness(){const noop=()=>{};return <div className="sites-editor"><App workspaceId="grace" previewHandle={window.editor} server={{initialWorkspace:{document:initial,workspaceRevision:1,sourceRevision:1,committedRevision:1,workingRevision:1,currentRunId:null,workingDirty:false},userId:'local',readOnly:false,onExit:noop,onLockLost:noop,onWorkspaceRevisionChange:noop,onSaveStateChange:noop,onNewProject:noop,onCompose:noop,onSaveVersion:noop}} /></div>}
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
  const key = async (name: string, code: number) => {
    await page._client().send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code });
    await page._client().send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
  };
  const settle = () => sleep(TYPING_GRACE_MS + 250);
  await wait('!!window.editor?.current');
  await page.evaluate('document.querySelector("[data-element-id=polygon] .timeline-layer-select").click()');
  await wait('!!document.querySelector(\'.summary-grid input[aria-label="X"]\')');
  const x = '.summary-grid input[aria-label="X"]';

  // Slow typing with gaps shorter than the grace period applies once, after the pause, and keeps every character.
  await focus(x); await type('125', TYPING_GRACE_MS / 3);
  assert.equal((await polygon()).base.x, 60, 'Nothing applies while typing continues.');
  await settle();
  assert.equal((await polygon()).base.x, 125, 'The typed number applies after the pause without Enter.');
  assert.equal(await value(x), '125');
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(x)})`), true, 'The field keeps focus after applying.');
  checks.push('numbers apply after a pause, without Enter, and slow typing is not cut off');

  // A pause mid-number applies what is there, and typing on extends it rather than starting over.
  await focus(x); await type('3'); await settle();
  assert.equal((await polygon()).base.x, 3);
  await type('0'); await settle();
  assert.equal((await polygon()).base.x, 30, 'Typing after an apply continues the same number.');
  assert.equal(await value(x), '30');
  checks.push('typing after an apply continues the number');

  // Partial numbers wait: "-" and "-0." apply nothing; the finished "-0.5" applies.
  await focus(x); await type('-'); await settle();
  assert.equal((await polygon()).base.x, 30, 'A lone minus sign does not apply.');
  await type('0.'); await settle();
  assert.equal((await polygon()).base.x, 30, '"-0." waits for more digits.');
  await type('5'); await settle();
  assert.equal((await polygon()).base.x, -0.5);
  assert.equal(await value(x), '-0.5');
  checks.push('a minus sign or trailing decimal point waits for the rest of the number');

  // Escape restores the value from before this edit, even after the typing had applied.
  await page.evaluate('document.activeElement.blur()');
  await focus(x); await type('77'); await settle();
  assert.equal((await polygon()).base.x, 77);
  await key('Escape', 27); await sleep(100);
  assert.equal((await polygon()).base.x, -0.5, 'Escape restores the value from before the edit.');
  assert.equal(await value(x), '-0.5');
  checks.push('Escape restores the value from before the edit');

  // Enter and leaving the field still apply at once.
  await focus(x); await type('42', 20); await key('Enter', 13); await sleep(80);
  assert.equal((await polygon()).base.x, 42, 'Enter applies immediately.');
  await focus(x); await type('43', 20); await page.evaluate('document.activeElement.blur()'); await sleep(80);
  assert.equal((await polygon()).base.x, 43, 'Leaving the field applies immediately.');
  checks.push('Enter and leaving the field still apply at once');

  // Undo while the field is still being edited replaces what was typed with the undone value.
  await focus(x); await type('9'); await settle();
  assert.equal((await polygon()).base.x, 9);
  await page.evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Undo').click()`); await sleep(100);
  assert.equal((await polygon()).base.x, 43);
  assert.equal(await value(x), '43', 'A change from elsewhere replaces the box.');
  checks.push('Undo while editing replaces the box with the undone value');

  // The hex colour applies a complete hex after the pause, and ignores an incomplete one.
  const hex = 'input[aria-label="Hex colour"]';
  await focus(hex); await type('#00ff0'); await settle();
  assert.equal((await polygon()).geometryAppearance.fill, '#ff0000', 'An incomplete hex waits.');
  await type('0'); await settle();
  assert.equal((await polygon()).geometryAppearance.fill, '#00ff00', 'A complete hex applies after the pause.');
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(hex)})`), true);
  await page.evaluate('document.activeElement.blur()');
  checks.push('the hex colour applies on its own once complete');

  // The project name applies after a pause, keeps focus, and the whole rename is one Undo step.
  const name = 'input[aria-label="Project name"]';
  await focus(name); await type('Grace', 40); await settle();
  assert.equal((await read()).name, 'Grace');
  await type(' period', 40); await settle();
  assert.equal((await read()).name, 'Grace period');
  assert.equal(await value(name), 'Grace period');
  await page.evaluate('document.activeElement.blur()'); await sleep(80);
  await page.evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Undo').click()`); await sleep(100);
  assert.equal((await read()).name, polygonFixture.name, 'One Undo reverts the whole rename.');
  checks.push('the project name applies on its own and a rename is one Undo step');

  console.log(`PASS typed fields apply after a ${TYPING_GRACE_MS} ms pause: ${checks.join('; ')}`);
} finally {
  await browser.close({}).catch(() => {});
  server.close();
}
