import type { D1Database, R2Bucket, Fetcher } from '@cloudflare/workers-types';
import { ProjectStore, StoreError } from './projectStore';
import { validateDocument } from './validation';
import { CompositionSessionStore } from './sessionStore';
import { BrowserOperations, transportTiming } from './browserOperations';
import { handleMcp } from './mcp';
import { protectedResource, type McpAuthEnv } from './mcpAuth';
import { BenchmarkStore } from './benchmarkStore';
import { documentAssets } from '../src/shared/documentAssets';
import { cleanupProjects } from './projectLifecycle';
import { executorAvailability, restoredConfiguration } from './storeAvailability';
import { requestFailure, type Operation } from './operational';
import { analyzeSessionMedia } from './mediaAnalysis';
import { extractSessionAudio } from './audioExtraction';
import { transcribeSessionMedia } from './speechTranscription';
import { speechProviders, speechProvider, generateSpeech, type SpeechEnv } from './speech';
import { ownerMapping, siteMapping, type SiteMappingEnv } from './ownerMapping';
import { ComparisonStore, comparisonRunnerRoute } from './comparisonStore';

type Env = { DB: D1Database; BUCKET: R2Bucket; ASSETS: Fetcher } & SiteMappingEnv & McpAuthEnv & SpeechEnv & { EDDY_LOCAL_OWNER?: string };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow, noarchive' } });
function siteOwner(request: Request, env: Env) {
  if (env.EDDY_LOCAL_OWNER) return env.EDDY_LOCAL_OWNER;
  const email = request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
  if (!email) throw new StoreError(401, 'Sign in to access Eddy.');
  if (!env.SITE_USER_MAP) throw new StoreError(503, 'Site users are not configured.');
  const owners = ownerMapping(siteMapping(env), true);
  const owner = owners[email];
  if (!Object.hasOwn(owners, email) || typeof owner !== 'string' || !owner) throw new StoreError(403, 'This identity has no Eddy workspace access.');
  return owner;
}
async function body(request: Request, limit: number, signal?: AbortSignal) {
  if (Number(request.headers.get('content-length') ?? 0) > limit) throw new StoreError(413, 'File is too large.');
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const cancel = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener('abort', cancel);
  try {
    const chunks: Uint8Array[] = []; let length = 0;
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > limit) { await reader.cancel(); throw new StoreError(413, 'File is too large.'); }
      chunks.push(value);
    }
    signal?.throwIfAborted();
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
  } finally { signal?.removeEventListener('abort', cancel); reader.releaseLock(); }
}
async function parseInput(request: Request, limit = 1_500_000) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new StoreError(415, 'Expected JSON.');
  try {
    const value = JSON.parse(new TextDecoder().decode(await body(request, limit)));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StoreError(400, 'Expected a JSON object.');
    return value;
  }
  catch (error) { if (error instanceof StoreError) throw error; throw new StoreError(400, 'Invalid JSON.'); }
}
const revision = (value: unknown, zero = false) => { if (!Number.isSafeInteger(value) || Number(value) < (zero ? 0 : 1)) throw new StoreError(400, 'Expected a valid revision.'); return Number(value); };

