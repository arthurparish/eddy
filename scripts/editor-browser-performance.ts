import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
import { scaleDocument } from '../tests/consolidation-fixtures';
import { makeTransition } from '../src/editor/document';
// @ts-expect-error Local Site runtime helper.
import { sitesRuntime } from './sites-runtime.mjs';

const baseline = process.argv.includes('--baseline');
const root = await mkdtemp(path.join(os.tmpdir(), 'eddy-editor-perf-'));
const runtime = await sitesRuntime(root);
const browser = await openEddyBrowser({ logLevel: 'error' });
const requests: { path: string; bytes: number }[] = [];
let pendingStatus = 0, maxPendingStatus = 0, delayStatus = false;
const proxy = http.createServer(async (req, res) => {
  const status = req.url?.endsWith('/status');
  if (status) { pendingStatus++; maxPendingStatus = Math.max(maxPendingStatus, pendingStatus); }
  try {
    if (status && delayStatus) await new Promise(resolve => setTimeout(resolve, 600));
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, String(value));
    headers.set('oai-authenticated-user-email', 'browser-check@example.test');
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const result = await runtime.dispatchFetch('http://' + req.headers.host + req.url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    const bytes = Buffer.from(await result.arrayBuffer());
    if (req.url?.startsWith('/api/')) requests.push({ path: req.url, bytes: bytes.length });
    res.writeHead(result.status, Object.fromEntries(result.headers)); res.end(bytes);
  } catch (error) { res.writeHead(500); res.end(String(error)); }
  finally { if (status) pendingStatus--; }
});
const results: unknown[] = [];
try {
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (proxy.address() as { port: number }).port;
  const page = await browser.newPage({ context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument(`window.perfProbe={longTasks:[],writes:[]};
    new PerformanceObserver(list=>window.perfProbe.longTasks.push(...list.getEntries().map(e=>({at:e.startTime,ms:e.duration})))).observe({type:'longtask',buffered:true});
    const set=Storage.prototype.setItem; Storage.prototype.setItem=function(key,value){const start=performance.now();const result=set.call(this,key,value);window.perfProbe.writes.push({key,bytes:value.length,ms:performance.now()-start});return result;};`);
  const wait = async (expression: string) => {
    const end = Date.now() + 60_000;
    while (!await page.evaluate(expression)) { if (Date.now() > end) throw new Error('Timed out: ' + expression); await new Promise(resolve => setTimeout(resolve, 50)); }
  };
  if (!process.argv.includes('--centre-only')) for (const [objects, frames] of [[73, 360], [200, 1800], [500, 3600]]) {
    const document = scaleDocument(objects, frames);
    document.elements = document.elements.map((element, index) => ({ ...element,
      base: { ...element.base, x: index % 20 * 90, y: Math.floor(index / 20) * 40, width: 85, height: 35, fontSize: 12 },
      tracks: index % 5 ? [] : [{ property: 'opacity', segments: [makeTransition('fade-' + index, 0, 60, 0.3, 1, [0, 0, 1, 1])] }],
    }));
    const response = await fetch(origin + '/api/projects', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ document }) });
    const created = await response.json(); assert.ok(response.ok, JSON.stringify(created));
    const id = created.document.id, started = performance.now();
    await page.goto({ url: origin + '/?project=' + id + '&diagnostics', timeout: 60_000 });
    await wait("!!document.querySelector('.sites-editor') && document.querySelectorAll('[data-element-row]').length>0");
    const loadMs = performance.now() - started;
    if (objects === 73) {
      await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
      const alignment = await page.evaluate("(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const ruler=document.querySelector('.timeline-ruler em').getBoundingClientRect();const body=document.querySelector('.timeline-playhead em')?.getBoundingClientRect();return body?body.x-ruler.x:null;})()");
      if (!baseline) assert.ok(alignment !== null && Math.abs(alignment) < 1, `Narrow-viewport playhead is misaligned by ${alignment}px`);
      if (!baseline) {
        const samplePixel = async (x: number, y: number) => {
          const screenshot = await page._client().send('Page.captureScreenshot', { format: 'png', clip: { x, y, width: 1, height: 1, scale: 1 } });
          return page.evaluate(`(async()=>{const image=new Image();image.src='data:image/png;base64,${screenshot.value.data}';await image.decode();const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const context=canvas.getContext('2d');context.drawImage(image,0,0);return Array.from(context.getImageData(0,0,1,1).data).slice(0,3);})()`);
        };
        const point = await page.evaluate("(async()=>{const search=document.querySelector('[aria-label=\"Search timeline element names and text content\"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(search,'Text 0');search.dispatchEvent(new Event('input',{bubbles:true}));for(let i=0;i<4;i++)document.querySelector('[aria-label=\"Zoom timeline in\"]').click();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const scroll=document.querySelector('.timeline-scroll');scroll.scrollLeft=200;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const line=document.querySelector('.timeline-playhead em').getBoundingClientRect();const row=document.querySelector('.timeline-object.is-search-muted').getBoundingClientRect();return {x:Math.round(line.x),y:Math.round(row.y+20)};})()");
        assert.notDeepEqual(await samplePixel(point.x, point.y), [242, 118, 134], 'Scrolled playhead must not draw over sticky search-muted labels');
        const zoomed = await page.evaluate(`(async()=>{
          const paint=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
          const input=document.querySelector('[aria-label="Current frame"]');input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'180');input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();await paint();
          document.querySelector('[aria-label="Zoom timeline in"]').click();await paint();
          const ruler=document.querySelector('.timeline-ruler em').getBoundingClientRect(),line=document.querySelector('.timeline-playhead em').getBoundingClientRect(),track=document.querySelector('.timeline-ruler [data-time-track]').getBoundingClientRect();
          const result={difference:line.x-ruler.x,offset:line.x-track.x,expected:track.width*.5};
          document.querySelector('[aria-label="Zoom timeline out"]').click();const search=document.querySelector('[aria-label="Search timeline element names and text content"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(search,'');search.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.timeline-scroll').scrollLeft=0;
          input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'0');input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();await paint();return result;
        })()`);
        assert.ok(Math.abs(zoomed.difference) < 1 && Math.abs(zoomed.offset - zoomed.expected) < 1, 'Zoomed/scrolled ruler and body playhead must agree with current frame');
        console.log('PASS narrow viewport, horizontal scroll, search-muted label clipping and zoomed playhead alignment');
      }
      await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
      if (process.argv.includes('--layout-only')) break;
    }
    const sample = await page.evaluate(`(async()=>{
      const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const paint=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      await pause(900); const input=document.querySelector('[aria-label="Current frame"]');
      const play=document.querySelector('[aria-label="Play preview"]');
      play.click(); await paint(); const start=performance.now(), counts={...window.__glenndDiagnostics.counters};
      const samples=[];let last=input.value;
      while(performance.now()-start<1500){await new Promise(requestAnimationFrame);if(input.value!==last){samples.push(performance.now());last=input.value;}}
      const updates=window.__glenndDiagnostics.counters.playerFrameUpdates-(counts.playerFrameUpdates||0);
      const renders=window.__glenndDiagnostics.counters.appRenders-counts.appRenders;
      const paints=(window.__glenndDiagnostics.counters.transportFramePaints||0)-(counts.transportFramePaints||0);
      document.querySelector('[aria-label="Pause preview"]').click();await paint();
      const seek=[]; for(const frame of [30,5,${frames - 10},90,10,120,40,70,20,150]){const t=performance.now();input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,String(frame));input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();await paint();seek.push(performance.now()-t);}
      const select=[]; for(let i=0;i<10;i++){const row=document.querySelectorAll('.timeline-layer-select')[i];if(!row)break;const t=performance.now();row.click();await paint();select.push(performance.now()-t);}
      const sorted=a=>[...a].sort((a,b)=>a-b), p95=a=>sorted(a)[Math.ceil(a.length*.95)-1];
      return {uiUpdates:samples.length,playerUpdates:updates,transportPaints:paints,playbackAppRenders:renders,seekP95:p95(seek),selectionP95:p95(select),seek,select,
        geometryCharacters:[...document.querySelectorAll('.visibility-profile polygon')].reduce((n,e)=>n+e.getAttribute('points').length,0),
        longTasks:window.perfProbe.longTasks,historyWrites:window.perfProbe.writes.filter(e=>/history/.test(e.key))};
    })()`);
    const requestStart = requests.length;
    const beforeRenders = await page.evaluate('window.__glenndDiagnostics.counters.appRenders');
    delayStatus = true;
    await page.evaluate("(async()=>{for(let i=0;i<5;i++){window.dispatchEvent(new Event('focus'));await new Promise(r=>setTimeout(r,30));}await new Promise(r=>setTimeout(r,900));})()");
    delayStatus = false;
    const polling = requests.slice(requestStart);
    const pollRenders = await page.evaluate('window.__glenndDiagnostics.counters.appRenders') - beforeRenders;
    const heap = await page._client().send('Runtime.getHeapUsage');
    const result = { objects, frames, loadMs, ...sample, polling, pollRenders, maxPendingStatus, heap }; results.push(result); console.log(JSON.stringify(result));
    if (objects === 500 && process.argv.includes('--profile')) {
      await page._client().send('Profiler.enable'); await page._client().send('Profiler.start');
      await page.evaluate("(async()=>{document.querySelector('[aria-label=\"Play preview\"]').click();await new Promise(resolve=>setTimeout(resolve,2000));document.querySelector('[aria-label=\"Pause preview\"]').click();})()");
      const profile = await page._client().send('Profiler.stop');
      const output = process.argv.find(argument => argument.startsWith('--output='))?.slice(9);
      if (output) await writeFile(output.replace(/\.json$/, '.cpuprofile'), JSON.stringify(profile.value.profile));
      console.log('CPU samples', JSON.stringify(profile.value.profile.nodes.filter((node: {hitCount?:number}) => node.hitCount).sort((a:{hitCount:number},b:{hitCount:number})=>b.hitCount-a.hitCount).slice(0,12).map((node:{hitCount:number;callFrame:unknown})=>({hits:node.hitCount,frame:node.callFrame}))));
    }
    if (!baseline) {
      assert.equal(sample.transportPaints, sample.playerUpdates, 'Every Player frame notification must paint the transport');
      assert.ok(sample.uiUpdates >= 30, 'Transport must exceed the old 10 Hz cap');
      assert.ok(sample.playbackAppRenders <= 2, 'Playback must not rerender the editor every frame');
      assert.ok(sample.geometryCharacters < objects * 20_000, 'Timeline geometry must be bounded');
      assert.ok(sample.seekP95 <= 100 && sample.selectionP95 <= 100, 'Reference warm seek/selection p95 must stay within 100 ms');
      assert.equal(sample.historyWrites.length, 0, 'Site editor must not serialize history it never restores');
      assert.equal(polling.filter(item => item.path === '/api/projects').length, 0, 'Editor polling must not fetch the whole library');
      assert.equal(polling.filter(item => item.path.endsWith('/status')).length, 1, 'Overlapping status requests must be coalesced');
      assert.equal(pollRenders, 0, 'Unchanged status must not rerender the editor');
      assert.equal(maxPendingStatus, 1, 'Status requests must not overlap');
    }
  }
  if (process.argv.includes('--centre-only')) {
    const document = scaleDocument(200, 1800);
    document.elements = document.elements.map((element, index) => ({ ...element,
      base: { ...element.base, x: index * 2 },
      tracks: [{ property: 'x', segments: [makeTransition('move-' + index, 1, 1798, 0, 100, [0.2, 0.8, 0.7, 0.1])] }],
    }));
    const response = await fetch(origin + '/api/projects', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ document }) });
    const created = await response.json(); assert.ok(response.ok, JSON.stringify(created));
    await page.goto({ url: origin + '/?project=' + created.document.id + '&diagnostics', timeout: 60_000 });
    await wait("!!document.querySelector('.sites-editor') && document.querySelectorAll('[data-element-row]').length>0");
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 300))');
    const centre = await page.evaluate(`(async()=>{
      const paint=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      const button=document.querySelector('button[title^="Centre the output"]');
      const samples=[];const longStart=window.perfProbe.longTasks.length;
      for(let i=0;i<20;i++){
        const started=performance.now();button.click();await paint();samples.push(performance.now()-started);
        if(!button.textContent.includes('Cancel'))throw new Error('Centre did not show cancellable progress');
        button.click();await paint();if(button.textContent!=='Centre')throw new Error('Centre did not cancel');
      }
      const started=performance.now();button.click();await paint();
      if(!button.textContent.includes('Cancel'))throw new Error('Centre completion run did not start');
      while(button.textContent!=='Centre'){if(performance.now()-started>15000)throw new Error('Centre did not complete');await paint();}
      const completedMs=performance.now()-started;
      const reframe=document.querySelector('button[title^="Show the output frame"]');const reframeStart=performance.now();reframe.click();await paint();
      const reframeResponseMs=performance.now()-reframeStart;
      while(!document.querySelector('.reframe-canvas')){if(performance.now()-reframeStart>15000)throw new Error('Reframe did not complete');await paint();}
      const longTasks=window.perfProbe.longTasks.slice(longStart);
      return {samples,completedMs,reframeResponseMs,reframeCompletedMs:performance.now()-reframeStart,longTasks};
    })()`);
    const sorted = [...centre.samples].sort((a: number, b: number) => a - b);
    console.log('Centre browser', JSON.stringify({ statusP95Ms: sorted[18], completedMs: centre.completedMs, reframeResponseMs: centre.reframeResponseMs, reframeCompletedMs: centre.reframeCompletedMs, longTasks: centre.longTasks }));
    if (!baseline) assert.ok(sorted[18] <= 100, 'Cold Centre must show cancellable visible response within 100 ms');
    results.push({ centre });
  }
  const output = process.argv.find(argument => argument.startsWith('--output='))?.slice(9);
  if (output) await writeFile(output, JSON.stringify({ baseline, measuredAt: new Date().toISOString(), results }, null, 2));
} finally {
  await browser.close({ silent: true }); if (proxy.listening) await new Promise<void>(resolve => proxy.close(() => resolve())); await runtime.dispose();
  await rm(root, { recursive: true, force: true });
}
