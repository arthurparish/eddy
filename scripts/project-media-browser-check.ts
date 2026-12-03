import assert from 'node:assert/strict';
// @ts-ignore Shared editor-shell helpers.
import { menuItem, dialogOpen, closeDialog } from './editor-ui.mjs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
import { build } from 'esbuild';
import { videoFixture } from './video-fixture';
// @ts-expect-error Local disposable Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-project-media-'));
const runtime = await sitesRuntime(root);
const browser = await openEddyBrowser({ logLevel: 'error' });
let failList = false, failUpload = false, missingAsset = '', catalogueReads = 0, uploads = 0;
const previewReads: string[] = [];
const authoringBundle=await build({stdin:{contents:"import {buildSource} from './src/sites/buildSource';window.authoringTest={buildSource};",resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'iife'});
const proxy = http.createServer(async (req, res) => {
  try {
    if(req.url==='/authoring-test.js'){res.setHeader('Content-Type','text/javascript');res.end(authoringBundle.outputFiles[0].text);return;}
    const catalogue = /^\/api\/projects\/[^/]+\/assets$/.test(req.url ?? '');
    if (catalogue && req.method === 'GET') catalogueReads++;
    if (catalogue && req.method === 'POST') uploads++;
    if (req.method === 'GET' && /^\/api\/projects\/[^/]+\/assets\//.test(req.url ?? '')) previewReads.push(req.url!);
    if (catalogue && (req.method === 'GET' && failList || req.method === 'POST' && failUpload) || missingAsset && req.url?.endsWith('/assets/' + missingAsset)) {
      res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Synthetic media request failure.' })); return;
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const response = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
try {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lxoAAAAASUVORK5CYII=', 'base64');
  const mp4 = await readFile(await videoFixture(root));
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const api = async (route: string, data?: unknown, method = 'POST', token = '') => {
    const response = await fetch(origin + route, data === undefined ? undefined : { method, headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Composition-Claim': token }, body: JSON.stringify(data) });
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value;
  };
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  page._client().on('Page.javascriptDialogOpening', () => { void page._client().send('Page.handleJavaScriptDialog', { accept: true }); });
  await page._client().send('Network.setBlockedURLs', { urls: ['https://*'] });
  await page._client().send('Network.setCacheDisabled', { cacheDisabled: true });
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const wait = async (expression: string) => {
    const deadline = Date.now() + 30_000;
    while (!await page.evaluate(expression)) {
      if (Date.now() > deadline) throw new Error('Timed out: ' + expression + '\n' + await page.evaluate('document.body.innerText'));
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  const click = (label: string, scope = 'document') => page.evaluate(`[...${scope}.querySelectorAll('button')].find(button=>button.textContent===${JSON.stringify(label)}&&!button.disabled).click()`);
  const key = async (value: string, modifiers = 0) => {
    const text = value === 'Enter' ? '\r' : undefined;
    await page._client().send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: value, code: value, modifiers, windowsVirtualKeyCode: ({ Enter: 13, Tab: 9, Escape: 27 } as Record<string, number>)[value], text, unmodifiedText: text });
    await page._client().send('Input.dispatchKeyEvent', { type: 'keyUp', key: value, code: value, modifiers });
  };
  const setInput = (selector: string, value: string) => page.evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(input instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const openMedia = async () => {
    await wait(`${dialogOpen('Media library')}||${menuItem('Media library…')}`); await wait("!!document.querySelector('.sites-media-panel .sites-media-count')&&!document.querySelector('.sites-media-panel').textContent.includes('Loading Project media…')");
  };
  const upload = (filename: string, bytes = png, type = 'image/png', selector = '[aria-label="Upload Project media"]') => page.evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});const transfer=new DataTransfer();transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}),c=>c.charCodeAt(0))],${JSON.stringify(filename)},{type:${JSON.stringify(type)}}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const selectAsset = (filename: string) => page.evaluate(`[...document.querySelectorAll('.sites-media-list button')].find(button=>button.querySelector('b').textContent===${JSON.stringify(filename)}).click()`);
  const fileCount = () => page.evaluate("document.querySelectorAll('.sites-media-list li').length");
  await page.goto({ url: origin, timeout: 30_000 });
  await wait("[...document.querySelectorAll('button')].some(button=>button.textContent.includes('Start blank')&&!button.disabled)");
  await page.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent.includes('Start blank')).click()");
  await setInput('.sites-dialog input', 'Media without an agent');
  await click('Create blank project'); await wait("!!document.querySelector('.sites-editor')");
  const projectId = new URL(await page.evaluate('location.href')).searchParams.get('project')!;
  const workspace = () => api(`/api/projects/${projectId}/workspace`);
  const initial = await workspace();
  assert.equal(initial.currentRunId, null); assert.equal(initial.committedRevision, null);
  await page.evaluate("window.originalShell=document.querySelector('.studio-shell')");
  assert.equal(catalogueReads, 0, 'Closed Media adds no catalogue reads.');
  await openMedia();
  assert.ok((await page.evaluate('document.body.innerText')).includes('The media library is empty.'));
  assert.equal(await page.evaluate("!!document.activeElement?.closest('.editor-media-dialog')"), true, 'Opening Media library moves focus into it.');
  assert.equal(await page.evaluate("document.querySelector('[aria-label=\"Upload Project media\"]').disabled"), false);
  await upload('Brand image.png');
  await wait("document.querySelector('.sites-media-panel').textContent.includes('Uploaded “Brand image.png”')&&document.querySelector('.sites-media-list li')&&!document.querySelector('.sites-media-panel').textContent.includes('Loading Project media…')");
  await wait("document.querySelector('.sites-media-preview img')?.naturalWidth>0");
  assert.equal(await fileCount(), 1);
  assert.deepEqual(await workspace(), initial, 'Upload must not change composition, versions or run state.');
  const db = await runtime.getD1Database('DB');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM composition_sessions').first<{n:number}>())?.n, 0);
  assert.equal(await page.evaluate("document.querySelectorAll('.studio-shell').length===1&&document.querySelector('.studio-shell')===window.originalShell"), true);
  const accepted = (await api(`/api/projects/${projectId}/assets`))[0];
  assert.equal(accepted.filename, 'Brand image.png'); assert.equal(accepted.content_type, 'image/png'); assert.equal(accepted.size, png.length); assert.ok(accepted.created_at);
  assert.equal(previewReads.filter(url => !url.endsWith('/' + accepted.id)).length, 0, 'Only selected media is previewed.');
  await page.evaluate(closeDialog('Media library'));
  const seed = async (filename: string, bytes: Buffer, type: string) => {
    const response = await fetch(origin + `/api/projects/${projectId}/assets`, { method: 'POST', headers: { Origin: origin, 'Content-Type': type, 'X-Filename': encodeURIComponent(filename) }, body: bytes });
    assert.equal(response.status, 201); return response.json();
  };
  await seed('Motion clip.mp4', mp4, 'video/mp4'); await seed('Other image.png', png, 'image/png');
  await openMedia(); await wait("document.querySelectorAll('.sites-media-list li').length===3");
  await setInput('.sites-media-controls input[type=search]', 'BRAND'); await wait("document.querySelectorAll('.sites-media-list li').length===1");
  assert.ok((await page.evaluate("document.querySelector('.sites-media-list').innerText")).includes('Brand image.png'));
  await setInput('.sites-media-controls input[type=search]', 'no match'); await wait("document.querySelector('.sites-media-panel').textContent.includes('No loaded media matches')");
  await setInput('.sites-media-controls input[type=search]', ''); await setInput('.sites-media-controls select', 'video');
  await wait("document.querySelectorAll('.sites-media-list li').length===1"); await selectAsset('Motion clip.mp4');
  await wait("document.querySelector('.sites-media-preview video')?.readyState>=2");
  assert.equal(await page.evaluate("(()=>{const video=document.querySelector('.sites-media-preview video');return video.controls&&!video.autoplay&&video.paused})()"), true);
  await page.evaluate("document.querySelector('.sites-media-preview video').play()");
  await wait("document.querySelector('.sites-media-preview video').currentTime>0.1");
  await setInput('.sites-media-controls select', 'image'); await wait("document.querySelectorAll('.sites-media-list li').length===2&&!document.querySelector('.sites-media-preview video')");
  // The synthetic 503 must reach the proxy even though successful assets are immutable/cacheable.
  await page._client().send('Network.setCacheDisabled',{cacheDisabled:true});
  missingAsset = accepted.id; await selectAsset('Brand image.png');
  await wait("document.querySelector('.sites-media-preview').textContent.includes('Preview unavailable')");
  assert.ok((await page.evaluate("document.querySelector('.sites-media-preview').innerText")).includes(`${png.length} bytes`));
  assert.equal(await fileCount(), 2); missingAsset = '';
  await setInput('.sites-media-controls select', 'all');
  failUpload = true; const beforeFailure = await fileCount(); await upload('Failed upload.png');
  await wait("!!document.querySelector('.sites-media-panel [role=alert]')"); assert.equal(await fileCount(), beforeFailure); failUpload = false;
  failList = true; await upload('Accepted despite refresh failure.png');
  await wait("document.querySelector('.sites-media-panel').textContent.includes('Uploaded “Accepted despite refresh failure.png”')&&!!document.querySelector('.sites-media-panel [role=alert]')");
  assert.equal(await fileCount(), beforeFailure); failList = false;
  await click('Refresh media'); await wait("document.querySelectorAll('.sites-media-list li').length===4");
  assert.deepEqual(await workspace(), initial);
  await page.evaluate(closeDialog('Media library'));
  assert.equal(await page.evaluate("document.querySelector('.sites-media-panel').checkVisibility()"), false);
  await openMedia(); assert.equal(await fileCount(), 4);
  console.log('PASS sidebar media metadata, filters, image/video previews and failure-safe uploads without composition changes');
  let state = await api(`/api/projects/${projectId}/commit`, { expectedRevision: initial.workspaceRevision, expectedCommittedRevision: null });
  const older = state.committedRevision;
  await api(`/api/projects/${projectId}/workspace`, { expectedRevision: state.workspaceRevision, document: { ...state.document, name: 'Newer saved version' } }, 'PUT');
  state = await workspace(); state = await api(`/api/projects/${projectId}/commit`, { expectedRevision: state.workspaceRevision, expectedCommittedRevision: state.committedRevision });
  await page.goto({ url: `${origin}/?project=${projectId}`, timeout: 30_000 }); await wait("!!document.querySelector('.sites-editor')");
  await wait(`${dialogOpen('Versions')}||${menuItem('Versions…')}`);
  await wait("!!document.querySelector('.sites-revisions li button:not(:disabled)')");
  await page.evaluate("document.querySelector('.sites-revisions li button').click()"); await openMedia();
  const checkReadOnly = async () => {
    assert.equal(await page.evaluate("document.querySelector('[aria-label=\"Upload Project media\"]').disabled"), true);
    const previousUploads = uploads; await upload('Forbidden upload.png');
    assert.equal(uploads, previousUploads, 'Disabled/programmatic upload must not issue a mutation.');
    assert.equal(await fileCount(), 4);
    await page.evaluate(closeDialog('Media library'));
  };
  await checkReadOnly(); await click('Load latest composition', "document.querySelector('.project-view-status')");
  await wait("!document.querySelector('.sites-editor').classList.contains('is-read-only')");
  await wait(`${dialogOpen('Versions')}||${menuItem('Versions…')}`); await wait("!!document.querySelector('.sites-revisions li button:not(:disabled)')");
  await page.evaluate(`[...document.querySelectorAll('.sites-revisions li')].find(row=>row.querySelector('b').textContent==='Revision ${older}').querySelector('button').click()`);
  await wait(`document.querySelector('[aria-label="Visible composition"]')?.textContent.includes('Revision ${older} preview')`);
  await openMedia(); await checkReadOnly(); assert.deepEqual(await workspace(), state);
  await click('Load latest composition', "document.querySelector('.project-view-status')"); await wait("!document.querySelector('.sites-editor').classList.contains('is-read-only')&&document.querySelector('.workspace-status b').textContent==='Saved'");
  const run = await api('/api/composition/sessions', { projectId, expectedRevision: state.workspaceRevision, request: 'Media authority check', requestId: 'project-media-check' });
  await page.goto({ url: `${origin}/?project=${projectId}`, timeout: 30_000 });
  await wait("!!document.querySelector('.sites-composition')&&document.querySelector('.sites-editor').classList.contains('is-read-only')");
  await openMedia(); await checkReadOnly();
  const sessionPath = `/api/composition/sessions/${run.id}`;
  const claim = await api(sessionPath + '/claim', {});
  const source = await api(sessionPath + '/source');
  const built = await api(sessionPath + '/build', { expectedVersion: claim.session.version, sourceRevision: source.revision, sourceHash: source.hash, document: state.document }, 'POST', claim.claimToken);
  await api(sessionPath + '/complete', { expectedVersion: built.session.version }, 'POST', claim.claimToken);
  await page.goto({ url: `${origin}/?project=${projectId}&inspect=${run.id}`, timeout: 30_000 });
  await wait("document.querySelector('[aria-label=\"Visible composition\"]')?.textContent.includes('Agent preview')&&document.querySelector('.sites-composition')?.textContent.includes('Revision complete.')");
  await openMedia(); await checkReadOnly();
  await click('Load latest composition', "document.querySelector('.project-view-status')");
  await wait("!document.querySelector('.sites-editor').classList.contains('is-read-only')");
  const before = await workspace(); await openMedia(); await upload('Shared upload.png');
  await wait("document.querySelectorAll('.sites-media-list li').length===5");
  assert.deepEqual(await workspace(), before);
  await selectAsset('Shared upload.png'); await wait("document.querySelector('.sites-media-preview img')?.naturalWidth>0");

  // Authoring uses the mounted editor's current document and one history entry per action.
  const persist = async (accept: (document: any) => boolean) => {
    const end=Date.now()+30_000;
    while(true){const value=await workspace();if(accept(value.document)){await wait("document.querySelector('.workspace-status b').textContent==='Saved'");return value;}if(Date.now()>end)throw Error('Authoring did not autosave.');await new Promise(r=>setTimeout(r,60));}
  };
  await page.evaluate("window.mediaDownloads=[];window.originalAnchorClick=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){window.mediaDownloads.push({href:this.href,name:this.download})}");
  await click('Download',"document.querySelector('.sites-media-preview')");
  await wait("window.mediaDownloads.length===1");
  assert.equal(await page.evaluate("window.mediaDownloads[0].name"),'Shared upload.png');
  assert.deepEqual(await page.evaluate("fetch(window.mediaDownloads[0].href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))"),Array.from(png));
  await click('Insert asset',"document.querySelector('.sites-media-preview')");
  let authored=await persist(d=>d.elements.length===1);
  const imageId=authored.document.elements[0].id;
  assert.equal(authored.document.elements[0].kind,'image');
  assert.equal(await page.evaluate("document.querySelector('.media-usage summary').textContent"),'Used by 1 element');
  await selectAsset('Brand image.png');await click('Replace selected asset',"document.querySelector('.sites-media-preview')");
  authored=await persist(d=>d.elements[0].imageAppearance.src.endsWith(accepted.id));
  const imageAfter=authored.document.elements[0];
  await selectAsset('Motion clip.mp4');
  await click('Download',"document.querySelector('.sites-media-preview')");
  await wait("window.mediaDownloads.length===2");
  assert.equal(await page.evaluate("window.mediaDownloads[1].name"),'Motion clip.mp4');
  assert.deepEqual(await page.evaluate("fetch(window.mediaDownloads[1].href).then(r=>r.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)))"),Array.from(mp4));
  assert.equal(await page.evaluate("!!document.querySelector('.sites-media-preview button')&&[...document.querySelectorAll('.sites-media-preview button')].some(b=>b.textContent==='Replace selected asset')"),false);
  await click('Insert asset',"document.querySelector('.sites-media-preview')");
  authored=await persist(d=>d.elements.length===2);
  const videoId=authored.document.elements[1].id;
  const secondClip=await seed('Second clip.mp4',mp4,'video/mp4');
  await click('Refresh media');await wait("document.querySelectorAll('.sites-media-list li').length===6");
  await selectAsset('Second clip.mp4');await click('Replace selected asset',"document.querySelector('.sites-media-preview')");
  authored=await persist(d=>d.elements[1].videoAppearance.src.endsWith(secondClip.id));
  assert.equal(authored.document.elements[1].id,videoId);
  await selectAsset('Brand image.png');
  assert.equal(await page.evaluate("[...document.querySelectorAll('.sites-media-preview button')].some(b=>b.textContent==='Replace selected asset')"),false);
  await page.evaluate("document.querySelector('.media-usage').open=true");
  await click('Shared upload.png',"document.querySelector('.media-usage')");
  await wait("document.querySelector('.inspector-more input')?.value==='Shared upload.png'");
  assert.equal((await workspace()).document.elements[0].id,imageId);
  await click('Undo');await persist(d=>!d.elements[1].videoAppearance.src.endsWith(secondClip.id));
  await click('Redo');await persist(d=>d.elements[1].videoAppearance.src.endsWith(secondClip.id));
  await page.goto({url:origin+'/?project='+projectId,timeout:30_000});await wait("!!document.querySelector('.sites-editor')");
  assert.deepEqual((await workspace()).document.elements[0],imageAfter);
  assert.equal((await workspace()).document.elements[1].id,videoId);
  console.log('PASS image/MP4 download, insertion, compatible replacement, incompatible guard, usage selection, undo/redo and autosave/reload');

  const svg = (content:string) => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="10 20 100 80">'+content+'</svg>';
  const polygon=svg('<polygon points="10,20 110,20 110,100 10,100" fill="#ff0000"/>');
  const triangle=svg('<polygon points="60,20 110,100 10,100" fill="#00ff00"/>');
  const polyline=svg('<polyline points="10,20 60,60 110,100" fill="none" stroke="#17d8ca" stroke-width="4"/>');
  const pathMarkup=svg('<path d="M10 20 H110 V100 H10 Z" fill="#ff0000"/>');
  const setSvg=(value:string)=>page.evaluate("(()=>{const input=document.querySelector('[aria-label=\"SVG markup\"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,"+JSON.stringify(value)+");input.dispatchEvent(new Event('input',{bubbles:true}));})()");
  const importSvg=async(markup:string)=>{
    await click('Insert');await click('SVG…');await wait("!!document.querySelector('.svg-import-dialog[open]')");
    assert.equal(await page.evaluate("document.activeElement.getAttribute('aria-label')"),'SVG markup');
    await setSvg(markup);await wait("!!document.querySelector('[aria-label=\"Validated SVG preview\"]')");
    await click('Insert SVG',"document.querySelector('.svg-import-dialog')");
  };
  await click('Insert');await click('SVG…');await setSvg('<svg><polygon');
  await wait("!!document.querySelector('.svg-import-dialog [role=alert]')");
  assert.equal(await page.evaluate("document.querySelector('.svg-import-dialog button.sites-primary').disabled"),true);
  await setSvg(svg('<polygon filter="url(#filter)" points="10,20 110,20 10,100"/>'));
  await wait("document.querySelector('.svg-import-dialog [role=alert]').textContent.includes('Unsupported SVG attribute')");
  await click('Cancel',"document.querySelector('.svg-import-dialog')");
  await importSvg(polygon);authored=await persist(d=>d.elements.length===3);
  const polygonId=authored.document.elements[2].id,beforeReplace=authored.document.elements[2];
  assert.equal(beforeReplace.kind,'polygon');
  assert.deepEqual(beforeReplace.points[0],{x:0,y:0});
  assert.equal(beforeReplace.base.width/beforeReplace.base.height,100/80);
  await click('Replace from SVG');await setSvg(triangle);await click('Replace geometry',"document.querySelector('.svg-import-dialog')");
  authored=await persist(d=>d.elements[2].points.length===3);
  const replaced=authored.document.elements[2];
  assert.deepEqual({...replaced,points:beforeReplace.points},beforeReplace,'Replacement preserves all unrelated metadata.');
  await click('Undo');await persist(d=>d.elements[2].points.length===4);
  await click('Redo');await persist(d=>d.elements[2].points.length===3);
  await click('Replace from SVG');await setSvg(polyline);await click('Replace geometry',"document.querySelector('.svg-import-dialog')");
  await wait("document.querySelector('.svg-import-dialog [role=alert]')?.textContent.includes('closed polygon')");
  assert.equal((await workspace()).document.elements.length,3);
  await click('Cancel',"document.querySelector('.svg-import-dialog')");
  await importSvg(polyline);authored=await persist(d=>d.elements.length===4);
  assert.equal(authored.document.elements[3].closed,false);
  assert.equal(authored.document.elements[3].geometryAppearance.fill,'none');
  await importSvg(pathMarkup);authored=await persist(d=>d.elements.length===5);
  assert.equal(authored.document.elements[4].segments.at(-1).type,'close');
  await page.goto({url:origin+'/?project='+projectId,timeout:30_000});await wait("!!document.querySelector('.sites-editor')");
  assert.equal((await workspace()).document.elements[2].id,polygonId);
  assert.equal((await workspace()).document.elements[3].closed,false);
  await wait(menuItem('Save version'));
  await wait("!!document.querySelector('.sites-revisions li')");
  assert.match(await page.evaluate("document.querySelector('.sites-revisions').textContent"),/History checkpoint/);
  authored=await workspace();
  assert.equal(authored.workingDirty,false);
  console.log('PASS SVG insert/replacement, offset viewBox, proportions, malformed/unsupported guards, metadata preservation, undo/redo, reload and File checkpoint');

  // Real source-write/build/complete using the existing sdk updateElement helper; no dragging.
  const geometryRun=await api('/api/composition/sessions',{projectId,expectedRevision:authored.workspaceRevision,expectedCommittedRevision:authored.committedRevision,request:'Replace polygon points deterministically',requestId:'geometry-operation'});
  const route='/api/composition/sessions/'+geometryRun.id,geometryClaim=await api(route+'/claim',{});
  const newPoints=[{x:0,y:0},{x:80,y:0},{x:80,y:60},{x:0,y:60}];
  const files={'baseline.json':JSON.stringify(authored.document),'project.ts':"import baseline from './baseline.json'; import {updateElement} from './sdk/document'; export const projectDefinition={createDocument:()=>updateElement(baseline,"+JSON.stringify(polygonId)+",element=>({...element,points:"+JSON.stringify(newPoints)+"}))};"};
  const written=await api(route+'/source',{expectedVersion:geometryClaim.session.version,files},'POST',geometryClaim.claimToken);
  const geometrySource=await api(route+'/source');
  await page.evaluate("new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/authoring-test.js';script.onload=resolve;script.onerror=reject;document.head.append(script)})");
  const sdk=await api(route+'/sdk');
  const compiled=await page.evaluate('window.authoringTest.buildSource('+JSON.stringify({...geometrySource.files,'sdk/document.ts':sdk})+')');
  assert.deepEqual(compiled.elements.find((e:any)=>e.id===polygonId).points,newPoints);
  const geometryBuilt=await api(route+'/build',{expectedVersion:written.version,sourceRevision:geometrySource.revision,sourceHash:geometrySource.hash,document:compiled},'POST',geometryClaim.claimToken);
  await api(route+'/complete',{expectedVersion:geometryBuilt.session.version},'POST',geometryClaim.claimToken);
  await page.goto({url:origin+'/?project='+projectId,timeout:30_000});await wait("!!document.querySelector('.sites-editor')&&!document.querySelector('.sites-editor').classList.contains('is-read-only')");
  assert.deepEqual((await workspace()).document.elements.find((e:any)=>e.id===polygonId).points,newPoints);
  const capability=await api(route+'/capabilities?query=geometry');
  assert.ok(JSON.stringify(capability).includes('updateElement'));
  console.log('PASS SDK updateElement geometry through source-write, real browser build, session completion and reload');
  await openMedia();await selectAsset('Shared upload.png');
  for(let i=0;i<14;i++)await seed('Browse '+i+'.png',png,'image/png');
  await click('Refresh media');await wait("document.querySelectorAll('.sites-media-list li').length===20");

  for (const [width, height] of [[1440, 900], [1920, 1080], [650, 800]]) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    assert.equal(await page.evaluate(`(()=>{const bounds=document.querySelector('.sites-media-panel').getBoundingClientRect();return bounds.right<=${width}&&bounds.width<=1120&&bounds.left>=0&&bounds.top>=0&&bounds.bottom<=${height}})()`), true, 'The Media library dialog fits the window.');
    if(width>=1440)assert.equal(await page.evaluate("(()=>{const head=document.querySelector('.timeline-head');const y=head.getBoundingClientRect().top;return [...head.querySelectorAll('button')].filter(b=>b.checkVisibility()).every(b=>b.getBoundingClientRect().top-y<16)})()"),true,'Timeline controls stay in one row with Media open.');
    if(width>=1440)assert.equal(await page.evaluate("(()=>{const preview=document.querySelector('.sites-media-preview').getBoundingClientRect(),list=document.querySelector('.sites-media-list');list.scrollTop=list.scrollHeight;return preview.top>0&&preview.bottom<innerHeight&&list.clientHeight>=60&&document.querySelector('.sites-media-preview').getBoundingClientRect().top===preview.top})()"),true,'Preview stays visible while the collection scrolls.');
    await mkdir('.cache/checks', { recursive: true });
    const screenshot = await page._client().send('Page.captureScreenshot', { format: 'png' });
    await writeFile(`.cache/checks/project-media-${width}.png`, Buffer.from(screenshot.value.data, 'base64'));
  }
  console.log('PASS committed/historical/active/completed inspection remains browse-only, the sidebar uses the shared guarded upload, and wide/narrow Media layout');
  // Media from another project: listed under All projects, copied into this project on insert, the source untouched.
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const otherProject = await api('/api/projects', { document: { ...initial.document, id: crypto.randomUUID(), name: 'Source project' } }), otherId = otherProject.document.id;
  const otherUpload = await fetch(origin + `/api/projects/${otherId}/assets`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'image/png', 'X-Filename': encodeURIComponent('Elsewhere.png') }, body: png });
  assert.equal(otherUpload.status, 201); const otherAsset = await otherUpload.json();
  const otherBefore = JSON.stringify([await api(`/api/projects/${otherId}/assets`), await api(`/api/projects/${otherId}/workspace`)]);
  const ownBefore = (await api(`/api/projects/${projectId}/assets`)).length;
  await click('All projects');
  await wait("!!document.querySelector('.sites-media-list[aria-label=\"Media in your other projects\"] li')");
  assert.equal(await page.evaluate("[...document.querySelectorAll('.sites-media-list li b')].map(b=>b.textContent).join('|')"), 'Elsewhere.png', 'All projects lists only the other projects’ media.');
  await selectAsset('Elsewhere.png'); await wait("document.querySelector('.sites-media-preview').textContent.includes('Source project')");
  await click('Copy into project & insert');
  await wait("document.querySelector('.sites-media-panel').textContent.includes('Copied “Elsewhere.png” into this project and inserted it.')");
  const own = await api(`/api/projects/${projectId}/assets`), copy = own.find((asset: { filename: string }) => asset.filename === 'Elsewhere.png');
  assert.equal(own.length, ownBefore + 1, 'The copy joins this project’s media.'); assert.notEqual(copy.id, otherAsset.id);
  const deadline = Date.now() + 30_000;
  while (!JSON.stringify((await workspace()).document.elements).includes(`/api/projects/${projectId}/assets/${copy.id}`)) {
    if (Date.now() > deadline) throw new Error('The inserted copy was not saved to this project’s composition.');
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.equal(JSON.stringify([await api(`/api/projects/${otherId}/assets`), await api(`/api/projects/${otherId}/workspace`)]), otherBefore, 'Inserting from another project leaves that project unchanged.');
  await click('This project'); await wait(`document.querySelectorAll('.sites-media-list li').length===${ownBefore + 1}`);
  console.log('PASS media from another project is copied in on insert and the source project is unchanged');
} finally {
  await browser.close({ silent: true });
  if (proxy.listening) await new Promise<void>(resolve => proxy.close(() => resolve()));
  await runtime.dispose();
  await rm(root, { recursive: true, force: true });
}