export default {
  async scheduled(_event: unknown, env: Env) { await cleanupProjects(env.DB, env.BUCKET); await BrowserOperations.cleanup(env.DB, env.BUCKET); },
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    let operationalOwner:string|null=null;
    if (url.pathname === '/.well-known/oauth-protected-resource' && !env.EDDY_LOCAL_OWNER) {
      try { return json(protectedResource(env)); }
      catch (error) { if (error instanceof StoreError) return json({ error: error.message }, error.status); throw error; }
    }
    if (url.pathname === '/api/mcp') return handleMcp(request,env,parseInput);
    if (/^\/api\/comparison-(runner|run)\//.test(url.pathname)) return await comparisonRunnerRoute(request, env, parseInput) ?? json({ error: 'Comparison operation not found.' }, 404);
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex, nofollow, noarchive' } });
    try {
      let userId: string;
      try { userId = siteOwner(request, env); }
      catch (error) {
        if (error instanceof StoreError && error.status === 401 && ['/', '/index.html'].includes(url.pathname) && ['GET', 'HEAD'].includes(request.method)) {
          return new Response(request.method === 'HEAD' ? null : '<!doctype html><html lang="en"><meta name="robots" content="noindex,nofollow,noarchive"><title>Eddy</title><main><h1>Eddy</h1><p>Sign in to access your workspace.</p><a href="/signin-with-chatgpt">Sign in with ChatGPT</a></main></html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive' } });
        }
        throw error;
      }
      operationalOwner=userId;
      const authorize = () => { if (siteOwner(request, env) !== userId) throw new StoreError(403, 'Owner authorization changed.'); };
      const json = (value: unknown, status = 200) => { authorize(); return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow, noarchive' } }); };
      const input = async (request: Request, limit?: number) => { const value = await parseInput(request, limit); authorize(); return value; };
      if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request as never);
      if (!['GET','HEAD'].includes(request.method)) {
        if (request.headers.get('origin') !== url.origin || request.headers.get('sec-fetch-site') === 'cross-site') throw new StoreError(403, 'Cross-origin writes are not allowed.');
      }
      // Authenticated compact wake channel: no D1 work while idle. Hints never grant project access or assignment.
      const executorRoute = /^\/api\/composition\/sessions\/([a-zA-Z0-9-]+)\/executor$/.exec(url.pathname);
      if ((executorRoute || url.pathname === '/api/me') && request.method === 'GET') {
        await executorAvailability(env.DB,env.BUCKET,siteMapping(env));
        return json(executorRoute ? await new BrowserOperations(env.DB,env.BUCKET,userId,undefined,undefined,undefined,authorize).observe(executorRoute[1]) : {id:userId});
      }
      const generation=await env.DB.prepare('SELECT generation, (SELECT mutations_enabled FROM store_maintenance WHERE id = 1) ready, (SELECT restore_evidence FROM store_maintenance WHERE id = 1) evidence FROM store_generation').first<{generation:number;ready:number;evidence:string|null}>().catch(()=>null);
      if(generation?.generation!==1)throw new StoreError(503,'Legacy or uninitialized Sites store: provision a fresh D1 database with the autonomous schema.');
      if(generation.ready!==1)throw new StoreError(503,'Storage is offline for verified recovery. Retry after recovery completes.');
      if(!await restoredConfiguration(generation.evidence,siteMapping(env),'site'))throw new StoreError(503,'Current workspace identity configuration requires recovery verification.');
      const store = new ProjectStore(env.DB, env.BUCKET, userId, authorize);
      if(url.pathname==='/api/speech/providers' && request.method==='GET')return json(await speechProviders(env));
      const speechRoute=/^\/api\/projects\/([a-zA-Z0-9-]+)\/speech$/.exec(url.pathname);
      if(speechRoute && request.method==='POST') {
        const data=await input(request,24_000);
        return json(await generateSpeech(store,speechRoute[1],speechProvider(env,data.provider),data,async()=>authorize()),201);
      }
        const assetPreferences=/^\/api\/projects\/([a-zA-Z0-9-]+)\/assets\/([a-zA-Z0-9-]+)\/preferences$/.exec(url.pathname);
        if (assetPreferences && request.method === 'POST') return json(await store.setAssetImportMode(assetPreferences[1],assetPreferences[2],(await input(request,1024)).importMode));
        const assetInfoRoute=/^\/api\/projects\/([a-zA-Z0-9-]+)\/assets\/([a-zA-Z0-9-]+)\/info$/.exec(url.pathname);
      if(assetInfoRoute && ['GET','POST'].includes(request.method))return json(await store.assetInfo(assetInfoRoute[1],assetInfoRoute[2],request.method==='POST'?(await input(request,1_100_000)).generation:undefined));
      const sessions = new CompositionSessionStore(env.DB, env.BUCKET, userId, authorize);
      const comparisons = new ComparisonStore(env.DB, env.BUCKET, userId, authorize);
      if (url.pathname === '/api/comparisons') {
        if (request.method === 'GET') return json(await comparisons.list());
        if (request.method === 'POST') { const data = await input(request); return json(await comparisons.create(data.requestId, data.name, (env.EDDY_LOCAL_OWNER ?? request.headers.get('oai-authenticated-user-email')!.trim().toLowerCase())), 201); }
      }
      const comparison = /^\/api\/comparisons\/([a-zA-Z0-9-]+)(?:\/(prepare|assets|runner|cancel))?$/.exec(url.pathname);
      if (comparison) {
        const [, id, action] = comparison;
        if (!action && request.method === 'GET') return json(await comparisons.detail(id));
        if (request.method === 'POST' && action === 'prepare') return json(await comparisons.prepare(id, await input(request)));
        if (request.method === 'POST' && action === 'runner') return json(await comparisons.grant(id));
        if (request.method === 'POST' && action === 'cancel') return json(await comparisons.cancel(id));
        if (request.method === 'POST' && action === 'assets') return json(await comparisons.upload(id, request.headers.get('x-filename') ?? 'reference', request.headers.get('content-type') ?? '', await body(request, 16_000_000)), 201);
      }
      const comparisonOutput = /^\/api\/comparisons\/runs\/([a-zA-Z0-9-]+)\/(output|favourite)$/.exec(url.pathname);
      if (comparisonOutput?.[2] === 'output' && request.method === 'GET') return json(await comparisons.output(comparisonOutput[1]));
      if (comparisonOutput?.[2] === 'favourite' && request.method === 'POST') return json(await comparisons.favourite(comparisonOutput[1], (await input(request)).favourite));
      const benchmarks = new BenchmarkStore(env.DB, env.BUCKET, userId, {
        identity: (env.EDDY_LOCAL_OWNER ?? request.headers.get('oai-authenticated-user-email')!.trim().toLowerCase()), userAgent: request.headers.get('user-agent'),
      }, authorize);
      const frameUpload = /^\/api\/composition\/sessions\/([a-zA-Z0-9-]+)\/operation\/([a-zA-Z0-9-]+)\/frames\/(\d+)$/.exec(url.pathname);
      if (frameUpload && request.method === 'PUT') {
        if (request.headers.get('content-type') !== 'image/png') throw new StoreError(415, 'Expected a binary PNG.');
        return json(await new BrowserOperations(env.DB, env.BUCKET, userId, undefined, undefined, undefined, authorize).upload(frameUpload[1], frameUpload[2], Number(frameUpload[3]), request.headers.get('x-executor-id') ?? '', request.headers.get('x-executor-attempt') ?? '', signal => body(request, transportTiming.frameBytes, signal)));
      }
      if (url.pathname === '/api/benchmarks/definitions' && request.method === 'GET') return json(benchmarks.definitions());
      if (url.pathname === '/api/benchmarks/campaigns') {
        if (request.method === 'GET') return json(await benchmarks.campaigns(url.searchParams.get('cursor')));
        if (request.method === 'POST') return json(await benchmarks.create(await input(request)), 201);
      }
      const campaignRoute = /^\/api\/benchmarks\/campaigns\/([a-zA-Z0-9-]+)(?:\/(results|export))?$/.exec(url.pathname);
      if (campaignRoute) {
        if (request.method === 'GET') return json(campaignRoute[2] === 'export' ? await benchmarks.exportPage(campaignRoute[1], url.searchParams.get('cursor')) : campaignRoute[2] === 'results' ? await benchmarks.results(campaignRoute[1]) : await benchmarks.detail(campaignRoute[1], url.searchParams.get('cursor')));
        if (request.method === 'DELETE' && !campaignRoute[2]) return json(await benchmarks.deleteCampaign(campaignRoute[1]));
      }
      const runRoute = /^\/api\/benchmarks\/runs\/([a-zA-Z0-9-]+)(?:\/(export|evaluate))?$/.exec(url.pathname);
      if (runRoute) {
        if (request.method === 'GET' && runRoute[2] === 'export') return json(await benchmarks.exportRun(runRoute[1]));
        if (request.method === 'GET' && runRoute[2] === 'evaluate') return json(await benchmarks.packet(runRoute[1]));
        if (request.method === 'POST' && runRoute[2] === 'evaluate') return json(await benchmarks.evaluate(runRoute[1], await input(request)));
        if (request.method === 'DELETE' && !runRoute[2]) return json(await benchmarks.deleteRun(runRoute[1]));
      }
      if (url.pathname === '/api/composition/sessions') {
        if (request.method === 'GET') return json(await sessions.list(url.searchParams.get('projectId') ?? undefined, url.searchParams.get('cursor')));
        if (request.method === 'POST') return json(await sessions.create(await input(request)), 201);
      }
      const sessionRoute = /^\/api\/composition\/sessions\/([a-zA-Z0-9-]+)(?:\/(context|source|claim|build|preview|capabilities|sdk|events|complete|cancel|operation|export|analyze|extract-audio|transcribe|speech|speech-providers)(?:\/([a-zA-Z0-9-]+))?)?$/.exec(url.pathname);
      if (sessionRoute) {
        const [, id, action, item] = sessionRoute;
        const operations = new BrowserOperations(env.DB, env.BUCKET, userId, undefined, undefined, undefined, authorize);
        if (request.method === 'GET' && action === 'operation' && item) return json(await operations.reconcile(id, item));
        if (request.method === 'POST' && action === 'operation' && item) {
          const data = await input(request, 1_500_000);
          if ((data.action || !data.document) && new TextEncoder().encode(JSON.stringify(data)).length > (data.analysis || !data.action && Array.isArray(data.measurements) ? 160_512 : transportTiming.controlBytes)) throw new StoreError(413, 'Operation control message is too large. Upload PNGs separately.');
          if (data.action === 'claim') return json(await operations.claim(id, item, data));
          if (data.action === 'resume') return json(await operations.reconcile(id, item, data.executorId, data.attempt));
          if (data.action === 'renew') return json(await operations.renew(id, item, data.executorId, data.attempt));
          return json(await operations.submit(id, item, data));
        }
        const session = await sessions.get(id);
        if (request.method === 'GET') {
          if (!action) return json(await sessions.view(session));
          if (action === 'context') { if (!url.searchParams.has('observer')) await sessions.event(session, 'source-read'); return json(await sessions.context(session)); }
          if (action === 'source') { if (!url.searchParams.has('observer')) await sessions.event(session, 'source-read'); return json(await sessions.source(session, item ? Number(item) : undefined)); }
          if (action === 'sdk') return json(sessions.sdk());
          if (action === 'events') return json(await sessions.events(session));
          if (action === 'export') return json(await sessions.exportRun(session));
          if (action === 'capabilities') return json(await sessions.capabilities(session, url.searchParams.get('query') ?? ''));
          if (action === 'speech-providers') return json(await speechProviders(env));
          if (action === 'build' && (item || session.value.buildId)) return json(await sessions.buildView(id, item ?? session.value.buildId!));
        }
        if (request.method === 'POST' && !item) {
          const data = await input(request);
          if (!data || typeof data !== 'object' || Array.isArray(data)) throw new StoreError(400, 'Expected an operation object.');
          const token = request.headers.get('x-composition-claim') ?? undefined;
          if (action === 'claim') return json(await sessions.claim(id, token, data.claimRequestId));
          if (action === 'cancel') return json(await sessions.cancel(id, data.expectedVersion));
          if (action === 'preview' && ['completed', 'cancelled'].includes(session.status)) return json(await sessions.preview(session, data));
          if (action === 'complete') return json(await sessions.completeRequest(id, token, data.expectedVersion));
          const claimed = await sessions.leased(id, token, data.expectedVersion);
          if (action === 'speech') return json(await generateSpeech(store,session.project_id,speechProvider(env,data.provider),data,async()=>{authorize();await sessions.leased(id,token,data.expectedVersion);}),201);
          if (action === 'analyze') return json(await analyzeSessionMedia(env.DB, env.BUCKET, userId, claimed, data, authorize));
          if (action === 'extract-audio') return json(await extractSessionAudio(env.DB,env.BUCKET,userId,claimed,data,authorize));
          if (action === 'transcribe') return json(await transcribeSessionMedia(env.DB, env.BUCKET, userId, claimed, data, authorize));
          if (action === 'source') return json(await sessions.sync(claimed, data.files));
          if (action === 'build') return json(await sessions.build(claimed, data));
          if (action === 'preview') return json(await sessions.preview(claimed, data));
          if (action === 'events') {
            if (!['build-start', 'build-failure', 'render-failure', 'error', 'retry'].includes(data.event)) throw new StoreError(400, 'Invalid event.');
            await sessions.event(claimed, data.event, data.details); return json({ recorded: true });
          }
        }
        throw new StoreError(405, 'Session operation not supported.');
      }
      if (url.pathname === '/api/projects') {
        if (request.method === 'GET') return json(await store.list(url.searchParams.get('cursor'), url.searchParams.get('archived') === 'true'));
        if (request.method === 'POST') {
          const data = await input(request); validateDocument(data?.document);
          if (data.workingOnly !== undefined && typeof data.workingOnly !== 'boolean') throw new StoreError(400, 'workingOnly must be boolean.');
          if (documentAssets(data.document).length) throw new StoreError(400, 'Create the project first, then upload its media.');
          return json(await store.create(data.document, data.workingOnly === true), 201);
        }
      }
      const match = /^\/api\/projects\/([a-zA-Z0-9-]+)\/(workspace|revisions|assets|status|commit|archive|delete)(?:\/([a-zA-Z0-9-]+))?$/.exec(url.pathname);
      if (!match) throw new StoreError(404, 'Endpoint not found.');
      const [, id, resource, item] = match;
      if (resource === 'archive' && !item && request.method === 'POST') {
        const data = await input(request); if (typeof data.archived !== 'boolean') throw new StoreError(400, 'Choose archive or restore.');
        return json(await store.archive(id, data.archived));
      }
      if (resource === 'delete' && !item && request.method === 'POST') return json(await store.delete(id, (await input(request)).confirmation));
      if (resource === 'status' && !item && request.method === 'GET') return json(await store.status(id));
      if (resource === 'commit' && !item && request.method === 'POST') {
        const data = await input(request);
        if (!(data.expectedCommittedRevision === null || Number.isSafeInteger(data.expectedCommittedRevision) && data.expectedCommittedRevision > 0)) throw new StoreError(400, 'Provide the expected committed revision, or null.');
        return json(await store.commit(id, revision(data.expectedRevision, true), data.expectedCommittedRevision));
      }
      if (resource === 'workspace' && !item) {
        if (request.method === 'GET') return json(await store.load(id));
        if (request.method === 'PUT') {
          const data = await input(request);
          return json(await store.save(id, revision(data.expectedRevision, true), data.document));
        }
      }
      if (resource === 'revisions') {
        if (request.method === 'GET') return json(item ? await store.load(id, revision(Number(item))) : await store.revisions(id, url.searchParams.has('before') ? revision(Number(url.searchParams.get('before'))) : undefined));
        if (request.method === 'POST' && item) {
          const data = await input(request);
          const old = await store.load(id, revision(Number(item)));
          return json(await store.save(id, revision(data?.expectedRevision), old.document, `Restored revision ${item}`, old.sourceFiles ?? undefined, data.workingState));
        }
      }
      if (resource === 'assets') {
        if (request.method === 'GET' && !item) return json(await store.listAssets(id));
        if (request.method === 'GET' && item) {
          const asset = await store.getAsset(id, item, request.headers.get('range'));
          authorize();
          return new Response(asset.object.body as unknown as ReadableStream, { status: asset.range ? 206 : 200, headers: { 'Content-Type': asset.contentType, 'Accept-Ranges': 'bytes', 'Content-Length': String(asset.range ? asset.range.end - asset.range.start + 1 : asset.size), ...(asset.range ? { 'Content-Range': `bytes ${asset.range.start}-${asset.range.end}/${asset.size}` } : {}), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; sandbox" } });
        }
        if (request.method === 'POST' && !item) {
          await store.project(id);
          const type = request.headers.get('content-type') ?? '';
          let filename: string; try { filename = decodeURIComponent(request.headers.get('x-filename') ?? 'image'); } catch { throw new StoreError(400, 'Invalid filename.'); }
          if(!request.body)throw new StoreError(400,'Choose a media file.');
          return json(await store.putAssetStream(id, filename.slice(0,200), type, request.body, request.headers.get('content-length')), 201);
        }
      }
      throw new StoreError(405, 'Method not allowed.');
    } catch (error) {
      const projectId=/^\/api\/projects\/([a-zA-Z0-9-]+)/.exec(url.pathname)?.[1]??null,sessionId=/^\/api\/composition\/sessions\/([a-zA-Z0-9-]+)/.exec(url.pathname)?.[1];
      const operation:Operation=url.pathname.includes('/delete')?'reclamation':url.pathname.includes('/operation')?'browser-operation':url.pathname.includes('/preview')?'render':url.pathname.includes('/build')?'build':'save';
      await requestFailure(operationalOwner?env.DB:null,operationalOwner,projectId,sessionId,operation,error);
      if (error instanceof StoreError) return json({ error: error.message, details: error.details }, error.status);
      return json({ error: 'Project storage is temporarily unavailable. Your browser recovery copy is preserved.' }, 503);
    }
  },
};
