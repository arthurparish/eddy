export const AUDIO_BYTE_LIMIT = 32_000_000;
export const AUDIO_MIME_TYPES = ['audio/wav','audio/mpeg','audio/mp4'] as const;
export const normalizeAudioMime = (type: string) => ({'audio/x-wav':'audio/wav','audio/wave':'audio/wav','audio/mp3':'audio/mpeg','audio/x-m4a':'audio/mp4','audio/m4a':'audio/mp4'}[type] ?? type);
export const isAudioType = (type: string) => (AUDIO_MIME_TYPES as readonly string[]).includes(normalizeAudioMime(type));
export type SpeechAlignment = { unit: 'character' | 'word'; items: { text: string; startSeconds: number; endSeconds: number }[] };
export type SpeechProvenance = { provider: string; model: string; voiceId: string; voiceName: string; textSha256: string; generatedAt: string; alignment?: SpeechAlignment; normalizedAlignment?: SpeechAlignment };
export type AudioMetadata = { durationSeconds: number; sha256: string; generation?: SpeechProvenance };
export const ALIGNMENT_BYTE_LIMIT = 512_000;
export function validateProvenance(value: SpeechProvenance | undefined, duration: number) {
  if(value===undefined)return;
  if(!value || typeof value!=='object' || Object.keys(value).some(key=>!['provider','model','voiceId','voiceName','textSha256','generatedAt','alignment','normalizedAlignment'].includes(key)))throw new Error('Invalid speech provenance.');
  for(const key of ['provider','model','voiceId','voiceName'] as const)if(typeof value[key]!=='string' || !value[key] || value[key].length>200)throw new Error('Invalid speech provenance identity.');
  if(!/^[a-f0-9]{64}$/.test(value.textSha256) || typeof value.generatedAt!=='string' || value.generatedAt.length>40 || !Number.isFinite(Date.parse(value.generatedAt)))throw new Error('Invalid speech provenance hash/date.');
  validateAlignment(value.alignment,duration);validateAlignment(value.normalizedAlignment,duration);
}
export function validateAlignment(value: SpeechAlignment | undefined, duration: number) {
  if (value === undefined) return;
  if (!value || Object.keys(value).some(key=>!['unit','items'].includes(key)) || !['character','word'].includes(value.unit) || !Array.isArray(value.items) || value.items.length > 20_000 || new TextEncoder().encode(JSON.stringify(value)).byteLength > ALIGNMENT_BYTE_LIMIT) throw new Error('Invalid or excessive speech alignment.');
  let previous = 0;
  for (const item of value.items) {
    if (!item || Object.keys(item).some(key=>!['text','startSeconds','endSeconds'].includes(key)) || typeof item.text !== 'string' || item.text.length > 200 || !Number.isFinite(item.startSeconds) || !Number.isFinite(item.endSeconds) || item.startSeconds < previous || item.endSeconds < item.startSeconds || item.endSeconds > duration + 0.1) throw new Error('Malformed speech alignment timing.');
    previous = item.startSeconds;
  }
}
export const sha256 = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))].map(value => value.toString(16).padStart(2,'0')).join('');

