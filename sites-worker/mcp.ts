import { capabilityQueryDescription, assetDiscoveryDescription } from '../src/shared/compositionCapabilities';
import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { ProjectStore, StoreError } from './projectStore';
import { CompositionSessionStore, hash } from './sessionStore';
import { mcpOwner, mcpAuthorization, type McpAuthEnv } from './mcpAuth';
import { BrowserOperations } from './browserOperations';
import { restoredConfiguration } from './storeAvailability';
import { mcpMapping } from './ownerMapping';
import { requestFailure } from './operational';
import { mediaAnalysisDescription, mediaAnalysisProperties, mapMediaCue } from '../src/shared/mediaCues';
import { analyzeSessionMedia } from './mediaAnalysis';
import { extractSessionAudio } from './audioExtraction';
import { transcribeSessionMedia } from './speechTranscription';
import { transcriptionDescription, transcriptionProperties } from '../src/shared/speechTranscription';
import { speechProviders, speechProvider, generateSpeech, type SpeechEnv } from './speech';
import { textLayoutDescription, textLayoutElements, textLayoutProperties, textLayoutResult } from '../src/shared/textLayout';

type Env = {DB:D1Database;BUCKET:R2Bucket} & McpAuthEnv & SpeechEnv & { EDDY_LOCAL_OWNER?: string };
const string={type:'string'},integer={type:'integer',minimum:0};
const session={sessionId:string},writer={...session,claimToken:string,expectedVersion:{type:'integer',minimum:1}};
const file={type:'object',properties:{download_url:string,file_id:string,mime_type:string,file_name:string},required:['download_url','file_id'],additionalProperties:false};
const definitions = [
  ['list_projects','List one page of your Eddy projects. Pass nextCursor as cursor for the next page.',{cursor:string},[],true],
  ['get_project','Resolve a durable project: committedRevision (C), workingRevision and workingDirty (W), currentRunId (R), and workspaceRevision for concurrency. An explicit revision reads immutable history.',{projectId:string,revision:integer},['projectId'],true],
  ['create_session','Start an internal run attached to the same project URL. Return its authoritative projectUrl to the user and ask them to keep that authenticated editor tab open for builds and previews; no link needs to be pasted back. Reconcile the project first. For dirty W explicitly choose commit/use it, preserve it while operating from C, or discard it. Reuse requestId and the exact inputs on retry.',{title:string,request:string,projectId:string,expectedRevision:integer,expectedCommittedRevision:{type:['integer','null']},workingState:{type:'string',enum:['commit','preserve','discard']},requestId:string},['request'],false],
  ['session_status','Read session status and current compare-and-set version.',session,['sessionId'],true],
  ['read_context','Read the saved request, project constraints, composition contract, current source and compact capability-family index. Detailed semantics are available on demand.',session,['sessionId'],true],
  ['read_source','Read the current authored project-relative TypeScript/JSON snapshot and source revision/hash; ./sdk/document is provided by Eddy.',session,['sessionId'],true],
  ['claim_session','Before an initial claim, generate and keep a private random 32-byte hex claimRequestId. Reuse it to recover a lost response without a token. Use the returned claimToken for renewal. After expiry use a new request ID; another writer cannot be displaced.',{...session,claimToken:string,claimRequestId:string},['sessionId'],false],
  ['write_source','Replace the complete source snapshot, including project.ts and every authored module, using the current version and claim token. No DOM/network or package imports; editable output comes from projectDefinition.createDocument(). A source write does not publish a revision.',{...writer,files:{type:'object',additionalProperties:{type:'string'}}},[...Object.keys(writer),'files'],false],
  ['build','Compile saved source in the isolated browser worker, validate its editable document and persist a draft pinned to its source hash. Requires a responsive project browser executor; draft builds do not publish project revisions.',writer,Object.keys(writer),false],
  ['query_capabilities',capabilityQueryDescription,{...session,query:string},['sessionId','query'],true],
  ['list_assets',assetDiscoveryDescription,{projectId:string},['projectId'],true],
  ['list_speech_providers','List configured speech providers, models and available voices. No credentials are returned.',{},[],true],
  ['generate_speech','Generate 1–5000 characters in a configured voice and store verified durable audio Media. Returns url, duration, SHA-256, provider/model/voice and optional alignment. Source is unchanged. For a segment, pass its text; after success use linkScriptAudio(document, stableSegmentId, expectedText, result.url) and write normal source. Each regeneration creates one new asset; old assets remain Media. Audio uses ordinary inFrame/outFrame, sourceStartFrame, gain and fades. No visual/timeline edits occur.',{...writer,provider:string,voiceId:string,text:string},[...Object.keys(writer),'provider','voiceId','text'],false],
  ['analyze_media',mediaAnalysisDescription,{...writer,...mediaAnalysisProperties},[...Object.keys(writer),'assetId'],true],
  ['transcribe_media',transcriptionDescription,{...writer,...transcriptionProperties},[...Object.keys(writer),'assetId'],true],
  ['map_media_cues','Map source timestamps through a current built Video or Audio to element-local seconds and composition frames, including sourceStartFrame, active range and parent gates. Does not mutate source. Preserve original source timestamps.',{...session,elementId:string,sourceTimes:{type:'array',items:{type:'number',minimum:0},minItems:1,maxItems:256}},['sessionId','elementId','sourceTimes'],true],
  ['extract_audio','Extract the full primary soundtrack of an owned MP4 into reusable verified audio Media. Requires the project browser executor. Returns source identity and the durable audio asset; does not edit the composition.',{...writer,assetId:string},[...Object.keys(writer),'assetId'],false],
  ['import_asset','Import an attachment as PNG/JPEG/WebP/MP4/WAV/MP3/M4A Media. Use design references multimodally to author editable primitives; import actual media assets. Optional video importMode remembers video-only (default), with-audio or audio-only. Agents choose sound explicitly in authored document data.',{...writer,file,importMode:{type:'string',enum:['video-only','with-audio','audio-only']}},[...Object.keys(writer),'file'],false],
  ['preview_frame','Render a zero-based frame inside the latest saved-source build. Returns model-visible PNG pixels after fonts/media are ready, with build/source provenance. Requires a responsive browser executor; build stale source before inspection.',{...writer,frame:integer},['sessionId','frame'],true],
  ['get_text_layout',textLayoutDescription,{...writer,...textLayoutProperties},['sessionId','frame','elementIds'],true],
  ['preview_contact_sheet','Inspect a current-build range through 1–12 caller-chosen frames; returns labelled PNG pixels with build/source provenance. This samples progression; continuous playback is available through the Site eddy_preview_playback tool.',{...writer,frames:{type:'array',items:integer,minItems:1,maxItems:12}},['sessionId','frames'],true],
  ['complete','Build latest source if needed, then atomically publish through the normal revision path and release the writer. Preserve unrelated work.',writer,Object.keys(writer),false],
  ['cancel','Cancel this session without changing its completed revision; retain the recoverable draft.',{...session,expectedVersion:integer},['sessionId','expectedVersion'],false],
] as const;
export const mcpTools=definitions.map(([name,description,properties,required,readOnlyHint])=>({name:'eddy_'+name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},annotations:{readOnlyHint,destructiveHint:false,openWorldHint:false},securitySchemes:[{type:'oauth2',scopes:['eddy']}],...(name==='import_asset'?{_meta:{'openai/fileParams':['file']}}:{})}));
const instructions='Use the existing Eddy Site as the visual/editor interface. Read session context before authoring; query capabilities on demand. Claim the existing session and use the latest version and claimToken for writes. Import actual assets; interpret mockups multimodally and manufacture editable primitives. Inspect rendered imagery after material edits, choosing useful frames yourself. Complete only with valid latest source/build. Preserve unrelated work during revisions. Do not invent a separate project or workflow.';

