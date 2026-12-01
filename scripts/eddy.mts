// Command-line access to a running local Eddy: MCP tools, and moving projects in and out as portable files.
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { packAssets, portableByteLimit, unpackAssets } from '../src/editor/portableAssets';
import { documentAssets } from '../src/shared/documentAssets';
import { validateDocument } from '../src/shared/documentValidation';

const origin = `http://127.0.0.1:${process.env.EDDY_PORT || 4174}`;
const usage = `Usage:
  npm run eddy -- tools
  npm run eddy -- call <tool> [json | @file.json] [--out <folder>]
  npm run eddy -- projects
  npm run eddy -- export <folder> [project-id ...]     (all active projects when no id is given)
  npm run eddy -- import <file.eddy.json | folder> ...`;

const request = async (route: string, init: RequestInit = {}) => {
  const response = await fetch(origin + route, { ...init, headers: { Origin: origin, ...init.headers } })
    .catch(() => { throw new Error(`Eddy is not running at ${origin}. Start it with npm start.`); });
  if (!response.ok) {
    const body = await response.text();
    let message = body; try { message = JSON.parse(body).error ?? body; } catch { /* Plain-text failure. */ }
    throw new Error(`${route}: ${response.status} ${message.slice(0, 600)}`);
  }
  return response;
};
const api = async (route: string, method = 'GET', data?: unknown) => (await request(route, data === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })).json() as Promise<any>;

async function rpc(method: string, params: unknown = {}) {
  // MCP callers send no Origin header: Eddy rejects browser-originated MCP requests.
  const response = await fetch(origin + '/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    .catch(() => { throw new Error(`Eddy is not running at ${origin}. Start it with npm start.`); });
  const text = await response.text();
  const line = response.headers.get('content-type')?.includes('text/event-stream') ? text.split('\n').filter(value => value.startsWith('data: ')).at(-1)?.slice(6) : text;
  const value = JSON.parse(line ?? '{}');
  if (value.error) throw new Error(typeof value.error === 'string' ? value.error : value.error.message);
  return value.result;
}

async function projects() {
  const items: { id: string; title: string; revision: number }[] = [];
  let cursor: string | null = null;
  do {
    const page: any = await api('/api/projects' + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''));
    items.push(...page.items); cursor = page.nextCursor;
  } while (cursor);
  return items;
}

