// Take tree (phase 5): a round of 16 takes, a fork of 4 from take 3 and a fork of 4 from take 3.2 all build through
// isolated synthetic agents while the Takes view hosts their executors. Afterwards: labels and parents read back from
// lineage, the fork starts from the parent's latest saved source with its media copied in, the library shows the set
// as one card, archive moves the whole set, a forked take exports to H.264 MP4, and the store survives the artifact's
// split into project units and rebuild. Disposable D1/R2 resources only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import initSqlJs from 'sql.js';
import { openEddyBrowser } from './eddy-browser.mjs';
import { emptyComparisonGroup, emptyComparisonInputs, takeLabels, type ComparisonDefinition } from '../src/shared/comparison';
import { sourceForDocument } from '../src/shared/compositionSession';
import { syntheticDocument } from '../tests/synthetic';
import { assemble, partition, serialize, unplaced, type Migration } from '../artifact/app/projectRows';
import { takeOps } from '../artifact/app/rounds';
// @ts-expect-error Shared disposable runtime.
import { sitesRuntime } from './sites-runtime.mjs';
// @ts-expect-error Standalone runner modules.
import { runComparison } from './comparison-runner.mjs';
// @ts-expect-error Standalone runner modules.
import { syntheticAdapter } from './comparison-synthetic-adapter.mjs';

