import { AUDIO_BYTE_LIMIT, isAudioType, normalizeAudioMime } from './audio';

export const assetLimit = (type: string) => type === 'video/mp4' ? 100_000_000 : isAudioType(type) ? AUDIO_BYTE_LIMIT : 10_000_000;
export function validateAsset(type: string, bytes: Uint8Array) {
  type=normalizeAudioMime(type);
  if (!bytes.length || bytes.length > assetLimit(type)) throw new Error('Images: 10 MB; MP4: 100 MB; audio: 32 MB.');
  const text = (a: number, b: number) => new TextDecoder().decode(bytes.slice(a, b));
  const valid = type === 'image/png' && bytes[0] === 137 && text(1, 4) === 'PNG'
    || type === 'image/jpeg' && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    || type === 'image/webp' && text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP'
    || type === 'audio/wav' && text(0,4) === 'RIFF' && text(8,12) === 'WAVE'
    || type === 'audio/mpeg' && (text(0,3) === 'ID3' || bytes[0] === 255 && (bytes[1] & 224) === 224)
    || type === 'audio/mp4' && text(4,8) === 'ftyp'
    || type === 'video/mp4' && bytes.length >= 16 && text(4, 8) === 'ftyp' && /^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(text(8, 12));
  if (!valid) throw new Error('Choose a valid PNG, JPEG, WebP, MP4, WAV, MP3 or M4A file.');
}
