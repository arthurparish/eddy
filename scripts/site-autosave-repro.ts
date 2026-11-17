import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { openBrowser } from '@remotion/renderer';
import { build } from 'esbuild';
import { documentAssets } from '../src/shared/documentAssets';
import { syntheticDocument } from '../tests/synthetic';
import { makeBase, makeTransition } from '../src/editor/document';
import { videoFixture, ffmpeg, exec } from './video-fixture';
// @ts-expect-error Local Site runtime helper.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-autosave-'));
const runtime = await sitesRuntime(root);
const browser = await openBrowser('chrome', { logLevel: 'error' });
const portable = await build({ stdin: { contents: "export {packAssets,unpackAssets} from './src/editor/portableAssets';", resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm' });
let blockedAssetProject = '';
const proxy = http.createServer(async (req, res) => {
  try {
    if (req.url === '/portable.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(portable.outputFiles[0].text); return; }
    if (blockedAssetProject && req.url?.startsWith(`/api/projects/${blockedAssetProject}/assets/`)) { res.writeHead(404); res.end(); return; }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'autosave-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const result = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    const bytes = Buffer.from(await result.arrayBuffer());
    if (req.method === 'PUT' && req.url?.endsWith('/workspace')) console.log('Worker workspace response:', result.status, bytes.toString());
    res.writeHead(result.status, Object.fromEntries(result.headers)); res.end(bytes);
  } catch (error) { console.error('Worker dispatch failure:', error); res.writeHead(500); res.end(String(error)); }
});
try {
  const mp4 = await readFile(await videoFixture(root));
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const created = await fetch(origin + '/api/projects', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ document: syntheticDocument() }) });
  assert.equal(created.status, 201);
  const workspace = await created.json();
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.goto({ url: origin + '/?project=' + workspace.document.id, timeout: 20000 });
  const wait = async (expression: string, timeout = 15000) => { const end = Date.now() + timeout; while (!await page.evaluate(expression)) { if (Date.now() > end) throw new Error('Timed out: ' + expression + ' ' + await page.evaluate('document.body.innerText')); await new Promise(r => setTimeout(r, 100)); } };
  await wait("!!document.querySelector('.sites-editor')");
  await page.evaluate("document.querySelector('button[aria-label=\"Insert\"]').click()"); await page.evaluate("[...document.querySelectorAll('.action-menu button')].find(b=>b.textContent==='Video').click()");
  await page.evaluate("document.querySelector('button[aria-label=\"Media controls\"]').click()");
  await wait("!!document.querySelector('[aria-label=\"Upload Project media\"]:not(:disabled)')");
  await page.evaluate(`(()=>{const input=document.querySelector('[aria-label="Upload Project media"]');const bytes=Uint8Array.from(atob('${mp4.toString('base64')}'),c=>c.charCodeAt(0));const transfer=new DataTransfer();transfer.items.add(new File([bytes],'source.mp4',{type:'video/mp4'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait("document.body.innerText.includes('Uploaded “source.mp4”') && [...document.querySelectorAll('.media-asset-actions button')].some(button=>button.textContent==='Replace selected asset')");
  await page.evaluate("[...document.querySelectorAll('.media-asset-actions button')].find(button=>button.textContent==='Replace selected asset').click()");
  await wait("['Saved','Save failed'].includes(document.querySelector('.workspace-status b')?.textContent)", 15000);
  const status = await page.evaluate("({label:document.querySelector('.workspace-status b')?.textContent,detail:document.querySelector('.workspace-status')?.title})");
  console.log('Editor autosave:', JSON.stringify(status));
  assert.equal(status.label, 'Saved');
  const saved = await (await fetch(origin + `/api/projects/${workspace.document.id}/workspace`)).json();
  const video = saved.document.elements.find((element: any) => element.kind === 'video');
  assert.ok(video?.videoAppearance?.src?.startsWith(`/api/projects/${workspace.document.id}/assets/`));
  await page.goto({url:origin+'/?project='+workspace.document.id,timeout:20000}); await wait("!!document.querySelector('.sites-editor')");
  const reloaded = await (await fetch(origin + `/api/projects/${workspace.document.id}/workspace`)).json();
  assert.equal(reloaded.document.elements.find((element: any) => element.id === video.id).videoAppearance.src, video.videoAppearance.src);
  await page.evaluate("[...document.querySelectorAll('.timeline-layer-select')].find(button=>button.textContent.includes('New video')).click()");
  await wait("[...document.querySelectorAll('.number-field')].some(label=>label.querySelector('span')?.textContent==='Source start')");
  await page.evaluate("(()=>{const field=[...document.querySelectorAll('.number-field')].find(label=>label.querySelector('span')?.textContent==='Source start').querySelector('input');field.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'5');field.dispatchEvent(new Event('input',{bubbles:true}));field.blur();})()");
  const editDeadline = Date.now() + 15000; let edited;
  do { edited = await (await fetch(origin + `/api/projects/${workspace.document.id}/workspace`)).json(); if (edited.workspaceRevision > reloaded.workspaceRevision) break; await new Promise(resolve => setTimeout(resolve,100)); } while (Date.now() < editDeadline);
  assert.ok(edited.workspaceRevision > reloaded.workspaceRevision, 'Subsequent media property edit must autosave.');
  assert.equal(edited.document.elements.find((element: any) => element.id === video.id).videoAppearance.sourceStartFrame, 5);
  const render = async (id: string, width: number, height: number) => {
    await page.goto({url:origin+'/?project='+id,timeout:20000}); await wait("!!document.querySelector('.sites-editor')");
    assert.equal(await page.evaluate("!!document.querySelector('.control-panel .sites-export')"), true);
    await page.evaluate("document.querySelector('.sites-export button').click()");
    await wait("!!document.querySelector('.sites-export a') || !!document.querySelector('.sites-export [role=alert]')", 180000);
    const exported = await page.evaluate("({link:document.querySelector('.sites-export a')?.getAttribute('href'),error:document.querySelector('.sites-export [role=alert]')?.textContent})");
    assert.ok(exported.link, exported.error);
    const bytes = await page.evaluate("fetch(document.querySelector('.sites-export a').href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))");
    assert.ok(bytes.length > 1000);
    const output = path.join(root, id + '.mp4'); await writeFile(output, Uint8Array.from(bytes));
    const probe = await exec('ffprobe', ['-v','error','-select_streams','v:0','-show_entries','stream=codec_name,width,height,r_frame_rate','-of','json',output],{windowsHide:true});
    const stream = JSON.parse(probe.stdout).streams[0];
    assert.equal(stream.codec_name,'h264'); assert.equal(stream.width,width); assert.equal(stream.height,height); assert.equal(stream.r_frame_rate,'30/1');
    return output;
  };
  const videoOutput = await render(workspace.document.id,320,180);
  for (const [frame, channel] of [[10,0],[30,1]]) {
    const {stdout} = await exec(ffmpeg,['-v','error','-i',videoOutput,'-vf',`select=eq(n\\,${frame})`,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer',maxBuffer:1_000_000,windowsHide:true});
    const pixel = stdout.subarray((130*320+160)*3,(130*320+160)*3+3);
    assert.ok(pixel[channel]>180&&pixel[(channel+1)%3]<50,`Export frame ${frame} follows the uploaded clip: ${Array.from(pixel)}`);
  }
  const primitiveDoc = syntheticDocument();
  const primitiveResponse = await fetch(origin+'/api/projects',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({document:primitiveDoc})});
  assert.equal(primitiveResponse.status,201); const primitive = await primitiveResponse.json();
  await render(primitive.document.id,320,180);
  const imageResponse = await fetch(origin+'/api/projects',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({document:syntheticDocument()})});
  assert.equal(imageResponse.status,201); const imageProject = await imageResponse.json();
  const imagePath = path.join(root,'still.png'); await exec(ffmpeg,['-y','-f','lavfi','-i','color=c=blue:s=64x36','-frames:v','1',imagePath],{windowsHide:true});
  const imageUpload = await fetch(origin+`/api/projects/${imageProject.document.id}/assets`,{method:'POST',headers:{Origin:origin,'Content-Type':'image/png','X-Filename':'still.png'},body:await readFile(imagePath)});
  assert.equal(imageUpload.status,201); const imageAsset = await imageUpload.json();
  const imageDocument = {...imageProject.document,elements:[...imageProject.document.elements,{id:'still',name:'Still',kind:'image',parentId:null,visible:true,locked:false,inFrame:0,outFrame:45,base:makeBase({width:320,height:180}),tracks:[],imageAppearance:{src:imageAsset.url,fit:'contain',radius:0}}]};
  const imageSave = await fetch(origin+`/api/projects/${imageProject.document.id}/workspace`,{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:1,document:imageDocument})});
  assert.equal(imageSave.status,200,await imageSave.text());
  const imageOutput = await render(imageProject.document.id,320,180);
  const assertBlue = async (file: string, frame: number) => {
    const { stdout } = await exec(ffmpeg, ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 1_000_000, windowsHide: true });
    const pixel = stdout.subarray((90 * 320 + 160) * 3, (90 * 320 + 160) * 3 + 3);
    assert.ok(pixel[2] > 180 && pixel[0] < 50 && pixel[1] < 50, `Image must survive MP4 frame ${frame}: ${Array.from(pixel)}`);
  };
  await assertBlue(imageOutput, 0);
  const imageShapeDocument = structuredClone(imageDocument);
  const imageShape = imageShapeDocument.elements.at(-1)!;
  imageShape.kind = 'shape';
  imageShape.shapeAppearance = { fill: `url("${imageAsset.url}") center / 100% 100% no-repeat`, borderColor: 'transparent', borderWidth: 0, radius: 0, clipPath: 'polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%)' };
  const shapeSave = await fetch(origin+`/api/projects/${imageProject.document.id}/workspace`,{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:2,document:imageShapeDocument})});
  assert.equal(shapeSave.status,200,await shapeSave.text());
  const shapeOutput = await render(imageProject.document.id,320,180);
  for (const frame of [0, 22, 44]) await assertBlue(shapeOutput, frame);
  const cursorDocument = {...imageDocument,elements:[imageDocument.elements.at(-1),{
    id:'cursor',name:'Cursor',kind:'polygon',parentId:null,zIndex:50,visible:true,locked:false,inFrame:0,outFrame:45,
    base:makeBase({x:20,y:20,width:28,height:38,glow:2}),
    tracks:[{property:'x',segments:[makeTransition('cursor-move',0,22,20,100)]},{property:'opacity',segments:[makeTransition('cursor-fade',22,44,1,0)]}],
    points:[{x:1,y:1},{x:1,y:29},{x:9,y:23},{x:16,y:37},{x:22,y:34},{x:15,y:21},{x:27,y:20}],closed:true,
    geometryAppearance:{fill:'#ffffff',stroke:'#302938',strokeWidth:1.6,lineJoin:'round',lineCap:'round',glowColor:'rgba(20,15,30,.25)'}
  }]};
  const cursorSave=await fetch(origin+`/api/projects/${imageProject.document.id}/workspace`,{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:3,document:cursorDocument})});
  assert.equal(cursorSave.status,200,await cursorSave.text());
  const cursorOutput=await render(imageProject.document.id,320,180);
  for (const [frame, x, visible] of [[0,24,true],[22,104,true],[44,104,false]] as const) {
    const {stdout}=await exec(ffmpeg,['-v','error','-i',cursorOutput,'-vf',`select=eq(n\\,${frame})`,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer',maxBuffer:1_000_000,windowsHide:true});
    const pixel=stdout.subarray((30*320+x)*3,(30*320+x)*3+3);
    assert.ok(visible ? pixel.every(channel=>channel>220) : pixel[2]>180&&pixel[0]<50&&pixel[1]<50,
      `MP4 cursor must follow its position and fade at frame ${frame}: ${Array.from(pixel)}`);
  }
  const mixedUpload = await fetch(origin+`/api/projects/${imageProject.document.id}/assets`, {method:'POST',headers:{Origin:origin,'Content-Type':'video/mp4','X-Filename':'mixed.mp4'},body:mp4});
  assert.equal(mixedUpload.status,201); const mixedVideo = await mixedUpload.json();
  const mixed = {...imageDocument,background:'#000000',elements:[
    {id:'media-group',name:'Media group',kind:'group',parentId:null,visible:true,locked:false,inFrame:0,outFrame:45,base:makeBase({width:320,height:180}),tracks:[]},
    {...imageShape,id:'masked-image',parentId:'media-group',zIndex:2,base:makeBase({width:160,height:180}),shapeAppearance:{...imageShape.shapeAppearance,maskImage:'linear-gradient(to right, #000 0%, #000 75%, transparent 75%, transparent 100%)'}},
    {...video,id:'mixed-video',parentId:'media-group',zIndex:1,inFrame:0,outFrame:45,base:makeBase({x:160,width:160,height:180}),tracks:[],videoAppearance:{...video.videoAppearance,src:mixedVideo.url,sourceStartFrame:0,fit:'cover'}},
  ]};
  const mixedSave = await fetch(origin+`/api/projects/${imageProject.document.id}/workspace`,{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:4,document:mixed})});
  assert.equal(mixedSave.status,200,await mixedSave.text());
  await page.goto({url:origin+'/?project='+imageProject.document.id,timeout:20000}); await wait("!!document.querySelector('.sites-editor')");
  const imported = await page.evaluate(`(async()=>{
    const {packAssets,unpackAssets}=await import('/portable.js');
    const request=async(url,options={})=>{const r=await fetch(url,options);if(!r.ok)throw new Error(await r.text());return r.json()};
    const original=(await request('/api/projects/${imageProject.document.id}/workspace')).document;
    const assets=await packAssets(original);
    const created=await request('/api/projects',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({document:{...original,elements:[],paths:[]}})});
    const copied=await unpackAssets(original,assets,async file=>(await request('/api/projects/'+created.document.id+'/assets',{method:'POST',headers:{'Content-Type':file.type,'X-Filename':file.name},body:file})).url);
    copied.id=created.document.id;
    await request('/api/projects/'+copied.id+'/workspace',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:1,document:copied})});
    return {id:copied.id,document:copied,assetCount:assets.length};
  })()`);
  assert.equal(imported.assetCount,2);
  assert.ok(documentAssets(imported.document).every(asset=>asset.src.startsWith(`/api/projects/${imported.id}/assets/`)));
  // Original assets are unavailable: reopening and exporting must use the copy.
  blockedAssetProject = imageProject.document.id;
  const mixedOutput = await render(imported.id,320,180);
  for (const frame of [5,35]) {
    const {stdout}=await exec(ffmpeg,['-v','error','-i',mixedOutput,'-vf',`select=eq(n\\,${frame})`,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'],{encoding:'buffer',maxBuffer:1_000_000,windowsHide:true});
    const pixel=(x:number)=>Array.from((stdout as Buffer).subarray((90*320+x)*3,(90*320+x)*3+3));
    assert.ok(pixel(40)[2]>180 && pixel(40)[0]<50,'Imported shape fill remains blue.');
    assert.ok(pixel(140).every(channel=>channel<30),'Gradient mask preserves its transparent region.');
    const channel=frame<30?0:1;
    assert.ok(pixel(240)[channel]>180 && pixel(240)[(channel+1)%3]<50,`Imported video follows frame ${frame}: ${pixel(240)}`);
  }
  console.log('PASS real portable image/video upload → independent project → reopen → MP4, with nested layering, gradient mask and original asset access blocked');
  const large = {...syntheticDocument(),width:1920,height:1080,duration:30};
  large.elements[0].outFrame=30;
  const largeResponse = await fetch(origin+'/api/projects',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({document:large})});
  assert.equal(largeResponse.status,201); const largeProject = await largeResponse.json();
  await render(largeProject.document.id,1920,1080);
  console.log('Site media check passed: video upload/autosave/reload/property edit and browser H.264 export for video, primitives, still image, 1920×1080 at 30 fps.');
} finally {
  await browser.close({ silent: true }); await new Promise<void>(resolve => proxy.close(() => resolve())); await runtime.dispose(); await rm(root, { recursive: true, force: true });
}