async function attachment(input:any,env:Env) {
  if(!input||typeof input.download_url!=='string'||!input.download_url.trim()||typeof input.file_id!=='string'||!input.file_id.trim()
    ||Object.keys(input).some(key=>!Object.hasOwn(file.properties,key))
    ||['mime_type','file_name'].some(key=>input[key]!==undefined&&typeof input[key]!=='string'))throw new StoreError(400,'Pass a ChatGPT file parameter.');
  // DNS names are case-insensitive; a final dot denotes the same absolute hostname.
  // Configuration remains an exact hostname list, never origins or suffix wildcards.
  const hostname=(value:string)=>value.trim().toLowerCase().replace(/\.$/,'');
  const hosts=(env.MCP_FILE_HOSTS??'files.oaiusercontent.com').split(',').map(hostname);
  const parseUrl=(value:string,base?:URL)=>{try{return new URL(value,base);}catch{throw new StoreError(400,'Pass a valid HTTPS attachment download URL.');}};
  let url=parseUrl(input.download_url);
  for(let redirects=0;redirects<4;redirects++){
    const host=hostname(url.hostname);
    if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443'
      ||!hosts.includes(host)||!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]+$/.test(host)
      ||/\.(?:localhost|local|internal|lan|home)$/.test(host))throw new StoreError(400,`Attachment URL host is not configured for downloads. Host: ${url.hostname || '(none)'}. Use an explicitly approved HTTPS hostname in MCP_FILE_HOSTS.`);
    const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(60000)}).catch(()=>{throw new StoreError(400,'Attachment download failed or expired. Attach it again.');});
    if(response.status>=300&&response.status<400&&response.headers.has('location')){await response.body?.cancel();url=parseUrl(response.headers.get('location')!,url);continue;}
    if(!response.ok||!response.body)throw new StoreError(400,'Attachment download failed or expired. Attach it again.');
    const type=(input.mime_type??response.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
    return {type,body:response.body,length:response.headers.get('content-length'),filename:typeof input.file_name==='string'?input.file_name.slice(0,200):'attachment'};
  }
  throw new StoreError(400,'Too many attachment redirects.');
}

