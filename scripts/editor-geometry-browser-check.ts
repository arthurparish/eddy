import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { build } from 'esbuild';
import { openEddyBrowser } from './eddy-browser.mjs';
import { makeBase, makeTransition, type CompositionDocument } from '../src/editor/document';
import { polygonFixture } from '../tests/polygon-fixtures';

const fixture: CompositionDocument = { version: 1, id: 'geometry', name: 'Geometry', presetName: '', width: 320, height: 180, fps: 30, duration: 60,
  frameOriginX: 0, frameOriginY: 0, background: '#000000', elements: [{ id: 'shape', name: 'Shape', kind: 'shape', parentId: null, visible: true, locked: false,
    inFrame: 10, outFrame: 20, base: makeBase({ x: 100, y: 40, width: 80, height: 80 }), tracks: [{ property: 'opacity', segments: [makeTransition('fade', 5, 25, 0, 1, [0,0,1,1])] }],
    shapeAppearance: { fill: '#ffffff', borderColor: 'transparent', borderWidth: 0, radius: 0 } }] };
const bundle = await build({ stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {App} from './src/App';
  window.editor=React.createRef();const initial=${JSON.stringify(fixture)};
  function Harness(){const [document,setDocument]=React.useState(initial);const [key,setKey]=React.useState(0);window.load=d=>{setDocument(d);setKey(k=>k+1)};
  const noop=()=>{};return <App key={key} workspaceId="geometry" previewHandle={window.editor} server={{initialWorkspace:{document,workspaceRevision:1,sourceRevision:1,committedRevision:1,workingRevision:1,currentRunId:null,workingDirty:false},userId:'local',readOnly:false,onExit:noop,onLockLost:noop,onWorkspaceRevisionChange:noop,onSaveStateChange:noop,onNewProject:noop,onCompose:noop,onSaveVersion:noop,onImportProject:noop,onExportMp4:noop,onShowHistory:noop,onShowAgentRuns:noop,uploadImage:async()=>''}}/>}
  createRoot(document.getElementById('app')).render(<Harness/>);`, loader: 'tsx', resolveDir: process.cwd() }, bundle: true, write: false, format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
const css = (await readFile('src/styles.css','utf8') + await readFile('src/sites/sites.css','utf8')).replace(/^@import.*$/gm,'');
const server = http.createServer((req,res) => {
  if(req.url === '/bundle.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].text);}
  else if(req.url === '/style.css'){res.setHeader('Content-Type','text/css');res.end(css);}
  else if(req.url?.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({workspaceRevision:2,workingRevision:2,committedRevision:1,workingDirty:true}));}
  else {res.setHeader('Content-Type','text/html');res.end('<html><head><link rel="stylesheet" href="/style.css"></head><body><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>');}
});
const browser = await openEddyBrowser({logLevel:'error'});
try {
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const page = await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page.setViewport({width:1440,height:1000,deviceScaleFactor:1});
  await page.goto({url:`http://127.0.0.1:${(server.address() as {port:number}).port}`,timeout:20000});
  const wait = async (expression:string) => {const end=Date.now()+15000;while(!await page.evaluate(expression)){if(Date.now()>end)throw new Error('Timed out '+expression+' '+await page.evaluate('document.body.innerText'));await new Promise(r=>setTimeout(r,40));}};
  const tick = () => page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  const click = async (label:string) => {await page.evaluate(`(()=>{const all=[...document.querySelectorAll('button')],b=all.find(b=>b.textContent.trim()===${JSON.stringify(label)})??all.find(b=>b.getAttribute('aria-label')===${JSON.stringify(label)});if(!b)throw Error('Missing button');b.click()})()`);await tick();};
  const field = async (section:string,label:string,value:number) => {
    await page.evaluate(`(()=>{const s=[...document.querySelectorAll('.inspector-scroll section')].find(s=>s.querySelector('h3')?.textContent===${JSON.stringify(section)} || s.classList.contains(${JSON.stringify(section)}));const input=[...s.querySelectorAll('label')].find(l=>l.querySelector('span')?.textContent===${JSON.stringify(label)}).querySelector('input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${value});input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));input.dispatchEvent(new FocusEvent('focusout',{bubbles:true}));})()`); await tick();
  };
  const read = () => page.evaluate('window.editor.current.document');
  await wait('!!window.editor?.current');
  assert.deepEqual(await read(),fixture,'Legacy load is byte-for-byte unchanged.');
  await page.evaluate('{document.querySelector(".timeline-layer-select").click();const d=document.querySelector(".timeline-disclosure:not(:disabled)");if(d?.getAttribute("aria-expanded")==="false")d.click()}');await tick();
  assert.match(await page.evaluate('document.querySelector(".inspector-scroll").textContent'),/partly or wholly dormant/);
  await page.evaluate('document.querySelector(".property-transition").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');await tick();
  const tap=await page.evaluate('(()=>{const r=document.querySelector(".property-transition").getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()');
  await page._client().send('Input.dispatchMouseEvent',{type:'mousePressed',x:tap.x,y:tap.y,button:'left',clickCount:1});
  await page._client().send('Input.dispatchMouseEvent',{type:'mouseMoved',x:tap.x+0.1,y:tap.y,button:'left',buttons:1});
  await page._client().send('Input.dispatchMouseEvent',{type:'mouseReleased',x:tap.x+0.1,y:tap.y,button:'left',clickCount:1});await tick();
  assert.deepEqual(await read(),fixture,'Selecting a dormant transition with sub-frame pointer jitter does not author it.');
  // Retiming a dormant transition (frames 5–25, active 10–20) extends the active range to contain it. Fields are in frames (30 fps).
  await field('transition-editor','Start frame',3);
  let doc = await read(); assert.equal(doc.elements[0].inFrame,3);assert.equal(doc.elements[0].outFrame,26);
  await click('Undo'); assert.deepEqual(await read(),fixture);
  await click('Redo'); assert.equal((await read()).elements[0].inFrame,3);
  await field('transition-editor','End frame',30);assert.equal((await read()).elements[0].outFrame,31);
  await field('Active range','From',0.4);await field('Active range','Until',0.5);
  doc=await read();assert.deepEqual([doc.elements[0].inFrame,doc.elements[0].outFrame],[12,15]);assert.equal(doc.elements[0].tracks[0].segments[0].end,30);
  assert.ok(await page.evaluate('document.querySelector(".property-transition").classList.contains("is-dormant")'));
  const screenshot = async (name:string) => {const shot=await page._client().send('Page.captureScreenshot',{format:'png'});await mkdir('.cache/editor-geometry',{recursive:true});await writeFile(`.cache/editor-geometry/${name}.png`,Buffer.from(shot.value.data,'base64'));return shot.value.data;};
  const pixel = async (frame:number) => {
    await page.evaluate(`window.editor.current.seek(${frame})`);await tick();const png=await screenshot('active-range-'+frame);
    return page.evaluate(`(async()=>{const el=document.querySelector('.preview-aspect');const rect=el.getBoundingClientRect();const image=new Image();image.src='data:image/png;base64,${png}';await image.decode();const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);return [...ctx.getImageData(Math.round(rect.left+140/320*rect.width),Math.round(rect.top+80/180*rect.height),1,1).data].slice(0,3)})()`);
  };
  assert.deepEqual(await pixel(11),[0,0,0]);
  const active=await pixel(13);assert.ok(active[0]>50&&Math.abs(active[0]-active[1])<2,'Opacity is rendered within active range.');
  assert.deepEqual(await pixel(15),[0,0,0]);
  await field('Active range','Until',0.43);assert.equal((await read()).elements[0].outFrame,13);
  assert.equal(await page.evaluate('[...document.querySelectorAll(".inspector-scroll section")].find(s=>s.querySelector("h3")?.textContent==="Active range").querySelectorAll("input")[1].value'),'0.43');
  assert.ok((await pixel(12))[0]>50);assert.deepEqual(await pixel(13),[0,0,0]);await click('Undo');
  await click('Undo');await click('Undo');assert.equal((await read()).elements[0].outFrame,31);
  // Real pointer retiming extends the range and stays one undo transaction.
  await page.evaluate('document.querySelector(".property-transition").scrollIntoView({block:"center",inline:"center"})');await tick();
  const r=await page.evaluate('(()=>{const s=document.querySelector(".property-transition").getBoundingClientRect();const t=document.querySelector(".property-lane").getBoundingClientRect();return{x:s.x+s.width/2,y:s.y+s.height/2,delta:t.width/60*5}})()');
  await page._client().send('Input.dispatchMouseEvent',{type:'mousePressed',x:r.x,y:r.y,button:'left',clickCount:1});
  await page._client().send('Input.dispatchMouseEvent',{type:'mouseMoved',x:r.x+r.delta,y:r.y,button:'left',buttons:1});
  await page._client().send('Input.dispatchMouseEvent',{type:'mouseReleased',x:r.x+r.delta,y:r.y,button:'left',clickCount:1});await tick();
  assert.equal((await read()).elements[0].outFrame,36);
  await click('Undo');assert.equal((await read()).elements[0].outFrame,31);
  await click('Redo');assert.equal((await read()).elements[0].outFrame,36);
  // Legacy tracks outside the composition must reject edits without crashing history.
  const future=structuredClone(fixture);future.elements[0].tracks[0].segments[0].start=70;future.elements[0].tracks[0].segments[0].end=80;
  await page.evaluate(`window.load(${JSON.stringify(future)})`);await tick();
  await page.evaluate('{document.querySelector(".timeline-layer-select").click();const d=document.querySelector(".timeline-disclosure:not(:disabled)");if(d?.getAttribute("aria-expanded")==="false")d.click()}');await tick();
  await page.evaluate('document.querySelector(".property-transition").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');await tick();
  await field('transition-editor','To',50);
  assert.ok(await page.evaluate('!!document.querySelector(".studio-shell")'),'Rejected legacy transition edit must keep the editor mounted.');
  assert.deepEqual(await read(),future,'Rejected transition edit leaves the document unchanged.');
  assert.match(await page.evaluate('document.querySelector(".transition-editor [role=alert]").textContent'),/outside the composition.*not applied/);
  await field('transition-editor','Start frame',30);
  await field('transition-editor','To',50);
  assert.equal((await read()).elements[0].tracks[0].segments[0].to,0.5,'Retiming into the composition permits value editing.');
  await click('Undo');await click('Undo');assert.deepEqual(await read(),future);
  const past=structuredClone(fixture);past.elements[0].tracks[0].segments[0].start=-80;past.elements[0].tracks[0].segments[0].end=-70;
  await page.evaluate(`window.load(${JSON.stringify(past)})`);await tick();
  await page.evaluate('{document.querySelector(".timeline-layer-select").click();const d=document.querySelector(".timeline-disclosure:not(:disabled)");if(d?.getAttribute("aria-expanded")==="false")d.click()}');await tick();
  await page.evaluate('document.querySelector(".property-transition").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');await tick();
  await page.evaluate(`document.querySelector('.action-menu-trigger[aria-label="Object actions"]').click()`);await tick();await click('Duplicate motion');
  assert.ok(await page.evaluate('!!document.querySelector(".studio-shell")'),'Duplicating a legacy negative-time transition keeps the editor mounted.');
  const copies=(await read()).elements[0].tracks[0].segments;
  assert.equal(copies.length,2);assert.deepEqual(copies[0],past.elements[0].tracks[0].segments[0]);
  assert.deepEqual([copies[1].start,copies[1].end],[0,10],'Duplicate is placed inside the composition.');
  await click('Undo');assert.deepEqual(await read(),past);
  console.log('PASS local editor: dormant load, range extension, shortening, pointer move, undo/redo and render pixels');
  await page.evaluate(`window.load(${JSON.stringify(polygonFixture)})`);await tick();await wait('window.editor.current.document.name === "Polygon fixture"');
  await page.evaluate('document.querySelector("[data-element-id=polygon] .timeline-layer-select").click()');await tick();
  assert.deepEqual(await read(),polygonFixture,'Selecting legacy/source geometry does not rewrite it.');
  const polygonPixel=async(x:number,y:number,name:string)=>{
    const pos=await page.evaluate(`(()=>{const svg=document.querySelector('[data-composition-id=polygon] svg');const p=new DOMPoint(${x},${y}).matrixTransform(svg.getScreenCTM());return {x:p.x,y:p.y}})()`);
    const png=await screenshot(name);
    return page.evaluate(`(async()=>{const image=new Image();image.src='data:image/png;base64,${png}';await image.decode();const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);return [...ctx.getImageData(Math.round(${pos.x}),Math.round(${pos.y}),1,1).data].slice(0,3)})()`);
  };
  assert.deepEqual(await polygonPixel(5,10,'polygon-before'),[255,0,0]);
  await click('Edit points');assert.equal(await page.evaluate('document.querySelectorAll("[data-polygon-point]").length'),4);
  await page.evaluate(`(()=>{const input=document.querySelector('.polygon-point-controls input[aria-label="Point 1 X"]');input.focus();input.select()})()`);
  for(const text of '-0.25') {await page._client().send('Input.insertText',{text});await tick();}
  // Numeric fields commit on Enter or blur (Enter also leaves the field); the typed minus sign and decimal must survive.
  await page._client().send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await page._client().send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await tick();
  assert.equal((await read()).elements[1].points[0].x,-0.25,'Typing a negative decimal preserves the minus sign and intermediate decimal text.');
  await page._client().send('Input.dispatchKeyEvent',{type:'keyDown',key:'z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:2});
  await page._client().send('Input.dispatchKeyEvent',{type:'keyUp',key:'z',code:'KeyZ',windowsVirtualKeyCode:90});await tick();
  assert.equal((await read()).elements[1].points[0].x,0);
  assert.equal(await page.evaluate(`document.querySelector('.polygon-point-controls input[aria-label="Point 1 X"]').value`),'0','The numeric field follows undo.');
  await page._client().send('Input.dispatchKeyEvent',{type:'keyDown',key:'Z',code:'KeyZ',windowsVirtualKeyCode:90,modifiers:10});
  await page._client().send('Input.dispatchKeyEvent',{type:'keyUp',key:'Z',code:'KeyZ',windowsVirtualKeyCode:90});await tick();
  assert.equal((await read()).elements[1].points[0].x,-0.25);
  assert.equal(await page.evaluate(`document.querySelector('.polygon-point-controls input[aria-label="Point 1 X"]').value`),'-0.25','The numeric field follows redo.');
  await click('Undo');assert.deepEqual((await read()).elements[1].points,polygonFixture.elements[1].points);
  await click('Redo');assert.equal((await read()).elements[1].points[0].x,-0.25);await click('Undo');
  const drag=await page.evaluate(`(()=>{const handle=document.querySelector('[data-polygon-point="0"]');const rect=handle.getBoundingClientRect();const m=handle.ownerSVGElement.getScreenCTM();const a=new DOMPoint(0,0).matrixTransform(m);const b=new DOMPoint(20,0).matrixTransform(m);return{x:rect.x+rect.width/2,y:rect.y+rect.height/2,dx:b.x-a.x,dy:b.y-a.y}})()`);
  await page._client().send('Input.dispatchMouseEvent',{type:'mousePressed',x:drag.x,y:drag.y,button:'left',clickCount:1});
  await page._client().send('Input.dispatchMouseEvent',{type:'mouseMoved',x:drag.x+drag.dx,y:drag.y+drag.dy,button:'left',buttons:1});
  await page._client().send('Input.dispatchMouseEvent',{type:'mouseReleased',x:drag.x+drag.dx,y:drag.y+drag.dy,button:'left',clickCount:1});await tick();
  let polygon=(await read()).elements[1];assert.ok(Math.abs(polygon.points[0].x-20)<0.001);assert.ok(Math.abs(polygon.points[0].y)<0.001);
  assert.deepEqual((await read()).elements[0],polygonFixture.elements[0],'Dragging leaves parent transform intact.');
  assert.deepEqual({...polygon,points:polygonFixture.elements[1].points},polygonFixture.elements[1],'Only existing points change.');
  await click('Undo');assert.deepEqual((await read()).elements[1].points,polygonFixture.elements[1].points);
  await click('Redo');assert.ok(Math.abs((await read()).elements[1].points[0].x-20)<0.001);
  await field('Polygon appearance','Point 1 X',15);assert.equal((await read()).elements[1].points[0].x,15);
  await field('Polygon appearance','Point 1 X',150);assert.equal((await read()).elements[1].points[0].x,15);
  assert.match(await page.evaluate('document.querySelector(".polygon-point-controls [role=alert]").textContent'),/not intersect/);
  await page.evaluate('document.querySelector("[data-polygon-point]").focus()');
  await page._client().send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39,modifiers:8});
  await page._client().send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await tick();
  assert.equal((await read()).elements[1].points[0].x,25,'Shift-arrow moves 10 local pixels.');
  await click('Add point after selected');assert.equal((await read()).elements[1].points.length,5);
  await click('Undo');assert.equal((await read()).elements[1].points.length,4);
  await click('Redo');assert.equal((await read()).elements[1].points.length,5);
  const edge=await page.evaluate(`(()=>{const e=document.querySelector('[data-polygon-edge="3"]');const p=new DOMPoint((+e.getAttribute('x1')+ +e.getAttribute('x2'))/2,(+e.getAttribute('y1')+ +e.getAttribute('y2'))/2).matrixTransform(e.ownerSVGElement.getScreenCTM());return{x:p.x,y:p.y}})()`);
  await page._client().send('Input.dispatchMouseEvent',{type:'mousePressed',x:edge.x,y:edge.y,button:'left',clickCount:2});
  await page._client().send('Input.dispatchMouseEvent',{type:'mouseReleased',x:edge.x,y:edge.y,button:'left',clickCount:2});await tick();
  assert.equal((await read()).elements[1].points.length,6,'Double-click deliberately inserts at an edge.');
  await click('Delete point');assert.equal((await read()).elements[1].points.length,5);
  await click('Delete point');assert.equal((await read()).elements[1].points.length,4);
  await page.evaluate('document.querySelectorAll("[data-polygon-point]")[1].focus()');await tick();
  await click('Delete point');assert.equal((await read()).elements[1].points.length,3);
  const triangle=await read();assert.ok(await page.evaluate(`document.querySelector('button[aria-label="Delete point"]').disabled`));
  await page.evaluate('document.querySelector("[data-polygon-point]").focus()');
  await page._client().send('Input.dispatchKeyEvent',{type:'keyDown',key:'Delete',code:'Delete',windowsVirtualKeyCode:46});
  await page._client().send('Input.dispatchKeyEvent',{type:'keyUp',key:'Delete',code:'Delete',windowsVirtualKeyCode:46});await tick();
  assert.deepEqual(await read(),triangle,'Keyboard cannot delete below three points.');
  await click('Undo');assert.equal((await read()).elements[1].points.length,4);
  await click('Done editing points');assert.equal(await page.evaluate('document.querySelectorAll("[data-polygon-point]").length'),0);
  assert.deepEqual(await polygonPixel(5,10,'polygon-after'),[0,0,0],'Edited geometry changes pixels.');
  for (const [label,value] of [['Line join','bevel'],['Line cap','square']]) {
    await page.evaluate(`(()=>{const input=[...document.querySelectorAll('.inspector-scroll label')].find(l=>l.querySelector('span')?.textContent===${JSON.stringify(label)}).querySelector('select');input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('change',{bubbles:true}))})()`);await tick();
  }
  await field('Polygon appearance','Stroke width',3);
  await page.evaluate(`(()=>{const input=[...document.querySelectorAll('.colour-field')].find(l=>l.querySelector('span')?.textContent==='Fill').querySelector('input:not([type=color])');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'#00ff00');input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))})()`);await tick();
  assert.equal((await read()).elements[1].geometryAppearance.fill,'#00ff00');
  assert.equal(await page.evaluate('document.querySelector("[data-composition-id=polygon] polygon").getAttribute("stroke-linejoin")'),'bevel');
  assert.equal((await read()).elements[1].geometryAppearance.lineCap,'square');
  assert.deepEqual(await polygonPixel(80,20,'polygon-appearance'),[0,255,0],'Existing fill controls still render after geometry editing.');
  const tilted=structuredClone(polygonFixture);tilted.elements[0].base.rotationX=35;tilted.elements[1].base.rotationY=20;
  await page.evaluate(`window.load(${JSON.stringify(tilted)})`);await tick();
  await page.evaluate('document.querySelector("[data-element-id=polygon] .timeline-layer-select").click()');await tick();await click('Edit points');
  const centre=()=>page.evaluate('(()=>{const r=document.querySelector("[data-polygon-point]").getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()');
  const projected=await centre();
  await page._client().send('Input.dispatchMouseEvent',{type:'mousePressed',x:projected.x,y:projected.y,button:'left',clickCount:1});
  await page._client().send('Input.dispatchMouseEvent',{type:'mouseMoved',x:projected.x+20,y:projected.y+10,button:'left',buttons:1});
  await page._client().send('Input.dispatchMouseEvent',{type:'mouseReleased',x:projected.x+20,y:projected.y+10,button:'left',clickCount:1});await tick();
  const movedCentre=await centre();assert.ok(Math.abs(movedCentre.x-projected.x-20)<1&&Math.abs(movedCentre.y-projected.y-10)<1,'Perspective drag follows the cursor. '+JSON.stringify({projected,movedCentre}));
  const locked=structuredClone(polygonFixture);locked.elements[1].locked=true;
  await page.evaluate(`window.load(${JSON.stringify(locked)})`);await tick();await page.evaluate('document.querySelector("[data-element-id=polygon] .timeline-layer-select").click()');await tick();
  assert.ok(await page.evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent==="Edit points").disabled'));
  const dormant=structuredClone(polygonFixture);dormant.elements[0].outFrame=1;
  await page.evaluate(`window.load(${JSON.stringify(dormant)})`);await tick();await page.evaluate('window.editor.current.seek(2)');await tick();
  await page.evaluate('document.querySelector("[data-element-id=polygon] .timeline-layer-select").click()');await tick();await click('Edit points');
  assert.equal(await page.evaluate('document.querySelectorAll("[data-polygon-point]").length'),0);
  assert.match(await page.evaluate('document.querySelector(".polygon-point-controls").textContent'),/Numeric editing remains available/);
  await field('Polygon appearance','Point 1 X',20);assert.equal((await read()).elements[1].points[0].x,20);
  console.log('PASS local polygon editor: transformed parent, dragging, numeric/keyboard edits, edge insertion, deletion limits, validation, undo/redo and pixels');
} finally {await browser.close({silent:true});await new Promise<void>(r=>server.close(()=>r()));}
