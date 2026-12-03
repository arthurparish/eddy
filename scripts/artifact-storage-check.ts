// Per-project storage in the Claude artifact.
//   npx tsx scripts/artifact-storage-check.ts [store.sqlite]
// Part 1 (Node): a store splits into project units and rebuilds row for row, units saved under older schemas load,
// and units from a newer Eddy are refused. Part 2 (built page in headless Chrome, local viewer stand-in): a
// single-snapshot store converts to units without loss, a change uploads only its project, a save from an
// out-of-date copy is refused, and another device opens the converted store.
// Without an argument the snapshot is synthetic, made by Eddy's own Worker. Run `npm run artifact:build` first.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import initSqlJs from 'sql.js';
import { SHARED, assemble, partition, serialize, tables, unitOf, unplaced, type Migration } from '../artifact/app/projectRows';
import { blankDocument } from '../src/shared/compositionSession';
// @ts-ignore JavaScript helpers
import { artifactRuntime } from './artifact-runtime.mjs';
// @ts-ignore
import { artifactViewer } from './artifact-local.mjs';
// @ts-ignore
import { openEddyBrowser } from './eddy-browser.mjs';

const step = (message: string) => console.log('PASS', message);
const SQL = await initSqlJs();
const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')).entries as { tag: string }[];
const migrations: Migration[] = await Promise.all(journal.map(async e => ({ tag: e.tag, sql: await readFile(`drizzle/${e.tag}.sql`, 'utf8') })));
const contents = (db: any) => Object.fromEntries(tables(db).filter(t => t !== 'sqlite_sequence').map(t => [t, (db.exec(`SELECT * FROM "${t}"`)[0]?.values ?? []).map((r: unknown[]) => JSON.stringify(r)).sort()]));
const schema = (db: any) => db.exec("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")[0].values.map((r: unknown[]) => r.map(v => String(v).replace(/\s+/g, ' ')).join('|'));
const origin = 'http://127.0.0.1';

// A single-snapshot store, and what Eddy's own routes say each project holds.
const work = await mkdtemp(path.join(os.tmpdir(), 'eddy-storage-'));
const given = process.argv[2];
let image: Uint8Array;
if (given) image = await readFile(given);
else {
  const runtime = await artifactRuntime(work, 'drizzle', { EDDY_LOCAL_OWNER: 'local-owner' }, 'dist');
  for (const title of ['Storage check one', 'Storage check two']) {
    const response = await runtime.dispatchFetch(origin + '/api/projects', { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ document: { ...blankDocument(crypto.randomUUID(), title), width: 320, height: 180 } }) });
    assert.equal(response.status, 201, await response.clone().text());
  }
  await runtime.dispose();
  image = await readFile(path.join(work, 'artifact.sqlite'));
}
const source = new SQL.Database(image);
const projectIds = (source.exec('SELECT id FROM projects WHERE deleted_at IS NULL')[0]?.values ?? []).map(r => String(r[0]));
assert.ok(projectIds.length >= 2, 'The snapshot needs at least two projects.');