export async function callMcpTool(env:Env,owner:string,name:string,input:any, authorize: () => void = () => {}, editorOrigin?:string) {
  const projects=new ProjectStore(env.DB,env.BUCKET,owner,authorize),sessions=new CompositionSessionStore(env.DB,env.BUCKET,owner,authorize);
  const operations=new BrowserOperations(env.DB,env.BUCKET,owner,undefined,undefined,undefined,authorize);
  const sessionLink=(value:unknown):unknown=>{
    if(!editorOrigin||!value||typeof value!=='object'||Array.isArray(value))return value;
    const record=value as Record<string,unknown>;
    return {...record,...(typeof record.projectUrl==='string'&&typeof record.projectId==='string'?{projectUrl:new URL(`/?project=${encodeURIComponent(record.projectId)}`,editorOrigin).href}:{}),...(record.session?{session:sessionLink(record.session)}:{})};
  };
  const text=(value:unknown)=>({content:[{type:'text',text:JSON.stringify(sessionLink(value))}]});
  if(name==='eddy_list_projects')return text(await projects.list(input?.cursor ?? null));
  if(name==='eddy_get_project')return text({...await projects.load(input.projectId,input.revision),projectId:input.projectId,projectUrl:`/?project=${encodeURIComponent(input.projectId)}`});
  if(name==='eddy_create_session')return text(await sessions.create(input));
  if(name==='eddy_list_assets')return text(await projects.listAssets(input.projectId));
  if(name==='eddy_list_speech_providers')return text(await speechProviders(env));
  const s=await sessions.get(input.sessionId);
  if(name==='eddy_session_status')return text(await sessions.view(s));
  if(name==='eddy_read_context'||name==='eddy_read_source'){
    await sessions.event(s,'source-read');return text(name==='eddy_read_context'?{...await sessions.context(s),tools:mcpTools.map(tool=>tool.name)}:await sessions.source(s));
  }
  if(name==='eddy_query_capabilities')return text(await sessions.capabilities(s,input.query));
  if(name==='eddy_map_media_cues'){
    if(!s.value.buildId||s.value.builtSourceRevision!==s.value.sourceRevision)throw new StoreError(409,'Build current source before mapping media cues.');
    if(!Array.isArray(input.sourceTimes)||!input.sourceTimes.length||input.sourceTimes.length>256)throw new StoreError(400,'Choose 1–256 source timestamps.');
    const built=await sessions.buildView(s.id,s.value.buildId);
    try{return text({buildId:built.id,fps:built.document.fps,mappings:input.sourceTimes.map((time:number)=>mapMediaCue(built.document,input.elementId,time))});}catch(error){throw new StoreError(400,String(error));}
  }
  if(name==='eddy_claim_session')return text(await sessions.claim(s.id,input.claimToken,input.claimRequestId));
  if(name==='eddy_cancel')return text(await sessions.cancel(s.id,input.expectedVersion));
  if(name==='eddy_complete' && s.status==='completed')return text(await sessions.completed(s.id,input.claimToken,input.expectedVersion));
  let recoveredBuild=false;
  if(['eddy_build','eddy_complete'].includes(name) && s.version===input.expectedVersion+1 && s.value.buildId && input.claimToken && await hash(input.claimToken)===s.lease_hash){
    const accepted=await env.DB.prepare("SELECT id FROM browser_operations WHERE id = ? AND session_id = ? AND owner_id = ? AND status = 'done' AND json_extract(authority, '$.version') = ? AND json_extract(authority, '$.lease') = ?").bind(s.value.buildId,s.id,owner,input.expectedVersion,s.lease_hash).first();
    if(accepted&&name==='eddy_build')return text({session:await sessions.view(s),build:await sessions.buildView(s.id,s.value.buildId)});
    recoveredBuild=!!accepted;
  }
  const terminalInspection=['eddy_preview_frame','eddy_preview_contact_sheet','eddy_get_text_layout'].includes(name)&&['completed','cancelled'].includes(s.status);
  let claimed;
  try { claimed=terminalInspection?s:await sessions.leased(s.id,input.claimToken,recoveredBuild?s.version:input.expectedVersion); }
  catch(error){if(name==='eddy_complete'&&(await sessions.get(s.id)).status==='completed')return text(await sessions.completed(s.id,input.claimToken,input.expectedVersion));throw error;}
  if(name==='eddy_write_source')return text(await sessions.sync(claimed,input.files));
  if(name==='eddy_generate_speech')return text(await generateSpeech(projects,s.project_id,speechProvider(env,input.provider),input,async()=>{await authorize();await sessions.leased(s.id,input.claimToken,input.expectedVersion);}));
  if(name==='eddy_analyze_media'){
    const result=await analyzeSessionMedia(env.DB,env.BUCKET,owner,claimed,input,authorize);
    await authorize(); await sessions.leased(s.id,input.claimToken,input.expectedVersion);
    return text(result);
  }
  if(name==='eddy_transcribe_media'){
    const result=await transcribeSessionMedia(env.DB,env.BUCKET,owner,claimed,input,authorize);
    await authorize(); await sessions.leased(s.id,input.claimToken,input.expectedVersion);
    return text(result);
  }
  if(name==='eddy_import_asset'){
    const media=await attachment(input.file,env);
    if(input.importMode!==undefined && (media.type!=='video/mp4'||!['video-only','with-audio','audio-only'].includes(input.importMode)))throw new StoreError(400,'Import mode requires an MP4 and a supported audio choice.');
    await sessions.leased(s.id,input.claimToken,input.expectedVersion);
    const asset=await projects.putAssetStream(s.project_id,media.filename,media.type,media.body,media.length);
    if(input.importMode!==undefined)asset.metadata=await projects.setAssetImportMode(s.project_id,asset.id,input.importMode);
    return text(asset);
  }
  if(name==='eddy_extract_audio'){
    const result=await extractSessionAudio(env.DB,env.BUCKET,owner,claimed,input,authorize);
    await authorize();await sessions.leased(s.id,input.claimToken,input.expectedVersion);return text(result);
  }
  const build=async()=>{
    const source=await sessions.source(claimed);await sessions.event(claimed,'build-start',{sourceHash:source.hash});
    const operationId=await operations.create(s.id,'build',{files:source.files,sdk:sessions.sdk()});
    try {
      const compiled=await operations.wait(operationId,s.id) as {document:unknown};
      await authorize();
      return await sessions.build(await sessions.leased(s.id,input.claimToken,claimed.version),{sourceRevision:source.revision,sourceHash:source.hash,document:compiled.document},operationId);
    }catch(error){
      await authorize();
      const accepted=await sessions.get(s.id);
      if(error instanceof StoreError&&[409,423].includes(error.status)&&accepted.value.buildId===operationId&&accepted.lease_hash===claimed.lease_hash){return {session:await sessions.view(accepted),build:await sessions.buildView(s.id,operationId)};}
      await sessions.event(claimed,'build-failure',{message:String(error),sourceHash:source.hash});throw error;
    }
  };
  if(name==='eddy_build')return text(await build());
  if(name==='eddy_complete'){
    let version=claimed.version;
    if(!claimed.value.buildId||claimed.value.builtSourceRevision!==claimed.value.sourceRevision){const result=await build();version=result.session.status==='completed'?result.session.version-1:result.session.version;}
    await authorize();
    return text(await sessions.completeRequest(s.id,input.claimToken,version));
  }
  if(name==='eddy_get_text_layout'){
    if(!claimed.value.buildId||!terminalInspection&&claimed.value.builtSourceRevision!==claimed.value.sourceRevision)throw new StoreError(409,'Build current source before reading text layout.');
    const built=await sessions.buildView(s.id,claimed.value.buildId);
    try{textLayoutElements(built.document,input.frame,input.elementIds);}catch(error){throw new StoreError(400,String(error));}
    const operationId=await operations.create(s.id,'inspect',{task:'text-layout',elementIds:input.elementIds,document:built.document,frames:[input.frame],buildId:built.id,sourceHash:built.sourceHash,documentHash:built.documentHash},terminalInspection);
    const result=await operations.wait(operationId,s.id);
    await authorize();
    return text({buildId:built.id,sourceRevision:built.sourceRevision,sourceHash:built.sourceHash,documentHash:built.documentHash,...textLayoutResult(built.document,input.frame,input.elementIds,result.measurements)});
  }
  if(name==='eddy_preview_frame'||name==='eddy_preview_contact_sheet'){
    if(!claimed.value.buildId||!terminalInspection&&claimed.value.builtSourceRevision!==claimed.value.sourceRevision)throw new StoreError(409,'Build current source before inspecting.');
    const built=await sessions.buildView(s.id,claimed.value.buildId),frames=name==='eddy_preview_frame'?[input.frame]:input.frames;
    if(!Array.isArray(frames)||!frames.length||frames.length>12||frames.some(f=>!Number.isInteger(f)||f<0||f>=built.document.duration))throw new StoreError(400,'Choose 1–12 frames inside this composition.');
    let operationId:string;
    try {
      operationId=await operations.create(s.id,'inspect',{document:built.document,frames,buildId:built.id,sourceHash:built.sourceHash,documentHash:built.documentHash},terminalInspection);
      await operations.wait(operationId,s.id);
      await authorize();
    }catch(error){if(error instanceof StoreError&&error.status===422)await sessions.event(claimed,'render-failure',{buildId:built.id,message:String(error)});throw error;}
    // Inspection records evidence without advancing the writer's CAS version.
    for(const frame of frames)await sessions.preview(claimed,{buildId:built.id,frame});
    return {inspection:{sessionId:s.id,operationId,metadata:{session:sessionLink(await sessions.view(claimed)),buildId:built.id,sourceHash:built.sourceHash,documentHash:built.documentHash,frames}}};
  }
  throw new StoreError(400,'Unknown tool.');
}