/** Bounded container parsing, independent of browser/provider-supplied duration. */
export function audioDuration(type: string, bytes: Uint8Array): number {
  type=normalizeAudioMime(type);
  if (!bytes.length || bytes.length > AUDIO_BYTE_LIMIT) throw new Error('Audio must contain 1–32000000 bytes.');
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const text = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset,offset+length));
  let duration = 0;
  if (type === 'audio/wav') {
    if (text(0,4) !== 'RIFF' || text(8,4) !== 'WAVE' || view.getUint32(4,true)+8 > bytes.length) throw new Error('Invalid WAV container.');
    let rate = 0, size = 0;
    for (let offset=12; offset+8<=bytes.length;) {
      const length=view.getUint32(offset+4,true), end=offset+8+length;
      if(end>bytes.length)throw new Error('Truncated WAV chunk.');
      if(text(offset,4)==='fmt ') {
        if(length<16 || ![1,3].includes(view.getUint16(offset+8,true)))throw new Error('WAV supports PCM or IEEE float.');
        const format=view.getUint16(offset+8,true), channels=view.getUint16(offset+10,true), samples=view.getUint32(offset+12,true), bits=view.getUint16(offset+22,true);
        rate=view.getUint32(offset+16,true);
        if(!channels || channels>8 || !(format===1?[8,16,24,32]:[32,64]).includes(bits) || samples<8000 || samples>192000 || view.getUint16(offset+20,true)!==channels*bits/8 || rate!==samples*channels*bits/8)throw new Error('Invalid WAV sample format.');
      }
      if(text(offset,4)==='data')size+=length;
      offset=end+(length%2);
    }
    duration=size/rate;
  } else if (type === 'audio/mpeg') {
    let offset=0, frames=0;
    if(text(0,3)==='ID3') {
      if(bytes.length<10 || [...bytes.subarray(6,10)].some(value=>value>127))throw new Error('Invalid ID3 size.');
      offset=10+((bytes[6]<<21)|(bytes[7]<<14)|(bytes[8]<<7)|bytes[9])+((bytes[5]&16)?10:0);
    }
    while(offset+4<=bytes.length) {
      if(text(offset,3)==='TAG' && bytes.length-offset===128)break;
      const header=view.getUint32(offset), version=(header>>>19)&3, layer=(header>>>17)&3, bit=(header>>>12)&15, sample=(header>>>10)&3;
      if((header>>>21)!==0x7ff || version===1 || layer!==1 || bit===0 || bit===15 || sample===3)throw new Error('MP3 requires valid Layer III frames.');
      const rates=version===3?[44100,48000,32000]:version===2?[22050,24000,16000]:[11025,12000,8000];
      const bitrates=version===3?[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
      const length=Math.floor((version===3?144:72)*bitrates[bit]*1000/rates[sample])+((header>>>9)&1);
      if(offset+length>bytes.length)throw new Error('Truncated MP3 frame.');
      const mono=((header>>>6)&3)===3, sideInfo=version===3?(mono?17:32):(mono?9:17), tag=offset+4+((header>>>16)&1?0:2)+sideInfo;
      // Xing/Info is an indexing frame, excluded from presentation duration.
      const indexFrame=frames===0 && tag+12<=offset+length && ['Xing','Info'].includes(text(tag,4)) && (view.getUint32(tag+4)&1)!==0 && view.getUint32(tag+8)>0;
      if(!indexFrame)duration+=(version===3?1152:576)/rates[sample];
      if(duration>3600)throw new Error('Audio duration exceeds one hour.');
      frames++; offset+=length;
    }
    if(!frames || offset<bytes.length && !(text(offset,3)==='TAG' && bytes.length-offset===128))throw new Error('Invalid MP3 data.');
  } else if(type==='audio/mp4') {
    // M4A: ISO BMFF AAC sample description, one audio track and no video tracks.
    const boxes=(start:number,end:number): {type:string;start:number;end:number}[]=>{
      const result=[];for(let offset=start;offset<end;) {
        if(offset+8>end)throw new Error('Truncated M4A box.');
        const length=view.getUint32(offset);if(length<8 || offset+length>end)throw new Error('Invalid M4A box size.');
        result.push({type:text(offset+4,4),start:offset+8,end:offset+length});offset+=length;
      }return result;
    };
    const top=boxes(0,bytes.length), moov=top.find(box=>box.type==='moov');
    if(!top.some(box=>box.type==='ftyp') || !top.some(box=>box.type==='mdat') || !moov)throw new Error('M4A requires ftyp, moov and mdat.');
    const movie=boxes(moov.start,moov.end), timing=movie.find(box=>box.type==='mvhd');
    if(!timing || bytes[timing.start]!==0 || timing.start+20>timing.end)throw new Error('Unsupported M4A movie duration.');
    const presentationDuration=view.getUint32(timing.start+16)/view.getUint32(timing.start+12);
    let tracks=0;
    for(const track of movie.filter(box=>box.type==='trak')) {
      const mdia=boxes(track.start,track.end).find(box=>box.type==='mdia');if(!mdia)throw new Error('Invalid M4A track.');
      const fields=boxes(mdia.start,mdia.end), handler=fields.find(box=>box.type==='hdlr'), timing=fields.find(box=>box.type==='mdhd');
      if(!handler || handler.start+12>handler.end || text(handler.start+8,4)!=='soun' || !timing)throw new Error('M4A must contain audio tracks only.');
      if(bytes[timing.start]!==0 || timing.start+20>timing.end)throw new Error('Unsupported M4A duration header.');
      duration=view.getUint32(timing.start+16)/view.getUint32(timing.start+12);tracks++;
      const minf=fields.find(box=>box.type==='minf'), stbl=minf && boxes(minf.start,minf.end).find(box=>box.type==='stbl'), stsd=stbl && boxes(stbl.start,stbl.end).find(box=>box.type==='stsd');
      if(!stsd || stsd.start+16>stsd.end || view.getUint32(stsd.start+4)!==1 || text(stsd.start+12,4)!=='mp4a')throw new Error('M4A requires a single AAC sample description.');
    }
    if(tracks!==1)throw new Error('M4A requires one audio track.');
    if(!Number.isFinite(duration) || duration<=0)throw new Error('Invalid M4A track duration.');
    // Movie duration includes edit-list trimming of AAC priming samples.
    duration=presentationDuration;
  } else throw new Error('Supported audio: PCM/float WAV, MP3, AAC M4A. Raw AAC is deferred.');
  if(!Number.isFinite(duration) || duration<=0 || duration>3600)throw new Error('Audio duration must be finite and at most one hour.');
  return duration;
}
