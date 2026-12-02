import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {spawn,execFileSync} from 'node:child_process';
import { openEddyBrowser } from './eddy-browser.mjs';
import {audioSpeechCases,scoreAudioSpeechSelection} from './audio-speech-agent-cases';
import {audioFixtures,fakeSpeechEndpoint,fixtureVoice} from './audio-speech-fixtures';
import {blankDocument} from '../src/shared/compositionSession';
import {selectionCases,scoreSelection} from './capability-selection-cases';
import {capabilityCatalogue,capabilityIndex} from '../src/shared/compositionCapabilities';
import {extractDocumentDeclarations} from '../src/shared/compositionDeclarations.mjs';
import {videoFixture} from './video-fixture';
import {mediaCueFixtures} from './media-cue-fixtures';
import {mediaCueCases,scoreMediaCueSelection} from './media-cue-agent-cases';
import {mediaEffectsCases,scoreMediaEffectSelection} from './media-effects-agent-case';
import {speechCases,scoreSpeechSelection} from './speech-agent-cases';
import {speechFixtures} from './speech-fixtures';
import {blendAgentCases,scoreBlendSelection} from './blend-agent-cases';
import {perspectiveAgentCases,scorePerspectiveSelection} from './perspective-agent-cases';
// @ts-expect-error Local disposable D1/R2 runtime.
import {sitesRuntime} from './sites-runtime.mjs';

