import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {mediaPreviewPlugin} from './media-preview-source';
import {blankDocument} from '../src/shared/compositionSession';
import {makeBase,makeSpringTransition,makeTextAnimation} from '../src/editor/document';

// Interactive regression harness: run the check through the browser's normal Player.
const fixture={...blankDocument('motion-playback','Motion playback regression'),width:1920,height:1080,duration:210,background:'#10131b',elements:[{
 id:'title',name:'Spring title',kind:'text' as const,parentId:null,visible:true,locked:false,inFrame:0,outFrame:210,
 base:makeBase({x:100,y:300,width:1700,height:300,fontSize:140}),tracks:[{property:'x' as const,segments:[makeSpringTransition('arrival',0,60,-100,100)]}],
 text:'MOTION WITH FEELING',textAppearance:{fontFamily:'Arial',fontWeight:800,lineHeight:1.1,textAlign:'left' as const,color:'#d8fa64',italic:false},
 textAnimation:{...makeTextAnimation(),unit:'character' as const,duration:30,stagger:2},
}]};
const documentPath=process.argv.find(a=>a.startsWith('--document='))?.slice(11);
const showcase=documentPath?JSON.parse(await readFile(documentPath,'utf8')).document:fixture;
const entry=`import React from 'react';import {createRoot} from 'react-dom/client';
import {Player} from '@remotion/player';import {DocumentRenderer} from './src/editor/DocumentRenderer';import {renderStillOnWeb} from '@remotion/web-renderer';
const fixtures={minimal:${JSON.stringify(fixture)},showcase:${JSON.stringify(showcase)}};
function App(){const player=React.useRef(null),root=React.useRef(null),[which,setWhich]=React.useState('minimal'),[result,setResult]=React.useState(null),[running,setRunning]=React.useState(false),[entire,setEntire]=React.useState(false),[still,setStill]=React.useState(null);
const doc=fixtures[which];
async function check(){setResult(null);setRunning(true);player.current.pause();player.current.seekTo(0);await document.fonts.ready;
const samples=[];let last=-1;const start=performance.now();player.current.play();
await new Promise(resolve=>{const inspect=()=>{const clock=player.current.getCurrentFrame();if(clock!==last){last=clock;
const surface=root.current.querySelector('canvas[data-projective-ready]'),text=root.current.querySelector('[data-text-ready]');
// A native frame with no animated text (for example a shutter wipe) has no
// asynchronous surface or text-layout readiness to await.
samples.push({clock,painted:surface?Number(surface.dataset.projectiveFrame??-1):text?Number(text.dataset.textFrame):clock,ready:surface?surface.dataset.projectiveReady:text?text.dataset.textReady:'true'});}
if(clock>=(entire?doc.duration-1:120)||performance.now()-start>(entire?doc.duration/doc.fps*1000+5000:10000)){player.current.pause();resolve();}else requestAnimationFrame(inspect)};requestAnimationFrame(inspect)});
const measured=samples.filter(s=>s.clock>=15),stale=measured.filter(s=>s.clock-s.painted>3||s.ready!=='true');
setResult({status:measured.length>30&&stale.length===0&&samples.at(-1)?.clock>=(entire?doc.duration-1:120)?'PASS':'FAIL',samples:samples.length,staleFrames:stale.length,maxLag:Math.max(0,...measured.map(s=>s.clock-s.painted)),elapsedMs:Math.round(performance.now()-start),firstStale:stale[0],last:samples.at(-1)});setRunning(false)}
async function exportCheck(){setRunning(true);setResult(null);player.current.pause();const frame=player.current.getCurrentFrame();try{const image=await renderStillOnWeb({composition:{id:'motion-check',component:DocumentRenderer,width:doc.width,height:doc.height,fps:doc.fps,durationInFrames:doc.duration,defaultProps:{composition:doc}},inputProps:{composition:doc},frame,licenseKey:'free-license'});const blob=await image.blob({format:'png'});const bitmap=await createImageBitmap(blob);setStill(URL.createObjectURL(blob));setResult({status:bitmap.width===doc.width&&bitmap.height===doc.height?'PNG PASS':'PNG FAIL',frame,width:bitmap.width,height:bitmap.height,bytes:blob.size});bitmap.close()}catch(error){setResult({status:'PNG FAIL',message:String(error)})}finally{setRunning(false)}}
return <main><h1>Live motion preview regression</h1><label>Scenario <select aria-label="Scenario" disabled={running} value={which} onChange={e=>{setWhich(e.target.value);setResult(null)}}><option value="minimal">One animated text element</option><option value="showcase">Original 183-element project</option></select></label>
<label><input aria-label="Entire composition" type="checkbox" disabled={running} checked={entire} onChange={e=>setEntire(e.target.checked)}/>Entire composition</label><button disabled={running} onClick={check}>Run playback check</button><button disabled={running} onClick={exportCheck}>Check PNG export</button><div ref={root} id="preview"><Player key={which} ref={player} component={DocumentRenderer} inputProps={{composition:doc}} durationInFrames={doc.duration} fps={doc.fps} compositionWidth={doc.width} compositionHeight={doc.height} controls style={{width:'100%'}}/></div>
<pre role="status">{running?'RUNNING':result?JSON.stringify(result,null,2):'Ready'}</pre>{still&&<img alt="Exported PNG" src={still} style={{width:'100%'}}/>}</main>}
createRoot(document.getElementById('app')).render(<App/>);`;
const bundle=await build({stdin:{contents:entry,loader:'tsx',resolveDir:process.cwd()},bundle:true,write:false,format:'esm',jsx:'automatic',plugins:[mediaPreviewPlugin],define:{'process.env.NODE_ENV':'"production"'}});
const server=http.createServer((req,res)=>{res.setHeader('Cache-Control','no-store');if(req.url==='/bundle.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].text)}else{res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><head><title>Eddy motion playback check</title><style>body{font:16px Arial;background:#20232a;color:#eee;margin:20px}main{max-width:1100px;margin:auto}button,select{font:inherit;margin:12px;padding:8px}#preview{width:100%;aspect-ratio:16/9}pre{white-space:pre-wrap}</style></head><body><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>')}});
server.listen(4185,'127.0.0.1',()=>console.log('Motion playback check: http://127.0.0.1:4185'));
