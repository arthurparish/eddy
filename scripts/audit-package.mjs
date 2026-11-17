import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

export const auditVersion = 2;
const excludedPath = value => /(^|\/)(node_modules|\.npm|\.pnpm-store|\.yarn|\.wrangler|\.vite|\.git|\.env(?:\.[^/]*)?|\.aws|\.ssh|\.codex|\.agents|\.cache|\.scratch|dist|build|coverage|runtime-data|\.sites-runtime|archive|output|browser-cache|credentials(?:\.[^/]*)?|secrets?(?:\.[^/]*)?|auth\.json|tokens?\.json)(\/|$)|\.(pem|key|p12|pfx|zip|7z|tar|gz|mp4|webm|cpuprofile)$/i.test(value.replaceAll('\\','/'));
const secretPattern = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{30,})\b|(?:access[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|password|authorization)\s*["']?\s*[:=]\s*["'][A-Za-z0-9_.+/=-]{24,}["']/gi;
const redact = value => value.replace(secretPattern, '[REDACTED CREDENTIAL]');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const inside = (root, target) => { const relative=path.relative(root,target);return relative!==''&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative); };
const secret = bytes => { secretPattern.lastIndex=0;return !bytes.includes(0) && secretPattern.test(bytes.toString('utf8')); };

