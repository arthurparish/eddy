import { writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { makeBase, type CompositionDocument } from '../src/editor/document';
import { syntheticDocument } from '../tests/synthetic';

export const ffmpeg = process.env.EDDY_TEST_FFMPEG ?? 'ffmpeg';
export const exec = promisify(execFile);
export async function videoFixture(root: string) {
  const frames = Buffer.alloc(64 * 36 * 3 * 90);
  for (let frame = 0; frame < 90; frame++) for (let pixel = 0; pixel < 64 * 36; pixel++) frames[(frame * 64 * 36 + pixel) * 3 + Math.floor(frame / 30)] = 255;
  const raw = path.join(root, 'source.rgb'), output = path.join(root, 'source.mp4');
  await writeFile(raw, frames);
  await exec(ffmpeg, ['-y','-f','rawvideo','-pix_fmt','rgb24','-s','64x36','-r','30','-i',raw,'-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',output], { windowsHide: true });
  return output;
}
export function videoDocument(id: string, src: string): CompositionDocument {
  const doc = syntheticDocument(id);
  return { ...doc, elements: [{id:'clip',name:'Video',kind:'video',parentId:null,visible:true,locked:false,inFrame:5,outFrame:40,base:makeBase({width:320,height:180}),tracks:[],videoAppearance:{src,fit:'cover',sourceStartFrame:15,radius:0}}, ...doc.elements,
    {id:'overlay-shape',name:'Shape overlay',kind:'shape',parentId:null,visible:true,locked:false,inFrame:0,outFrame:45,base:makeBase({x:120,y:140,width:90,height:15}),tracks:[],shapeAppearance:{fill:'#ffffff',borderColor:'#ffffff',borderWidth:0,radius:3}},
  ] };
}
