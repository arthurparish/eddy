import assert from 'node:assert/strict';
// @ts-ignore Shared editor-shell helpers.
import { menuItem, dialogOpen, closeDialog } from './editor-ui.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
import { syntheticDocument } from '../tests/synthetic';
import { sourceForDocument } from '../src/shared/compositionSession';
import { exec, videoFixture } from './video-fixture';
import { makeBase, makeTransition } from '../src/editor/document';
// @ts-expect-error Local Site runtime helper.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-export-menu-'));
const runtime = await sitesRuntime(root);
const browser = await openEddyBrowser({ logLevel: 'error' });
let releaseRevision: (() => void) | undefined;
let revisionRequested = false;
let selectedBuild = '', holdBuild = false, buildRequested = false, releaseBuild: (() => void) | undefined;
const proxy = http.createServer(async (req, res) => {
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const result = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    if (req.url?.endsWith('/revisions/1')) {
      revisionRequested = true;
      await new Promise<void>(resolve => { const timeout = setTimeout(resolve, 15000); releaseRevision = () => { clearTimeout(timeout); resolve(); }; });
    }
    if (holdBuild && req.url?.endsWith('/build/' + selectedBuild)) {
      buildRequested = true;
      // The page may still be loading the same build when the hold starts, so every held request is released together.
      await new Promise<void>(resolve => { const timeout = setTimeout(resolve, 15000); const previous = releaseBuild; releaseBuild = () => { previous?.(); clearTimeout(timeout); resolve(); }; });
    }
    res.writeHead(result.status, Object.fromEntries(result.headers)); res.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) { console.error(error); if (!res.headersSent) res.writeHead(500); res.end(String(error)); }
});
try {
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const created = await fetch(origin + '/api/projects', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ document: syntheticDocument() }) });
  assert.equal(created.status, 201);
  const workspace = await created.json();
  const projectId = workspace.document.id;
  const revision = workspace.workspaceRevision;
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.evaluateOnNewDocument(`window.mp4Downloads=[];const click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download.endsWith('.mp4'))window.mp4Downloads.push({name:this.download,url:this.href});return click.call(this)};`);
  await page.goto({ url: origin + '/?project=' + projectId, timeout: 20000 });
  const wait = async (expression: string, timeout = 15000) => {
    const end = Date.now() + timeout;
    while (!await page.evaluate(expression)) {
      if (Date.now() > end) throw new Error('Timed out: ' + expression + ' ' + await page.evaluate('document.body.innerText'));
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  await wait("!!document.querySelector('.sites-editor')");
  assert.equal(await page.evaluate("document.querySelector('.sites-export').closest('.editor-export-panel')!==null"), true, 'Export belongs to the title bar Export popover.');
  await page.evaluate("document.querySelector('.sites-export button').click()");
  const requestedBy = Date.now() + 10000;
  while (!revisionRequested) { assert.ok(Date.now() < requestedBy, 'Export must request its pinned revision.'); await new Promise(resolve => setTimeout(resolve, 50)); }
  await page.evaluate("(()=>{const input=document.querySelector('[aria-label=\"Project name\"]');input.focus();input.value='Newer autosaved revision';input.blur();})()");
  await wait("document.querySelector('.workspace-status b')?.textContent==='Saved' && document.querySelector('[aria-label=\"Project name\"]')?.value==='Newer autosaved revision'");
  const autosaved = await (await fetch(origin + `/api/projects/${projectId}/workspace`)).json();
  assert.equal(autosaved.workspaceRevision, revision + 1);
  releaseRevision!();
  await wait("!!document.querySelector('.sites-export a') || !!document.querySelector('.sites-export [role=alert]')", 120000);
  const output = await page.evaluate("({link:document.querySelector('.sites-export a')?.href,error:document.querySelector('.sites-export [role=alert]')?.textContent})");
  assert.ok(output.link, output.error);
  const bytes = await page.evaluate("fetch(document.querySelector('.sites-export a').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  const file = path.join(root, 'menu.mp4'); await writeFile(file, Uint8Array.from(bytes));
  const probe = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name', '-of', 'json', file], { windowsHide: true });
  const media = JSON.parse(probe.stdout);
  assert.equal(media.streams[0].codec_name, 'h264');
  assert.ok(Math.abs(Number(media.format.duration) - 1.5) < 0.1);
  const after = await (await fetch(origin + `/api/projects/${projectId}/workspace`)).json();
  assert.equal(after.workspaceRevision, revision + 1, 'Only the deliberate editor save creates a revision.');
  assert.match(await page.evaluate("document.querySelector('.sites-export a').download"), /revision-1\.mp4$/);
  assert.equal(await page.evaluate("window.mp4Downloads.length"), 1, 'One Export action must render and start the save.');
  assert.equal(await page.evaluate("document.querySelector('.sites-export a').checkVisibility()"), false, 'No second Download action is shown.');
  assert.match(await page.evaluate("window.mp4Downloads[0].name"), /revision-1\.mp4$/);
  console.log('PASS Project-panel H.264 export of N survives autosave N+1 and keeps its pinned download.');
  const api = async (route: string, data?: unknown, token = '') => {
    const response = await fetch(origin + route, data === undefined ? undefined : { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Composition-Claim': token }, body: JSON.stringify(data) });
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
  };
  const run = await api('/api/composition/sessions', { projectId, expectedRevision: after.workspaceRevision, request: 'Selected run export', workingState: 'commit', requestId: 'run-export' });
  const base = `/api/composition/sessions/${run.id}`;
  const claim = await api(base + '/claim', {});
  const runDocument = { ...syntheticDocument(projectId), name: 'Selected run export', background: '#123456' };
  const written = await api(base + '/source', { expectedVersion: claim.session.version, files: sourceForDocument(runDocument) }, claim.claimToken);
  const source = await api(base + '/source');
  const built = await api(base + '/build', { expectedVersion: written.version, sourceRevision: source.revision, sourceHash: source.hash, document: runDocument }, claim.claimToken);
  await api(base + '/cancel', { expectedVersion: built.session.version });
  selectedBuild = built.build.id;
  await page.goto({ url: `${origin}/?project=${projectId}&inspect=${run.id}`, timeout: 20000 });
  await wait("document.querySelector('[aria-label=\"Visible composition\"]')?.textContent.includes('Agent preview')&&document.querySelector('[aria-label=\"Project name\"]')?.value==='Selected run export'");
  holdBuild = true;
  await page.evaluate("document.querySelector('.sites-export button').click()");
  const buildDeadline = Date.now() + 10000;
  while (!buildRequested) { assert.ok(Date.now() < buildDeadline, 'Export must request the selected immutable run build.'); await new Promise(resolve => setTimeout(resolve, 50)); }
  await wait(`${dialogOpen('Versions')}||${menuItem('Versions…')}`);
  await wait("!!document.querySelector('.sites-revisions li button:not(:disabled)')");
  await page.evaluate("document.querySelector('.sites-revisions li button').click()");
  await wait("document.querySelector('[aria-label=\"Visible composition\"]')?.textContent.includes('Revision')");
  await page.evaluate(closeDialog('Versions'));
  holdBuild = false; releaseBuild!();
  await wait("!!document.querySelector('.sites-export a') || !!document.querySelector('.sites-export [role=alert]')", 120000);
  const selectedOutput = await page.evaluate("({name:document.querySelector('.sites-export a')?.download,error:document.querySelector('.sites-export [role=alert]')?.textContent})");
  assert.ok(selectedOutput.name?.endsWith(`build-${selectedBuild}.mp4`), JSON.stringify(selectedOutput));
  const selectedBytes = await page.evaluate("fetch(document.querySelector('.sites-export a').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
  const selectedFile = path.join(root, 'selected-run.mp4'); await writeFile(selectedFile, Uint8Array.from(selectedBytes));
  const decoded = await exec('ffmpeg', ['-v', 'error', '-i', selectedFile, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 500_000, windowsHide: true });
  const pixel = [...decoded.stdout.subarray((10 * 320 + 10) * 3, (10 * 320 + 10) * 3 + 3)];
  assert.ok(pixel.every((channel, index) => Math.abs(channel - [18, 52, 86][index]) < 12), 'Export pixels must belong to the selected run, even after inspecting another composition: ' + pixel);
  assert.equal((await api(base)).leaseUntil, 0);
  console.log('PASS selected terminal-run H.264 export pins its actual build/pixels across a visible composition change, without renewing a writer.');
  const sourceFile = await videoFixture(root);
  const {readFile} = await import('node:fs/promises');
  const assetResponse = await fetch(origin+`/api/projects/${projectId}/assets`,{method:'POST',headers:{Origin:origin,'Content-Type':'video/mp4','X-Filename':'timing.mp4'},body:await readFile(sourceFile)});
  assert.ok(assetResponse.ok); const asset = await assetResponse.json();
  const imageFile = path.join(root,'timing.png');
  await exec('ffmpeg',['-v','error','-f','lavfi','-i','color=c=magenta:s=16x16','-frames:v','1',imageFile],{windowsHide:true});
  const imageResponse = await fetch(origin+`/api/projects/${projectId}/assets`,{method:'POST',headers:{Origin:origin,'Content-Type':'image/png','X-Filename':'timing.png'},body:await readFile(imageFile)});
  assert.ok(imageResponse.ok); const imageAsset = await imageResponse.json();
  const timingDocument = {...syntheticDocument(),duration:90,elements:[
    {id:'clip',name:'Clock video',kind:'video',parentId:null,visible:true,locked:false,inFrame:5,outFrame:85,base:makeBase({width:320,height:180}),tracks:[],videoAppearance:{src:asset.url,fit:'cover',sourceStartFrame:15,radius:0}},
    {id:'moving',name:'Clock shape',kind:'shape',parentId:null,visible:true,locked:false,inFrame:0,outFrame:90,base:makeBase({x:10,y:140,width:20,height:20}),tracks:[{property:'x',segments:[makeTransition('move',0,89,10,210,[0,0,1,1])]}],shapeAppearance:{fill:'#ffffff',borderColor:'#ffffff',borderWidth:0,radius:0}},
    {id:'parent',name:'Nested fade',kind:'group',parentId:null,visible:true,locked:false,inFrame:10,outFrame:80,base:makeBase({width:320,height:180}),tracks:[{property:'opacity',segments:[makeTransition('fade',0,89,.2,1,[0,0,1,1])]}]},
    {id:'image',name:'Nested image',kind:'image',parentId:'parent',visible:true,locked:false,inFrame:15,outFrame:75,base:makeBase({x:250,y:20,width:30,height:30}),tracks:[],imageAppearance:{src:imageAsset.url,fit:'cover',radius:0}},
  ]};
  // Media references are validated as belonging to the same project.
  const timingState = await api(`/api/projects/${projectId}/workspace`);
  const savedTimingResponse = await fetch(origin+`/api/projects/${projectId}/workspace`,{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:timingState.workspaceRevision,document:{...timingDocument,id:projectId}})});
  assert.ok(savedTimingResponse.ok, await savedTimingResponse.text());
  const pinnedTiming = await api(`/api/projects/${projectId}/workspace`);
  await page.goto({url:`${origin}/?project=${projectId}`,timeout:20000}); await wait("!!document.querySelector('.sites-export button')");
  const references = new Map<number,Buffer>();
  for (const speed of [1,.5,1.5,2]) {
    await page.evaluate(`(()=>{const input=document.querySelector('[aria-label="Export timescale"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(String(speed))});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    assert.equal(await page.evaluate("document.querySelector('.export-duration output').textContent"), `${(Math.ceil(90/speed)/30).toFixed(2)} s`);
    await page.evaluate("document.querySelector('.sites-export button').click()");
    await wait("!!document.querySelector('.sites-export a') || !!document.querySelector('.sites-export [role=alert]')",120000);
    assert.equal(await page.evaluate("document.querySelector('.sites-export [role=alert]')?.textContent??''"),'');
    const buffer = await page.evaluate("fetch(document.querySelector('.sites-export a').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
    const outputFile=path.join(root,`timing-${speed}.mp4`); await writeFile(outputFile,Uint8Array.from(buffer));
    const metadata=JSON.parse((await exec('ffprobe',['-v','error','-show_entries','stream=nb_frames:format=duration','-of','json',outputFile],{windowsHide:true})).stdout);
    assert.equal(Number(metadata.streams[0].nb_frames),Math.ceil(90/speed));
    assert.ok(Math.abs(Number(metadata.format.duration)-Math.ceil(90/speed)/30)<.05);
    for (const sourceFrame of [0,12,24,60,84]) {
      const decodedFrame=await exec('ffmpeg',['-v','error','-i',outputFile,'-vf',`select=eq(n\\,${sourceFrame/speed})`,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer',maxBuffer:500_000,windowsHide:true});
      const rgb=decodedFrame.stdout; assert.equal(rgb.length,320*180*3);
      if(sourceFrame===60) {
        const blue=[...rgb.subarray((10*320+10)*3,(10*320+10)*3+3)]; assert.ok(blue[2]>220&&blue[0]<20&&blue[1]<20,`Offset video at source frame 60 must be blue at ${speed}×: ${blue}`);
        const image=[...rgb.subarray((30*320+260)*3,(30*320+260)*3+3)]; assert.ok(image[0]>140&&image[0]<220&&image[2]>220,`Nested image must inherit animated opacity at ${speed}×: ${image}`);
      }
      if(sourceFrame===84) assert.ok(rgb[(30*320+260)*3]<20,'Image must be absent after its exclusive lifetime.');
      const reference=references.get(sourceFrame);
      if(!reference) references.set(sourceFrame,rgb);
      else {
        const error=rgb.reduce((sum,channel,index)=>sum+Math.abs(channel-reference[index]),0)/rgb.length;
        assert.ok(error<3,`Nested lifetime/opacity/image/offset video/shape must sample source frame ${sourceFrame} at ${speed}×: ${error}`);
      }
    }
  }
  assert.deepEqual(await api(`/api/projects/${projectId}/workspace`),pinnedTiming,'Timescale changes/export must not rewrite the document or create revisions.');
  console.log('PASS 0.5×, 1×, 1.5× and 2× MP4 durations and matching retimed nested lifetime/opacity/image/offset video/shape pixels, with immutable project state');
} finally {
  releaseBuild?.();
  await browser.close({ silent: true }); await new Promise<void>(resolve => proxy.close(() => resolve())); await runtime.dispose(); await rm(root, { recursive: true, force: true });
}