// The editor's own packer fetches root-relative asset URLs and uses FileReader; supply both outside a browser.
const nativeFetch = globalThis.fetch;
globalThis.fetch = ((input: any, init?: RequestInit) => nativeFetch(typeof input === 'string' && input.startsWith('/') ? origin + input : input, init)) as typeof fetch;
(globalThis as any).FileReader ??= class {
  result = ''; error: unknown = null; onload?: () => void; onerror?: () => void;
  readAsDataURL(blob: Blob) { blob.arrayBuffer().then(bytes => { this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`; this.onload?.(); }, error => { this.error = error; this.onerror?.(); }); }
};

async function exportProjects(folder: string, ids: string[]) {
  const available = await projects();
  const chosen = ids.length ? ids.map(id => available.find(project => project.id === id) ?? (() => { throw new Error(`No active project ${id}.`); })()) : available;
  await mkdir(folder, { recursive: true });
  for (const project of chosen) {
    const workspace = await api(`/api/projects/${project.id}/workspace`);
    const assets = await packAssets(workspace.document);
    const snapshot = { format: 'eddy-project-snapshot', formatVersion: 1, snapshotId: randomUUID(), projectId: project.id, projectTitle: workspace.projectTitle ?? workspace.document.name,
      baseSourceRevision: workspace.document.sourceRevision ?? null, exportedAt: new Date().toISOString(), document: workspace.document, assets };
    const body = JSON.stringify(snapshot, null, 2) + '\n';
    if (Buffer.byteLength(body) > portableByteLimit) throw new Error(`${project.title} exceeds the 150 MB portable limit.`);
    const file = path.join(folder, `${project.id}.eddy.json`);
    await writeFile(file, body);
    console.log(`${project.title} -> ${file} (${assets.length} media, ${Buffer.byteLength(body)} bytes)`);
  }
}

async function importFile(file: string) {
  if ((await stat(file)).size > portableByteLimit) throw new Error(`${file} exceeds the 150 MB portable limit.`);
  const data = JSON.parse(await readFile(file, 'utf8')), document = data.document, assets = data.assets ?? [];
  if (data.format !== 'eddy-project-snapshot' || data.formatVersion !== 1) throw new Error(`${file} is not an Eddy project snapshot.`);
  validateDocument(document);
  const packaged = new Set(assets.map((asset: any) => asset?.src));
  if (documentAssets(document).some(reference => !packaged.has(reference.src))) throw new Error(`${file} is missing referenced media.`);
  // Create without media, upload each asset, then save the remapped document: the same order the editor uses.
  const empty = structuredClone(document);
  documentAssets(empty).forEach(reference => reference.replace(''));
  empty.elements = empty.elements.filter((element: any) => element.kind !== 'audio').map((element: any) => element.videoAppearance?.audio ? { ...element, videoAppearance: { ...element.videoAppearance, audio: undefined } } : element);
  let workspace = await api('/api/projects', 'POST', { document: assets.length ? empty : document, workingOnly: assets.length > 0 });
  const id = workspace.document.id;
  if (assets.length) {
    const restored = await unpackAssets({ ...document, id }, assets, async (upload, generation, importMode) => {
      const asset = await (await request(`/api/projects/${id}/assets`, { method: 'POST', headers: { 'Content-Type': upload.type, 'X-Filename': encodeURIComponent(upload.name) }, body: upload })).json() as { url: string };
      if (generation) await api(asset.url + '/info', 'POST', { generation });
      if (importMode) await api(asset.url + '/preferences', 'POST', { importMode });
      return asset.url;
    });
    await api(`/api/projects/${id}/workspace`, 'PUT', { expectedRevision: workspace.workspaceRevision, document: restored });
    workspace = await api(`/api/projects/${id}/workspace`);
    await api(`/api/projects/${id}/commit`, 'POST', { expectedRevision: workspace.workspaceRevision, expectedCommittedRevision: null });
  }
  console.log(`${data.projectTitle ?? document.name} <- ${file} (project ${id}, ${assets.length} media)`);
}

async function callTool(name: string, raw: string | undefined, out: string) {
  if (!/^eddy_/.test(name)) name = 'eddy_' + name;
  const args = raw === undefined ? {} : JSON.parse(raw.startsWith('@') ? await readFile(raw.slice(1), 'utf8') : raw);
  const result = await rpc('tools/call', { name, arguments: args });
  let image = 0;
  for (const item of result.content ?? []) {
    if (item.type !== 'image') { console.log(item.text); continue; }
    await mkdir(out, { recursive: true });
    const file = path.join(out, `${name}-${Date.now()}-${++image}.png`);
    await writeFile(file, Buffer.from(item.data, 'base64')); console.log(file);
  }
  if (result.isError) process.exitCode = 1;
}

try {
  const argv = process.argv.slice(2), outAt = argv.indexOf('--out');
  const out = outAt < 0 ? '.cache/frames' : argv.splice(outAt, 2)[1];
  if (!out) throw new Error(usage);
  const [command, ...rest] = argv;
  if (command === 'tools') for (const tool of (await rpc('tools/list')).tools) console.log(`${tool.name}  ${tool.description.split('. ')[0]}`);
  else if (command === 'call' && rest[0]) await callTool(rest[0], rest[1], out);
  else if (command === 'projects') for (const project of await projects()) console.log(`${project.id}  r${project.revision}  ${project.title}`);
  else if (command === 'export' && rest[0]) await exportProjects(rest[0], rest.slice(1));
  else if (command === 'import' && rest.length) {
    for (const target of rest) {
      const files = (await stat(target)).isDirectory() ? (await readdir(target)).filter(file => file.endsWith('.eddy.json')).sort().map(file => path.join(target, file)) : [target];
      for (const file of files) await importFile(file);
    }
  } else { console.error(usage); process.exitCode = 2; }
} catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