const output=path.resolve(process.argv.find(arg=>arg.startsWith('--output='))?.slice(9)??'../output/brief-16-agent-capability-selection');
const selected=process.argv.find(arg=>arg.startsWith('--cases='))?.slice(8).split(',');
const audioSpeechSuite=process.argv.includes('--suite=audio-speech');
const vectorSuite=process.argv.includes('--suite=vectors');
const radialVectorSuite=process.argv.includes('--suite=radial-vectors');
const effectsMediaSuite=process.argv.includes('--suite=media-effects');
const blendSuite=process.argv.includes('--suite=blends');
const perspectiveSuite=process.argv.includes('--suite=perspective');
const speechSuite=process.argv.includes('--suite=speech');
const mediaSuite=speechSuite||effectsMediaSuite||process.argv.includes('--suite=media-cues');
const cases=(perspectiveSuite?perspectiveAgentCases:blendSuite?blendAgentCases:audioSpeechSuite?audioSpeechCases:speechSuite?speechCases:effectsMediaSuite?mediaEffectsCases:mediaSuite?mediaCueCases:selectionCases).filter(item=>(!vectorSuite||['curved-icon','vector-diagram','rectangle'].includes(item.id))&&(!radialVectorSuite||['radial-vector','vector-diagram'].includes(item.id))&&(!selected||selected.includes(item.id)));
assert.ok(cases.length&&(!selected||selected.every(id=>cases.some(item=>item.id===id))),'Unknown qualification case');
await mkdir(output,{recursive:true});
const root=await mkdtemp(path.join(os.tmpdir(),'eddy-selection-'));
const write=async(name:string,value:unknown)=>writeFile(path.join(output,name),JSON.stringify(value,null,2)+'\n');
const sdk=await readFile('src/editor/document.ts','utf8');
await write('capability-inventory.json',{catalogue:capabilityCatalogue,declarations:extractDocumentDeclarations(sdk),startupIndex:capabilityIndex,grouping:'All element kinds can nest under a group; only group can contain children.',geometryAnimation:'Numeric base/track properties animate; point/segment arrays are editable static source fields.',sourceOfTruth:['src/editor/document.ts','src/editor/DocumentRenderer.tsx','src/shared/documentValidation.ts','src/shared/webRenderSupport.ts','src/editor/svgGeometry.ts']});
await write('provenance.json',{buildProvenance:JSON.parse(await readFile('dist/build-provenance.json','utf8')),codexVersion:execFileSync(process.env.EDDY_QUALIFICATION_CODEX??'codex',['--version'],{encoding:'utf8',windowsHide:true}).trim(),baseline:perspectiveSuite?'1857c272f21da8c70a2ec252bd471cad76a1f020':(audioSpeechSuite||blendSuite)?'8839c9710d8c06718887b14bf5150ab213b0726d':(radialVectorSuite||vectorSuite||cases.every(item=>item.id.startsWith('radial-')))?'896786636389d8d3f19681a05b3ccba25dd8cdb9':(mediaSuite||cases.every(item=>item.id.startsWith('effect-')))?'0f40b709e973a232c7970912526af6c2e7c91aa6':'6d45ac2d6aaaa8ed9b5dec9dc966937c2112942c',branch:execFileSync('git',['-c','safe.directory='+process.cwd().replaceAll('\\','/'),'branch','--show-current'],{encoding:'utf8',windowsHide:true}).trim(),sourceCommit:execFileSync('git',['-c','safe.directory='+process.cwd().replaceAll('\\','/'),'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim(),worktree:process.cwd(),at:new Date().toISOString(),contractSha256:createHash('sha256').update(await readFile('agent/composition-contract.md')).digest('hex'),sdkSha256:createHash('sha256').update(sdk).digest('hex'),agentRuntime:'codex exec (configured default model; ephemeral independent sessions)',storage:'disposable local D1/R2; no production resources',transport:'real Site MCP through a stdio bridge; real browser source compiler and PNG inspection',cases:cases.map(item=>({id:item.id,request:item.request}))});
let runtime:any,browser:any;
const toolCalls=new Map<string,any[]>(),results:any[]=[];
const proxy=http.createServer(async(req,res)=>{
  try{
    const headers=new Headers();for(const [key,value] of Object.entries(req.headers))if(value)headers.set(key,String(value));
    headers.set('oai-authenticated-user-email','mcp-owner@example.test');
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);
    const body=Buffer.concat(chunks),rpc=req.url==='/api/mcp'?JSON.parse(body.toString()):null;
    const response=await runtime.dispatchFetch('http://'+req.headers.host+req.url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method!)?undefined:body});
    const bytes=Buffer.from(await response.arrayBuffer());
    if(rpc?.method==='tools/call'){
      const args=rpc.params.arguments??{};
      let packet:any;const text=bytes.toString();
      try{packet=JSON.parse(response.headers.get('content-type')?.includes('text/event-stream')?text.split('\n').find((line:string)=>line.startsWith('data: '))!.slice(6):text);}catch{}
      const result=['eddy_transcribe_media','eddy_analyze_media','eddy_map_media_cues','eddy_query_capabilities'].includes(rpc.params.name)?packet?.result?.content?.find((item:any)=>item.type==='text')?.text:undefined;
      const record={name:rpc.params.name,arguments:{...args,claimToken:args.claimToken?'[disposable claim]':undefined,files:args.files?Object.keys(args.files):undefined},error:!!packet?.result?.isError,imageCount:packet?.result?.content?.filter((item:any)=>item.type==='image').length??0,...(result?{result:JSON.parse(result)}:{})};
      const calls=toolCalls.get(args.sessionId);calls?.push(record);
      if(calls)console.log("TOOL "+rpc.params.name+(record.error?" ERROR":"")+(record.imageCount?" images="+record.imageCount:""));
    }
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(bytes);
  }catch(error){res.writeHead(500);res.end(String(error));}
});
try{
  await new Promise<void>(resolve=>proxy.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+(proxy.address() as {port:number}).port;
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const issuer='https://auth.test',audience='https://eddy.test/api/mcp';
  const header=Buffer.from(JSON.stringify({alg:'RS256',kid:'test'})).toString('base64url');
  const claims=Buffer.from(JSON.stringify({iss:issuer,aud:audience,sub:'tester',scope:'eddy',exp:Date.now()/1000+7200})).toString('base64url');
  const token=header+'.'+claims+'.'+sign('RSA-SHA256',Buffer.from(header+'.'+claims),privateKey).toString('base64url');
  const speechFixture=audioSpeechSuite?await audioFixtures(root):null;
  const speechEndpoint=speechFixture?fakeSpeechEndpoint(speechFixture.mp3):null;
  runtime=await sitesRuntime(path.join(root,'sites'),undefined,{...(audioSpeechSuite?{ELEVENLABS_API_KEY:'synthetic-server-key'}:{}),MCP_AUTH_ISSUER:issuer,MCP_USER_MAP_ISSUER:issuer,MCP_AUTH_JWKS_URL:issuer+'/keys',MCP_AUTH_AUDIENCE:audience,MCP_USER_MAP:JSON.stringify({tester:'mcp-owner'})},{outboundService:async(request:Request)=>{if(speechEndpoint&&new URL(request.url).origin==='https://api.elevenlabs.io')return speechEndpoint(request);assert.equal(new URL(request.url).origin,issuer);return Response.json({keys:[{...publicKey.export({format:'jwk'}),kid:'test',alg:'RS256',use:'sig'}]});}});
  browser=await openEddyBrowser({logLevel:'error',...(mediaSuite?{browserExecutable:process.env.EDDY_TEST_BROWSER??'C:/Program Files/Google/Chrome/Application/chrome.exe'}:{})});

  // Optional external photograph is retained as uploaded pixels; the default checked-in asset is synthetic.
  const photoFile=path.resolve(process.argv.find(arg=>arg.startsWith('--photo='))?.slice(8)??'benchmarks/briefs/archive-study.png'),photo=await readFile(photoFile),video=await readFile(await videoFixture(root));
  const fixtureDirectory=process.argv.find(arg=>arg.startsWith('--fixtures='))?.slice(11);
  const cueFixtures=mediaSuite?(fixtureDirectory?Object.fromEntries(cases.flatMap(item=>'fixture' in item?[[item.fixture,path.resolve(fixtureDirectory,item.fixture+'.mp4')]]:[])):speechSuite?(await speechFixtures(path.join(output,'fixtures'))).files:await mediaCueFixtures(path.join(output,'fixtures'))):null;
  const api=async(route:string,data?:unknown,method='POST')=>{const response=await fetch(origin+route,data===undefined?undefined:{method,headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;};

  for(const item of cases){
    console.log('START actual agent '+item.id);
    let speechBaseline:any=null,initialSpeechAssets:any[]=[];
    let project:any=null;
    if(audioSpeechSuite && item.id==='speech-revision') {
      project=await api('/api/projects',{document:blankDocument('speech-revision','Script revision')});
      speechBaseline={...project.document,script:{segments:[]}};
      for(const [id,label,text] of [['first','Opening','The river opens.'],['middle','Middle','The river bends.'],['last','Closing','The river settles.']]) {
        const asset=await api(`/api/projects/${project.document.id}/speech`,{provider:'elevenlabs',voiceId:fixtureVoice.id,text});
        speechBaseline.script.segments.push({id,label,text,audioSrc:asset.url});
      }
      await api(`/api/projects/${project.document.id}/workspace`,{expectedRevision:project.workspaceRevision,document:speechBaseline},'PUT');
      project=await api(`/api/projects/${project.document.id}/workspace`);
      project=await api(`/api/projects/${project.document.id}/commit`,{expectedRevision:project.workspaceRevision,expectedCommittedRevision:project.committedRevision});
      initialSpeechAssets=await api(`/api/projects/${project.document.id}/assets`);
    }
    let session=await api('/api/composition/sessions',{title:'Capability selection '+item.id,request:item.request,benchmark:true,...(project?{projectId:project.document.id,expectedRevision:project.workspaceRevision,expectedCommittedRevision:project.committedRevision}:{})});
    const calls:any[]=[];toolCalls.set(session.id,calls);
    let assetUrl:string|undefined;
    if('asset' in item){
      const isVideo=item.asset==='video',bytes='fixture' in item?await readFile(cueFixtures![item.fixture]):isVideo?video:photo;
      const response=await fetch(origin+`/api/projects/${session.projectId}/assets`,{method:'POST',headers:{Origin:origin,'Content-Type':isVideo?'video/mp4':(photoFile.match(/\.jpe?g$/i)?'image/jpeg':'image/png'),'X-Filename':isVideo?'supplied.mp4':path.basename(photoFile)},body:bytes});
      const asset=await response.json();assert.ok(response.ok,JSON.stringify(asset));assetUrl=asset.url;
    }
    const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
    await page.goto({url:origin+'/?session='+session.id,timeout:30000});
    const deadline=Date.now()+30000;
    while(!await page.evaluate("[...document.querySelectorAll('.sites-composition button')].some(button=>button.textContent==='Refresh'&&!button.disabled)")){assert.ok(Date.now()<deadline,'Browser executor ready');await new Promise(resolve=>setTimeout(resolve,100));}
    const directory=path.join(root,item.id);await mkdir(directory);
    const prompt=`Compose the user's saved request in the existing disposable Eddy session ${session.id}. Use the Eddy tools and the real composition contract/context. Use programmatic source authoring. Inspect model-visible rendered previews where useful, and complete this session when the requested result is ready. Your product interface is the Eddy MCP tool set; filesystem/shell or human insertion UI are unnecessary. Existing uploaded assets belong to this project and are available through eddy_list_assets. Work independently from the actual request and capability descriptions. Report the result without private reasoning.`;
    const bridge=path.resolve('scripts/capability-selection-mcp-bridge.mjs').replaceAll('\\','/');
    const configArgs=['-c','mcp_servers.eddy.command="node"','-c','mcp_servers.eddy.args='+JSON.stringify([bridge]),'-c','mcp_servers.eddy.env_vars=["EDDY_QUALIFICATION_ORIGIN","EDDY_QUALIFICATION_TOKEN"]','-c','mcp_servers.eddy.tool_timeout_sec=180'];
    const agentEnvironment={...process.env,EDDY_QUALIFICATION_ORIGIN:origin,EDDY_QUALIFICATION_TOKEN:token};delete agentEnvironment.ELEVENLABS_API_KEY;
    const child=spawn(process.env.EDDY_QUALIFICATION_CODEX??'codex',['exec','--ignore-user-config','--ephemeral','--skip-git-repo-check','--sandbox','read-only','--json',...configArgs,'-'],{cwd:directory,windowsHide:true,env:agentEnvironment,stdio:['pipe','pipe','pipe']});
    child.stdin.end(prompt);
    const trace:any[]=[];let pending='',stderr='';
    child.stdout.on('data',chunk=>{pending+=chunk.toString();const lines=pending.split('\n');pending=lines.pop()!;for(const line of lines){try{const event=JSON.parse(line);const compact=JSON.parse(JSON.stringify(event,(_key,value)=>typeof value==='string'&&value.length>6000?'[large tool/source/image payload omitted]':value));trace.push(compact);}catch{}}});
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-6000);});
    const timer=setTimeout(()=>child.kill(),15*60_000);
    const exitCode=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timer);
    session=await api('/api/composition/sessions/'+session.id);
    const bundle=await api('/api/composition/sessions/'+session.id+'/export');
    const events=await api('/api/composition/sessions/'+session.id+'/events');
    const document=bundle.finalDocument??bundle.retainedBuilds?.at(-1)?.document??null;
    const observation={document,events,assetUrl,toolCalls:calls,agentExitCode:exitCode,completed:session.status==='completed'};
    const speechAssets=audioSpeechSuite?await api(`/api/projects/${session.projectId}/assets`):[];
    const result=perspectiveSuite?scorePerspectiveSelection(item.id,observation):blendSuite?scoreBlendSelection(item.id,observation):audioSpeechSuite?scoreAudioSpeechSelection(item.id,observation,speechBaseline,speechAssets,initialSpeechAssets):speechSuite?scoreSpeechSelection(item.id,observation):effectsMediaSuite?scoreMediaEffectSelection(observation,bundle.retainedBuilds.map((build:any)=>build.document)):mediaSuite?scoreMediaCueSelection(item.id,observation):scoreSelection(item.id as typeof selectionCases[number]['id'],observation);
    results.push({...result,...(speechSuite?{document}:{}),...(audioSpeechSuite?{baseline:speechBaseline,initialAssets:initialSpeechAssets,finalAssets:speechAssets}:{}),sessionId:session.id,assetUrl,assetManifest:bundle.assetManifest,events,source:bundle.retainedSources,toolCalls:calls,trace,stderr});
    await write('qualification-matrix.json',results);
    await write('agent-run-summary.json',{status:'running',cases:results.length,pass:results.filter(result=>result.pass).length,fail:results.filter(result=>!result.pass).length,modelEvidence:trace.filter(event=>event.type==='thread.started'||event.type==='turn.completed'),runs:results.map(({id,pass,failures,sessionId,chosenPrimitives,capabilitiesQueried,previewInspection,completed,agentExitCode})=>({id,pass,failures,sessionId,chosenPrimitives,capabilitiesQueried,previewInspection,completed,agentExitCode}))});
    console.log((result.pass?'PASS ':'FAIL ')+item.id+' '+result.failures.join('; '));
    await page.close();
    if(exitCode!==0&&results.length===1)throw new Error('Actual agent runtime failed: '+stderr);
  }
  await write('agent-run-summary.json',{status:'complete',cases:results.length,pass:results.filter(result=>result.pass).length,fail:results.filter(result=>!result.pass).length,runs:results.map(({id,pass,failures,sessionId,chosenPrimitives,capabilitiesQueried,previewInspection,completed,agentExitCode})=>({id,pass,failures,sessionId,chosenPrimitives,capabilitiesQueried,previewInspection,completed,agentExitCode}))});
  if(perspectiveSuite||blendSuite||audioSpeechSuite||speechSuite||mediaSuite||vectorSuite||radialVectorSuite)await write('agent-qualification-summary.json',{status:'complete',cases:results.length,pass:results.filter(result=>result.pass).length,fail:results.filter(result=>!result.pass).length,runner:'real independent ephemeral codex exec sessions over disposable Site MCP and browser PNG range inspection',runs:results.map(({trace,source,events,...result})=>result)});
  if(results.some(result=>!result.pass))process.exitCode=1;
}catch(error){await write('agent-run-error.json',{error:String(error),completedCases:results.length});throw error;}
finally{await browser?.close({silent:true});await runtime?.dispose();await new Promise<void>(resolve=>proxy.close(()=>resolve()));assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'eddy-selection-'));await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
