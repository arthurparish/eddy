import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function audioFixtures(directory:string) {
  const wav=Buffer.alloc(44+16000*2*2);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
  for(let sample=0;sample<32000;sample++)wav.writeInt16LE(Math.round(Math.sin(sample/16000*2*Math.PI*220)*3000),44+sample*2);
  await writeFile(path.join(directory,'fixture.wav'),wav);
  const run=(args:string[])=>execFileSync(process.env.EDDY_TEST_FFMPEG??'ffmpeg',['-v','error','-y','-i',path.join(directory,'fixture.wav'),...args],{windowsHide:true});
  run(['-c:a','libmp3lame','-b:a','128k','-ar','44100',path.join(directory,'fixture.mp3')]);
  run(['-c:a','aac','-b:a','96k',path.join(directory,'fixture.m4a')]);
  return {wav,mp3:await readFile(path.join(directory,'fixture.mp3')),m4a:await readFile(path.join(directory,'fixture.m4a'))};
}
export const fixtureVoice={id:'fixture_voice',name:'Configured test voice'};
export function speechResponse(mp3:Buffer,text='Fixture') {
  const characters=Array.from(text);
  return {audio_base64:mp3.toString('base64'),alignment:{characters,character_start_times_seconds:characters.map((_,index)=>index/characters.length*1.8),character_end_times_seconds:characters.map((_,index)=>(index+1)/characters.length*1.8)}};
}
export function fakeSpeechEndpoint(mp3:Buffer,mode:()=>string=()=>'',onGenerate?:()=>void) {
  return async(request:Request)=>{
    const url=new URL(request.url);if(url.origin!=='https://api.elevenlabs.io')throw new Error('Unapproved fixture outbound URL');
    if(request.headers.get('xi-api-key')!=='synthetic-server-key')return Response.json({}, {status:401});
    if(url.pathname==='/v1/voices')return Response.json({voices:[{voice_id:fixtureVoice.id,name:fixtureVoice.name}]});
    if(mode()==='quota')return Response.json({detail:'fixture'}, {status:429});
    onGenerate?.();const input=await request.json() as {text:string};return Response.json(speechResponse(mp3,input.text));
  };
}
