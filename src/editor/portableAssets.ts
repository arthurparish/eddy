import type { AudioMetadata, SpeechProvenance } from '../shared/audio';
import { isAudioType } from '../shared/audio';
import type { CompositionDocument } from './document';
import { validateAsset } from '../shared/assets';
import { documentAssets } from '../shared/documentAssets';
import type { VideoImportMode } from './audioMedia';

export type PortableAsset = { src: string; type: string; data: string; metadata?: Partial<AudioMetadata> & { importMode?: VideoImportMode } };
export const portableByteLimit = 150_000_000;
export function assertPortableSize(bytes: number) {
  if (bytes > portableByteLimit) throw new Error('This project exceeds the 150 MB portable JSON importer limit. Its media remains saved; a streaming portable format is required to package it.');
}
export function portableBlob(value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  assertPortableSize(blob.size);
  return blob;
}
export async function packAssets(document: CompositionDocument): Promise<PortableAsset[]> {
  const sources = new Set(documentAssets(document).map(asset => asset.src));
  const assets: PortableAsset[] = [];
  let encodedBytes = 0;
  for (const src of sources) {
    const response = await fetch(src); if (!response.ok) throw new Error('Could not export asset: ' + src);
    const length = Number(response.headers.get('content-length'));
    if (Number.isSafeInteger(length) && length > 0) assertPortableSize(encodedBytes + 4 * Math.ceil(length / 3));
    const blob = await response.blob();
    encodedBytes += 4 * Math.ceil(blob.size / 3);
    assertPortableSize(encodedBytes); // Reject guaranteed failures before allocating base64 strings.
    const data = await new Promise<string>((resolve,reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob); });
    let metadata: PortableAsset['metadata'];
    if(isAudioType(blob.type) || blob.type === 'video/mp4') { const info=await fetch(src+'/info'); if(!info.ok)throw new Error('Could not export media metadata.'); metadata=await info.json() ?? undefined; }
    assets.push({src,type:blob.type,data,metadata});
  }
  return assets;
}
export async function unpackAssets(document: CompositionDocument, assets: PortableAsset[], upload: (file: File, generation?: SpeechProvenance, importMode?: VideoImportMode) => Promise<string>) {
  const result = structuredClone(document);
  const references = documentAssets(result);
  const packaged = new Set(assets.map(asset => asset?.src));
  if (references.some(reference => !packaged.has(reference.src))) throw new Error('The package is missing referenced media. Export it again with all assets.');
  for (const asset of assets) {
    if (!asset || typeof asset.src !== 'string' || typeof asset.type !== 'string' || typeof asset.data !== 'string') throw new Error('Invalid packaged asset.');
    const bytes = Uint8Array.from(atob(asset.data), character => character.charCodeAt(0)); validateAsset(asset.type, bytes);
    const mode = asset.metadata?.importMode;
    if (mode !== undefined && (asset.type !== 'video/mp4' || !['video-only','with-audio','audio-only'].includes(mode))) throw new Error('Invalid packaged video import preference.');
    const src = await upload(new File([bytes], 'imported-media', {type:asset.type}),asset.metadata?.generation,mode);
    for (const reference of references) if (reference.src === asset.src) reference.replace(src);
  }
  return result;
}
