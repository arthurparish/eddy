// Drives the built artifact page in headless Chrome against the local viewer stand-in.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { openEddyBrowser } from './eddy-browser.mjs';
import { artifactViewer } from './artifact-local.mjs';

const projectFile = process.argv[2], extra = projectFile ? { 'projects/kept.eddy.json': projectFile } : {};
const viewer = await artifactViewer({ extra }), browser = await openEddyBrowser(), logs = [];
const newPage = async () => {
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: log => logs.push(`${log.type}: ${log.text}`.slice(0, 300)), onLog: () => {} });
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 }); await page.evaluateOnNewDocument(`const raf = requestAnimationFrame.bind(window); const held = []; window.requestAnimationFrame = f => raf(t => document.visibilityState === 'hidden' ? held.push(f) : f(t)); const si = setInterval.bind(window); window.setInterval = (f, ms, ...a) => { let last = 0; return si(() => { if (ms === 300 || document.visibilityState !== 'hidden' || Date.now() - last >= 60000) { last = Date.now(); f(...a); } }, ms); };`); await page.goto({ url: viewer.origin + '/', timeout: 30_000 }); return page;
};
const wait = async (page, expression, label, ms = 45_000) => { const end = Date.now() + ms; for (;;) { if (await page.evaluate(expression)) return; if (Date.now() > end) throw new Error(`Timed out: ${label}\n${await page.evaluate('document.body.innerText.slice(0, 600)')}\n${logs.slice(-12).join('\n')}`); await new Promise(r => setTimeout(r, 200)); } };
const shot = async (page, name) => { await mkdir('.cache/artifact', { recursive: true }); const c = await page._client().send('Page.captureScreenshot', { format: 'png' }); await writeFile(`.cache/artifact/${name}.png`, Buffer.from(c.value.data, 'base64')); };
let serial = 0;
const bridge = async (op, rest = {}, ms = 120_000) => {
  const id = `t${++serial}`, end = Date.now() + ms; viewer.docs.set('bridge/' + id, { op, ...rest, status: 'pending' });
  for (;;) { const doc = viewer.docs.get('bridge/' + id); if (doc.status === 'done') { if (doc.resultAsset) Object.assign(doc, JSON.parse(viewer.blobs.get(doc.resultAsset).body)); if (doc.isError) throw new Error(`${op} ${rest.name ?? ''}: ${doc.result[0].text}`); return doc.result; } if (Date.now() > end) throw new Error(`bridge ${op} ${rest.name ?? ''} timed out\n${logs.slice(-12).join('\n')}`); await new Promise(r => setTimeout(r, 200)); }
};
const tool = async (name, args) => { for (let i = 0; ; i++) { try { return await bridge('tool', { name, arguments: args }); } catch (e) { if (i > 3 || !/keep waiting/.test(e.message)) throw e; } } };
const parse = result => JSON.parse(result.find(x => x.type === 'text').text);
const step = message => console.log('PASS', message);
try {
  let page = await newPage();
  await wait(page, 'document.body.innerText.includes("Start blank")', 'library');
  step('opens to the library with no server');
  const prompt = await page.evaluate(`globalThis.__eddyHandoff?.({ id: 'run-1', projectId: 'project-1', request: 'Make a title card.' }) ?? ''`);
  assert.match(prompt, /claude\.ai\/artifact\//); assert.match(prompt, /ArtifactData/); assert.match(prompt, /"sessionId":"run-1"/);
  assert.doesNotMatch(prompt, /local Eddy MCP|claudeusercontent/); step('agent request prompt names the artifact bridge, not a local server');
  assert.equal((await bridge('tools')).length, 23); step('conversation bridge lists 23 tools');
  assert.equal(viewer.docs.get('eddy/page')?.answering, true); step('the answering page announces itself in eddy/page');
  await assert.rejects(bridge('status', { deadline: new Date(Date.now() - 1000).toISOString() }), /before its deadline/); step('a request past its deadline is answered as expired, not run');
  // Live updates stop arriving (a listener the store ended, or a throttled hidden page): requests are still answered.
  await page.evaluate('window.__eddyDeafListeners = true'); assert.ok((await bridge('status', {}, 60_000)).release); await page.evaluate('window.__eddyDeafListeners = false'); step('answers requests when live updates stop arriving');
  let projectId;
  if (projectFile) { projectId = (await bridge('import_project', { arguments: { path: 'projects/kept.eddy.json' } })).projectId; await wait(page, 'document.body.innerText.includes("kept") || document.querySelectorAll("[class*=project]").length > 0', 'library refresh'); step('imports a real project'); }
  else {
    const created = parse(await tool('create_session', { title: 'Page check', request: 'Check', requestId: crypto.randomUUID() })); projectId = created.projectId;
    await tool('cancel', { sessionId: created.id, expectedVersion: created.version });
  }
  // From here to the MP4 the page is hidden: no animation frames, slow timers (except the stand-in database's 300 ms poll).
  await page.evaluate(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__shown ? 'visible' : 'hidden' }); document.dispatchEvent(new Event('visibilitychange'))`);
  const state = parse(await tool('get_project', { projectId }));
  const session = parse(await tool('create_session', { projectId, request: 'Page check', expectedRevision: state.workspaceRevision, expectedCommittedRevision: state.committedRevision, requestId: crypto.randomUUID(), ...(state.workingDirty ? { workingState: 'commit' } : {}) }));
  const claim = parse(await tool('claim_session', { sessionId: session.id, claimRequestId: 'ab'.repeat(32) })), claimToken = claim.claimToken;
  const version = async () => parse(await tool('session_status', { sessionId: session.id })).version;
  const source = parse(await tool('read_source', { sessionId: session.id }));
  await tool('write_source', { sessionId: session.id, claimToken, expectedVersion: await version(), files: {}, keep: Object.keys(source.files) });
  await tool('build', { sessionId: session.id, claimToken, expectedVersion: await version() }); step('builds source in the sandboxed compiler, project closed');
  const frame = await tool('preview_frame', { sessionId: session.id, claimToken, expectedVersion: await version(), frame: 20 });
  const png = viewer.blobs.get(frame.find(x => x.type === 'image').asset).body; assert.equal(png.readUInt32BE(0), 0x89504e47); await mkdir('.cache/artifact', { recursive: true }); await writeFile('.cache/artifact/frame.png', png); step(`renders a frame (${png.length} bytes)`);
  await tool('complete', { sessionId: session.id, claimToken, expectedVersion: await version() }); step('publishes a revision');
  const mp4 = await bridge('export_mp4', { arguments: { projectId } }, 400_000); await writeFile('.cache/artifact/export.mp4', viewer.blobs.get(mp4.asset).body); step(`exports MP4 ${JSON.stringify(mp4)}`);
  {
    // A running export stops when a cancel request names it.
    viewer.docs.set('bridge/cancel-target', { op: 'export_mp4', arguments: { projectId }, status: 'pending' });
    const started = Date.now(); while (!viewer.docs.get('bridge/cancel-target').status || viewer.docs.get('bridge/cancel-target').status === 'pending') { if (Date.now() - started > 60_000) throw new Error('export never started'); await new Promise(r => setTimeout(r, 200)); }
    const cancelled = await bridge('cancel', { arguments: { id: 'cancel-target' } });
    if (!cancelled.cancelled) throw new Error(`cancel did not find the running export: ${JSON.stringify(cancelled)}`);
    for (;;) { const doc = viewer.docs.get('bridge/cancel-target'); if (doc.status === 'done') { if (!doc.isError || !/Cancelled/.test(doc.result[0].text)) throw new Error(`cancelled export answered ${JSON.stringify(doc)}`); break; } if (Date.now() - started > 120_000) throw new Error('cancelled export never answered'); await new Promise(r => setTimeout(r, 200)); }
    step('cancels a running MP4 export');
  }
  await page.evaluate(`window.__shown = true; document.dispatchEvent(new Event('visibilitychange'))`);
  {
    // Takes from a conversation: start a round, list it, refuse to fork an unbuilt take.
    const started = await bridge('start_round', { arguments: { brief: 'A page check sting. Two takes.', takes: 2 } });
    assert.equal(started.takes.length, 2); assert.equal(started.name, 'A page check sting');
    const listed = await bridge('takes', { arguments: { projectId: started.takes[0].projectId } });
    assert.deepEqual(listed.rounds.map(round => round.roundId), [started.roundId]);
    await assert.rejects(bridge('fork_take', { arguments: { projectId: started.takes[0].projectId } }), /has not finished/);
    step(`start_round prepares a take set (building: ${started.building}); takes lists it; fork_take waits for a finished take`);
  }
  await bridge('open', { arguments: { projectId } }); await wait(page, '!!document.querySelector(".editor-workspace .stage-viewport")', 'editor'); await shot(page, 'editor'); step('opens the editor');
  // Media through the real upload route, then through an element.
  const media = await page.evaluate(`(async () => { const c = document.createElement('canvas'); c.width = c.height = 8; c.getContext('2d').fillRect(0,0,8,8); const b = await new Promise(r => c.toBlob(r)); const r = await fetch('/api/projects/${projectId}/assets', { method: 'POST', headers: { 'Content-Type': 'image/png', 'X-Filename': 'x.png' }, body: b }); const a = await r.json(); const i = new Image(); await new Promise((ok, no) => { i.onload = ok; i.onerror = no; i.src = a.url; }); return JSON.stringify({ status: r.status, url: a.url, width: i.naturalWidth, src: i.src.slice(0, 5) }); })()`);
  assert.deepEqual({ ...JSON.parse(media), url: 0 }, { status: 201, url: 0, width: 8, src: 'blob:' }); step('uploads and displays media');
  await page.evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Export MP4').click()`);
  await wait(page, 'window.__saved.length > 0', 'editor MP4 download', 400_000); step('editor Export MP4 reaches the download prompt: ' + await page.evaluate('JSON.stringify(window.__saved.map(s => [s.filename, s.size]))'));
  await wait(page, '[...document.querySelectorAll(".eddy-status")].some(e => e.dataset.state === "saved")', 'cloud save', 60_000); assert.equal(viewer.docs.get('eddy/meta')?.format, 2); assert.ok(viewer.docs.get('projects/' + projectId)?.version > 0); step('saves each project to the artifact store');
  const before = parse(await tool('get_project', { projectId }));
  await page.close(); viewer.leases.clear();
  // A second device: same artifact store, empty browser storage.
  page = await newPage(); await page.evaluate(`new Promise(r => { const q = indexedDB.deleteDatabase('eddy'); q.onsuccess = q.onerror = q.onblocked = r; })`); await page.goto({ url: viewer.origin + '/', timeout: 30_000 });
  viewer.leases.clear(); await page.goto({ url: viewer.origin + '/', timeout: 30_000 });
  await wait(page, 'document.body.innerText.includes("Start blank")', 'second device');
  const after = parse(await tool('get_project', { projectId })); assert.equal(after.committedRevision, before.committedRevision); assert.deepEqual(after.document, before.document);
  const image = JSON.parse(media).url; assert.equal(await page.evaluate(`fetch(${JSON.stringify(image)}).then(r => r.status)`), 200); step('another device opens the same project and media');
  const second = await newPage(); await wait(second, 'document.body.innerText.includes("Read only")', 'second view read-only'); await shot(second, 'readonly'); await second.close(); step('a second open view is read only');
  await page.evaluate(`document.querySelector('.sites-home-brand [aria-label=Menu]').click()`); await wait(page, `!!document.querySelector('.action-menu[aria-label=Menu]')`, 'library menu'); await page.evaluate(`[...document.querySelectorAll('.action-menu[aria-label=Menu] button')].find(b => b.textContent === 'Comparisons').click()`); await wait(page, 'document.body.innerText.includes("Nine result slots")', 'comparisons'); await shot(page, 'comparisons'); step('opens Comparisons');
  assert.deepEqual(viewer.apiHits, [], 'No request escaped to a server.'); step('made no server requests');
} finally { const bad = logs.filter(l => /^error|exception/i.test(l)); if (bad.length) console.log('page errors:', [...new Set(bad)].slice(0, 8).join('\n')); await browser.close({ silent: true }); await viewer.close(); }
