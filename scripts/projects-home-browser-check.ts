import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
// @ts-expect-error Local disposable Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

// The projects page: a brief box that generates a take set (N takes) and opens it in Takes, picture-first cards with
// "date · N takes", Start blank prefilled from the brief, and the library actions in ☰.
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-projects-home-'));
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
    // Generate navigates the page, so an evaluation can land mid-navigation: treat that as not yet.
    while (!await page.evaluate(expression).catch(() => false)) {
      if (Date.now() > deadline) throw new Error('Timed out: ' + expression + '\n' + await page.evaluate('document.body.innerText'));
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  const click = (label: string) => page.evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent===${JSON.stringify(label)}&&!button.disabled).click()`);
  const setValue = (selector: string, value: string) => page.evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});const proto=input instanceof HTMLSelectElement?HTMLSelectElement.prototype:input instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event(input instanceof HTMLSelectElement?'change':'input',{bubbles:true}))})()`);
  await page.goto({ url: origin, timeout: 30_000 });
  await wait("!!document.querySelector('.home-brief textarea')&&document.body.innerText.includes('No projects yet')");
  assert.equal(await page.evaluate("document.querySelector('.home-brief .sites-primary').disabled"), true, 'Generate waits for a brief.');
  await setValue('.home-brief textarea', 'Launch teaser for Northwind. Product name first, then the date.');
  for (let i = 0; i < 3; i++) await page.evaluate("document.querySelector('[aria-label=\"Fewer takes\"]').click()");
  await wait("document.querySelector('.home-stepper output').textContent==='3'");
  await click('Generate');
  await wait("!!document.querySelector('.takes-host')");
  const sets = await api('/api/comparisons');
  assert.equal(sets.length, 1); const round = await api(`/api/comparisons/${sets[0].id}`);
  assert.equal(round.name, 'Launch teaser for Northwind'); assert.deepEqual(round.definition.split, [3]);
  assert.equal(round.definition.shared.brief, 'Launch teaser for Northwind. Product name first, then the date.');
  assert.equal(round.definition.round.kind, 'scratch'); assert.equal(round.runs.length, 3);
  console.log('PASS Generate prepares a take set of the chosen size from the brief and opens it in Takes');

  await page.goto({ url: origin, timeout: 30_000 });
  await wait("document.querySelectorAll('.sites-project-grid li').length===1");
  assert.equal(await page.evaluate("document.querySelector('.sites-project-card-body b').textContent"), 'Launch teaser for Northwind', 'A take set is one card named after the set.');
  assert.ok((await page.evaluate("document.querySelector('.sites-project-card-body small').textContent")).endsWith('· 3 takes'));
  // Nothing executes the round here, so its takes are prepared but not running: no badge, no pill.
  assert.equal(await page.evaluate("!document.querySelector('.home-activity') && !document.querySelector('.home-card-running')"), true, 'Takes that are prepared but not started do not show as running.');
  console.log('PASS a take set shows as one card with its take count');

  await setValue('.home-brief textarea', 'Pricing explainer. Calm and clear.'); await click('Start blank');
  await wait("!!document.querySelector('.sites-dialog input')");
  assert.equal(await page.evaluate("document.querySelector('.sites-dialog input').value"), 'Pricing explainer', 'Start blank names the project from the brief.');
  await click('Create blank project'); await wait("!!document.querySelector('.sites-editor')");
  await page.goto({ url: origin, timeout: 30_000 }); await wait("document.querySelectorAll('.sites-project-grid li').length===2");
  assert.ok((await page.evaluate("[...document.querySelectorAll('.sites-project-card-body')].map(e=>e.innerText).join('|')")).includes('1 take'));
  await page.evaluate("document.querySelector('.sites-home-brand [aria-label=Menu]').click()");
  await wait("[...document.querySelectorAll('.action-menu[aria-label=Menu] button')].some(b=>b.textContent==='Comparisons')");
  await page.evaluate("document.querySelector('.sites-home-brand [aria-label=Menu]').click()");
  await mkdir('.cache/checks', { recursive: true });
  await writeFile('.cache/checks/projects-home-1440.png', Buffer.from((await page._client().send('Page.captureScreenshot', { format: 'png' })).value.data, 'base64'));
  await page.setViewport({ width: 420, height: 900, deviceScaleFactor: 1 });
  assert.equal(await page.evaluate("document.documentElement.scrollWidth<=innerWidth"), true, 'No sideways scroll at 420 px.');
  console.log('PASS Start blank, cards and the library menu');
} finally {
  await browser.close({ silent: true });
  if (proxy.listening) await new Promise<void>(resolve => proxy.close(() => resolve()));
  await runtime.dispose();
  await rm(root, { recursive: true, force: true });
}