// ---- Part 1: units ----
assert.deepEqual(unplaced(source as any), []); step('every table has a place');
const units = partition(source as any);
assert.deepEqual(new Set(units.keys()), new Set([...projectIds, ...(source.exec('SELECT id FROM projects WHERE deleted_at IS NOT NULL')[0]?.values ?? []).map(r => String(r[0])), SHARED]));
const rebuilt = new SQL.Database();
assemble(rebuilt as any, [...units.values()].map(u => JSON.parse(serialize(u))), migrations);
assert.deepEqual(contents(rebuilt), contents(source)); assert.deepEqual(schema(rebuilt), schema(source)); step(`${units.size - 1} project unit(s) and shared rows rebuild the store row for row`);
for (const [unit, value] of partition(rebuilt as any)) assert.equal(serialize(value), serialize(units.get(unit)!), `unit ${unit} serializes stably`);
step('rebuilt units serialize identically, so unchanged projects are not uploaded again');
// A save serialises only the units its writes touched: each must come out exactly as the full partition makes it.
for (const [id, value] of units) assert.equal(serialize(partition(source as any, new Set([id])).get(id)!), serialize(value), `unit ${id} alone matches the full partition`);
{ const pair = new Set([projectIds[0], SHARED]), some = partition(source as any, pair); assert.deepEqual(new Set(some.keys()), pair); for (const id of pair) assert.equal(serialize(some.get(id)!), serialize(units.get(id)!)); }
for (const table of tables(source as any)) for (const [rowid] of (source.exec(`SELECT rowid FROM "${table}" LIMIT 5`)[0]?.values ?? [])) {
  const owner = unitOf(source as any, table, Number(rowid)); if (table === 'local_migrations' || table === 'sqlite_sequence') continue;
  const found = [...units].filter(([, value]) => value.tables[table]?.rows.some(row => JSON.stringify(row) === JSON.stringify(source.exec(`SELECT * FROM "${table}" WHERE rowid = ${Number(rowid)}`)[0].values[0]))).map(([id]) => id);
  assert.ok(owner !== undefined && found.includes(owner), `${table} row ${rowid} is attributed to its unit (${owner}; in ${found.join(', ')})`);
}
step('a unit serialised on its own, or with others, equals the full partition, and written rows map to their units');
{
  // A project saved by an older page (two migrations ago) loads beside current units and is migrated with them.
  const older = new SQL.Database(), level = migrations.length - 2;
  older.run('CREATE TABLE local_migrations (name TEXT PRIMARY KEY)');
  for (const m of migrations.slice(0, level)) { for (const s of m.sql.split('--> statement-breakpoint').map(p => p.trim()).filter(Boolean)) older.run(s); older.run('INSERT INTO local_migrations VALUES (?)', [m.tag]); }
  const doc = blankDocument('00000000-0000-4000-8000-00000000aaaa', 'Older unit');
  older.run("INSERT INTO projects (id, owner_id, title, revision, mutation_id, updated_at, context_json) VALUES (?, 'local-owner', ?, 0, 'm', '2026-01-01T00:00:00.000Z', '{}')", [doc.id, doc.name]);
  const old = partition(older as any).get(doc.id)!; assert.equal(old.migrations.length, level);
  const mixed = new SQL.Database(); assemble(mixed as any, [...[...units.values()], old].map(u => JSON.parse(serialize(u))), migrations);
  assert.equal(mixed.exec('SELECT count(*) FROM projects')[0].values[0][0], Number(source.exec('SELECT count(*) FROM projects')[0].values[0][0]) + 1);
  assert.equal(mixed.exec('SELECT count(*) FROM local_migrations')[0].values[0][0], migrations.length); step('a unit saved under an older schema loads and is migrated');
  const newer = { ...JSON.parse(serialize(units.get(projectIds[0])!)), migrations: [...migrations.map(m => m.tag), '9999_future'] };
  assert.throws(() => assemble(new SQL.Database() as any, [newer], migrations), /newer or different Eddy/); step('a unit from a newer Eddy is refused, not guessed at');
}

