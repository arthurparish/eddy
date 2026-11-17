import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { openBrowser } from '@remotion/renderer';
import { exec, ffmpeg } from './video-fixture';

// Independent browser primitives: no Eddy renderer, exporter, mask parser or dependency transform.
const root = path.resolve(process.argv.find(arg => arg.startsWith('--output='))?.slice(9) ?? '.cache/mask-native-edges');
const stress = path.resolve(process.argv.find(arg => arg.startsWith('--stress='))?.slice(9) ?? '.cache/mask-composition-stress');
await mkdir(root, { recursive: true });
const html = `<html><style>body{margin:0;background:transparent}*{box-sizing:border-box}</style><body><div id="root"></div><script>
window.control=(doc,quality='low')=>{
  const root=document.getElementById('root');root.replaceChildren();const nodes=new Map();
  for(const e of doc.elements){const b=e.base,node=document.createElement('div');node.style.cssText='position:absolute;transform-origin:50% 50%;transform-style:flat';
    Object.assign(node.style,{left:b.x+'px',top:b.y+'px',width:b.width+'px',height:b.height+'px',transform:'rotate('+b.rotation+'deg) skew('+b.skewX+'deg,'+b.skewY+'deg) scale('+b.scaleX+','+b.scaleY+')'});
    if(e.kind==='shape'){Object.assign(node.style,{background:'white',maskImage:e.shapeAppearance.maskImage,maskSize:'100% 100%',maskRepeat:'no-repeat',backfaceVisibility:'hidden'});}
    else if(!e.parentId)node.style.isolation='isolate';
    nodes.set(e.id,node);(e.parentId?nodes.get(e.parentId):root).append(node);
  }
  const target=doc.elements.find(e=>e.kind==='shape'),b=target.base;
  const local=new OffscreenCanvas(b.width,b.height),paint=local.getContext('2d');paint.fillStyle='white';paint.fillRect(0,0,b.width,b.height);
  const vertical=target.shapeAppearance.maskImage.includes('to bottom'),inverse=target.shapeAppearance.maskImage.includes('transparent 0%');
  const gradient=paint.createLinearGradient(0,0,vertical?0:b.width,vertical?b.height:0);
  gradient.addColorStop(0,inverse?'transparent':'black');gradient.addColorStop(1,inverse?'black':'transparent');
  paint.globalCompositeOperation='destination-in';paint.fillStyle=gradient;paint.fillRect(0,0,b.width,b.height);
  let matrix=new DOMMatrix(),element=target;
  while(element){const b=element.base;const transform=new DOMMatrix().translate(b.x+b.width/2,b.y+b.height/2).rotate(b.rotation)
    .multiply(new DOMMatrix([1,Math.tan(b.skewY*Math.PI/180),Math.tan(b.skewX*Math.PI/180),1,0,0])).scale(b.scaleX,b.scaleY).translate(-b.width/2,-b.height/2);
    matrix=transform.multiply(matrix);element=doc.elements.find(e=>e.id===element.parentId);}
  const canvas=new OffscreenCanvas(320,240),context=canvas.getContext('2d');context.imageSmoothingEnabled=quality!=='nearest';if(quality!=='nearest')context.imageSmoothingQuality=quality;context.setTransform(matrix);context.drawImage(local,0,0);
  return canvas.convertToBlob({type:'image/png'}).then(b=>b.arrayBuffer()).then(b=>Array.from(new Uint8Array(b)));
};</script></body></html>`;
const server = http.createServer((_req,res) => { res.setHeader('Content-Type','text/html'); res.end(html); });
await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
const browser = await openBrowser('chrome', { logLevel: 'error' });
const pixels = async (file: string) => (await exec(ffmpeg,['-v','error','-i',file,'-frames:v','1','-f','rawvideo','-pix_fmt','rgba','-'],{ encoding:'buffer',maxBuffer:1_000_000,windowsHide:true })).stdout as Buffer;
const difference = (a: Buffer,b: Buffer) => {
  const alpha:number[]=[],rgb:number[]=[];
  for(let i=0;i<a.length;i+=4){alpha.push(Math.abs(a[i+3]-b[i+3]));for(let c=0;c<3;c++)rgb.push(Math.abs(a[i+c]*a[i+3]/255-b[i+c]*b[i+3]/255));}
  const stats=(values:number[])=>{values.sort((a,b)=>a-b);return {mean:values.reduce((a,b)=>a+b,0)/values.length,p99:values[Math.floor(values.length*.99)],max:values.at(-1)!};};
  return {alpha:stats(alpha),rgb:stats(rgb)};
};
const tight = (result: ReturnType<typeof difference>) => [result.alpha,result.rgb].every(d=>d.mean<=.75&&d.p99<=4&&d.max<=8);
const results:unknown[]=[];
try {
  const page = await browser.newPage({ context:()=>null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{} });
  await page.setViewport({width:640,height:480,deviceScaleFactor:1});
  await page._client().send('Emulation.setDefaultBackgroundColorOverride',{color:{r:0,g:0,b:0,a:0}});
  await page.goto({url:`http://127.0.0.1:${(server.address() as {port:number}).port}`,timeout:20000});
  for(const id of ['mask-nested-rotate','mask-skew-inverse']) {
    const fixture=JSON.parse(await readFile(path.join(stress,id,'fixture.json'),'utf8'));
    const canvasFile=path.join(root,id+'-canvas.png'),domFile=path.join(root,id+'-dom.png');
    const bytes=await page.evaluate(`window.control(${JSON.stringify(fixture.document)})`);await writeFile(canvasFile,Uint8Array.from(bytes));
    await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const screenshot=await page._client().send('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:320,height:240,scale:1}});
    await writeFile(domFile,Buffer.from(screenshot.value.data,'base64'));
    const [dom,canvas,preview,still]=await Promise.all([pixels(domFile),pixels(canvasFile),pixels(path.join(stress,id,'preview-4-alpha.png')),pixels(path.join(stress,id,'still-4-alpha.png'))]);
    const domVsPreview=difference(dom,preview),canvasVsExport=difference(canvas,still),nativePrimitiveDifference=difference(dom,canvas);
    assert.ok(tight(domVsPreview),`${id}: raw browser DOM reproduces Eddy preview`);
    assert.ok(tight(canvasVsExport),`${id}: standalone Canvas2D reproduces exporter`);
    assert.ok(!tight(nativePrimitiveDifference),`${id}: same raw edge failure without any Eddy code`);
    const smoothingControls:Record<string,unknown>={low:nativePrimitiveDifference};
    for(const quality of ['medium','high','nearest']) {
      const file=path.join(root,id+'-'+quality+'.png');
      const variant=await page.evaluate(`window.control(${JSON.stringify(fixture.document)},${JSON.stringify(quality)})`);
      await writeFile(file,Uint8Array.from(variant));const error=difference(dom,await pixels(file));smoothingControls[quality]=error;
      assert.ok(!tight(error),`${id}: ${quality} smoothing does not meet the unchanged raw gate`);
      await rm(file);
    }
    const sample=JSON.parse(await readFile(path.join(stress,id,'metrics.json'),'utf8')).samples[0];
    const {inverse:[a,b,c,d,e,f],width,height}=sample.maskSpace;let interiorMax=0,edgePixels=0;
    for(let y=0;y<240;y++)for(let x=0;x<320;x++){
      const u=a*(x+.5)+c*(y+.5)+e,v=b*(x+.5)+d*(y+.5)+f;
      const distance=Math.min(Math.min(Math.abs(u),Math.abs(u-width))/Math.hypot(a,c),Math.min(Math.abs(v),Math.abs(v-height))/Math.hypot(b,d));
      const error=Math.abs(dom[(y*320+x)*4+3]-canvas[(y*320+x)*4+3]);
      if(distance>2)interiorMax=Math.max(interiorMax,error);else if(error>8)edgePixels++;
    }
    assert.ok(interiorMax<=2,`${id}: differences stay at transformed local edges`);
    results.push({id,owner:'Browser CSS compositor versus Canvas2D affine texture-edge coverage',rawQualification:'FAIL',
      domVsPreview,canvasVsExport,nativePrimitiveDifference,smoothingControls,interiorMax,edgePixels,eddyCodeImported:false});
  }
  await writeFile(path.join(root,'native-edge-controls.json'),JSON.stringify({status:'PASS independent ownership controls',thresholds:{mean:.75,p99:4,max:8},userAgent:await page.evaluate('navigator.userAgent'),results},null,2));
  console.log('PASS independent CSS/Canvas controls reproduce both edge residuals without Eddy renderer/exporter code; raw stress gates remain FAIL');
} finally { await browser.close({silent:true});await new Promise<void>(resolve=>server.close(()=>resolve())); }