export async function handleMcp(request:Request,env:Env,readBody:(request:Request)=>Promise<any>) {
  const url=new URL(request.url),origin=request.headers.get('origin');
  const localOwner=env.EDDY_LOCAL_OWNER;
  if(origin&&!(localOwner?[url.origin]:[url.origin,'https://chatgpt.com']).includes(origin))return Response.json({error:'Invalid Origin.'},{status:403});
  const resourceMetadata=`${url.origin}/.well-known/oauth-protected-resource`;
  const bearerChallenge=`Bearer resource_metadata="${resourceMetadata}", scope="eddy"`;
  if(request.method!=='POST'){
    try{if(!localOwner)await mcpOwner(request,env);}catch(error){const status=error instanceof StoreError?error.status:401;return Response.json({error:String(error)},{status,headers:{'WWW-Authenticate':bearerChallenge,'Cache-Control':'no-store'}});}
    return new Response(null,{status:405,headers:{Allow:'POST'}});
  }
  let hasMcpHeader=false;request.headers.forEach((_,key)=>{if(key.startsWith('mcp-'))hasMcpHeader=true;});
  if(!localOwner&&!request.headers.has('authorization')&&!hasMcpHeader){
    const reader=request.clone().body?.getReader(),empty=!reader||(await reader.read()).done;
    reader?.releaseLock();
    if(empty)return Response.json({error:'A valid Eddy OAuth token is required.'},{status:401,headers:{'WWW-Authenticate':bearerChallenge,'Cache-Control':'no-store'}});
  }
  const versions=['2025-11-25','2025-06-18','2025-03-26'],version=request.headers.get('mcp-protocol-version');
  if(version&&!versions.includes(version))return Response.json({error:'Unsupported MCP protocol version.'},{status:400});
  let rpc:any;try{rpc=await readBody(request);}catch{return Response.json({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid JSON.'}},{status:400});}
  const reply=(value:unknown)=>Response.json({jsonrpc:'2.0',id:rpc.id,...value as object},{headers:{'Cache-Control':'no-store'}});
  if(rpc.jsonrpc!=='2.0'||typeof rpc.method!=='string'||rpc.id!==undefined&&typeof rpc.id!=='number'&&typeof rpc.id!=='string')return Response.json({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request.'}},{status:400});
  if(rpc.id===undefined)return new Response(null,{status:202});
  const editorOrigin=new URL(env.MCP_AUTH_AUDIENCE||request.url).origin;
  const editorInstructions=`${instructions} The authoritative Eddy editor origin is ${editorOrigin}/. Use the absolute projectUrl returned by tools; never invent another domain. Discover existing projects with eddy_list_projects and eddy_get_project; do not ask the user to copy workspace links into chat. Before the first build, send the returned projectUrl to the user and ask them to open it while signed in and keep that tab open for builds and previews. Retain the project/run IDs and continue through MCP; the user need not paste the URL back. Saved source is not a completed composition: only report completion after eddy_complete succeeds. Builds and rendered inspection currently require the matching project open in an authenticated Eddy editor tab; report waiting for browser honestly if it is unavailable. MP4 export is currently available in the editor, not as an MCP export tool.`;
  if(rpc.method==='initialize')return reply({result:{protocolVersion:versions.includes(rpc.params?.protocolVersion)?rpc.params.protocolVersion:versions[0],serverInfo:{name:'Eddy',version:'1.0.0'},capabilities:{tools:{}},instructions:localOwner?editorInstructions.replace('while signed in and keep','and keep').replace('an authenticated Eddy','the local Eddy'):editorInstructions}});
  if(rpc.method==='ping')return reply({result:{}});
  if(rpc.method==='tools/list')return reply({result:{tools:localOwner?mcpTools.map(({securitySchemes,_meta,...tool})=>({...tool,description:tool.description.replace('authenticated editor tab','local editor tab')})):mcpTools}});
  if(rpc.method!=='tools/call')return reply({error:{code:-32601,message:'Method not found.'}});
  let owner:string, authorize: () => void;
  try{({owner,authorize}=localOwner?{owner:localOwner,authorize:()=>{}}:await mcpAuthorization(request,env));}catch(error){
    const status=error instanceof StoreError?error.status:401;
    if(status===401)return reply({result:{isError:true,content:[{type:'text',text:'A valid Eddy OAuth token is required.'}],_meta:{'mcp/www_authenticate':[`Bearer resource_metadata="${resourceMetadata}", error="invalid_token", error_description="A valid Eddy OAuth token is required."`]}}});
    return Response.json({error:String(error)},{status,headers:{'Cache-Control':'no-store'}});
  }
  const tool=mcpTools.find(tool=>tool.name===rpc.params?.name);
  if(!tool)return reply({error:{code:-32602,message:'Unknown tool.'}});
  const args=rpc.params.arguments??{};
  if(!args||typeof args!=='object'||Array.isArray(args)||tool.inputSchema.required.some(key=>!Object.hasOwn(args,key))||Object.keys(args).some(key=>!Object.hasOwn(tool.inputSchema.properties,key)))return reply({error:{code:-32602,message:'Invalid tool arguments.'}});
  for(const [key,spec] of Object.entries(tool.inputSchema.properties) as [string,{type:string|string[];minimum?:number}][]){
    const value=args[key];if(value===undefined)continue;
    const valid=[spec.type].flat().some(type=>type==='null'?value===null:type==='integer'?Number.isSafeInteger(value)&&value>=(spec.minimum??0):type==='array'?Array.isArray(value):type==='object'?value!==null&&typeof value==='object'&&!Array.isArray(value):typeof value===type);
    if(!valid)return reply({error:{code:-32602,message:'Invalid argument: '+key}});
  }
  const generation=await env.DB.prepare('SELECT generation, (SELECT mutations_enabled FROM store_maintenance WHERE id = 1) ready, (SELECT restore_evidence FROM store_maintenance WHERE id = 1) evidence FROM store_generation').first<{generation:number;ready:number;evidence:string|null}>().catch(()=>null);
  if(generation?.generation!==1)return Response.json({error:'A current Eddy store is required.'},{status:503});
  if(generation.ready!==1)return Response.json({error:'Storage is offline for verified recovery.'},{status:503});
  if(!localOwner&&!await restoredConfiguration(generation.evidence,mcpMapping(env),'mcp',{issuer:env.MCP_AUTH_ISSUER,audience:env.MCP_AUTH_AUDIENCE,jwksUrl:env.MCP_AUTH_JWKS_URL}))return Response.json({error:'Current MCP identity configuration requires recovery verification.'},{status:503});
  try{
    const result=await callMcpTool(env,owner,tool.name,args,authorize,editorOrigin);
    authorize();
    if('inspection' in result){const value=result.inspection;return await new BrowserOperations(env.DB,env.BUCKET,owner,undefined,undefined,undefined,authorize).inspectionResponse(value.sessionId,value.operationId,rpc.id,value.metadata);}
    return reply({result});
  }catch(error){await requestFailure(env.DB,owner,args.projectId??null,args.sessionId,tool.name.includes('build')?'build':tool.name.includes('preview')?'render':'save',error);return reply({result:{isError:true,content:[{type:'text',text:JSON.stringify({error:error instanceof StoreError?error.message:'Project storage is temporarily unavailable. Saved work is preserved.',status:error instanceof StoreError?error.status:503})}]}});}
}