// ---- Part 2: the page ----
const expected: Record<string, unknown> = {};
{
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eddy-storage-read-'));
  await import('node:fs/promises').then(fs => fs.writeFile(path.join(dir, 'artifact.sqlite'), image));
  const runtime = await artifactRuntime(dir, 'drizzle', { EDDY_LOCAL_OWNER: 'local-owner' }, 'dist');
  for (const id of projectIds) expected[id] = await (await runtime.dispatchFetch(`${origin}/api/projects/${id}/workspace`)).json();
  await runtime.dispose(); await rm(dir, { recursive: true, force: true });
}
const viewer = await artifactViewer(), browser = await openEddyBrowser(), logs: string[] = [];
const statePart = 'legacy-snapshot-part';
viewer.blobs.set(statePart, { type: 'application/json', body: Buffer.from(JSON.stringify({ data: gzipSync(image).toString('base64') })) });
viewer.docs.set('eddy/state', { generation: 7, parts: [statePart], savedAt: '2026-12-01T00:00:00.000Z', history: [] });
const newPage = async (fresh = false, route = '/') => {
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: (log: any) => logs.push(`${log.type}: ${log.text}`.slice(0, 300)), onLog: () => {} });
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  if (fresh) { await page.goto({ url: viewer.origin + '/_f/1/eddy.css', timeout: 30_000 }); await page.evaluate(`new Promise(r => { const q = indexedDB.deleteDatabase('eddy'); q.onsuccess = q.onerror = q.onblocked = r; })`); }
  await page.goto({ url: viewer.origin + route, timeout: 30_000 }); return page;
};
const until = async (check: () => Promise<unknown> | unknown, label: string, ms = 60_000) => { const end = Date.now() + ms; for (;;) { if (await check()) return; if (Date.now() > end) throw new Error(`Timed out: ${label}\n${logs.slice(-12).join('\n')}`); await new Promise(r => setTimeout(r, 200)); } };
const api = (page: any, route: string, method = 'GET', body?: unknown) => page.evaluate(`fetch(${JSON.stringify(route)}, ${JSON.stringify(body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })}).then(async r => ({ status: r.status, body: await r.json() }))`);
const saveState = (page: any) => page.evaluate(`document.querySelector('.eddy-status')?.dataset.state ?? ''`);
const unit = (id: string) => viewer.docs.get('projects/' + id);
try {
  let page = await newPage(true);
  await until(async () => viewer.docs.get('eddy/meta')?.format === 2, 'conversion to project units');
  const state = viewer.docs.get('eddy/state');
  assert.equal(state.generation, 8); assert.deepEqual(state.parts, [statePart]); assert.ok(viewer.blobs.has(statePart));
  step('converts once; the snapshot and its data are kept, and its generation moves on so old pages stop saving');
  for (const id of projectIds) assert.equal(unit(id)?.version, 1, `projects/${id}`);
  assert.equal(viewer.docs.get('eddy/shared')?.version, 1); step(`each of ${projectIds.length} projects is its own document`);
  for (const id of projectIds) assert.deepEqual((await api(page, `/api/projects/${id}/workspace`)).body, expected[id]);
  step('the converted page shows every project exactly as the snapshot held it');

  // One project changes: only it is uploaded.
  const [changed, other] = projectIds, current = (await api(page, `/api/projects/${changed}/workspace`)).body;
  const renamed = await api(page, `/api/projects/${changed}/workspace`, 'PUT', { expectedRevision: current.workspaceRevision, document: { ...current.document, background: '#123456' } });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  await until(() => unit(changed)?.version === 2 && saveState(page).then((s: string) => s === 'saved'), 'per-project save');
  assert.equal(unit(other).version, 1); step('a change uploads only the project it touched');

  // Another device saves the same project; this page's next save of it must not overwrite that.
  const mine = unit(changed), theirs = { ...mine, version: 3, holder: 'another-device', parts: ['their-part'] };
  viewer.docs.set('projects/' + changed, theirs);
  const again = (await api(page, `/api/projects/${changed}/workspace`)).body;
  await api(page, `/api/projects/${changed}/workspace`, 'PUT', { expectedRevision: again.workspaceRevision, document: { ...again.document, background: '#654321' } });
  await until(async () => await saveState(page) === 'readonly', 'stale copy refused', 30_000);
  assert.deepEqual(unit(changed), theirs);
  assert.match(await page.evaluate(`document.querySelector('.eddy-status').innerText`), /saved from another window or device/);
  assert.equal((await api(page, `/api/projects/${other}/workspace`, 'PUT', { expectedRevision: 0, document: {} })).status, 423);
  step('a save from an out-of-date copy is refused, the newer copy is untouched, and the page stops writing');
  viewer.docs.set('projects/' + changed, mine);
  await page.close(); viewer.leases.clear();

  // Restore the real copy and open on a second device with empty browser storage.
  page = await newPage(true); viewer.leases.clear(); await page.goto({ url: viewer.origin + '/', timeout: 30_000 });
  await until(async () => (await page.evaluate('document.body.innerText')).includes('Start blank'), 'second device');
  for (const id of projectIds) {
    const shown = (await api(page, `/api/projects/${id}/workspace`)).body;
    if (id === changed) assert.equal(shown.document.background, '#123456'); else assert.deepEqual(shown, expected[id]);
  }
  step('another device opens the converted store from project units');

  // Media is content-addressed: a copy into another project adds a document, not bytes.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const uploaded = await page.evaluate(`fetch('/api/projects/${changed}/assets', { method: 'POST', headers: { 'Content-Type': 'image/png', 'X-Filename': 'pixel.png' }, body: Uint8Array.from(atob('${png}'), c => c.charCodeAt(0)) }).then(r => r.json())`) as { id: string };
  const copied = await api(page, `/api/projects/${other}/assets/copy`, 'POST', { projectId: changed, assetId: uploaded.id });
  assert.equal(copied.status, 201, JSON.stringify(copied.body));
  const mediaDocs = () => [...viewer.docs].filter(([key]) => key.startsWith('objects/'));
  await until(async () => mediaDocs().filter(([key]) => !key.startsWith('objects/blob-')).length === 2 && await saveState(page) === 'saved', 'media saved');
  const blobs = mediaDocs().filter(([key]) => key.startsWith('objects/blob-')), objects = mediaDocs().filter(([key]) => !key.startsWith('objects/blob-'));
  assert.equal(blobs.length, 1, 'one stored copy of the file'); assert.ok(objects.every(([, doc]) => doc.sha256 === blobs[0][1].sha256 && !doc.parts), 'both projects name the same blob');
  const part = blobs[0][1].parts[0];
  step('a file copied into another project is stored once; the copy adds a document, not bytes');

  // A fresh device loads media metadata at start and a project's media when that project opens. Both projects are
  // archived first, so no library card renders them (a card's thumbnail is a use).
  for (const id of [changed, other]) assert.equal((await api(page, `/api/projects/${id}/archive`, 'POST', { archived: true })).status, 200);
  await until(async () => unit(other)?.version > 1 && await saveState(page) === 'saved', 'archived');
  await page.close(); viewer.leases.clear();
  const readsBefore = viewer.blobReads.length; page = await newPage(true);
  await until(async () => (await page.evaluate('document.body.innerText')).includes('Start blank'), 'third device');
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.ok(!viewer.blobReads.slice(readsBefore).includes(part), 'media is not downloaded when the page opens');
  assert.equal((await api(page, `/api/projects/${other}/workspace`)).status, 200); assert.ok(viewer.blobReads.slice(readsBefore).includes(part), 'opening the project loads its media');
  const length = await page.evaluate(`fetch('/api/projects/${other}/assets/${copied.body.id}').then(r => r.arrayBuffer()).then(b => b.byteLength)`);
  assert.equal(length, Buffer.from(png, 'base64').length);
  step('a page loads media metadata at start and a project’s bytes when that project opens');

  // Deleting a project keeps its media until reclamation runs; a blob another project uses is never removed early.
  const before = unit(other)?.version ?? 0;
  const deleted = await api(page, `/api/projects/${other}/delete`, 'POST', { confirmation: other }); assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  await until(async () => (unit(other)?.version ?? 0) > before && await saveState(page) === 'saved', 'project deletion saved');
  assert.equal((await api(page, `/api/projects/${other}/workspace`)).status, 404, 'the deleted project is gone');
  assert.equal(mediaDocs().filter(([key]) => key.startsWith('objects/blob-')).length, 1); assert.ok(viewer.blobs.has(part), 'the shared blob stays while a project uses it');
  assert.equal(await page.evaluate(`fetch('/api/projects/${changed}/assets/${uploaded.id}').then(r => r.arrayBuffer()).then(b => b.byteLength)`), Buffer.from(png, 'base64').length);
  step('deleting a project leaves the shared blob and the other project’s media intact');
  const bad = logs.filter(l => /^error|exception/i.test(l));
  if (bad.length) console.log('page errors:', [...new Set(bad)].slice(0, 8).join('\n'));
} finally { await browser.close({ silent: true }); await viewer.close(); await rm(work, { recursive: true, force: true }); }
