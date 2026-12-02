import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir, writeFile} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { openEddyBrowser } from './eddy-browser.mjs';
import {mediaPreviewPlugin} from './media-preview-source';
import {blankDocument} from '../src/shared/compositionSession';
import {authorTransition, makeBase, makePerspective, makeTransition} from '../src/editor/document';

const output = path.resolve(process.argv.find(arg => arg.startsWith('--output='))?.slice(9) ?? 'C:/dev/Eddy/output/corner-pin-review');
await mkdir(output, {recursive:true});
const effects = !process.argv.includes('--no-effects');
const document = authorTransition({...blankDocument('scrub', 'Synthetic Corner Pin scrub'), width:640, height:480, duration:90, elements:[
  {id:'plane', name:'Plane', kind:'group', parentId:null, visible:true, locked:false, inFrame:0, outFrame:90,
    base:makeBase({x:30,y:30,width:320,height:240}), tracks:[], perspective:makePerspective(320,240),
    effects:effects ? [{id:'paint',type:'blur',enabled:true,radius:1}] : []},
  {id:'child', name:'Child', kind:'shape', parentId:'plane', visible:true, locked:false, inFrame:0, outFrame:90,
    base:makeBase({width:180,height:140}), tracks:[], shapeAppearance:{fill:'#63e6d7',borderColor:'transparent',borderWidth:0,radius:0}},
]}, 'child', 'x', makeTransition('move',0,60,0,100,[0,0,1,1]));
const bundle = await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
import React from 'react';import {createRoot} from 'react-dom/client';import {Player} from '@remotion/player';
import {DocumentRenderer} from './src/editor/DocumentRenderer';
const composition=${JSON.stringify(document)};
function Harness(){const player=React.useRef(null);React.useEffect(()=>{window.seek=frame=>player.current.seekTo(frame);},[]);
return <div id="preview" style={{width:640,height:480,background:'#000'}}><Player ref={player} component={DocumentRenderer} inputProps={{composition}} durationInFrames={90} compositionWidth={640} compositionHeight={480} fps={30} controls={false} style={{width:'100%',height:'100%'}}/></div>;}
createRoot(document.getElementById('root')).render(<Harness/>);`},bundle:true,write:false,format:'iife',jsx:'automatic',plugins:[mediaPreviewPlugin]});
const server = http.createServer((_req,res) => {res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><body style="margin:0;background:#000"><div id="root"></div><script>'+bundle.outputFiles[0].text+'</script></body></html>');});
await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
const browser = await openEddyBrowser({logLevel:'error'});
let result:unknown;
try {
  const page = await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page.setViewport({width:640,height:480,deviceScaleFactor:1});
  await page.goto({url:'http://127.0.0.1:'+(server.address() as {port:number}).port,timeout:30000});
  const canvas = "document.querySelector('#preview [data-eddy-projective] > canvas')";
  const wait = async (expression:string) => {const deadline=Date.now()+12000;while(!await page.evaluate(expression)){assert(Date.now()<deadline,expression);await new Promise(resolve=>setTimeout(resolve,20));}};
  await wait(`${canvas}?.dataset.projectiveReady==='true'`);
  const initialPixel=await page.evaluate(`Array.from(${canvas}.getContext('2d').getImageData(50,70,1,1).data)`);
  result = await page.evaluate(`(async()=>{const samples=[];for(let frame=1;frame<=36;frame++){window.seek(frame);await new Promise(requestAnimationFrame);const canvas=${canvas};samples.push({frame,visible:getComputedStyle(canvas).visibility!=='hidden',ready:canvas.dataset.projectiveReady,paintedFrame:canvas.dataset.projectiveFrame});}return {samples,blankSamples:samples.filter(sample=>!sample.visible).length};})()`);
  await wait(`${canvas}?.dataset.projectiveReady==='true'&&${canvas}.dataset.projectiveFrame==='36'`);
  const recovered = await page.evaluate(`(()=>{const c=${canvas};const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;return {frame:c.dataset.projectiveFrame,visible:getComputedStyle(c).visibility!=='hidden',painted:pixels.some((v,i)=>i%4===3&&v>0)};})()`);
  const finalPixel=await page.evaluate(`Array.from(${canvas}.getContext('2d').getImageData(50,70,1,1).data)`);
  const report = {effects,...result as object,recovered,initialPixel,finalPixel};
  await writeFile(path.join(output,`scrub-${effects?'effects':'plain'}.json`),JSON.stringify(report,null,2));
  console.log(JSON.stringify({effects,blankSamples:(result as any).blankSamples,samples:36,recovered}));
  assert.equal((result as any).blankSamples,0,'Active scrubbing must keep the last completed preview visible');
  assert(recovered.visible && recovered.painted,'Released scrub must show the exact final frame');
  assert.notDeepEqual(finalPixel,initialPixel,'Final pixels must include the animation, not the preserved initial frame');
} finally {
  await browser.close({silent:true});server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
}