const exec = promisify(execFile);
let disposed = false;
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-take-tree-'));
const runtime = await sitesRuntime(path.join(root, 'site')), browser = await openEddyBrowser({ logLevel: 'error' });
const server = http.createServer(async (incoming, outgoing) => {
  try {
    const headers = new Headers(); for (const [key, value] of Object.entries(incoming.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'take-tree@example.test');
    const chunks = []; for await (const chunk of incoming) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://' + incoming.headers.host + incoming.url, { method: incoming.method, headers, body: ['GET', 'HEAD'].includes(incoming.method!) ? undefined : Buffer.concat(chunks) });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { outgoing.writeHead(503); outgoing.end(String(error)); }
});
// Each take's synthetic agent writes its own document; backgrounds tell the takes apart.
const colours = ['#193d40', '#352652', '#54311e', '#24402a'];
let order: string[] = [];
const adapter = syntheticAdapter({ sourceFor: (projectId: string) => {
  const document = syntheticDocument(projectId); document.name = 'Synthetic take';
  document.background = colours[Math.max(0, order.indexOf(projectId)) % colours.length];
  return sourceForDocument(document);
} });
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
try {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const api = async <T = any>(route: string, data?: unknown, method = data === undefined ? 'GET' : 'POST'): Promise<T> => {
    const response = await fetch(origin + route, { method, headers: { Origin: origin, 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
    const value = await response.json(); assert.ok(response.ok, `${method} ${route} ${response.status}: ${JSON.stringify(value)}`); return value;
  };
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.setViewport({ width: 1440, height: 820, deviceScaleFactor: 1 });
  await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
  await page.evaluateOnNewDocument(`window.siteTools={};document.modelContext={registerTool:t=>window.siteTools[t.name]=t,unregisterTool:n=>delete window.siteTools[n]};`);
  const wait = async (expression: string, timeout = 60_000) => { const until = Date.now() + timeout; while (!await page.evaluate(expression)) { if (Date.now() > until) throw new Error('Timed out: ' + expression + '\n' + await page.evaluate('document.body.innerText')); await new Promise(r => setTimeout(r, 100)); } };
  const definition = (name: string, count: number, round: ComparisonDefinition['round']): ComparisonDefinition => ({ name, split: [count], shared: { ...emptyComparisonInputs(), brief: 'Create a synthetic motion study.' }, groups: [emptyComparisonGroup()], round });
  // Prepares a round, opens the Takes view of its first take (which hosts the executors) and runs every take.
  const round = async (spec: ComparisonDefinition) => {
    const draft = await api('/api/comparisons', { requestId: crypto.randomUUID(), name: spec.name });
    const prepared = await api(`/api/comparisons/${draft.id}/prepare`, spec);
    order = prepared.runs.map((run: any) => run.project_id);
    await page.goto({ url: `${origin}/?project=${encodeURIComponent(order[0])}&view=takes`, timeout: 60_000 }); await wait('!!document.querySelector(".takes-view")');
    const ticket = await api(`/api/comparisons/${draft.id}/runner`, {});
    const outcome = await runComparison({ url: `${origin}/api/comparison-runner/${draft.id}`, token: ticket.token }, { adapter, home: path.join(root, 'profile'), log: () => {} });
    assert.equal(outcome.failed, 0, JSON.stringify(outcome.runs?.filter((run: any) => run.error)));
    return api(`/api/comparisons/${draft.id}`);
  };

  const first = await round(definition('Sixteen takes', 16, { kind: 'scratch' }));
  assert.equal(first.runs.length, 16); assert.deepEqual(first.runs.map((run: any) => run.slot), [...Array(16).keys()], 'Scratch rounds keep slot order.');
  assert.ok(first.runs.every((run: any) => run.status === 'completed' && run.build_id), 'All sixteen takes build.');
  // The owner tweaks take 3 (adds an image) before forking it: the fork must start from that saved source.
  const take3 = first.runs[2];
  const upload = await fetch(`${origin}/api/projects/${take3.project_id}/assets`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'image/png', 'X-Filename': 'pixel.png' }, body: pixel });
  const asset = await upload.json(); assert.equal(upload.status, 201, JSON.stringify(asset));
  const saved = await api(`/api/projects/${take3.project_id}/workspace`);
  const tweaked = { ...saved.document, background: `url("${asset.url}")` };
  await api(`/api/projects/${take3.project_id}/workspace`, { expectedRevision: saved.workspaceRevision, document: tweaked }, 'PUT');

  const fork = await round(definition('Fork of 3', 4, { kind: 'fork', parentRunId: take3.id, direction: 'Warmer and slower', spread: 0.3 }));
  assert.equal(fork.kind, 'fork'); assert.equal(fork.parentRunId, take3.id); assert.equal(fork.setId, first.id); assert.equal(fork.direction, 'Warmer and slower'); assert.equal(fork.spread, 0.3);
  const db = await runtime.getD1Database('DB');
  for (const run of fork.runs) {
    const seed = await db.prepare('SELECT files FROM source_snapshots WHERE session_id = ? AND revision = 0').bind(run.session_id).first() as { files: string };
    assert.ok(!seed.files.includes(asset.url), 'The fork no longer points at the parent take’s asset.');
    const copies = await api(`/api/projects/${run.project_id}/assets`);
    assert.equal(copies.length, 1, 'The parent’s used asset is copied into each fork take.'); assert.ok(seed.files.includes(`/api/projects/${run.project_id}/assets/${copies[0].id}`), 'The fork’s starting source uses its own copy.');
    const inputs = JSON.parse((await db.prepare('SELECT inputs FROM comparison_runs WHERE id = ?').bind(run.id).first() as { inputs: string }).inputs);
    assert.equal(inputs.parentSessionId, take3.session_id); assert.match(inputs.parentSourceHash, /^[a-f0-9]{64}$/); assert.equal(inputs.direction, 'Warmer and slower');
  }
  const take32 = fork.runs[1];
  const deeper = await round(definition('Fork of 3.2', 4, { kind: 'fork', parentRunId: take32.id, direction: 'Wilder', spread: 0.9 }));
  assert.equal(deeper.parentRunId, take32.id); assert.equal(deeper.setId, first.id);
  assert.ok([...fork.runs, ...deeper.runs].every((run: any) => run.status === 'completed' && run.build_id), 'Every fork take builds.');

  // Labels and parents, read back from lineage.
  const expected = { rounds: [['scratch', null, Array.from({ length: 16 }, (_, i) => String(i + 1))], ['fork', take3.id, ['3.1', '3.2', '3.3', '3.4']], ['fork', take32.id, ['3.2.1', '3.2.2', '3.2.3', '3.2.4']]] };
  const shape = (set: any) => ({ rounds: set.rounds.map((item: any) => [item.kind, item.parentRunId, item.runs.map((run: any) => run.label)]) });
  const set = await api(`/api/takes/${deeper.runs[0].project_id}`);
  assert.equal(set.id, first.id); assert.deepEqual(shape(set), expected);
  assert.deepEqual(shape(await api(`/api/takes/${first.runs[0].project_id}`)), expected, 'Every take of a set reads the same tree.');

  // The library shows the set once (cover: the first take until one is starred), and archive moves the whole set.
  const cards = async (archived = false) => (await api(`/api/projects${archived ? '?archived=true' : ''}`)).items.filter((item: any) => item.take_set === first.id);
  assert.deepEqual((await cards()).map((item: any) => [item.id, item.takes, item.running]), [[first.runs[0].project_id, 24, 0]], 'Finished takes are not running.');
  // A take whose agent holds a live lease makes its set's card read as running; a lapsed lease does not.
  const live = first.runs[5].project_id, liveSession = (await db.prepare('SELECT active_session_id id FROM projects WHERE id = ?').bind(live).first() as { id: string | null })?.id ?? first.runs[5].session_id;
  const held = await db.prepare('SELECT status, lease_until FROM composition_sessions WHERE id = ?').bind(liveSession).first() as { status: string; lease_until: number };
  await db.batch([db.prepare('UPDATE projects SET active_session_id = ? WHERE id = ?').bind(liveSession, live), db.prepare("UPDATE composition_sessions SET status = 'active', lease_until = ? WHERE id = ?").bind(Date.now() + 60_000, liveSession)]);
  assert.equal((await cards())[0].running, 1, 'A take with a working agent shows its set as running.');
  await db.prepare('UPDATE composition_sessions SET lease_until = ? WHERE id = ?').bind(Date.now() - 1, liveSession).run();
  assert.equal((await cards())[0].running, 0, 'An agent whose lease lapsed is not running.');
  await db.batch([db.prepare('UPDATE projects SET active_session_id = NULL WHERE id = ?').bind(live), db.prepare('UPDATE composition_sessions SET status = ?, lease_until = ? WHERE id = ?').bind(held.status, held.lease_until, liveSession)]);
  await api(`/api/comparisons/runs/${deeper.runs[2].id}/favourite`, { favourite: true });
  assert.deepEqual((await cards()).map((item: any) => item.id), [deeper.runs[2].project_id], 'The starred take is the set’s cover.');
  // One star per set: starring another take moves it, and the card keeps the set's one name.
  await api(`/api/comparisons/runs/${first.runs[4].id}/favourite`, { favourite: true });
  const stars = await db.prepare('SELECT r.id FROM comparison_runs r JOIN comparison_batches b ON b.id = r.batch_id WHERE r.favourite = 1 AND coalesce(b.set_id, b.id) = ?').bind(first.id).all();
  assert.deepEqual(stars.results.map((row: any) => row.id), [first.runs[4].id], 'Starring a take unstars the set’s other take.');
  assert.deepEqual((await cards()).map((item: any) => item.id), [first.runs[4].project_id], 'The newly starred take is the cover.');
  const setName = (await db.prepare('SELECT name FROM comparison_batches WHERE id = ?').bind(first.id).first() as { name: string }).name;
  assert.equal((await cards())[0].set_name, setName, 'The card carries the set’s name.');
  await api(`/api/comparisons/runs/${deeper.runs[2].id}/favourite`, { favourite: true });
  const deletion = await fetch(`${origin}/api/projects/${fork.runs[0].project_id}/delete`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmation: fork.runs[0].project_id }) });
  assert.equal(deletion.status, 409, 'A take in a set is not deleted on its own.');
  await api(`/api/projects/${fork.runs[0].project_id}/workspace`);

  // The Takes view: round tabs, lineage labels and sixteen takes that all fit at 1440 × 820.
  await page.goto({ url: `${origin}/?project=${encodeURIComponent(first.runs[0].project_id)}&view=takes`, timeout: 60_000 });
  await wait('document.querySelectorAll(".take-tile .take-stage:has(> div)").length===16');
  assert.deepEqual(await page.evaluate('[...document.querySelectorAll(".takes-rounds button")].map(b=>b.textContent)'), ['Round 116', 'Fork of 34', 'Fork of 3.24']);
  const cut = await page.evaluate(`[...document.querySelectorAll('.take-card')].filter(e=>{const r=e.getBoundingClientRect(),a=document.querySelector('.takes-grid-area').getBoundingClientRect();return r.top<a.top||r.bottom>a.bottom+0.5||r.left<a.left||r.right>a.right+0.5}).length`);
  assert.equal(cut, 0, 'All sixteen takes are in view.');
  assert.ok(await page.evaluate('document.documentElement.scrollHeight<=innerHeight'), 'The Takes view does not scroll.');
  await page.evaluate('[...document.querySelectorAll(".takes-rounds button")][2].click()');
  await wait('[...document.querySelectorAll(".take-card footer span")].map(e=>e.textContent).join()==="Take 3.2.1,Take 3.2.2,Take 3.2.3,Take 3.2.4"');
  await wait('document.querySelector(".takes-round")?.textContent.includes("Wilder")');

  // A take of the fork of a fork exports to H.264 MP4 from its editor.
  await page.goto({ url: `${origin}/?project=${encodeURIComponent(deeper.runs[0].project_id)}`, timeout: 60_000 });
  await wait("!!document.querySelector('.sites-editor .stage-viewport') && !!document.querySelector('.sites-export button')");
  await page.evaluate("document.querySelector('.sites-export button').click()");
  await wait("!!document.querySelector('.sites-export a') || !!document.querySelector('.sites-export [role=alert]')", 180_000);
  const exported = await page.evaluate("({link:document.querySelector('.sites-export a')?.href,error:document.querySelector('.sites-export [role=alert]')?.textContent})") as { link?: string; error?: string };
  assert.ok(exported.link, exported.error);
  const bytes = await page.evaluate("fetch(document.querySelector('.sites-export a').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))") as number[];
  const file = path.join(root, 'fork.mp4'); await writeFile(file, Uint8Array.from(bytes));
  const probe = JSON.parse((await exec('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,nb_frames:format=duration', '-of', 'json', file])).stdout);
  assert.equal(probe.streams[0].codec_name, 'h264'); assert.ok(Number(probe.format.duration) > 0);

  // Archive acts on the whole set.
  await api(`/api/projects/${first.runs[5].project_id}/archive`, { archived: true });
  assert.deepEqual(await cards(), []); assert.equal((await cards(true)).length, 1, 'The archived set keeps one card.');
  assert.equal((await db.prepare("SELECT count(*) n FROM projects p JOIN comparison_runs r ON r.project_id = p.id JOIN comparison_batches b ON b.id = r.batch_id WHERE b.set_id = ? AND p.archived_at IS NULL").bind(first.id).first() as { n: number }).n, 0);
  await api(`/api/projects/${first.runs[5].project_id}/archive`, { archived: false });

  // Default model and effort fill a round that names none.
  await api('/api/preferences', { model: 'synthetic-default', effort: 'high' });
  const defaults = await api('/api/comparisons', { requestId: crypto.randomUUID(), name: 'Defaults' });
  const prepared = await api(`/api/comparisons/${defaults.id}/prepare`, definition('Defaults', 1, { kind: 'scratch', setId: first.id }));
  const applied = JSON.parse((await db.prepare('SELECT inputs FROM comparison_runs WHERE batch_id = ?').bind(prepared.id).first() as { inputs: string }).inputs);
  assert.deepEqual([applied.model, applied.thinking], ['synthetic-default', 'high']); await api(`/api/comparisons/${defaults.id}/cancel`, {});

  // Bridge ops (artifact/app/rounds.ts): a conversation forks a take and adds a round, as the Takes view does.
  let launched: string[] = [];
  const ops = takeOps((route, method = 'GET', data) => api(route, data, method), () => async (id: string) => { launched.push(id); });
  const viaBridge = await ops.forkTake({ projectId: deeper.runs[2].project_id, direction: 'Warmer palette', takes: 2, spread: 0.2 });
  assert.equal(viaBridge.setId, first.id, 'A bridge fork joins the parent’s set.');
  assert.deepEqual(viaBridge.takes.map((take: any) => take.label), ['3.2.3.1', '3.2.3.2'], 'Bridge fork takes carry lineage labels.');
  assert.deepEqual(launched, [viaBridge.roundId], 'The page starts building the fork at once.'); assert.equal(viaBridge.building, true);
  const forkDetail = await api(`/api/comparisons/${viaBridge.roundId}`);
  assert.deepEqual([forkDetail.kind, forkDetail.parentRunId, forkDetail.direction, forkDetail.spread], ['fork', deeper.runs[2].id, 'Warmer palette', 0.2]);
  const another = await ops.startRound({ projectId: first.runs[0].project_id, takes: 1 });
  assert.equal(another.setId, first.id, 'start_round with a take adds a round to its set.');
  assert.equal((await api(`/api/comparisons/${another.roundId}`)).definition.shared.brief, first.definition.shared.brief, 'The new round reuses the set’s brief.');
  const listing = await ops.takes({ projectId: first.runs[0].project_id });
  assert.ok([viaBridge.roundId, another.roundId].every(id => listing.rounds.some((item: any) => item.roundId === id)), 'takes lists the new rounds.');
  assert.equal(listing.rounds.flatMap((item: any) => item.takes).filter((take: any) => take.starred).length, 1, 'One take is starred.');
  await assert.rejects(ops.forkTake({ projectId: viaBridge.takes[0].projectId }), /has not finished/, 'An unbuilt take cannot be forked.');
  await assert.rejects(ops.startRound({ brief: 'x', takes: 17 }), /1 to 16/);
  const fresh = await takeOps((route, method = 'GET', data) => api(route, data, method), () => undefined).startRound({ brief: 'A logo sting. Bold type.', takes: 2 });
  assert.equal(fresh.building, false); assert.match(fresh.note, /comparison-runner/); assert.notEqual(fresh.setId, first.id);
  assert.equal((await api(`/api/comparisons/${fresh.roundId}`)).name, 'A logo sting', 'A new set is named from its brief.');

  // Artifact storage round trip: the artifact keeps one unit per project plus shared rows. Split this store into units,
  // rebuild it, and read the same rows and the same take tree back.
  await runtime.dispose(); disposed = true;
  const SQL = await initSqlJs(), journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')).entries;
  const migrations: Migration[] = await Promise.all(journal.map(async (entry: any) => ({ tag: entry.tag, sql: await readFile(`drizzle/${entry.tag}.sql`, 'utf8') })));
  const files = (await readdir(path.join(root, 'site'), { recursive: true })).filter(name => name.endsWith('.sqlite')).map(name => path.join(root, 'site', name));
  const stored = [];
  for (const file of files) { const db = new SQL.Database(await readFile(file)); if (db.exec("SELECT 1 FROM sqlite_master WHERE name = 'comparison_batches'").length) stored.push(db); else db.close(); }
  assert.equal(stored.length, 1, 'One D1 store holds the take tree.');
  const source = stored[0], contents = (db: any) => Object.fromEntries((db.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('local_migrations', 'sqlite_sequence', 'd1_migrations', '_cf_KV', '_cf_METADATA') ORDER BY name")[0]?.values ?? []).map(([name]: any) => [name, (db.exec(`SELECT * FROM "${name}"`)[0]?.values ?? []).map((row: unknown[]) => JSON.stringify(row)).sort()]));
  // workerd's own bookkeeping tables are not Eddy's and never reach the artifact.
  for (const table of ['_cf_KV', '_cf_METADATA', 'd1_migrations']) source.run(`DROP TABLE IF EXISTS "${table}"`);
  assert.deepEqual(unplaced(source as any), [], 'Every table, owner_preferences included, has a place in the artifact store.');
  const units = partition(source as any), rebuilt = new SQL.Database();
  assemble(rebuilt as any, [...units.values()].map(unit => JSON.parse(serialize(unit))), migrations);
  const original = contents(source), copy = contents(rebuilt);
  for (const table of ['comparison_batches', 'comparison_runs', 'projects', 'owner_preferences', 'source_snapshots', 'assets']) assert.deepEqual(copy[table], original[table], `${table} survives the artifact storage round trip.`);
  const runs = (rebuilt.exec('SELECT r.id, r.slot, r.batch_id, b.kind, b.parent_run_id, b.created_at FROM comparison_runs r JOIN comparison_batches b ON b.id = r.batch_id WHERE b.set_id = ?', [first.id])[0]?.values ?? [])
    .map(([id, slot, batch, kind, parent, created]: any) => ({ id, slot, batch: { id: batch, kind, parent_run_id: parent, created_at: created } }));
  const labels = takeLabels(runs);
  assert.deepEqual([take3, take32, deeper.runs[3]].map((run: any) => labels.get(run.id)), ['3', '3.2', '3.2.4'], 'Labels and parents read back from the rebuilt store.');
  console.log(`PASS: a round of 16, a fork of 4 from take 3 and a fork of 4 from 3.2 build with lineage labels and parents; forks start from the parent's saved source with copied media; the set is one library card, archived as one; a forked take exports to H.264 MP4; defaults fill unnamed models; 16 takes fit at 1440×820; the bridge ops fork a take and add rounds to a set; the tree survives the artifact's project-unit storage round trip.`);
} finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await browser.close({ silent: true }); if (!disposed) await runtime.dispose(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
