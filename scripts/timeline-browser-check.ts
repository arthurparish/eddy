import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
import sharp from 'sharp';
import { scaleDocument } from '../tests/consolidation-fixtures';
import { makeBase, makeTransition, curveProgress } from '../src/editor/document';
import { layerRows, timelineVisibleRange } from '../src/editor/editorViewModel';
// @ts-expect-error Existing local disposable Site runtime.
import { sitesRuntime } from './sites-runtime.mjs';

const document = scaleDocument(4, 240);
document.elements[0] = { ...document.elements[0], id:'group', name:'Title group', kind:'group', inFrame:20, outFrame:200, base:makeBase({opacity:0.2}) };
document.elements[1] = { ...document.elements[1], id:'pointer', name:'Pointer', parentId:'group', base:makeBase({opacity:0}), tracks:[
  {property:'x', segments:[makeTransition('one',40,41,160,184,[0,0,1,1]),makeTransition('two',41,43,184,176,[0.42,0,1,1]),makeTransition('long',43,100,176,188,[0,0,1,1])]},
  {property:'opacity', segments:[makeTransition('fade',100,240,0,1,[0,0,1,1])]},
] };
document.elements[2] = { ...document.elements[2], id:'hidden', name:'Guide', visible:false };
document.elements[3] = { ...document.elements[3], id:'short-presence', name:'Short presence', inFrame:95, outFrame:105 };
assert.deepEqual(timelineVisibleRange(document,document.elements[1]),{start:20,end:200},'Presence ignores opacity and respects parent lifespan');
assert.equal(timelineVisibleRange(document,document.elements[2]),null);
assert.equal(timelineVisibleRange({...document,elements:document.elements.map(e=>e.id==='group'?{...e,visible:false}:e)},document.elements[1]),null);
assert.ok(!layerRows(document,new Set(['group'])).some(row=>row.element.id==='pointer'));
assert.ok(Math.abs(curveProgress(0.5,[0.42,0,1,1])-0.315)<0.001);
const root=await mkdtemp(path.join(os.tmpdir(),'eddy-timeline-')), runtime=await sitesRuntime(root), browser=await openEddyBrowser({logLevel:'error'});
const proxy=http.createServer(async(req,res)=>{
  try {
    const headers=new Headers(); for(const [key,value] of Object.entries(req.headers)) if(value) headers.set(key,String(value)); headers.set('oai-authenticated-user-email','browser-check@example.test');
    const chunks:Buffer[]=[]; for await(const chunk of req) chunks.push(chunk);
    const response=await runtime.dispatchFetch('http://'+req.headers.host+req.url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method!)?undefined:Buffer.concat(chunks)});
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  } catch(error){res.writeHead(500);res.end(String(error));}
});
try{
  await new Promise<void>(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+(proxy.address() as {port:number}).port;
  const response=await fetch(origin+'/api/projects',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({document})});
  const created=await response.json();assert.ok(response.ok,JSON.stringify(created));const id=created.document.id;
  const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page.setViewport({width:1920,height:1080,deviceScaleFactor:1});
  const wait=async(expression:string)=>{const end=Date.now()+30_000;while(!await page.evaluate(expression)){if(Date.now()>end)throw new Error('Timed out: '+expression);await new Promise(resolve=>setTimeout(resolve,50));}};
  const paint=()=>page.evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
  await page.goto({url:origin+'/?project='+id,timeout:60_000});await wait("!!document.querySelector('[data-element-id=pointer]')");
  assert.equal(await page.evaluate("document.querySelectorAll('.property-transition').length"),0,'Property lanes start folded.');
  await page.evaluate("document.querySelector('[data-element-id=pointer] .timeline-disclosure').click()");await wait("document.querySelectorAll('.property-transition').length===4");await paint();
  assert.equal(await page.evaluate("!!document.querySelector('.timeline-magnifier')"),false);
  assert.equal(await page.evaluate("(()=>{const undo=getComputedStyle([...document.querySelectorAll('.timeline-head button')].find(e=>e.textContent==='Audio')),magnify=getComputedStyle(document.querySelector('.timeline-magnify-toggle'));return undo.backgroundColor===magnify.backgroundColor && undo.color===magnify.color && undo.borderColor===magnify.borderColor;})()"),true,'Magnify uses the standard button palette.');
  const geometry=await page.evaluate("(()=>{const row=document.querySelector('[data-element-id=pointer]'),bars=[...row.querySelectorAll('.property-transition')],labels=[...row.querySelectorAll('.timeline-property-labels button')],track=row.querySelector('.timeline-track').getBoundingClientRect();return {widths:bars.map(e=>e.getBoundingClientRect().width),track:track.width,alignment:bars.map((e,i)=>e.getBoundingClientRect().y-labels[i].getBoundingClientRect().y),gap:bars[1].getBoundingClientRect().y-bars[0].getBoundingClientRect().bottom,shortText:getComputedStyle(bars[0].querySelector('.animation-type')).visibility,longText:getComputedStyle(bars[2].querySelector('.animation-type')).visibility,fillCount:row.querySelectorAll('.timeline-visibility-fill').length,fillHeight:row.querySelector('.timeline-visibility-fill').getBoundingClientRect().height,rowHeight:track.height,backgrounds:[getComputedStyle(row.querySelector('.timeline-visibility-fill')).backgroundColor,getComputedStyle(document.querySelector('[data-element-id=group] .timeline-visibility-fill')).backgroundColor],hiddenFill:!!document.querySelector('[data-element-id=hidden] .timeline-visibility-fill'),flash:getComputedStyle(row.querySelector('.timeline-flash')).color};})()");
  console.log(JSON.stringify(geometry));
  const presencePaint = async () => {
    const boxes = await page.evaluate("(()=>{const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};},row=id=>document.querySelector('[data-element-id='+id+'] .timeline-track');return {long:rect(row('pointer')),short:rect(row('short-presence')),hidden:rect(row('hidden')),shortFill:rect(row('short-presence').querySelector('.timeline-visibility-fill'))};})()");
    const screenshot = await page._client().send('Page.captureScreenshot',{format:'png'});
    const {data,info} = await sharp(Buffer.from(screenshot.value.data,'base64')).removeAlpha().raw().toBuffer({resolveWithObject:true});
    const pixel = (x:number,y:number) => {
      assert.ok(x>=0 && x<info.width && y>=0 && y<info.height,'Pixel sample must be inside the screenshot');
      const offset=(Math.floor(y)*info.width+Math.floor(x))*info.channels;
      return [...data.subarray(offset,offset+3)];
    };
    // Sample the presence bar 4 px below its top edge, above the ◆—◆ transition marks along its lower half.
    const sampleY = boxes.shortFill.y-boxes.short.y+4;
    const atFrame = (box:{x:number;y:number;width:number},frame:number) => pixel(box.x+box.width*frame/240,box.y+sampleY);
    const active = atFrame(boxes.long,45), inactive = atFrame(boxes.long,10), short = atFrame(boxes.short,101);
    const margin = pixel(boxes.long.x+boxes.long.width+30,boxes.long.y+sampleY), hidden = atFrame(boxes.hidden,10);
    const misplacedGrid:number[] = [];
    for(let x=Math.ceil(boxes.shortFill.x)+2;x<boxes.shortFill.x+boxes.shortFill.width-2;x++) {
      if(pixel(x,boxes.short.y+sampleY)[0]<=active[0]+1) continue;
      const offset = (x-boxes.short.x)/(boxes.short.width/12);
      if(Math.abs(offset-Math.round(offset))*boxes.short.width/12>2) misplacedGrid.push(x);
    }
    const paint = {active,inactive,short,margin,hidden,misplacedGrid};
    console.log(JSON.stringify(paint));
    assert.deepEqual(misplacedGrid,[],'Presence intervals share the timeline grid; short lifespans must not compress it');
    assert.deepEqual(inactive,margin,'Absent intervals and empty timeline margins use the same dark background');
    assert.deepEqual(hidden,inactive,'Hidden objects use the absent background');
    assert.deepEqual(short,active,'Short and long presence intervals use one grey');
    assert.ok(active[0]-inactive[0]>=16,'Presence has a clear tonal difference from absence');
  };
  await page.evaluate("const zoom=document.querySelector('[aria-label=\"Zoom timeline out\"]');zoom.click();"); await paint();
  await page.evaluate("document.querySelector('[aria-label=\"Zoom timeline out\"]').click()"); await paint();
  await presencePaint();
  await page.evaluate("(()=>{const input=document.querySelector('.timeline-search input');input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Pointer');input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();})()"); await paint();
  await presencePaint();
  await page.evaluate("(()=>{const input=document.querySelector('.timeline-search input');input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();})()"); await paint();
  if(process.env.EDDY_TIMELINE_OUTPUT){const shot=await page._client().send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(process.env.EDDY_TIMELINE_OUTPUT,'timeline-check.png'),Buffer.from(shot.value.data,'base64'));}
  assert.ok(Math.abs(geometry.widths[0]-geometry.track/240)<0.1,JSON.stringify(geometry));assert.ok(geometry.alignment.every((n:number)=>Math.abs(n)<0.1),JSON.stringify(geometry));assert.equal(geometry.gap,0);
  assert.equal(geometry.shortText,'hidden');assert.equal(geometry.longText,'visible');assert.equal(geometry.fillCount,1);assert.equal(geometry.fillHeight,18,'The active range is an 18 px solid bar in its row');assert.notEqual(geometry.backgrounds[0],geometry.backgrounds[1],'Bars are coloured by layer kind');assert.equal(geometry.hiddenFill,false);assert.equal(geometry.flash,'rgb(255, 255, 255)');
  const endpoints=await page.evaluate("(()=>{const row=document.querySelector('[data-element-id=pointer]'),bars=[...row.querySelectorAll('.property-transition')],labels=[...row.querySelectorAll('.transition-change')],content=document.querySelector('.timeline-content').getBoundingClientRect(),ruler=document.querySelector('.timeline-ruler').getBoundingClientRect(),tick=document.querySelector('.timeline-ruler i b').getBoundingClientRect();return {gaps:labels.map((e,i)=>e.getBoundingClientRect().left-bars[i].getBoundingClientRect().right),space:content.right-labels.at(-1).getBoundingClientRect().right,rulerHeight:ruler.height,tickCentre:tick.y+tick.height/2-ruler.y-ruler.height/2,titles:bars.some(e=>!!e.closest('[title]'))};})()");
  assert.ok(endpoints.gaps.every((gap:number)=>Math.abs(gap-8)<0.1),JSON.stringify(endpoints));assert.ok(endpoints.space>0,JSON.stringify(endpoints));assert.equal(endpoints.rulerHeight,25);assert.ok(Math.abs(endpoints.tickCentre)<1);assert.equal(endpoints.titles,false);
  await page.evaluate("const bar=document.querySelectorAll('[data-element-id=pointer] .property-transition')[1];bar.focus();bar.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));");
  await wait("document.querySelector('[data-element-id=pointer] .property-transition.is-selected')?.getAttribute('aria-label').includes('frames 41 to 43')");
  await page.evaluate("document.querySelector('[aria-label=\"Magnify selected animation\"]').click()");
  await wait("!!document.querySelector('.timeline-magnifier')");await paint();
  const header=await page.evaluate("(()=>{const p=document.querySelector('.timeline-magnifier'),a=p.querySelector('[aria-label=\"Easing preset\"]').parentElement.querySelector('button').getBoundingClientRect(),b=p.querySelector('.magnifier-frame-range').getBoundingClientRect();return {centre:a.y+a.height/2-b.y-b.height/2,bars:p.querySelectorAll('.property-transition').length,handles:p.querySelectorAll('.transition-handle').length,text:p.textContent};})()");
  console.log(JSON.stringify(header));
  if(process.env.EDDY_TIMELINE_OUTPUT){const shot=await page._client().send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(process.env.EDDY_TIMELINE_OUTPUT,'timeline-magnifier-check.png'),Buffer.from(shot.value.data,'base64'));}
  assert.ok(Math.abs(header.centre)<1,JSON.stringify(header));assert.equal(header.bars,1);assert.equal(header.handles,2);assert.ok(header.text.includes('Frames 41 → 43'),header.text);assert.ok(header.text.includes('Animation speed'));assert.ok(!header.text.includes('Speed increases')&&!header.text.includes('Advanced'));
  assert.equal(await page.evaluate("document.querySelector('.timeline-scroll').hidden && getComputedStyle(document.querySelector('.timeline-scroll')).display==='none'"),true);
  assert.equal(await page.evaluate("(()=>{const inspector=document.querySelector('.transition-editor'),magnifier=document.querySelector('.timeline-magnifier'),readouts=panel=>[...panel.querySelectorAll('.animation-speed-editor output')].map(e=>e.textContent).join('|');return inspector.querySelector('.curve-editor svg').innerHTML===magnifier.querySelector('.curve-editor svg').innerHTML && readouts(inspector)===readouts(magnifier) && inspector.querySelector('.select-control').textContent===magnifier.querySelector('.select-control').textContent && inspector.querySelector('.magnifier-frame-range').textContent===magnifier.querySelector('.magnifier-frame-range').textContent && !inspector.querySelector('.curve-coordinates');})()"),true,'Inspector and magnifier share the same graph, labels, readouts and presets');
  await page.evaluate("const input=document.querySelector('[aria-label=\"Current frame\"]');input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'42');input.dispatchEvent(new Event('input',{bubbles:true}));input.blur();");
  await wait("[...document.querySelectorAll('.animation-speed-heading')].every(e=>e.textContent.includes('Time 50%') && e.textContent.includes('Frame 42'))");
  const drag=async(selector:string,delta:number)=>{
    const p=await page.evaluate("(()=>{const r=document.querySelector("+JSON.stringify(selector)+").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
    await page._client().send('Input.dispatchMouseEvent',{type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1});
    await page._client().send('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x+delta,y:p.y,button:'left',buttons:1});
    await page._client().send('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x+delta,y:p.y,button:'left',clickCount:1});await paint();
  };
  const undo=()=>page.evaluate("[...document.querySelectorAll('.editor-titlebar button')].find(e=>e.textContent==='Undo').click()");
  const ruler=await page.evaluate("document.querySelector('.magnifier-ruler').textContent"),trackWidth=await page.evaluate("document.querySelector('.magnifier-track').getBoundingClientRect().width");
  await drag('.magnifier-track .transition-handle.is-end',trackWidth/4);await wait("document.querySelector('.magnifier-frame-range').textContent.includes('41 → 44')");
  assert.equal(await page.evaluate("document.querySelector('.magnifier-ruler').textContent"),ruler);await undo();await wait("document.querySelector('.magnifier-frame-range').textContent.includes('41 → 43')");
  await page.evaluate("const s=document.querySelector('[aria-label=\"Easing preset\"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'Slow end');s.dispatchEvent(new Event('change',{bubbles:true}));");
  await wait("document.querySelector('.magnifier-heading .select-control').textContent.includes('Slow end')");await undo();await wait("document.querySelector('.magnifier-heading .select-control').textContent.includes('Slow start')");
  const control=await page.evaluate("document.querySelector('.magnifier-curve .curve-control').getAttribute('cx')");
  await drag('.magnifier-curve .curve-control',20);assert.notEqual(await page.evaluate("document.querySelector('.magnifier-curve .curve-control').getAttribute('cx')"),control);await undo();await wait("document.querySelector('.magnifier-curve .curve-control').getAttribute('cx')==="+JSON.stringify(control));
  for(const width of [1920,1440,1366]){
    await page.setViewport({width,height:width===1920?1080:width===1440?900:768,deviceScaleFactor:1});await paint();
    assert.ok(await page.evaluate("document.querySelector('.timeline-head').getBoundingClientRect().height<60"),'One-row toolbar at '+width);
    const fit=await page.evaluate("(()=>{const p=document.querySelector('.timeline-magnifier'),body=p.querySelector('.magnifier-body'),box=p.getBoundingClientRect();return {bottom:box.bottom,viewport:innerHeight,width:p.scrollWidth-p.clientWidth,bodyWidth:body.scrollWidth-body.clientWidth,bodyHeight:body.scrollHeight-body.clientHeight,hidden:document.querySelector('.timeline-scroll').getBoundingClientRect().height===0};})()");
    assert.ok(fit.hidden && fit.bottom<=fit.viewport && fit.width<=1 && fit.bodyWidth<=1 && fit.bodyHeight<=1,JSON.stringify({width,...fit}));
    const readouts=await page.evaluate("[...document.querySelectorAll('.animation-speed-editor')].map(e=>{const head=e.querySelector('.animation-speed-heading').getBoundingClientRect(),title=e.querySelector('h3').getBoundingClientRect(),outputs=[...e.querySelectorAll('output')];return {height:head.height,centres:outputs.map(o=>{const r=o.getBoundingClientRect();return r.y+r.height/2-title.y-title.height/2}),outside:outputs.some(o=>o.getBoundingClientRect().right>head.right+1),inHeading:outputs.length===2 && outputs.every(o=>o.closest('.animation-speed-heading')),inGraph:!!e.querySelector('svg .curve-sample-label')};})");
    assert.ok(readouts.length===2 && readouts.every((r:any)=>r.height<=17 && r.centres.every((offset:number)=>Math.abs(offset)<1) && !r.outside && r.inHeading && !r.inGraph),JSON.stringify({width,readouts}));
    if(process.env.EDDY_TIMELINE_OUTPUT){const screenshot=await page._client().send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(process.env.EDDY_TIMELINE_OUTPUT,'timeline-'+width+'.png'),Buffer.from(screenshot.value.data,'base64'));}
  }
  await page.evaluate("document.querySelector('[aria-label=\"Close magnifier\"]').click()");await wait("!document.querySelector('.timeline-magnifier') && document.activeElement.getAttribute('aria-label')==='Timeline options'");
  assert.equal(await page.evaluate("!document.querySelector('.timeline-scroll').hidden && document.querySelector('.timeline-scroll').getBoundingClientRect().height>0"),true);
  await page.evaluate("document.querySelector('[aria-label=\"Magnify selected animation\"]').click();document.querySelectorAll('.motion-facts button')[2].click()");
  await wait("!document.querySelector('.timeline-magnifier') && document.querySelector('[aria-label=\"Start frame\"]').value==='43'");
  await page.evaluate("document.querySelector('[aria-label=\"Magnify selected animation\"]').click()");
  await wait("!!document.querySelector('.timeline-magnifier')");
  assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.timeline-magnifier')).backgroundColor===getComputedStyle(document.querySelector('.inspector-panel')).backgroundColor"),true,'Magnifier shares the Inspector panel background.');
  await page.evaluate("document.querySelector('.magnifier-show-inspector').click()");
  await wait("!document.querySelector('.timeline-magnifier') && !document.querySelector('.studio-workspace').classList.contains('inspector-collapsed') && document.querySelector('[aria-label=\"Start frame\"]').value==='43'");
  await paint();
  const inspectorNavigation=await page.evaluate("(()=>{const editor=document.querySelector('.transition-editor'),scroll=editor.closest('.inspector-scroll');return {open:editor.closest('details').open,focused:editor.contains(document.activeElement),gap:editor.getBoundingClientRect().top-scroll.getBoundingClientRect().top,tab:document.querySelector('#selection-tab')?.getAttribute('aria-selected')==='true'?'Selection':''};})()");
  assert.ok(inspectorNavigation.open && inspectorNavigation.focused && Math.abs(inspectorNavigation.gap)<2 && inspectorNavigation.tab==='Selection',JSON.stringify(inspectorNavigation));
  await page.evaluate("document.querySelector('[aria-label=\"Collapse Title group timeline rows\"]').click()");await wait("!document.querySelector('[data-element-id=pointer]')");
  console.log('PASS visibility, true widths, aligned stacking, endpoint space, compact ruler, no handle tooltips, Inspector/magnifier parity, inset grips, Flash, resize/curve undo, stable ruler, desktop/laptop fit and hierarchy');
}finally{proxy.close();await browser.close({silent:true});await runtime.dispose();await rm(root,{recursive:true,force:true});}
