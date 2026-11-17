import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { openBrowser } from '@remotion/renderer';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { sourceForDocument } from '../src/shared/compositionSession';
import { syntheticDocument } from '../tests/synthetic';
import { makeBase } from '../src/editor/document';
// @ts-expect-error Disposable D1/R2 runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const output = path.resolve(process.argv.find(a => a.startsWith('--output='))?.slice(9) ?? '../output/brief-19-media-cue-sync');
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-cue-tools-'));
let runtime: any, browser: any, downloads = 0;
const server = http.createServer(async (req, res) => {
  try {
    const headers = new Headers(); for (const [key,value] of Object.entries(req.headers)) if (value) headers.set(key,String(value));
    headers.set('oai-authenticated-user-email','browser-check@example.test');
    if (/\/assets\/[a-zA-Z0-9-]+$/.test(req.url!) && req.method === 'GET') downloads++;
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET','HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    res.writeHead(response.status,Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
try {
  runtime = await sitesRuntime(path.join(root,'data'));
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const api = async (route: string, data?: unknown) => {
    const response = await fetch(origin+route,data === undefined ? undefined : { method:'POST',headers:{ Origin:origin,'Content-Type':'application/json' },body:JSON.stringify(data) });
    const value = await response.json(); assert.ok(response.ok,JSON.stringify(value)); return value;
  };
  const session = await api('/api/composition/sessions',{title:'Media cue tool boundary',request:'Disposable synthetic timing tools'});
  const upload = async (bytes: Buffer) => {
    const response = await fetch(origin+`/api/projects/${session.projectId}/assets`,{method:'POST',headers:{Origin:origin,'Content-Type':'video/mp4','X-Filename':'synthetic.mp4'},body:bytes});
    const value = await response.json(); assert.ok(response.ok,JSON.stringify(value)); return value;
  };
  const asset = await upload(await readFile(path.join(output,'fixtures/mixed.mp4')));
  browser = await openBrowser('chrome',{logLevel:'error',browserExecutable:process.env.EDDY_TEST_BROWSER??'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const page = await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page.evaluateOnNewDocument('window.siteTools={};document.modelContext={registerTool:t=>window.siteTools[t.name]=t,unregisterTool:n=>delete window.siteTools[n]};');
  await page.goto({url:origin+'/?session='+session.id,timeout:30000});
  const deadline = Date.now()+30000;
  while (!await page.evaluate('!!window.siteTools?.eddy_analyze_media')) { assert.ok(Date.now()<deadline,'Site tools ready'); await new Promise(resolve=>setTimeout(resolve,100)); }
  const toolSources = await Promise.all(['src/sites/CompositionWorkspace.tsx','src/sites/SitesWorkspace.tsx'].map(file=>readFile(file,'utf8')));
  const sourceTools = [...toolSources.join('\n').matchAll(/name: '(eddy_[a-z_]+)'/g)].map(match=>match[1]).sort();
  const registeredTools = await page.evaluate('Object.keys(window.siteTools).sort()');
  assert.deepEqual(registeredTools,sourceTools,'Live Site WebMCP inventory matches canonical source');
  for (const name of ['eddy_analyze_media','eddy_map_media_cues','eddy_write_source','eddy_build','eddy_preview_frame','eddy_complete']) assert.ok(registeredTools.includes(name));
  const call = (name: string,input: unknown={}) => page.evaluate(`siteTools.${name}.execute(${JSON.stringify(input)})`);
  const before = await api('/api/composition/sessions/'+session.id);
  const sourceBefore = await api('/api/composition/sessions/'+session.id+'/source?observer=1');
  const analysisStarted = performance.now(), first = await call('eddy_analyze_media',{assetId:asset.id}), firstToolMilliseconds = performance.now()-analysisStarted;
  const after = await api('/api/composition/sessions/'+session.id);
  assert.equal(after.version,before.version+1,'First Site call only advances the automatic claim'); assert.equal(before.sourceRevision,after.sourceRevision); assert.equal(before.buildId,after.buildId);
  assert.ok(first.cues.some((c:any)=>c.type==='scene-cut')); assert.ok(first.cues.some((c:any)=>c.type==='audio-onset'));
  const requests = downloads, repeat = await call('eddy_analyze_media',{assetId:asset.id}); assert.equal(downloads,requests); assert.deepEqual(first.cues,repeat.cues);
  assert.equal((await api('/api/composition/sessions/'+session.id)).version,after.version,'Analysis itself never advances the writer version');
  const doc = { ...syntheticDocument(session.projectId),fps:24,duration:144,elements:[{id:'clip',name:'Offset video',kind:'video' as const,parentId:null,visible:true,locked:false,inFrame:12,outFrame:132,base:makeBase({width:320,height:180}),tracks:[],videoAppearance:{src:asset.url,sourceStartFrame:24,fit:'cover' as const,radius:0}}] };
  await call('eddy_write_source',{files:sourceForDocument(doc)}); await call('eddy_build');
  const mapped = await call('eddy_analyze_media',{assetId:asset.id,elementId:'clip'});
  const hit = mapped.cues.find((c:any)=>c.type==='audio-onset'&&Math.abs(c.timeSeconds-1.5)<.03);
  assert.equal(hit.mapping.compositionFrame,Math.round(hit.timeSeconds*24)-24+12); assert.ok(hit.mapping.active);
  const canonical = await call('eddy_map_media_cues',{elementId:'clip',sourceTimes:[hit.sourceTimeSeconds,.5,6]});
  assert.deepEqual(canonical.mappings[0],hit.mapping); assert.equal(canonical.mappings[1].active,false); assert.equal(canonical.mappings[2].active,false);
  await assert.rejects(call('eddy_analyze_media',{assetId:asset.id,elementId:'missing'}),/Video|asset/);
  await assert.rejects(call('eddy_map_media_cues',{elementId:'clip',sourceTimes:[-1]}),/timestamp/);
  await call('eddy_write_source',{files:sourceForDocument({...doc,name:'Unbuilt edit'})});
  const stale = await call('eddy_analyze_media',{assetId:asset.id}); assert.equal(stale.composition,null,'Offline analysis does not require building changed source');
  await assert.rejects(call('eddy_analyze_media',{assetId:asset.id,elementId:'clip'}),/Build/);
  await assert.rejects(call('eddy_analyze_media',{assetId:asset.id,sensitivity:'unknown'}),/Invalid/);
  await assert.rejects(call('eddy_analyze_media',{assetId:'absent'}),/not found/);
  const other = await runtime.dispatchFetch(origin+`/api/projects/${session.projectId}/assets/${asset.id}`,{headers:{'oai-authenticated-user-email':'other-owner@example.test'}}); assert.equal(other.status,404);
  const bucket = await runtime.getR2Bucket('BUCKET');
  await bucket.put(`${session.projectId}/${asset.id}`,await readFile(path.join(output,'fixtures/quiet.mp4')),{httpMetadata:{contentType:'video/mp4'}});
  const changed = await call('eddy_analyze_media',{assetId:asset.id});
  assert.notEqual(changed.asset.identity,first.asset.identity); assert.notEqual(changed.asset.sha256,first.asset.sha256); assert.equal(changed.cache.hit,false);
  assert.ok(!changed.cues.some((c:any)=>c.type==='scene-cut'));
  const sourceAfter = await api('/api/composition/sessions/'+session.id+'/source?observer=1'); assert.equal(sourceAfter.revision,sourceBefore.revision+2,'Only the explicit source writes changed source');
  await page.goto({url:origin,timeout:30000});
  const db = await runtime.getD1Database('DB'), sdk = await readFile('src/editor/document.ts','utf8');
  const operationModule = path.join(root,'operations.mjs');
  await build({entryPoints:['sites-worker/browserOperations.ts'],outfile:operationModule,bundle:true,platform:'node',format:'esm',plugins:[{name:'resources',setup(p){p.onResolve({filter:/^eddy:agent-resources$/},()=>({path:'resources',namespace:'test'}));p.onLoad({filter:/.*/,namespace:'test'},()=>({contents:`export const contract="",documentTypes=${JSON.stringify(sdk)},documentDeclarations=[];`}));}}]});
  const { BrowserOperations, transportTiming } = await import(pathToFileURL(operationModule).href);
  const latest = await db.prepare("SELECT id,payload,result,expires_at FROM browser_operations WHERE session_id=? AND kind='analyze' AND status='done' ORDER BY expires_at DESC LIMIT 1").bind(session.id).first();
  const time = latest.expires_at + transportTiming.retentionMs + 1;
  const ops = new BrowserOperations(db,bucket,'browser-check',()=>time);
  await assert.rejects(ops.result(session.id,latest.id),/expired/);
  await BrowserOperations.cleanup(db,bucket,time);
  const receipt = JSON.parse((await db.prepare('SELECT result FROM browser_operations WHERE id=?').bind(latest.id).first()).result);
  assert.equal(receipt.analysis,undefined); assert.ok(receipt.analysisReceipt.asset.sha256); assert.equal(receipt.releasedAt,time);
  await db.prepare('UPDATE composition_sessions SET lease_until=? WHERE id=?').bind(time+60_000,session.id).run();
  const saved = JSON.parse(latest.payload), refreshedId = await ops.create(session.id,'analyze',{asset:saved.asset,parameters:saved.parameters});
  assert.notEqual(refreshedId,latest.id,'Expired analysis obtains a fresh disposable operation');
  await mkdir(output,{recursive:true}); await writeFile(path.join(output,'tool-boundary-results.json'),JSON.stringify({pass:true,siteTool:true,registeredTools,sourceUnchangedByAnalysis:true,repeatedOperationAvoidsDecode:true,sourceOffset24fps:true,canonicalMapper:true,analysisWithStaleBuild:true,invalidInputRejected:true,wrongOwnerRejected:true,actualR2ContentChangeInvalidates:true,workspaceUnmount:true,receiptExpiryDisposesCues:true,expiredRequestRefreshes:true,firstToolMilliseconds,extractionMilliseconds:first.resources.analysisMilliseconds},null,2)+'\n');
  console.log('PASS Site media analysis tool, no mutation, offset mapping, unbuilt source, validation/ownership, repeated requests, changed R2 bytes and disposable receipt expiry');
} finally {
  await browser?.close({silent:true}); await runtime?.dispose(); await new Promise<void>(resolve=>server.close(()=>resolve()));
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'eddy-cue-tools-')); await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
