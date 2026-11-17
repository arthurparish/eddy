import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { generateKeyPairSync, sign } from 'node:crypto';
import path from 'node:path';
import http from 'node:http';
import { openBrowser } from '@remotion/renderer';
import { lifecycleFixture, proxy } from './lifecycle-fixture';
import { capture, authority, freeze, restore, verify, checksum, type Backup } from './storage-restore';
import { syntheticDocument } from '../tests/synthetic';
import { videoFixture } from './video-fixture';
import { sourceForDocument } from '../src/shared/compositionSession';
import { storageInventory } from '../sites-worker/storageInventory';
import { reclaimProject } from '../sites-worker/projectLifecycle';
import { executorAvailability, recoveryAvailabilityKey } from '../sites-worker/storeAvailability';

const f = await lifecycleFixture(), copies: any[] = [];
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'local', alg: 'RS256', use: 'sig' };
const issuer = 'https://restore-identity.test', audience = 'https://restore.test/api/mcp';
const token = (sub: string) => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'local' })).toString('base64url');
  const c = Buffer.from(JSON.stringify({ iss: issuer, aud: audience, sub, scope: 'eddy', exp: Date.now()/1000 + 600 })).toString('base64url');
  return `${h}.${c}.${sign('RSA-SHA256', Buffer.from(`${h}.${c}`), privateKey).toString('base64url')}`;
};
try {
  const { db, bucket, ProjectStore, CompositionSessionStore, BrowserOperations } = f;
  const alice = new ProjectStore(db, bucket, 'alice'), bob = new ProjectStore(db, bucket, 'bob'), runs = new CompositionSessionStore(db, bucket, 'alice');
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1sAAAAASUVORK5CYII=', 'base64'));
  const video = await readFile(await videoFixture(f.directory));
  let w = await alice.create(syntheticDocument()); const id = w.document.id;
  const old = await alice.putAsset(id, 'historical.png', 'image/png', png.buffer), movie = await alice.putAsset(id, 'current.mp4', 'video/mp4', video.buffer.slice(video.byteOffset, video.byteOffset + video.byteLength));
  await alice.save(id, 1, { ...w.document, background: `url(${old.url})` }); w = await alice.commit(id, 2, 1);
  const historicalRevision = w.workspaceRevision;
  const current = await alice.putAsset(id, 'replacement.png', 'image/png', png.buffer); await alice.putAsset(id, 'unused.png', 'image/png', png.buffer);
  await alice.save(id, w.workspaceRevision, { ...w.document, background: `url(${current.url})` }); w = await alice.commit(id, 4, 3);
  let run = await runs.create({ projectId: id, expectedRevision: w.workspaceRevision, request: 'Authored historical source', requestId: crypto.randomUUID() });
  const claimed = await runs.claim(run.id); run = claimed.session;
  let source = await runs.source(await runs.get(run.id));
  const authored = { ...source.files, 'project.ts': source.files['project.ts'] + '\n// exact historical authorship' };
  run = await runs.sync(await runs.leased(run.id, claimed.claimToken, run.version), authored);
  source = await runs.source(await runs.get(run.id));
  run = (await runs.build(await runs.leased(run.id, claimed.claimToken, run.version), { sourceRevision: source.revision, sourceHash: source.hash, document: w.document })).session;
  await runs.complete(await runs.leased(run.id, claimed.claimToken, run.version));
  const agentRevision = (await alice.project(id)).revision;
  w = await alice.load(id); await alice.save(id, w.workspaceRevision, { ...w.document, name: 'Current generated continuation', background: '#fedcba' });
  w = await alice.commit(id, w.workspaceRevision + 1, w.committedRevision);
  await alice.save(id, w.workspaceRevision, { ...w.document, name: 'Protected working recovery' });
  w = await alice.load(id);
  const active = await runs.create({ projectId: id, expectedRevision: w.workspaceRevision, workingState: 'preserve', request: 'Saved active draft', requestId: crypto.randomUUID() });
  const activeClaim = await runs.claim(active.id), stale = await runs.leased(active.id, activeClaim.claimToken, activeClaim.session.version);
  const activeSource = await runs.source(stale), operations = new BrowserOperations(db, bucket, 'alice');
  const op = await operations.create(active.id, 'build', { files: activeSource.files, sdk: '' });
  const executor = { executorId: crypto.randomUUID(), available: true, capabilities: ['build','inspect'] };
  const assignment = await operations.claim(active.id, op, executor);
  const cancelled = await runs.create({ title: 'Terminal cancellation', request: 'Saved cancelled run', requestId: crypto.randomUUID() });
  await runs.cancel(cancelled.id, cancelled.version);
  const archived = await alice.create(syntheticDocument()), bobProject = await bob.create(syntheticDocument());
  const bobRuns=new CompositionSessionStore(db,bucket,'bob');
  const bobRun=await bobRuns.create({projectId:bobProject.document.id,expectedRevision:1,request:'Bob historical source'});
  await bobRuns.cancel(bobRun.id,bobRun.version);
  await alice.archive(archived.document.id, true);
  const revoked = await alice.create(syntheticDocument()), olderDeleted = await alice.create(syntheticDocument()), newerDeleted = await alice.create(syntheticDocument());
  await alice.delete(olderDeleted.document.id, olderDeleted.document.id); // Cleanup deliberately disabled: backup contains deleted payload.
  const benchmark = await runs.create({ title: 'Protected benchmark', request: 'Synthetic benchmark evidence', benchmark: true, requestId: crypto.randomUUID() });
  await runs.cancel(benchmark.id, benchmark.version);
  await bucket.put('unlinked/uncertain-object', png); // No owner inferred from prefix.
  await db.prepare('UPDATE store_maintenance SET retention_enabled = 1 WHERE id = 1').run(); await alice.maintain(id);
  const expected = { project: await alice.project(id), working: await alice.load(id), revisions: await alice.revisions(id), old: await alice.load(id, historicalRevision), authored: await alice.load(id, agentRevision) };
  assert.deepEqual(expected.authored.sourceFiles, authored);
  // Freeze cannot overlap a registered producer or active R2 reclamation.
  await db.prepare("INSERT INTO asset_transfers (id,project_id,owner_id,key,state,active,created_at) VALUES (?, ?, 'alice', ?, 'staging', 1, 'now')").bind('freeze-producer', id, id+'/freeze-producer').run();
  await assert.rejects(freeze(db,bucket), /quiescent/); assert.equal((await db.prepare('SELECT mutations_enabled n FROM store_maintenance').first()).n, 1);
  await db.prepare("DELETE FROM asset_transfers WHERE id = 'freeze-producer'").run();
  const lockProject = await alice.create(syntheticDocument());
  await db.prepare('UPDATE store_maintenance SET reclamation_enabled = 1 WHERE id = 1').run();
  const racingBucket = proxy(bucket, { delete: async (...args: any[]) => { await assert.rejects(freeze(db,bucket), /quiescent/); return bucket.delete(...args); } });
  await new ProjectStore(db, racingBucket, 'alice').delete(lockProject.document.id, lockProject.document.id);
  await db.prepare('UPDATE store_maintenance SET reclamation_enabled = 0 WHERE id = 1').run();
  const backupId = await freeze(db,bucket);
  await assert.rejects(alice.create(syntheticDocument()), /offline/);
  await assert.rejects(alice.load(id), /not found/);
  const interrupted = proxy(bucket, { get: async () => { throw new Error('Interrupted capture'); } });
  await assert.rejects(capture(db, interrupted, backupId, 'local-A2'), /Interrupted/);
  assert.equal((await db.prepare('SELECT mutations_enabled n FROM store_maintenance').first()).n, 0);
  const backup = await capture(db, bucket, backupId, 'worker-sha256:'+checksum(await readFile('dist/server/index.js')));
  await db.prepare('UPDATE store_maintenance SET mutations_enabled = 1 WHERE id = 1').run();
  await alice.delete(newerDeleted.document.id, newerDeleted.document.id);
  await db.prepare('UPDATE projects SET execution_revoked_at = ? WHERE id = ?').bind(new Date().toISOString(), revoked.document.id).run();
  await db.prepare("INSERT INTO storage_limits(scope,id,evidence,media_count) VALUES('owner','bob','current disposable media-admission decision',0)").run();
  const deletedRequest={title:'Accepted before cutover Delete',request:'Never duplicate this accepted request',requestId:crypto.randomUUID()};
  const deletedRun=await runs.create(deletedRequest);
  await db.prepare('UPDATE store_maintenance SET reclamation_enabled=1 WHERE id=1').run();
  await alice.delete(deletedRun.projectId,deletedRun.projectId);
  await db.prepare('UPDATE store_maintenance SET reclamation_enabled=0 WHERE id=1').run();
  const cutover = await freeze(db,bucket);
  const currentAuthority = await authority(db, cutover, { complete: true, owners: ['alice','bob'], configuration: 'synthetic verified Site/MCP issuer/audience/resource bindings; no secrets',
    trust:{issuer,audience,jwksUrl:issuer+'/keys'},
    siteMap: { 'alice@example.test': 'alice', 'bob-current@example.test': 'bob' }, mcpMap: { 'alice-current': 'alice', 'bob-current': 'bob' } });
  const bindings = { SITE_USER_MAP: JSON.stringify(currentAuthority.siteMap), MCP_USER_MAP: JSON.stringify(currentAuthority.mcpMap), MCP_AUTH_ISSUER: issuer, MCP_USER_MAP_ISSUER: issuer, MCP_AUTH_JWKS_URL: issuer+'/keys', MCP_AUTH_AUDIENCE: audience };
  const makeCopy = async (configured = bindings) => {
    const copy = await lifecycleFixture(configured, { outboundService: async (request: Request) => { assert.equal(new URL(request.url).origin, issuer); return Response.json({ keys: [jwk] }); } }); copies.push(copy); return copy;
  };
  const restored = await makeCopy(), outcome = await restore(restored.db, restored.bucket, backup, currentAuthority);
  assert.ok(outcome.verified, JSON.stringify(outcome)); assert.ok(outcome.quarantined.includes('unlinked/uncertain-object'));
  const restoredAlice = new restored.ProjectStore(restored.db, restored.bucket, 'alice'), restoredBob = new restored.ProjectStore(restored.db, restored.bucket, 'bob');
  const restoredRuns = new restored.CompositionSessionStore(restored.db, restored.bucket, 'alice');
  await assert.rejects(restoredRuns.create(deletedRequest),(e:any)=>e.status===410);
  const actual = { project: await restoredAlice.project(id), working: await restoredAlice.load(id), revisions: await restoredAlice.revisions(id), old: await restoredAlice.load(id, historicalRevision), authored: await restoredAlice.load(id, agentRevision) };
  assert.deepEqual(actual, expected);
  assert.deepEqual((await restoredBob.load(bobProject.document.id)).document, bobProject.document);
  await assert.rejects(restoredBob.putAsset(bobProject.document.id,'new.png','image/png',png.buffer),(e:any)=>e.status===429);
  assert.deepEqual((await restored.db.prepare('SELECT * FROM storage_limits ORDER BY scope,id').all()).results,currentAuthority.policies);
  assert.ok((await restoredAlice.list(null, true)).items.some((p: any) => p.id === archived.document.id));
  await assert.rejects(restoredBob.load(id), /not found/);
  for (const p of [olderDeleted,newerDeleted,revoked]) await assert.rejects(restoredAlice.load(p.document.id), /not found/);
  await assert.rejects(restoredRuns.leased(active.id, activeClaim.claimToken, stale.version), /lease|claim|version|changed/i);
  await assert.rejects(restoredRuns.sync(stale, authored), /changed|claim|lease/i);
  await assert.rejects(new restored.BrowserOperations(restored.db, restored.bucket, 'alice').submit(active.id, op, { ...executor, attempt: assignment.attempt, document: expected.working.document }), /changed|expired|attempt|claimed|assignment|interrupted/i);
  assert.equal((await restoredRuns.get(cancelled.id)).status, 'cancelled'); await assert.rejects(restoredRuns.claim(cancelled.id), /ended/);
  const fresh = await restoredRuns.claim(active.id); assert.equal(fresh.session.status, 'active');
  assert.deepEqual((await restoredRuns.source(await restoredRuns.get(active.id))).files, sourceForDocument((await restoredAlice.load(id, w.committedRevision!)).document));
  const site = async (route: string, email = 'alice@example.test') => restored.runtime.dispatchFetch('http://restore.test'+route, { headers: { 'oai-authenticated-user-email': email } });
  assert.equal((await site(`/api/projects/${id}/workspace`)).status, 200);
  assert.equal((await site(`/api/projects/${id}/workspace`, 'bob-current@example.test')).status, 404);
  assert.equal((await site(`/api/projects/${bobProject.document.id}/workspace`, 'bob@example.test')).status, 403); // Old grant removed independently.
  assert.equal((await site(old.url)).status, 200); assert.equal((await site(old.url, 'bob-current@example.test')).status, 404);
  const rpc = async (name: string, args: any, sub: string) => restored.runtime.dispatchFetch('http://restore.test/api/mcp', { method: 'POST', headers: { Authorization: 'Bearer '+token(sub), 'Content-Type': 'application/json', Accept: 'application/json', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc:'2.0', id:1, method:'tools/call', params:{name:'eddy_'+name,arguments:args} }) });
  assert.equal((await rpc('get_project', {projectId:id}, 'alice-current')).status, 200);
  assert.equal((await rpc('get_project', {projectId:id}, 'bob-old')).status, 403);
  const cross = await (await rpc('get_project', {projectId:id}, 'bob-current')).json(); assert.equal(cross.result.isError, true);
  const exportResponse = await site(`/api/composition/sessions/${run.id}/export`); assert.equal(exportResponse.status, 200); assert.ok(JSON.stringify(await exportResponse.json()).includes('exact historical authorship'));
  assert.equal((await site(`/api/composition/sessions/${run.id}/export`, 'bob-current@example.test')).status, 404);
  // Browser decodes the exact restored PNG/MP4 originals through the same owner-scoped asset routes.
  const server = http.createServer(async (req,res) => {
    if (req.url === '/restore-media') { res.setHeader('Content-Type','text/html'); res.end(`<img id="png" src="${old.url}"><video id="video" src="${movie.url}" muted></video>`); return; }
    const response = await site(req.url!); res.writeHead(response.status,Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  });
  const browser = await openBrowser('chrome', {logLevel:'error'});
  try {
    await new Promise<void>(r => server.listen(0,'127.0.0.1',r));
    const page = await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}}); await page.goto({url:`http://127.0.0.1:${(server.address() as any).port}/restore-media`,timeout:20_000});
    const deadline=Date.now()+20_000;
    while (!await page.evaluate(()=>document.querySelector<HTMLImageElement>('#png')?.naturalWidth===1 && (document.querySelector<HTMLVideoElement>('#video')?.readyState??0)>=2)) {
      assert.ok(Date.now()<deadline,'Restored media failed to decode.'); await new Promise(r=>setTimeout(r,50));
    }
    assert.deepEqual(await page.evaluate(() => { const v=document.querySelector('video')!; return [v.videoWidth,v.videoHeight]; }),[64,36]);
  } finally { await browser.close({silent:true}); await new Promise<void>(r => server.close(() => r())); }
  // Missing original bytes block the entire restored store; no fallback/placeholder content.
  const missing = await makeCopy(); await restore(missing.db, missing.bucket, backup, currentAuthority);
  await freeze(missing.db,missing.bucket); await missing.bucket.delete(id+'/'+old.id);
  await missing.db.prepare('UPDATE store_maintenance SET restore_evidence = ? WHERE id = 1').bind(backup.id).run();
  const missingResult = await verify(missing.db, missing.bucket, backup, currentAuthority); assert.equal(missingResult.verified,false); assert.ok(missingResult.failures.some(f => f.projectId === id));
  assert.equal((await missing.runtime.dispatchFetch('http://restore.test/api/projects/'+id+'/workspace',{headers:{'oai-authenticated-user-email':'alice@example.test'}})).status,503);
  assert.equal((await missing.runtime.dispatchFetch(`http://restore.test/api/composition/sessions/${active.id}/executor`,{headers:{'oai-authenticated-user-email':'alice@example.test'}})).status,503);
  await assert.rejects(new missing.ProjectStore(missing.db, missing.bucket,'alice').create(syntheticDocument()), /offline/);
  await missing.bucket.put(id+'/'+old.id,png); assert.ok((await verify(missing.db,missing.bucket,backup,currentAuthority)).verified);
  const corrupt = await makeCopy(); await restore(corrupt.db,corrupt.bucket,backup,currentAuthority); await freeze(corrupt.db,corrupt.bucket);
  await corrupt.db.prepare('UPDATE store_maintenance SET restore_evidence = ? WHERE id = 1').bind(backup.id).run(); await corrupt.bucket.put(id+'/'+old.id,'corrupt');
  assert.equal((await verify(corrupt.db,corrupt.bucket,backup,currentAuthority)).verified,false);
  const noLedger = await makeCopy(); const badAuthority = { ...currentAuthority, complete:false }; badAuthority.hash=checksum(JSON.stringify(Object.fromEntries(Object.entries(badAuthority).filter(([k])=>k!=='hash'))));
  await assert.rejects(restore(noLedger.db,noLedger.bucket,backup,badAuthority),/Complete independent/); assert.equal((await noLedger.db.prepare('SELECT mutations_enabled n FROM store_maintenance').first()).n,0);
  const noMapping = await makeCopy(); const wrong = { ...currentAuthority, owners:['alice'] }; wrong.hash=checksum(JSON.stringify(Object.fromEntries(Object.entries(wrong).filter(([k])=>k!=='hash'))));
  await assert.rejects(restore(noMapping.db,noMapping.bucket,backup,wrong),/mapping evidence/);
  const wrongConfiguration = await makeCopy({...bindings,SITE_USER_MAP:JSON.stringify({'alice@example.test':'bob'})}); await restore(wrongConfiguration.db,wrongConfiguration.bucket,backup,currentAuthority);
  assert.equal((await wrongConfiguration.runtime.dispatchFetch('http://restore.test/api/projects/'+bobProject.document.id+'/workspace',{headers:{'oai-authenticated-user-email':'alice@example.test'}})).status,503);
  assert.equal((await wrongConfiguration.runtime.dispatchFetch(`http://restore.test/api/composition/sessions/${active.id}/executor`,{headers:{'oai-authenticated-user-email':'alice@example.test'}})).status,503);
  assert.equal((await wrongConfiguration.runtime.dispatchFetch('http://restore.test/api/me',{headers:{'oai-authenticated-user-email':'alice@example.test'}})).status,503);
  await wrongConfiguration.bucket.delete(recoveryAvailabilityKey);
  assert.equal((await wrongConfiguration.runtime.dispatchFetch(`http://restore.test/api/composition/sessions/${active.id}/executor`,{headers:{'oai-authenticated-user-email':'alice@example.test'}})).status,503,'Missing recovery control fails closed against D1 evidence.');
  await restored.bucket.put(recoveryAvailabilityKey,'');
  assert.equal((await site(`/api/composition/sessions/${active.id}/executor`)).status,503,'An empty recovery marker is invalid.');
  await restored.bucket.delete(recoveryAvailabilityKey);
  const racingControl=proxy(restored.bucket,{put:async(key:string,value:any,options:any)=>{
    await restored.bucket.put(key,JSON.stringify({verified:false}));
    return restored.bucket.put(key,value,options);
  }});
  await assert.rejects(executorAvailability(restored.db,racingControl,bindings.SITE_USER_MAP),/recovery verification/);
  assert.equal(JSON.parse(await (await restored.bucket.get(recoveryAvailabilityKey)).text()).verified,false,'Initialization cannot overwrite a concurrent offline fence.');
  await restored.bucket.delete(recoveryAvailabilityKey);
  assert.equal((await site(`/api/composition/sessions/${active.id}/executor`)).status,200,'Verified D1 evidence repairs a missing marker.');
  const idleDb=proxy(restored.db,{prepare:()=>{throw new Error('Idle observation must not read D1');}});
  await executorAvailability(idleDb,restored.bucket,bindings.SITE_USER_MAP);
  // A privileged offline repair cannot reopen a store after damaging current decisions or terminal state.
  for(const [name,sql,args] of [
    ['revocation','UPDATE projects SET execution_revoked_at=NULL WHERE id=?',[revoked.document.id]],
    ['deletion','DELETE FROM project_deletions WHERE project_id=?',[newerDeleted.document.id]],
    ['cancelled','UPDATE composition_sessions SET status=\'pending\' WHERE id=?',[cancelled.id]],
    ['transfer','DELETE FROM asset_transfers WHERE id=?',[old.id]],
    ['request-fence','DELETE FROM deleted_session_requests WHERE request_key=?',[deletedRequest.requestId]],
    ['limits','DELETE FROM storage_limits',[]],
  ] as const) {
    const damaged=await makeCopy();assert.ok((await restore(damaged.db,damaged.bucket,backup,currentAuthority)).verified);
    await freeze(damaged.db,damaged.bucket);
    await damaged.db.batch([damaged.db.prepare('UPDATE store_maintenance SET mutations_enabled=1 WHERE id=1'),damaged.db.prepare(sql).bind(...args),damaged.db.prepare('UPDATE store_maintenance SET mutations_enabled=0,restore_evidence=? WHERE id=1').bind(backup.id)]);
    const result=await verify(damaged.db,damaged.bucket,backup,currentAuthority);
    assert.equal(result.verified,false,name+' must remain offline');
    assert.equal((await damaged.db.prepare('SELECT mutations_enabled n FROM store_maintenance').first()).n,0);
  }
  // A self-consistent manifest still needs same-Project ownership checks for historical source.
  const foreign=structuredClone(backup), ownRevision=foreign.rows.revisions.find(r=>r.project_id===id && r.kind==='manual')!;
  ownRevision.source_session_id=bobRun.id;ownRevision.source_revision=0;
  foreign.hash=checksum(JSON.stringify(Object.fromEntries(Object.entries(foreign).filter(([k])=>k!=='hash'))));
  const foreignCopy=await makeCopy();assert.equal((await restore(foreignCopy.db,foreignCopy.bucket,foreign,currentAuthority)).verified,false);
  const broken = await makeCopy(); const badBackup: Backup = { ...backup, hash:'bad' }; await assert.rejects(restore(broken.db,broken.bucket,badBackup,currentAuthority),/manifest integrity/);
  const missingMetadata = await makeCopy(); const metadataCopy = structuredClone(backup);
  const unused = metadataCopy.rows.assets.find(a=>a.filename==='unused.png')!;
  metadataCopy.rows.assets=metadataCopy.rows.assets.filter(a=>a.id!==unused.id);
  metadataCopy.hash=checksum(JSON.stringify(Object.fromEntries(Object.entries(metadataCopy).filter(([k])=>k!=='hash'))));
  const metadataResult=await restore(missingMetadata.db,missingMetadata.bucket,metadataCopy,currentAuthority);
  assert.ok(metadataResult.verified); assert.ok(metadataResult.quarantined.includes(id+'/'+unused.id));
  assert.equal((await missingMetadata.runtime.dispatchFetch('http://restore.test/api/projects/'+id+'/assets/'+unused.id,{headers:{'oai-authenticated-user-email':'alice@example.test'}})).status,404);
  const uncertain = (await storageInventory(restored.db,restored.bucket,{now:Date.now()})).items.find(i=>i.location==='unlinked/uncertain-object'); assert.equal(uncertain?.classification,'uncertain'); assert.equal(uncertain?.ownerId,null);
  await restored.db.prepare('UPDATE store_maintenance SET reclamation_enabled = 1, retention_enabled = 1 WHERE id = 1').run();
  for (const d of currentAuthority.deletions) await reclaimProject(restored.db,restored.bucket,d.owner_id,d.project_id);
  for (const p of [olderDeleted,newerDeleted]) { await assert.rejects(restoredAlice.load(p.document.id),/not found/); assert.equal(await restored.db.prepare('SELECT id FROM projects WHERE id = ?').bind(p.document.id).first(),null); }
  const evidence = { ...outcome, schema:backup.migrations.map(m=>m.name), d1Rows:Object.values(backup.rows).reduce((n,rows)=>n+rows.length,0), r2Objects:backup.objects.length,r2Bytes:backup.objects.reduce((n,o)=>n+o.size,0), checked:['identities/history/C/W/source/builds','PNG/MP4 browser decode','Site/MCP/media/export isolation','current grants/revocations/Delete','exact terminal/request/transfer/limit decisions after offline repair','foreign historical source rejection','missing/empty recovery control and concurrent offline fence','idle control validation without D1','stale writer/executor rejection','missing/corrupt halves remain offline','unknown ownership quarantine','capture/reclamation races','disposable destructive gates only'] };
  await mkdir('.cache/checks',{recursive:true}); await writeFile('.cache/checks/restore-rehearsal.json',JSON.stringify(evidence,null,2)); console.log(JSON.stringify(evidence,null,2));
} finally { for (const copy of copies) await copy.close(); await f.close(); }