// ZIP32 with Node's native CRC and deflate, avoiding a new dependency. Files over 4 GiB are rejected.
export async function zipDirectory(directory, target) {
  const output=await open(target,'wx'), central=[];
  let offset=0, success=false;
  const append=async bytes=>{let written=0;while(written<bytes.length){const result=await output.write(bytes,written,bytes.length-written,offset+written);if(!result.bytesWritten)throw Error('Incomplete ZIP write.');written+=result.bytesWritten;}offset+=bytes.length;if(offset>0xffffffff)throw Error('Audit exceeds ZIP32 size.');};
  const visit=async (folder,prefix='')=>{
    for(const entry of (await readdir(folder,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
      const name=prefix+entry.name, full=path.join(folder,entry.name);
      if(entry.isDirectory()){await visit(full,name+'/');continue;}
      if(!entry.isFile())throw Error('ZIP cannot follow symlinks: '+name);
      const bytes=await readFile(full), compressed=deflateRawSync(bytes), filename=Buffer.from(name);
      if(bytes.length>0xffffffff||filename.length>0xffff||central.length>=0xffff)throw Error('Audit exceeds ZIP32 limits.');
      const checksum=crc32(bytes), header=Buffer.alloc(30), start=offset;
      header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt16LE(0x800,6);header.writeUInt16LE(8,8);header.writeUInt16LE(0x21,12);
      header.writeUInt32LE(checksum,14);header.writeUInt32LE(compressed.length,18);header.writeUInt32LE(bytes.length,22);header.writeUInt16LE(filename.length,26);
      await append(Buffer.concat([header,filename,compressed]));
      const record=Buffer.alloc(46);
      record.writeUInt32LE(0x02014b50);record.writeUInt16LE(20,4);record.writeUInt16LE(20,6);record.writeUInt16LE(0x800,8);record.writeUInt16LE(8,10);record.writeUInt16LE(0x21,14);
      record.writeUInt32LE(checksum,16);record.writeUInt32LE(compressed.length,20);record.writeUInt32LE(bytes.length,24);record.writeUInt16LE(filename.length,28);record.writeUInt32LE(start,42);
      central.push(Buffer.concat([record,filename]));
    }
  };
  try {
    await visit(directory);
    const start=offset;for(const entry of central)await append(entry);
    const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(central.length,8);end.writeUInt16LE(central.length,10);end.writeUInt32LE(offset-start,12);end.writeUInt32LE(start,16);await append(end);
    success=true;
  } finally {await output.close();if(!success)await rm(target,{force:true});}
}

const evidenceLimits={automaticFileBytes:1024*1024,automaticTotalBytes:8*1024*1024,explicitFileBytes:16*1024*1024,explicitTotalBytes:64*1024*1024,automaticGroups:8};
const reportExtension=/\.(md|txt|json|csv)$/i;
const reportName=/report|receipt|qualification|provenance|summary|failure-map|repair-order|case-matrix|manifest|live-identity|deployment|acceptance|metrics|verification|determinism|repro-index/i;
const commitValue=value=>typeof value==='string'&&/^[a-f0-9]{7,40}$/i.test(value)?value.toLowerCase():null;
const evidenceStatus=(commit,head)=>!commit?'UNKNOWN':head.startsWith(commit)?'CURRENT':'HISTORICAL';
function reportMetadata(bytes,name) {
  let data=null;try{if(/\.json$/i.test(name))data=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));}catch{}
  const sourceCommit=commitValue(data?.head??data?.testedHead??data?.sourceCommit??data?.commit??data?.finalHead??data?.provenance?.head??data?.source?.commit_sha??data?.build?.sourceCommit)
    ??commitValue(bytes.toString('utf8').replaceAll('**','').match(/(?:tested(?: clean)? (?:head|commit)|source commit|git sha|deployment commit)\s*[:=]\s*\x60?([a-f0-9]{7,40})\b/i)?.[1]);
  const times=[data?.completedAt,data?.capturedAt,data?.observedAt,data?.createdAt,data?.timestamp,data?.deployment?.updated_at].map(Date.parse).filter(Number.isFinite);
  return {data,sourceCommit,reportedAt:times.length?Math.max(...times):null};
}
function deploymentIdentity(data,projectId) {
  if(!data||typeof data!=='object')return null;
  const deployment=data.deployment;
  const nested=deployment?.status==='succeeded';
  if(!nested&&data.status!=='succeeded')return null;
  const identity=nested?{
    status:'succeeded',observedAt:data.capturedAt??deployment.updated_at,projectId:deployment.project_id,
    deploymentId:deployment.id,sourceCommit:data.commit??data.savedVersion?.source?.commit_sha,
    versionNumber:data.savedVersion?.version_number,versionId:deployment.version_id,environmentRevision:deployment.env_set_revision,
  }:Object.fromEntries(['status','observedAt','projectId','versionNumber','versionId','deploymentId','sourceCommit','environmentRevision','migrationHead','schemaIdentity','mcpNamespace','mcpToolIdentity'].filter(k=>data[k]!==undefined).map(k=>[k,data[k]]));
  if(identity.projectId!==projectId||!identity.deploymentId||!Number.isFinite(Date.parse(identity.observedAt)))return null;
  if(identity.sourceCommit&&!commitValue(identity.sourceCommit))return null;
  if(nested&&data.commit&&data.savedVersion?.source?.commit_sha&&data.commit!==data.savedVersion.source.commit_sha)return null;
  return secret(Buffer.from(JSON.stringify(identity)))?null:identity;
}
async function collectEvidence({output,head,projectId,outputInventory,archiveInventory,evidence,fullEvidence,liveFile,save}) {
  const warnings=[],groups=new Map(),identities=[];
  const family=name=>/compositor/i.test(name)?'compositor':/live-identity/i.test(name)?'live':/deploy/i.test(name)?'deployment':/editor.*(?:qualification|pass)/i.test(name)?'editor':name.replace(/\.(md|txt|json|csv)$/i,'').replace(/-(?:current(?:-[a-f0-9]{7,40})?|\d{4}-\d{2}-\d{2}|\d{8})(?:-\d{6})?$/i,'');
  const rootGroup=name=>path.posix.parse(name??'unavailable').name.replace(/-(?:audit-verification|qualification|provenance|acceptance-report|report|receipt|summary)(?=-(?:\d{4}-\d{2}-\d{2}|\d{8})(?:-\d{6})?$|$)/i,'');
  const records=outputInventory.map(item=>({...item,path:'output/'+item.name,group:item.name?.includes('/')?item.name.split('/')[0]:rootGroup(item.name),embedded:false,reason:'not selected for automatic evidence'}));
  const byName=new Map(records.filter(r=>r.name).map(r=>[r.name,r]));
  const blocked=(record,full=false)=>record.type==='symlink'||excludedPath(full?record.name.replace(/\.(mp4|webm)$/i,''):record.name)||/\.(db|sqlite3?|bundle)$/i.test(record.name);
  const load=async record=>{
    if(record.metadata)return record.metadata;
    const full=path.join(output,record.name),info=await lstat(full);
    if(!info.isFile()||info.size>evidenceLimits.explicitFileBytes)return null;
    const bytes=await readFile(full);
    if(secret(bytes)){record.reason='credential signature; never embedded';record.unsafe=true;return null;}
    if(reportExtension.test(record.name)&&bytes.includes(0)){record.reason='binary contents in report file; inventory only';record.unsafe=true;return null;}
    record.metadata=reportMetadata(bytes,record.name);return record.metadata;
  };
  for(const record of records) {
    if(!record.name)continue;
    if(blocked(record)){record.reason='archive, database, cache, credential path or symlink; inventory only';continue;}
    if(record.name.split('/').length>2||!reportExtension.test(record.name)||!reportName.test(path.basename(record.name))||/workspace-cleanup/i.test(record.name)){record.reason='heavy artifact or non-curated report; inventory only';continue;}
    const metadata=record.size<=evidenceLimits.automaticFileBytes?await load(record):null;
    if(record.unsafe)continue;
    const observedProject=metadata?.data?.projectId??metadata?.data?.siteProjectId??metadata?.data?.deployment?.project_id;
    if(/receipt|live-identity|deployment/i.test(record.name)&&observedProject&&observedProject!==projectId){record.reason='deployment evidence for a different Site; inventory only';continue;}
    let group=groups.get(record.group);
    if(!group){group={name:record.group,lane:family(record.group),files:[],observedAt:0,sourceCommit:null,selected:false};groups.set(record.group,group);}
    group.files.push(record);
    group.observedAt=Math.max(group.observedAt,metadata?.reportedAt??Date.parse(record.modifiedAt)??0);
    const identity=deploymentIdentity(metadata?.data,projectId);
    if(identity){if(!/live-identity/i.test(record.name))group.lane='deployment';identities.push({source:record.path,identity,record});}
  }
  for(const group of groups.values()) {
    const priority=record=>/provenance/i.test(record.name)?4:/receipt|qualification/i.test(record.name)?3:/report/i.test(record.name)?2:1;
    const known=group.files.filter(r=>r.metadata?.sourceCommit).sort((a,b)=>priority(b)-priority(a));
    group.sourceCommit=known[0]?.metadata.sourceCommit??null;
    group.status=evidenceStatus(group.sourceCommit,head);
    group.label=group.status==='HISTORICAL'?'HISTORICAL / DIFFERENT SOURCE REVISION':group.status==='UNKNOWN'?'UNKNOWN SOURCE REVISION':'CURRENT';
    group.conflictingSourceCommits=[...new Set(known.map(r=>r.metadata.sourceCommit).filter(c=>c!==group.sourceCommit))];
    if(group.conflictingSourceCommits.length){group.status='CONFLICTING';group.label='CONFLICTING SOURCE REVISIONS';warnings.push('Conflicting report provenance in '+group.name);}
    for(const record of records.filter(r=>r.group===group.name)) {
      record.sourceCommit=record.metadata?.sourceCommit??group.sourceCommit;record.provenanceStatus=evidenceStatus(record.sourceCommit,head);
    }
  }
  if(liveFile) {
    const info=await lstat(liveFile);
    if(!info.isFile()||info.size>evidenceLimits.automaticFileBytes)throw Error('Live identity must be a small regular report.');
    const bytes=await readFile(liveFile);
    if(secret(bytes))throw Error('Live identity contains credential signatures.');
    const identity=deploymentIdentity(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')),projectId);
    if(!identity)throw Error('Live identity must be an observed successful deployment of this Site.');
    identities.push({source:liveFile,identity,explicit:true});
  }
  identities.sort((a,b)=>Date.parse(b.identity.observedAt)-Date.parse(a.identity.observedAt));
  const latest=identities[0];
  const conflict=latest&&identities.some(item=>Date.parse(item.identity.observedAt)===Date.parse(latest.identity.observedAt)&&(item.identity.sourceCommit!==latest.identity.sourceCommit||item.identity.deploymentId!==latest.identity.deploymentId));
  const live=latest&&!conflict?latest.identity:{status:'UNAVAILABLE',message:conflict?'LIVE DEPLOYMENT IDENTITY: CONFLICTING OBSERVATIONS':'LIVE DEPLOYMENT IDENTITY: UNAVAILABLE'};
  if(conflict)warnings.push('Equally recent live deployment observations conflict; no live identity selected.');
  for(const observation of identities) {
    if(latest&&Date.parse(observation.identity.observedAt)<Date.parse(latest.identity.observedAt)&&(observation.identity.sourceCommit!==latest.identity.sourceCommit||observation.identity.deploymentId!==latest.identity.deploymentId)) {
      warnings.push('Superseded live observation '+observation.source+'; newer deployment evidence: '+latest.source);
      if(observation.record)observation.record.supersededBy=latest.source;
    }
  }
  const lanes=new Map();
  for(const group of [...groups.values()].sort((a,b)=>(b.status==='CURRENT')-(a.status==='CURRENT')||b.observedAt-a.observedAt||a.name.localeCompare(b.name))) {
    if(group.status==='UNKNOWN'&&group.observedAt<Date.now()-14*24*60*60*1000)continue;
    if(!lanes.has(group.lane))lanes.set(group.lane,group);
  }
  const chosen=[...lanes.values()].sort((a,b)=>(b.status==='CURRENT')-(a.status==='CURRENT')||b.observedAt-a.observedAt).slice(0,evidenceLimits.automaticGroups);
  if(latest?.record&&!conflict){const group=groups.get(latest.record.group);if(group&&!chosen.includes(group)){chosen.unshift(group);chosen.length=Math.min(chosen.length,evidenceLimits.automaticGroups);}}
  let automaticBytes=0,explicitBytes=0;
  const embed=async (record,mode)=>{
    if(record.embedded)return;
    const full=path.join(output,record.name),info=await lstat(full);
    if(!info.isFile()||blocked(record,mode==='full')){record.reason='unsafe path or artifact; inventory only';return;}
    const limit=mode==='automatic'||mode==='folder'?evidenceLimits.automaticFileBytes:evidenceLimits.explicitFileBytes;
    if(info.size>limit){record.reason='report exceeds per-file evidence limit';warnings.push(record.path+' exceeds '+limit+'-byte evidence limit');return;}
    const bytes=await readFile(full);
    if(secret(bytes)||record.unsafe){record.reason='credential signature or invalid report; never embedded';return;}
    if(bytes.length>limit){record.reason='report grew beyond evidence limit';return;}
    if(mode==='automatic'||mode==='folder') {
      if(automaticBytes+bytes.length>evidenceLimits.automaticTotalBytes){record.reason='automatic evidence budget reached';warnings.push('Evidence budget skipped '+record.path);return;}
      automaticBytes+=bytes.length;
    }else{
      if(explicitBytes+bytes.length>evidenceLimits.explicitTotalBytes)throw Error('Explicit evidence exceeds the 64 MiB budget.');
      explicitBytes+=bytes.length;
    }
    record.sourceCommit=record.metadata?.sourceCommit??record.sourceCommit??null;record.provenanceStatus=evidenceStatus(record.sourceCommit,head);
    record.archivePath='evidence/output/'+record.name;record.sha256=sha256(bytes);record.size=bytes.length;record.hashStatus='HASHED';record.embedded=true;record.reason=mode==='automatic'?'latest relevant report set':mode==='folder'?'explicit curated folder':mode==='full'?'explicit full folder':'explicit file';
    await save(record.archivePath,bytes);
  };
  const reportPriority=record=>/(?:^|\/)(report|receipt|provenance|failure-map|repair-order|case-matrix)\./i.test(record.name)?2:/qualification|live-identity/i.test(record.name)?1:0;
  for(const group of chosen)group.selected=true;
  for(const record of chosen.flatMap(group=>group.files).sort((a,b)=>reportPriority(b)-reportPriority(a)))await embed(record,'automatic');
  for(const [requested,full] of [...evidence.map(p=>[p,false]),...fullEvidence.map(p=>[p,true])]) {
    const info=await lstat(requested),resolved=await realpath(requested);
    if(info.isSymbolicLink()||(!inside(output,resolved)&&resolved!==output))throw Error('Evidence must remain inside workspace output and cannot be a symlink: '+requested);
    const name=path.relative(output,resolved).replaceAll('\\','/');
    if(info.isFile()) {
      const record=byName.get(name);
      if(!record||blocked(record))throw Error('Unsafe evidence file: '+requested);
      await load(record);await embed(record,'explicit');
      if(!record.embedded)throw Error('Unsafe or oversized evidence: '+requested);
    }else if(info.isDirectory()) {
      for(const record of records.filter(r=>r.name&&(name===''||r.name.startsWith(name+'/')))) {
        if(blocked(record,full))continue;
        const relative=path.posix.relative(name,record.name);
        if(!full&&(relative.split('/').length>2||!reportExtension.test(record.name)||!reportName.test(path.basename(record.name))))continue;
        await load(record);await embed(record,full?'full':'folder');
      }
    }else throw Error('Evidence is not a regular file or folder: '+requested);
  }
  for(const record of records.filter(r=>r.embedded&&!groups.has(r.group)))groups.set(record.group,{name:record.group,lane:family(record.group),sourceCommit:record.sourceCommit,status:record.provenanceStatus,label:record.provenanceStatus==='HISTORICAL'?'HISTORICAL / DIFFERENT SOURCE REVISION':record.provenanceStatus,conflictingSourceCommits:[],observedAt:Date.parse(record.modifiedAt),selected:false});
  if(latest&&!conflict)await save('evidence/live-identity.json',live);
  for(const record of records)delete record.metadata;
  const archiveRecords=archiveInventory.map(item=>({...item,path:'archive/'+item.name,group:'archive',embedded:false,reason:'historical recovery archive; inventory only'}));
  const index=[...records,...archiveRecords];
  await save('evidence-index.json',{format:'eddy-audit-evidence-index',limits:evidenceLimits,files:index});
  const groupSummary=[...groups.values()].map(group=>({name:group.name,lane:group.lane,sourceCommit:group.sourceCommit,status:group.status,label:group.label,conflictingSourceCommits:group.conflictingSourceCommits,reportedAt:new Date(group.observedAt).toISOString(),selected:group.selected,embeddedFiles:records.filter(r=>r.group===group.name&&r.embedded).map(r=>r.archivePath),inventoryOnlyFiles:records.filter(r=>r.group===group.name&&!r.embedded).length}));
  const summary={groups:groupSummary,embeddedFiles:records.filter(r=>r.embedded).map(r=>r.archivePath),inventoryOnlyFiles:index.filter(r=>!r.embedded).length,index:'evidence-index.json',limits:evidenceLimits,explicitArguments:{evidence,fullEvidence,liveFile:liveFile??null},liveIdentitySource:latest&&!conflict?latest.source:null,liveObservations:identities.map(item=>({source:item.source,observedAt:item.identity.observedAt,sourceCommit:item.identity.sourceCommit,versionNumber:item.identity.versionNumber,selected:item===latest&&!conflict})),warnings};
  await save('evidence/README.md','# Engineering evidence\n\nLocal HEAD: '+head+'\n\nLatest recorded live source: '+(live.sourceCommit??'UNAVAILABLE')+'; Site version: '+(live.versionNumber??'UNAVAILABLE')+'; deployment: '+(live.deploymentId??'UNAVAILABLE')+'; observed: '+(live.observedAt??'UNAVAILABLE')+'.\n\nLocal/live match: '+(live.sourceCommit?(live.sourceCommit===head?'YES':'NO'):'UNKNOWN')+'. This is recorded deployment evidence, not a fresh network observation.\n\nReports retain their original bytes. HISTORICAL / DIFFERENT SOURCE REVISION reports qualify their named source commit, not this audit HEAD. Unknown or conflicting provenance is recorded in manifest.json and evidence-index.json.\n\n'+groupSummary.filter(g=>g.embeddedFiles.length).map(g=>'## '+g.name+'\n\n'+g.label+'; source '+(g.sourceCommit??'UNKNOWN')+'\n\n'+g.embeddedFiles.map(f=>'- ['+f.replace('evidence/','')+']('+f.replace('evidence/','')+')').join('\n')).join('\n\n')+'\n\n'+warnings.map(w=>'- '+w).join('\n')+'\n');
  return {live,evidence:summary};
}

export async function packageAudit({repository=process.cwd(),workspace=path.dirname(repository),liveFile,evidence=[],fullEvidence=[]}={}) {
  repository=await realpath(repository);workspace=await realpath(workspace);
  if(!inside(workspace,repository))throw Error('Repository must be inside the requested workspace.');
  const commands=[], omissions=[], sourceInventory=[];
  const capture=(name,command,args,cwd=repository)=>{
    const result=spawnSync(command,args,{cwd,encoding:'utf8',maxBuffer:64*1024*1024,windowsHide:true});
    const record={name,command,args,cwd,exitCode:result.status,signal:result.signal,error:result.error?.message??null,stdout:redact(result.stdout??''),stderr:redact(result.stderr??'')};
    commands.push(record);return record;
  };
  const git=(name,args,cwd=repository)=>capture(name,'git',['-c','safe.directory='+cwd.replaceAll('\\','/'),...args],cwd);
  const required=(record)=>{if(record.exitCode!==0)throw Error(record.name+' failed: '+record.stderr);return record.stdout.trim();};
  const head=required(git('HEAD',['rev-parse','HEAD']));
  const branch=required(git('branch',['branch','--show-current'])) || 'DETACHED';
  const status=git('status',['status','--porcelain=v1','--untracked-files=all']);
  required(status);
  const files=required(git('source file inventory',['ls-files','-z','--cached','--others','--exclude-standard'])).split('\0').filter(Boolean);
  git('recent history',['log','-40','--format=fuller','--decorate']);
  const refs=git('branch and ref inventory',['for-each-ref','--format=%(refname) %(objectname) %(upstream:short)']);
  const trees=git('registered worktrees',['worktree','list','--porcelain']);
  const worktrees=[];
  for(const block of trees.stdout.trim().split(/\r?\n\r?\n/).filter(Boolean)){
    const fields=Object.fromEntries(block.split(/\r?\n/).map(line=>{const space=line.indexOf(' ');return space<0?[line,true]:[line.slice(0,space),line.slice(space+1)];}));
    if(typeof fields.worktree!=='string')continue;
    const location=fields.worktree;
    const actualHead=git('worktree HEAD',['rev-parse','HEAD'],location);
    const actualStatus=git('worktree status',['status','--porcelain=v1','--untracked-files=all'],location);
    const unique=git('worktree unique commits',['rev-list','--count',fields.HEAD,'--not',head],repository);
    worktrees.push({path:location,registeredHead:fields.HEAD,branch:fields.branch??'DETACHED',head:actualHead.exitCode===0?actualHead.stdout.trim():'UNAVAILABLE',status:actualStatus.exitCode===0?actualStatus.stdout:'UNAVAILABLE',uniqueCommitsVsIntegratedHead:unique.exitCode===0?Number(unique.stdout.trim()):'UNAVAILABLE',commandFailures:[actualHead,actualStatus,unique].filter(r=>r.exitCode!==0).map(r=>r.name)});
  }
  const branches=[];
  for(const line of refs.stdout.split(/\r?\n/).filter(line=>line.startsWith('refs/heads/'))){
    const [ref,commit]=line.split(' ');
    const unique=git('branch unique commits: '+ref,['rev-list','--count',commit,'--not',head]);
    branches.push({ref,head:commit,uniqueCommitsVsIntegratedHead:unique.exitCode===0?Number(unique.stdout.trim()):'UNAVAILABLE',registeredWorktrees:worktrees.filter(w=>w.branch===ref).map(w=>w.path)});
  }
  const children=[];
  for(const item of await readdir(workspace,{withFileTypes:true})){
    if(!item.isDirectory())continue;
    const full=path.join(workspace,item.name), marker=await lstat(path.join(full,'.git')).catch(()=>null);
    children.push({name:item.name,path:full,checkoutMarker:!!marker,registered:worktrees.some(w=>path.resolve(w.path)===full),classification:marker?(worktrees.some(w=>path.resolve(w.path)===full)?'registered checkout':'UNREGISTERED CHECKOUT'):'workspace directory'});
  }
  const output=path.join(workspace,'output'),snapshots=path.join(output,'snapshots');await mkdir(snapshots,{recursive:true});
  const staging=await mkdtemp(path.join(snapshots,'.eddy-audit-'));
  const timestamp=new Date().toISOString();
  const stamp=new Intl.DateTimeFormat('sv-SE',{timeZone:'Australia/Adelaide',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date()).replace(/[-: ]/g,'').replace(/^(\d{8})(\d{6})$/,'$1-$2');
  const archive=path.join(snapshots,'eddy-audit-'+stamp+'.zip');
  const save=async (name,value)=>{const target=path.join(staging,name);await mkdir(path.dirname(target),{recursive:true});await writeFile(target,typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value,null,2)+'\n');};
  const inventory=async folder=>{
    const items=[];
    const walk=async (current,prefix='')=>{
      for(const item of (await readdir(current,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
        if(item.name.startsWith('.eddy-audit-'))continue;
        const name=prefix+item.name,full=path.join(current,item.name);
        if(item.isSymbolicLink()){items.push({name,type:'symlink',embedded:false});continue;}
        if(item.isDirectory()){await walk(full,name+'/');continue;}
        const info=await lstat(full);
        let hash=null;
        if(info.size<=16*1024*1024){const sum=createHash('sha256');for await(const chunk of createReadStream(full))sum.update(chunk);hash=sum.digest('hex');}
        items.push({name,size:info.size,modifiedAt:info.mtime.toISOString(),sha256:hash,hashStatus:hash?'HASHED':'SKIPPED: over 16 MiB',embedded:false});
      }
    };
    try{await walk(folder);}catch(error){items.push({status:'UNAVAILABLE',error:error.message});}
    return items;
  };
  try {
    const allowed=[];
    for(const file of [...new Set(files)].sort()){
      if(excludedPath(file)){omissions.push({path:file,reason:'excluded credential/cache/generated/archive/media path'});continue;}
      const full=path.resolve(repository,file);
      if(!inside(repository,full)){omissions.push({path:file,reason:'outside repository'});continue;}
      const info=await lstat(full).catch(()=>null);
      if(!info){allowed.push(file);sourceInventory.push({path:file,status:'DELETED'});continue;}
      if(!info.isFile()){omissions.push({path:file,reason:'not a regular file; symlinks are never followed'});continue;}
      const bytes=await readFile(full);
      if(secret(bytes)){omissions.push({path:file,reason:'credential signature found; contents omitted'});continue;}
      await save('source/'+file,bytes);allowed.push(file);sourceInventory.push({path:file,size:bytes.length,sha256:sha256(bytes)});
    }
    // Binary patches are limited to admitted source paths; excluded secret files cannot enter through diff.
    const patch=git('working tree patch',['diff','--binary','HEAD','--',...allowed]);
    await save('state/working-tree-patch.json',patch);
    await save('state/source-inventory.json',sourceInventory);
    await save('state/worktrees.json',worktrees);
    await save('state/branches.json',branches);
    await save('state/workspace-children.json',children);
    const archiveInventory=await inventory(path.join(workspace,'archive')),outputInventory=await inventory(output);
    await save('state/archive-inventory.json',archiveInventory);
    await save('state/output-inventory.json',outputInventory);
    const historyPaths=git('historical object inventory',['rev-list','--objects','--all']);
    const excludedHistory=historyPaths.stdout.split(/\r?\n/).filter(line=>{const split=line.indexOf(' ');return split>=0&&excludedPath(line.slice(split+1));});
    const historySecrets=git('history credential signature check',['log','--all','--format=%H','-G',"-----BEGIN .*PRIVATE KEY-----|sk-(proj-)?[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{30,}|(access[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|password|authorization)[[:space:]]*[\"']?[[:space:]]*[:=][[:space:]]*[\"'][A-Za-z0-9_.+/=-]{24,}[\"']",'--regexp-ignore-case']);
    const bundleSafe=historyPaths.exitCode===0 && historySecrets.exitCode===0 && !excludedHistory.length && !historySecrets.stdout.trim() && !omissions.some(o=>o.reason.startsWith('credential signature'));
    let bundle={status:'SKIPPED',reason:'Recoverable Git history contains excluded paths/signatures, or history inspection failed. Ref inventory is retained; excluded history is never embedded.',excludedHistoryPaths:excludedHistory.map(line=>line.slice(line.indexOf(' ')+1))};
    if(bundleSafe){
      const result=git('recoverable Git bundle',['bundle','create',path.join(staging,'state/repository.bundle'),'--all']);
      bundle={status:result.exitCode===0?'INCLUDED':'FAILED',command:result.name};
    }
    const journal=JSON.parse(await readFile(path.join(repository,'drizzle/meta/_journal.json'),'utf8'));
    let hosting={};try{hosting=JSON.parse(await readFile(path.join(repository,'.openai/hosting.json'),'utf8'));}catch{}
    const namespace=capture('namespace check',process.execPath,['scripts/namespace-check.mjs']);
    const namespaceMigration=capture('namespace migration check',process.execPath,['--import','tsx','scripts/namespace-migration-check.ts']);
    const collected=await collectEvidence({output,head,projectId:hosting.project_id,outputInventory,archiveInventory,evidence,fullEvidence,liveFile,save});
    const live=collected.live;
    await save('state/commands.json',commands);
    const match=live.sourceCommit ? (live.sourceCommit===head?'YES':'NO') : 'UNKNOWN';
    const manifest={format:'eddy-engineering-audit',formatVersion:2,auditCommandVersion:auditVersion,timestamp,filenameTimeZone:'Australia/Adelaide',workspacePath:workspace,repositoryPath:repository,git:{head,branch,status:status.stdout.trim()?'DIRTY':'CLEAN',bundle},migrationHead:journal.entries.at(-1)?.tag??'UNAVAILABLE',migrationChain:journal.entries.map(e=>e.tag),namespaceCheck:{status:namespace.exitCode===0&&namespaceMigration.exitCode===0?'PASS':'FAIL',commandNames:[namespace.name,namespaceMigration.name]},site:{projectId:hosting.project_id??'UNAVAILABLE'},live,localVsLive:match,worktrees,branches,evidence:collected.evidence,omissions,commandFailures:commands.filter(c=>c.exitCode!==0).map(c=>({name:c.name,exitCode:c.exitCode,error:c.error})),inventoryHashLimitBytes:16*1024*1024};
    await save('manifest.json',manifest);
    await save('README.txt','Eddy audit package v2\nsource/ contains admitted tracked and non-ignored untracked files.\nstate/commands.json records exit code, stdout and stderr for every command, including failures and empty results.\nstate/repository.bundle, when included, restores refs using git clone. Source files plus the admitted working-tree patch restore local edits. Symlinks, secrets, dependencies and generated media are excluded.\nArchive and output inventories contain metadata only; historical ZIPs are never recursively embedded. Curated reports are automatically included under evidence/output/. evidence/README.md explains source provenance and live observations; evidence-index.json lists embedded and omitted artifacts. Explicit reports/folders use --evidence=<output path>; --evidence-full=<output folder> opts into bounded media inclusion, with secrets/caches/archives/databases still excluded.\nLive metadata uses the latest valid recorded identity/deployment receipt for this Site. Superseded or conflicting observations are recorded; absent usable observations remain UNAVAILABLE. --live-identity=<observed receipt> also remains supported.\nThe audit only reads source/worktrees and writes its own staging/ZIP in output/snapshots. Unique worktree commits are informational.\n');
    await zipDirectory(staging,archive);
    return {archive,manifest};
  } finally {await rm(staging,{recursive:true,force:true});}
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const result=await packageAudit({liveFile:process.argv.find(a=>a.startsWith('--live-identity='))?.slice(16),evidence:process.argv.filter(a=>a.startsWith('--evidence=')).map(a=>a.slice(11)),fullEvidence:process.argv.filter(a=>a.startsWith('--evidence-full=')).map(a=>a.slice(16))});
    const live=result.manifest.live;
    console.log('Audit package created:\n'+result.archive+'\n\nHEAD:\n'+result.manifest.git.branch+' / '+result.manifest.git.head+'\n\nLIVE:\n'+(live.sourceCommit?'version '+live.versionNumber+' / '+live.sourceCommit:'unavailable')+'\n\nMATCH:\n'+result.manifest.localVsLive);
  }catch(error){console.error('Audit package failed: '+error.message);process.exitCode=1;}
}
