// Lets a Claude conversation drive this open page. A conversation writes bridge/<id> with
// {op, name?, arguments?, status:'pending'}; the page executes it and writes the result back to the same document.
// Documents are owner/editor-only (declared access rules) and one page at a time answers.
import type { ToolResult } from './agent';
import { steadyInterval } from './background';
import { note } from './diagnostics';

type Handlers = { tool(name: string, args: Record<string, unknown>): Promise<ToolResult>; tools(): Promise<unknown>; exportMp4(input: any, signal?: AbortSignal): Promise<{ blob: Blob; detail: object }>; exportProject(input: any): Promise<object>; importProject(input: any): Promise<object>; open(input: any): Promise<object>; changed(): void; status(): Promise<object> ; startRound(args: any): Promise<object>; forkTake(args: any): Promise<object>; takes(args: any): Promise<object> };
// Answers keep the request's op and name only: the arguments may hold claim tokens and whole source trees.
const beatMs = 60_000;
// MP4s up to the conversation upload limit go back as one asset; larger ones as parts of this size, in order.
const singleBytes = 20 * 1024 * 1024, partBytes = 10 * 1024 * 1024;
// Results (MP4s, exported JSON, images) are kept this long, then their assets are deleted; the request stays, marked.
const keepResultsMs = 7 * 24 * 60 * 60 * 1000;
const resultAssets = (value: any, found: string[] = []): string[] => {
  if (Array.isArray(value)) value.forEach(item => resultAssets(item, found));
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) {
    if ((key === 'asset' || key === 'resultAsset') && typeof item === 'string') found.push(item);
    else if (key === 'parts' && Array.isArray(item)) item.forEach(part => typeof part === 'string' && found.push(part));
    else resultAssets(item, found);
  }
  return found;
};
const brief = (request: any) => ({ op: request.op ?? null, ...(request.name ? { name: request.name } : {}) });
export function startBridge(db: any, assets: any, handlers: Handlers, writable: () => boolean) {
  // `finished` keeps a request answered here from running again when a stale read still shows it pending.
  const running = new Set<string>(), finished = new Set<string>(), controllers = new Map<string, AbortController>();
  const store = async (blob: Blob, type: string) => (await assets.upload(blob, { type })).id as string;
  const reply = async (id: string, request: any, body: any) => {
    // Documents hold 256 KiB; larger answers become an asset the conversation can read by id.
    if (JSON.stringify(body).length > 180_000) body = { resultAsset: await store(new Blob([JSON.stringify(body)], { type: 'application/json' }), 'application/json') };
    await db.doc(`bridge/${id}`).set({ ...brief(request), status: 'done', finishedAt: new Date().toISOString(), ...body });
  };
  const execute = async (id: string, request: any) => {
    running.add(id);
    // Nudge the build runner: its own timer is slow while the page is hidden.
    const stop = steadyInterval(() => window.dispatchEvent(new Event('eddy-wake')), 2000);
    try {
      await db.doc(`bridge/${id}`).set({ ...brief(request), status: 'running', startedAt: new Date().toISOString() });
      let args = request.arguments ?? {};
      // Requests hold 256 KiB; larger arguments arrive as an uploaded JSON asset.
      if (request.argumentsAsset) { const response = await fetch('/_blob/' + request.argumentsAsset); if (!response.ok) throw new Error('argumentsAsset could not be read.'); args = { ...await response.json(), ...args }; }
      if (Array.isArray(args.keep) && /(^|_)write_source$/.test(String(request.name))) {
        // keep: unchanged files the conversation need not resend.
        const { keep, ...rest } = args, current = await handlers.tool('eddy_read_source', { sessionId: args.sessionId }), saved = JSON.parse(current.content[0].text!);
        if (!saved.files) throw new Error(current.content[0].text);
        for (const name of keep) if (!Object.hasOwn(saved.files, name)) throw new Error(`keep: ${name} is not in the saved source.`);
        args = { ...rest, files: { ...Object.fromEntries(keep.map((name: string) => [name, saved.files[name]])), ...rest.files } };
      }
      if (request.op === 'tools') await reply(id, request, { result: await handlers.tools() });
      else if (request.op === 'status') await reply(id, request, { result: await handlers.status() });
      else if (request.op === 'tool') {
        const result = await handlers.tool(String(request.name).startsWith('eddy_') ? String(request.name) : 'eddy_' + request.name, args);
        const content = [];
        for (const item of result.content) content.push(item.type === 'image' ? { type: 'image', asset: await store(new Blob([Uint8Array.from(atob(item.data!), c => c.charCodeAt(0)) as BlobPart], { type: item.mimeType }), item.mimeType!) } : item);
        await reply(id, request, { isError: Boolean(result.isError), result: content });
        if (/create_session|cancel|complete/.test(String(request.name))) handlers.changed();
      } else if (request.op === 'export_mp4') {
        const controller = new AbortController(); controllers.set(id, controller);
        const until = request.deadline ? Date.parse(request.deadline) - Date.now() : Infinity;
        const timer = Number.isFinite(until) ? setTimeout(() => controller.abort(new Error(`Stopped at the request's deadline (${request.deadline}).`)), Math.max(0, until)) : undefined;
        try {
          const { blob, detail } = await handlers.exportMp4(args, controller.signal);
          if (controller.signal.aborted) throw controller.signal.reason ?? new Error('Cancelled.');
          if (blob.size <= singleBytes) await reply(id, request, { result: { ...detail, asset: await store(blob, 'video/mp4'), bytes: blob.size } });
          else {
            const parts: string[] = [];
            for (let offset = 0; offset < blob.size; offset += partBytes) parts.push(await store(blob.slice(offset, offset + partBytes, 'video/mp4'), 'video/mp4'));
            await reply(id, request, { result: { ...detail, parts, bytes: blob.size } });
          }
        } catch (error) { throw controller.signal.aborted ? controller.signal.reason ?? error : error; }
        finally { clearTimeout(timer); controllers.delete(id); }
      } else if (request.op === 'export_project') await reply(id, request, { result: { asset: await store(new Blob([JSON.stringify(await handlers.exportProject(args))], { type: 'application/json' }), 'application/json') } });
      else if (request.op === 'import_project') { await reply(id, request, { result: await handlers.importProject(args) }); handlers.changed(); }
      else if (request.op === 'open') await reply(id, request, { result: await handlers.open(args) });
      else if (request.op === 'start_round') { await reply(id, request, { result: await handlers.startRound(args) }); handlers.changed(); }
      else if (request.op === 'fork_take') { await reply(id, request, { result: await handlers.forkTake(args) }); handlers.changed(); }
      else if (request.op === 'takes') await reply(id, request, { result: await handlers.takes(args) });
      else if (request.op === 'cancel') {
        const target = controllers.get(String(args.id ?? ''));
        target?.abort(new Error(`Cancelled by request ${id}.`));
        await reply(id, request, { result: { cancelled: Boolean(target), id: args.id ?? null } });
      }
      else throw new Error(`Unknown op ${request.op}. Use tools, status, tool, open, export_mp4, cancel, export_project, import_project, start_round, fork_take or takes.`);
    } catch (error: any) { await reply(id, request, { isError: true, result: [{ type: 'text', text: String(error?.message ?? error) }] }).catch(() => {}); }
    finally { stop(); finished.add(id); running.delete(id); }
  };
  // Conversations read eddy/page to tell whether any page is answering: `at` older than two beats means none is,
  // and requests will wait until a page opens. Only the answering (editing) page writes it.
  let beating = false;
  const beat = () => {
    if (!writable() || beating) return; beating = true;
    void db.doc('eddy/page').set({ answering: true, at: new Date().toISOString(), everySeconds: beatMs / 1000, visibility: document.visibilityState, release: __EDDY_RELEASE__, build: __EDDY_BUILD__, running: running.size })
      .catch(() => {}).finally(() => { beating = false; });
  };
  beat(); steadyInterval(beat, beatMs);
  const consider = (docs: any[]) => {
    if (!writable()) return;
    for (const doc of docs) {
      if (running.has(doc.id) || finished.has(doc.id)) continue;
      const request = structuredClone(doc.data());
      if (request.status !== 'pending') continue;
      // A request may say how long it is worth running; a page opened later answers it as expired instead.
      if (request.deadline && Date.parse(request.deadline) < Date.now()) { running.add(doc.id); void reply(doc.id, request, { isError: true, expired: true, result: [{ type: 'text', text: `No Eddy page picked this up before its deadline (${request.deadline}). Nothing was run.` }] }).finally(() => { finished.add(doc.id); running.delete(doc.id); }); continue; }
      void execute(doc.id, request);
    }
  };
  const pending = () => db.collection('bridge').where('status', '==', 'pending').limit(20);
  // A listener can end for good (the store stops answering, an `unavailable` error); subscribe again rather than go
  // deaf while the heartbeat says the page is answering.
  let stop = () => {};
  const listen = () => { stop = pending().onSnapshot((snapshot: any) => consider(snapshot.docs), (error: any) => { note(`bridge listener ended: ${error?.code ?? error}`); setTimeout(listen, 5_000); }); };
  listen();
  // Realtime delivery can also fall back to slow refreshes in a hidden page; a direct read catches anything missed.
  steadyInterval(() => { if (writable()) void pending().get().then((snapshot: any) => consider(snapshot.docs)).catch(() => {}); }, 20_000);
  // Expire old results: delete the assets a finished request returned and mark the request, keeping its record.
  const expire = async () => {
    if (!writable()) return;
    const cutoff = new Date(Date.now() - keepResultsMs).toISOString();
    const snapshot = await db.collection('bridge').where('finishedAt', '<', cutoff).limit(50).get();
    for (const doc of snapshot.docs) {
      const data = doc.data(); if (data.resultExpired) continue;
      for (const asset of resultAssets({ result: data.result, resultAsset: data.resultAsset })) await assets.delete(asset).catch(() => {});
      const { result: _result, resultAsset: _resultAsset, ...kept } = data;
      await db.doc(`bridge/${doc.id}`).set({ ...kept, resultExpired: true, expiredAt: new Date().toISOString() });
    }
  };
  setTimeout(() => void expire().catch(error => note(`bridge expiry: ${error?.message ?? error}`)), 30_000);
  steadyInterval(() => void expire().catch(error => note(`bridge expiry: ${error?.message ?? error}`)), 6 * 60 * 60 * 1000);
  return () => stop();
}
