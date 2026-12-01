// Video/audio export, editing handover, in-page agent and comparisons. Claude is a scripted stand-in: no usage.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { openEddyBrowser } from './eddy-browser.mjs';
import { artifactViewer } from './artifact-local.mjs';

const [video, wav] = process.argv.slice(2), logs = [];
const viewer = await artifactViewer({ extra: { 'clip.mp4': video, 'tones.wav': wav } }), browser = await openEddyBrowser();
// The scripted Claude composes once from the saved source, then approves the rendered frames.
const scripted = `window.__samples = []; const originalUse = window.claude.use; window.claude.use = async name => name !== 'sample' ? originalUse(name) : Object.assign(async (input, options) => {
  window.__samples.push({ images: options.images?.length ?? 0, model: options.model, effort: options.effort, leaked: /Bearer|claimToken/.test(input) });
  const review = /rendered frames/.test(input); if (review) return { text: 'READY', truncated: false, modelApplied: options.model };
  const write = options.tools.find(t => t.name === 'write_and_build');
  const bad = await write.execute({ files: { 'project.ts': 'export const projectDefinition = { createDocument: () => { throw new Error("deliberate"); } };' } }, {}).then(() => 'built', e => e.message); console.error('FIRST BUILD SAID ' + bad.slice(0, 600)); if (!/deliberate/.test(bad)) throw new Error('build error did not reach Claude: ' + bad);
  await write.execute({ keep: ['baseline.json'], files: { 'project.ts': "import baseline from './baseline.json'; export const projectDefinition = { createDocument: () => ({ ...baseline, width: 160, height: 90, duration: 30, background: '#204060' }) };" } }, {}).catch(e => { console.error('SECOND BUILD SAID ' + e.message.slice(0, 600)); throw e; });
  return { text: 'Done.', truncated: false, modelApplied: options.model };
}, { limits: async () => ({ tools: { maxCount: 16 }, images: { maxCount: 8 } }) });`;
const newPage = async () => {
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: log => logs.push(`${log.type}: ${log.text}`.slice(0, 900)), onLog: () => {} });
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 }); await page.evaluateOnNewDocument(`document.addEventListener('DOMContentLoaded', () => {}); Object.defineProperty(window, '__script', { value: ${JSON.stringify(scripted)} });`);
  await page.goto({ url: viewer.origin + '/', timeout: 30_000 }); return page;
};
const wait = async (page, expression, label, ms = 90_000) => { const end = Date.now() + ms; for (;;) { if (await page.evaluate(expression).catch(() => false)) return; if (Date.now() > end) throw new Error(`Timed out: ${label}\n${await page.evaluate('document.body.innerText.slice(-200)').catch(() => '')}\n${logs.slice(-10).join('\n')}`); await new Promise(r => setTimeout(r, 250)); } };
let serial = 0;
const bridge = async (op, rest = {}) => { const id = `m${++serial}`, end = Date.now() + 240_000; viewer.docs.set('bridge/' + id, { op, ...rest, status: 'pending' }); for (;;) { const d = viewer.docs.get('bridge/' + id); if (d.status === 'done') { if (d.resultAsset) Object.assign(d, JSON.parse(viewer.blobs.get(d.resultAsset).body)); if (d.isError) throw new Error(`${op}: ${d.result[0].text}`); return d.result; } if (Date.now() > end) throw new Error(op + ' timed out\n' + logs.slice(-10).join('\n')); await new Promise(r => setTimeout(r, 200)); } };
const click = (page, label) => page.evaluate(`(() => { const b = [...document.querySelectorAll('button, a')].find(b => b.textContent.trim() === ${JSON.stringify(label)}); if (!b) throw new Error('no ' + ${JSON.stringify(label)}); b.click(); })()`);
const step = message => console.log('PASS', message);
try {
  const page = await newPage(); await wait(page, 'document.body.innerText.includes("New project")', 'library');
  const made = JSON.parse(await page.evaluate(`(async () => {
    const j = async (u, m, b) => { const r = await fetch(u, { method: m, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); const v = await r.json(); if (!r.ok) throw new Error(u + ' ' + v.error); return v; };
    const base = { x: 0, y: 0, width: 320, height: 180, scaleX: 1, scaleY: 1, rotation: 0, rotationX: 0, rotationY: 0, skewX: 0, skewY: 0, opacity: 1, fontSize: 32, letterSpacing: 0, pathProgress: 0, colorMix: 0, glow: 0, blur: 0, reveal: 1 };
    const doc = { version: 1, id: 'media', name: 'Media', presetName: 'Custom', width: 320, height: 180, frameOriginX: 0, frameOriginY: 0, fps: 30, duration: 45, background: '#000000', elements: [], paths: [] };
    let w = await j('/api/projects', 'POST', { document: doc, workingOnly: true }); const id = w.document.id;
    const up = async (file, type) => { const b = await (await fetch(file)).blob(); const r = await fetch('/api/projects/' + id + '/assets', { method: 'POST', headers: { 'Content-Type': type, 'X-Filename': file }, body: b }); const v = await r.json(); if (!r.ok) throw new Error(file + ' ' + v.error); return v.url; };
    const clip = await up('clip.mp4', 'video/mp4'), tones = await up('tones.wav', 'audio/wav');
    const common = { parentId: null, visible: true, locked: false, inFrame: 0, outFrame: 45, base, tracks: [] };
    w.document.audioEnabled = true; w.document.elements = [{ ...common, id: 'v', name: 'Video', kind: 'video', videoAppearance: { src: clip, fit: 'cover', radius: 0, sourceStartFrame: 0 } }, { ...common, id: 'a', name: 'Audio', kind: 'audio', audioAppearance: { src: tones, sourceStartFrame: 0, muted: false, gain: 1, fadeInFrames: 0, fadeOutFrames: 0 } }];
    await j('/api/projects/' + id + '/workspace', 'PUT', { expectedRevision: w.workspaceRevision, document: w.document });
    return JSON.stringify({ id, clip });
  })()`));
  step('stores video and audio');
  const mp4 = await bridge('export_mp4', { arguments: { projectId: made.id } }); assert.equal(mp4.audio, true); await writeFile('.cache/artifact/media.mp4', viewer.blobs.get(mp4.asset).body);
  const decoded = JSON.parse(await page.evaluate(`(async () => { const b = await (await fetch('/_blob/${mp4.asset}')).blob(); const v = document.createElement('video'); v.muted = true; v.src = URL.createObjectURL(b); await new Promise((r, n) => { v.onloadeddata = r; v.onerror = n; }); v.currentTime = .5; await new Promise(r => v.onseeked = r); const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d'); g.drawImage(v, 0, 0); let sum = [0, 0, 0]; const d = g.getImageData(0, 0, 320, 180).data; for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += d[i + k]; const a = await new OfflineAudioContext(1, 48000, 48000).decodeAudioData(await b.arrayBuffer()); let e = 0; for (const x of a.getChannelData(0)) e += x * x; return JSON.stringify({ mean: sum.map(x => Math.round(x / 57600)), duration: v.duration, rms: Math.sqrt(e / a.length) }); })()`));
  assert.ok(Math.max(...decoded.mean) > 25, 'video pixels ' + decoded.mean); assert.ok(decoded.rms > .01, 'audible ' + decoded.rms); step('exports video with sound ' + JSON.stringify(decoded));
  await wait(page, 'document.querySelector(".eddy-status").dataset.state === "saved"', 'saved');
  // Reloading keeps the editing claim.
  await page.goto({ url: viewer.origin + '/', timeout: 30_000 }); await wait(page, 'document.body.innerText.includes("New project") && !document.body.innerText.includes("Read only")', 'reload stays editable'); step('reloading keeps editing');
  const other = await newPage(); await other.evaluate(`sessionStorage.setItem('eddy.holder', 'other-tab')`); await other.goto({ url: viewer.origin + '/', timeout: 30_000 });
  await wait(other, 'document.body.innerText.includes("Read only")', 'second read only');
  await click(other, 'Edit here instead'); await wait(page, 'document.body.innerText.includes("Editing moved to another window")', 'first page yields'); await wait(other, 'document.body.innerText.includes("New project") && !document.body.innerText.includes("Read only")', 'second page edits'); step('hands editing to another window');
  await page.close();
  // Scripted Claude.
  const agent = await newPage(); await agent.evaluate(`sessionStorage.setItem('eddy.holder', 'other-tab')`); await other.close(); viewer.useScript = scripted; await agent.goto({ url: viewer.origin + '/', timeout: 30_000 });
  await wait(agent, 'document.body.innerText.includes("New project")', 'agent page');
  const session = JSON.parse((await bridge('tool', { name: 'create_session', arguments: { title: 'Agent', request: 'A calm blue field.', requestId: crypto.randomUUID() } })).find(x => x.type === 'text').text);
  await bridge('open', { arguments: { projectId: session.projectId } }); await wait(agent, '[...document.querySelectorAll("button")].some(b => b.textContent.trim() === "Run with Claude here")', 'run button'); await click(agent, 'Run with Claude here');
  await wait(agent, 'document.body.innerText.includes("Claude finished and published")', 'agent completes', 60_000);
  const done = JSON.parse((await bridge('tool', { name: 'get_project', arguments: { projectId: session.projectId } }))[0].text); assert.equal(done.document.background, '#204060'); assert.equal(done.currentRunId, null);
  let samples = JSON.parse(await agent.evaluate('JSON.stringify(window.__samples)')); assert.ok(samples.some(s => s.images > 1)); assert.ok(samples.every(s => !s.leaked)); step('in-page agent: sees build errors, reviews frames, publishes; no tokens in prompts');
  const batch = await agent.evaluate(`(async () => { const j = async (u, b) => { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); const v = await r.json(); if (!r.ok) throw new Error(v.error); return v; }; const d = await j('/api/comparisons', { requestId: crypto.randomUUID(), name: 'Nine' }); const inputs = { brief: 'Blue', context: '', references: [], model: '', thinking: '' }, group = t => ({ ...inputs, brief: '', thinking: t, briefMode: 'inherit', contextMode: 'inherit', referencesMode: 'inherit' }); await j('/api/comparisons/' + d.id + '/prepare', { name: 'Nine', split: [3, 3, 3], shared: inputs, groups: [group('low'), group('medium'), group('high')] }); window.__eddyNav.go('/?comparisons=' + d.id); return d.id; })()`);
  await wait(agent, '[...document.querySelectorAll("button")].some(b => b.textContent.trim() === "Run nine here with Claude")', 'comparison button'); await click(agent, 'Run nine here with Claude');
  await wait(agent, 'document.body.innerText.includes("9 / 9 complete")', 'nine complete', 400_000);
  samples = JSON.parse(await agent.evaluate('JSON.stringify(window.__samples)')); assert.deepEqual([...new Set(samples.map(s => s.effort).filter(Boolean))].sort(), ['high', 'low', 'medium']); step('nine-run comparison completes in the page');
  await agent.evaluate('new Promise(r => setTimeout(r, 1500))'); const c = await agent._client().send('Page.captureScreenshot', { format: 'png' }); await writeFile('.cache/artifact/nine.png', Buffer.from(c.value.data, 'base64'));
} finally { const bad = logs.filter(l => /^error|exception/i.test(l)); if (bad.length) console.log('page errors:', [...new Set(bad)].slice(0, 6).join('\n')); await browser.close({ silent: true }); await viewer.close(); }
