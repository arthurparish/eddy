import assert from 'node:assert/strict';
// @ts-ignore Shared editor-shell helpers.
import { menuItem, dialogOpen, closeDialog } from './editor-ui.mjs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
// @ts-expect-error Local disposable Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

// The ☰ "Model defaults & benchmark…" dialog: saves the owner's default model and effort, and prepares a blind benchmark
// round with one group per model. Without an in-page runner it names the runner command instead of running.
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-model-defaults-'));
const runtime = await sitesRuntime(root);
const browser = await openEddyBrowser({ logLevel: 'error' });
const proxy = http.createServer(async (req, res) => {
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
try {
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const api = async (route: string) => { const response = await fetch(origin + route); const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value; };
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const wait = async (expression: string) => {
    const deadline = Date.now() + 30_000;
    while (!await page.evaluate(expression)) {
      if (Date.now() > deadline) throw new Error('Timed out: ' + expression + '\n' + await page.evaluate('document.body.innerText'));
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  const click = (label: string) => page.evaluate(`[...document.querySelectorAll('.model-defaults button')].find(button=>button.textContent===${JSON.stringify(label)}&&!button.disabled).click()`);
  const setValue = (selector: string, value: string) => page.evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});const proto=input instanceof HTMLSelectElement?HTMLSelectElement.prototype:input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event(input instanceof HTMLSelectElement?'change':'input',{bubbles:true}))})()`);
  await page.goto({ url: origin, timeout: 30_000 });
  await wait("[...document.querySelectorAll('button')].some(button=>button.textContent.includes('Start blank')&&!button.disabled)");
  await page.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent.includes('Start blank')).click()");
  await setValue('.sites-dialog input', 'Model defaults');
  await page.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent==='Create blank project').click()");
  await wait("!!document.querySelector('.sites-editor')");
  const projectUrl = await page.evaluate('location.href');

  await wait(menuItem('Model defaults & benchmark…')); await wait(dialogOpen('Model defaults & benchmark'));
  assert.equal(await page.evaluate('location.href'), projectUrl, 'The dialog opens over the editor instead of leaving it.');
  await wait("!!document.querySelector('.model-defaults input:not(:disabled)')");
  await setValue('.model-defaults input[list]', 'claude-sonnet-5-5'); await setValue('.model-defaults section select', 'high');
  await click('Save defaults'); await wait("document.querySelector('.model-defaults').textContent.includes('Defaults saved.')");
  assert.deepEqual(await api('/api/preferences'), { model: 'claude-sonnet-5-5', effort: 'high' });
  console.log('PASS model defaults save through the editor dialog');

  await setValue('.model-defaults section:last-child textarea', 'A title card that wipes in from the left.');
  await setValue('.model-defaults section:last-child .model-defaults-row textarea', 'claude-opus-5-5\nclaude-haiku-5-5');
  await setValue('.model-defaults section:last-child select', '2');
  await wait("document.querySelector('.model-defaults-total').textContent.startsWith('4 takes')");
  await click('Run benchmark');
  await wait("document.querySelector('.model-defaults').textContent.includes('node scripts/comparison-runner.mjs --batch ')");
  const id = (await page.evaluate("document.querySelector('.model-defaults > [role=status]').textContent.match(/--batch ([a-zA-Z0-9-]+)$/)[1]")) as string;
  const round = await api(`/api/comparisons/${id}`);
  assert.equal(round.name, 'Benchmark · claude-opus-5-5 / claude-haiku-5-5');
  assert.deepEqual(round.definition.split, [2, 2]);
  assert.deepEqual(round.definition.groups.map((group: { model: string }) => group.model), ['claude-opus-5-5', 'claude-haiku-5-5']);
  assert.equal(round.definition.shared.brief, 'A title card that wipes in from the left.');
  assert.equal(round.definition.shared.thinking, 'high');
  assert.equal(round.definition.round.kind, 'benchmark');
  assert.equal(round.runs.length, 4);
  console.log('PASS benchmark round prepared with one group per model and the saved effort');

  await mkdir('.cache/checks', { recursive: true });
  await writeFile('.cache/checks/model-defaults-1440.png', Buffer.from((await page._client().send('Page.captureScreenshot', { format: 'png' })).value.data, 'base64'));
  await page.evaluate(closeDialog('Model defaults & benchmark'));
  assert.equal(await page.evaluate(dialogOpen('Model defaults & benchmark')), false);
} finally {
  await browser.close({ silent: true });
  if (proxy.listening) await new Promise<void>(resolve => proxy.close(() => resolve()));
  await runtime.dispose();
  await rm(root, { recursive: true, force: true });
}
