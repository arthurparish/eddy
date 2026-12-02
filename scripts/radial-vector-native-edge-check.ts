import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { openEddyBrowser } from './eddy-browser.mjs';
import {exec,ffmpeg} from './video-fixture';

// Independent CSS/SVG and Canvas primitives; no Eddy renderer, exporter or alpha generator.
const option=(name:string)=>process.argv.find(a=>a.startsWith('--'+name+'='))?.slice(name.length+3);
const output=path.resolve(option('output')??'.cache/radial-vector-native'),stress=path.resolve(option('stress')??'.cache/radial-vector');
const id='integrated-affine-path-radial';
const fixture=JSON.parse(await readFile(path.join(stress,id,'fixture.json'),'utf8'));
await mkdir(output,{recursive:true});
const html=`<html><style>body{margin:0;background:transparent}*{box-sizing:border-box}</style><body><div id="root"></div><script>
window.control=async(doc,quality='low')=>{
  const e=doc.elements[0],b=e.base,m=e.mask,a=e.geometryAppearance;
  const mask=document.createElement('canvas');mask.width=b.width;mask.height=b.height;
  const alpha=mask.getContext('2d'),pixels=alpha.createImageData(b.width,b.height);
  const angle=m.angle*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle);
  const sample=(x,y)=>{const dx=x-m.x,dy=y-m.y,d=Math.hypot((dx*c+dy*s)/m.radiusX,(-dx*s+dy*c)/m.radiusY),coverage=m.softness?Math.max(0,Math.min(1,(1-d)/m.softness)):Number(d<=1);return 1-m.strength*(m.inverted?coverage:1-coverage);};
  for(let y=0;y<b.height;y++)for(let x=0;x<b.width;x++){
    const o=(y*b.width+x)*4;pixels.data[o]=pixels.data[o+1]=pixels.data[o+2]=255;
    pixels.data[o+3]=Math.round((sample(x+.25,y+.25)+sample(x+.75,y+.25)+sample(x+.25,y+.75)+sample(x+.75,y+.75))*255/4);
  }
  alpha.putImageData(pixels,0,0);const url=mask.toDataURL('image/png');
  const data=e.segments.map(s=>s.type==='close'?'Z':s.type==='cubic'?'C '+[s.c1x,s.c1y,s.c2x,s.c2y,s.x,s.y].join(' '):(s.type==='move'?'M ':'L ')+s.x+' '+s.y).join(' ');
  const node=document.createElement('div');node.style.cssText='position:absolute;transform-origin:50% 50%;transform-style:flat;backface-visibility:hidden';
  Object.assign(node.style,{left:b.x+'px',top:b.y+'px',width:b.width+'px',height:b.height+'px',transform:'translateY(0px) rotateZ('+b.rotation+'deg) skew('+b.skewX+'deg,'+b.skewY+'deg) scale('+b.scaleX+','+b.scaleY+')',maskImage:'url("'+url+'")',maskSize:'100% 100%',maskRepeat:'no-repeat'});
  const pad=Math.ceil(a.strokeWidth/2*(a.lineJoin==='miter'?4:1));
  node.innerHTML='<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+[-pad,-pad,b.width+2*pad,b.height+2*pad].join(' ')+'" width="'+(b.width+2*pad)+'" height="'+(b.height+2*pad)+'" preserveAspectRatio="none" style="display:block;margin-left:'+(-pad)+'px;margin-top:'+(-pad)+'px;overflow:visible"><path d="'+data+'" fill="'+a.fill+'" stroke="'+a.stroke+'" stroke-width="'+a.strokeWidth+'" stroke-linejoin="'+a.lineJoin+'" stroke-linecap="'+a.lineCap+'" vector-effect="non-scaling-stroke"/></svg>';
  document.getElementById('root').replaceChildren(node);
  const local=new OffscreenCanvas(b.width,b.height),paint=local.getContext('2d'),geometry=new Path2D(data);
  paint.fillStyle=a.fill;paint.fill(geometry,e.fillRule||'nonzero');paint.strokeStyle=a.stroke;paint.lineWidth=a.strokeWidth;paint.lineJoin=a.lineJoin;paint.lineCap=a.lineCap;paint.miterLimit=4;paint.stroke(geometry);
  paint.globalCompositeOperation='destination-in';paint.drawImage(mask,0,0);
  const canvas=new OffscreenCanvas(doc.width,doc.height),context=canvas.getContext('2d');context.imageSmoothingEnabled=quality!=='nearest';if(quality!=='nearest')context.imageSmoothingQuality=quality;
  const matrix=new DOMMatrix().translate(b.x+b.width/2,b.y+b.height/2).rotate(b.rotation).multiply(new DOMMatrix([1,Math.tan(b.skewY*Math.PI/180),Math.tan(b.skewX*Math.PI/180),1,0,0])).scale(b.scaleX,b.scaleY).translate(-b.width/2,-b.height/2);
  context.setTransform(matrix);context.drawImage(local,0,0);
  return Array.from(new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer()));
};</script></body></html>`;
const server=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end(html);});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
const browser=await openEddyBrowser({logLevel:'error'});
const pixels=async(file:string)=>(await exec(ffmpeg,['-v','error','-i',file,'-frames:v','1','-f','rawvideo','-pix_fmt','rgba','-'],{encoding:'buffer',maxBuffer:1_000_000,windowsHide:true})).stdout as Buffer;
const difference=(a:Buffer,b:Buffer)=>{
  const alpha:number[]=[],rgb:number[]=[];
  for(let i=0;i<a.length;i+=4){alpha.push(Math.abs(a[i+3]-b[i+3]));for(let c=0;c<3;c++)rgb.push(Math.abs(a[i+c]*a[i+3]/255-b[i+c]*b[i+3]/255));}
  const stats=(v:number[])=>{v.sort((a,b)=>a-b);return {mean:v.reduce((a,b)=>a+b,0)/v.length,p99:v[Math.floor(v.length*.99)],max:v.at(-1)!};};
  return {alpha:stats(alpha),rgb:stats(rgb)};
};
const tight=(d:ReturnType<typeof difference>)=>[d.alpha,d.rgb].every(v=>v.mean<=.75&&v.p99<=4&&v.max<=8);
try{
  const page=await browser.newPage({context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
  await page.setViewport({width:640,height:480,deviceScaleFactor:1});
  await page._client().send('Emulation.setDefaultBackgroundColorOverride',{color:{r:0,g:0,b:0,a:0}});
  await page.goto({url:'http://127.0.0.1:'+(server.address() as {port:number}).port,timeout:20000});
  const variants:Record<string,ReturnType<typeof difference>>={};
  let native:Buffer|undefined,canvas:Buffer|undefined;
  for(const quality of ['low','medium','high','nearest']){
    const bytes=await page.evaluate('window.control('+JSON.stringify(fixture.document)+','+JSON.stringify(quality)+')');
    const file=path.join(output,quality+'-canvas.png');await writeFile(file,Uint8Array.from(bytes));
    if(!native){await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');const shot=await page._client().send('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:320,height:240,scale:1}});await writeFile(path.join(output,'native-css.png'),Buffer.from(shot.value.data,'base64'));native=await pixels(path.join(output,'native-css.png'));}
    const rendered=await pixels(file);if(quality==='low')canvas=rendered;
    variants[quality]=difference(native,rendered);assert.ok(!tight(variants[quality]),quality+' reproduces raw mismatch without Eddy code');
  }
  const preview=await pixels(path.join(stress,id,'preview-4-alpha.png')),still=await pixels(path.join(stress,id,'still-4-alpha.png'));
  const domVsPreview=difference(native!,preview),canvasVsExport=difference(canvas!,still);
  assert.ok(tight(domVsPreview),'Independent native CSS/SVG reproduces Eddy preview');
  assert.ok(tight(canvasVsExport),'Independent local Canvas reproduces Eddy export');
  await writeFile(path.join(output,'native-edge-controls.json'),JSON.stringify({status:'PASS independent ownership controls',rawQualification:'FAIL',id,owner:'Browser CSS affine masked-vector texture coverage versus Canvas2D',eddyCodeImported:false,domVsPreview,canvasVsExport,smoothingControls:variants,thresholds:{mean:.75,p99:4,max:8},userAgent:await page.evaluate('navigator.userAgent')},null,2));
  console.log('PASS independent native CSS/SVG and Canvas reproduce radial/shear residual; raw lossless failure retained');
}finally{await browser.close({silent:true});server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
