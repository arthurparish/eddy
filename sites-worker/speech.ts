import { ALIGNMENT_BYTE_LIMIT, audioDuration, sha256, validateAlignment, type SpeechAlignment, type SpeechProvenance } from '../src/shared/audio';
import { ProjectStore, StoreError } from './projectStore';

export const SPEECH_TEXT_LIMIT = 5000;
export const GENERATED_AUDIO_BYTE_LIMIT = 8_000_000;
export type SpeechVoice = { id: string; name: string };
export type SpeechRequest = { text: string; voiceId: string };
export interface SpeechProvider {
  id: string;
  model: string;
  listVoices(): Promise<SpeechVoice[]>;
  synthesize(request: SpeechRequest): Promise<{ bytes: Uint8Array; mimeType: string; durationSeconds: number; voice: SpeechVoice; alignment?: SpeechAlignment; normalizedAlignment?: SpeechAlignment }>;
}
export type SpeechEnv = { ELEVENLABS_API_KEY?: string; ELEVENLABS_MODEL_ID?: string; ELEVENLABS_VOICES?: string };

export class ElevenLabsProvider implements SpeechProvider {
  readonly id = 'elevenlabs';
  readonly model: string;
  constructor(private env: SpeechEnv, private transport: typeof fetch = (...args) => fetch(...args), private timeoutMs = 60_000) {
    this.model = env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2';
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(this.model)) throw new StoreError(503,'Invalid speech model configuration.');
  }
  private async json(path: string, init: RequestInit = {}, limit = GENERATED_AUDIO_BYTE_LIMIT*4/3 + 2*ALIGNMENT_BYTE_LIMIT + 1000) {
    if (!this.env.ELEVENLABS_API_KEY) throw new StoreError(503,'ElevenLabs is not configured.');
    try {
      const signal = AbortSignal.timeout(this.timeoutMs);
      const response = await this.transport('https://api.elevenlabs.io/v1/'+path,{...init,redirect:'manual',signal,headers:{'xi-api-key':this.env.ELEVENLABS_API_KEY,'Content-Type':'application/json',Accept:'application/json'}});
      if (!response.ok) { await response.body?.cancel(); throw new StoreError(response.status===429?429:502,response.status===429?'Speech provider quota or rate limit reached.':`Speech provider failed (${response.status}).`); }
      if (!response.body || !response.headers.get('content-type')?.includes('application/json')) throw new StoreError(502,'Malformed speech provider response.');
      const reader=response.body.getReader(), chunks:Uint8Array[]=[];let size=0;
      const cancel=()=>{void reader.cancel().catch(()=>{});};signal.addEventListener('abort',cancel);
      try { while(true) {signal.throwIfAborted();const next=await reader.read();if(next.done)break;size+=next.value.length;if(size>limit){await reader.cancel();throw new StoreError(502,'Speech provider response exceeds the size limit.');}chunks.push(next.value);}signal.throwIfAborted(); }
      finally { signal.removeEventListener('abort',cancel); reader.releaseLock(); }
      const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch(error) {
      if(error instanceof StoreError)throw error;
      if(error instanceof Error && ['TimeoutError','AbortError'].includes(error.name))throw new StoreError(504,'Speech provider timed out.');
      // Provider messages/URLs may contain secrets; expose only fixed errors.
      throw new StoreError(502,'Malformed or unavailable speech provider response.');
    }
  }
  async listVoices(): Promise<SpeechVoice[]> {
    if(this.env.ELEVENLABS_VOICES) {
      try {const voices=JSON.parse(this.env.ELEVENLABS_VOICES);return this.voices(voices);}catch{throw new StoreError(503,'Invalid configured speech voices.');}
    }
    const value=await this.json('voices',{},512_000);
    if(!Array.isArray(value?.voices))throw new StoreError(502,'Malformed speech voice list.');
    return this.voices(value.voices.map((voice:any)=>({id:voice.voice_id,name:voice.name})));
  }
  private voices(value: unknown): SpeechVoice[] {
    if(!Array.isArray(value) || !value.length || value.length>500 || value.some(voice=>!voice || typeof voice.id!=='string' || !/^[A-Za-z0-9_-]{1,100}$/.test(voice.id) || typeof voice.name!=='string' || !voice.name.trim() || voice.name.length>200) || new Set(value.map(voice=>voice.id)).size!==value.length)throw new StoreError(502,'Malformed speech voice list.');
    return value.map(({id,name})=>({id,name}));
  }
  async synthesize(request: SpeechRequest) {
    validateSpeechRequest(request);
    const voice=(await this.listVoices()).find(voice=>voice.id===request.voiceId);
    if(!voice)throw new StoreError(400,'Choose an available speech voice.');
    const value=await this.json(`text-to-speech/${encodeURIComponent(voice.id)}/with-timestamps?output_format=mp3_44100_128`,{method:'POST',body:JSON.stringify({text:request.text,model_id:this.model})});
    try {
      if(typeof value?.audio_base64!=='string' || !value.audio_base64 || value.audio_base64.length>4*Math.ceil(GENERATED_AUDIO_BYTE_LIMIT/3) || value.audio_base64.length%4!==0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.audio_base64))throw new Error('Invalid bytes.');
      const bytes=Uint8Array.from(atob(value.audio_base64),character=>character.charCodeAt(0));
      const durationSeconds=audioDuration('audio/mpeg',bytes);
      const alignment=this.alignment(value.alignment,durationSeconds), normalizedAlignment=this.alignment(value.normalized_alignment,durationSeconds);
      return {bytes,mimeType:'audio/mpeg',durationSeconds,voice,alignment,normalizedAlignment};
    }catch{throw new StoreError(502,'Malformed speech audio or alignment.');}
  }
  private alignment(value:any,duration:number): SpeechAlignment | undefined {
    if(value===undefined || value===null)return undefined;
    if(new TextEncoder().encode(JSON.stringify(value)).byteLength>ALIGNMENT_BYTE_LIMIT || !Array.isArray(value.characters) || !Array.isArray(value.character_start_times_seconds) || !Array.isArray(value.character_end_times_seconds) || value.characters.length!==value.character_start_times_seconds.length || value.characters.length!==value.character_end_times_seconds.length)throw new Error('Malformed alignment.');
    const result:SpeechAlignment={unit:'character',items:value.characters.map((text:string,index:number)=>({text,startSeconds:value.character_start_times_seconds[index],endSeconds:value.character_end_times_seconds[index]}))};
    validateAlignment(result,duration);return result;
  }
}
export function validateSpeechRequest(request: SpeechRequest) {
  if(!request || typeof request.text!=='string' || !request.text.trim() || request.text.length>SPEECH_TEXT_LIMIT || typeof request.voiceId!=='string' || !/^[A-Za-z0-9_-]{1,100}$/.test(request.voiceId))throw new StoreError(400,'Speech requires 1–5000 text characters and an available voice ID.');
}
export function speechProvider(env: SpeechEnv, id: string): SpeechProvider {
  if(id!=='elevenlabs' || !env.ELEVENLABS_API_KEY)throw new StoreError(503,'Speech provider is not configured.');
  return new ElevenLabsProvider(env);
}
export async function speechProviders(env: SpeechEnv) {
  if(!env.ELEVENLABS_API_KEY)return [];
  const provider=speechProvider(env,'elevenlabs');
  return [{id:provider.id,model:provider.model,voices:await provider.listVoices(),textLimit:SPEECH_TEXT_LIMIT}];
}
/** No document mutation: the caller may link only this accepted durable Media result. */
export async function generateSpeech(store: ProjectStore, projectId: string, provider: SpeechProvider, request: SpeechRequest, authorize: () => Promise<void> = async()=>{}) {
  validateSpeechRequest(request);await store.project(projectId);
  const result=await provider.synthesize(request);
  if(result.bytes.byteLength>GENERATED_AUDIO_BYTE_LIMIT)throw new StoreError(502,'Generated audio exceeds 8 MB.');
  const durationSeconds=audioDuration(result.mimeType,result.bytes);
  if(Math.abs(durationSeconds-result.durationSeconds)>0.1)throw new StoreError(502,'Speech duration does not match the audio.');
  validateAlignment(result.alignment,durationSeconds);validateAlignment(result.normalizedAlignment,durationSeconds);
  const generation:SpeechProvenance={provider:provider.id,model:provider.model,voiceId:result.voice.id,voiceName:result.voice.name,textSha256:await sha256(new TextEncoder().encode(request.text)),generatedAt:new Date().toISOString(),alignment:result.alignment,normalizedAlignment:result.normalizedAlignment};
  await authorize();
  const extension=result.mimeType==='audio/wav'?'wav':result.mimeType==='audio/mp4'?'m4a':'mp3';
  return store.putAsset(projectId,`speech-${crypto.randomUUID()}.${extension}`,result.mimeType,result.bytes.slice().buffer as ArrayBuffer,generation);
}
