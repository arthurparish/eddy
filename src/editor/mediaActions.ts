import type { AudioMetadata } from '../shared/audio';
import { isAudioType } from '../shared/audio';
import type { CompositionDocument, CompositionElement } from './document';
import { documentAssets } from '../shared/documentAssets';
import type { VideoImportMode } from './audioMedia';

export type MediaAsset = { id: string; filename: string; content_type: string; size: number; created_at: string; metadata?: Partial<AudioMetadata> & { importMode?: VideoImportMode } | null };
export type EditorMediaContext = {
  document: CompositionDocument; selectedElement?: CompositionElement;
  onInsert: (asset: MediaAsset, url: string) => void; onReplace: (asset: MediaAsset, url: string, shiftFollowing?: boolean, durationSeconds?: number) => void;
  onReplacementPreview?: (ids: string[]) => void;
  onSelectElement: (id: string) => void;
};
export const mediaKind = (asset: MediaAsset) => asset.content_type.startsWith('image/') ? 'image' : asset.content_type === 'video/mp4' ? 'video' : isAudioType(asset.content_type) ? 'audio' : null;
export function canReplaceMedia(element: CompositionElement | undefined, asset: MediaAsset) {
  if (!element || element.locked) return false;
  const kind=mediaKind(asset);
  return kind==='image' ? element.kind==='image' || documentAssets({elements:[element]} as CompositionDocument).some(a=>a.kind==='image')
    : (kind==='video' && element.kind==='video' || kind==='audio' && element.kind==='audio');
}
export function replaceElementMedia(element: CompositionElement, asset: MediaAsset, url: string) {
  if (!canReplaceMedia(element,asset)) throw new Error('This element cannot accept the selected media type.');
  const next=structuredClone(element),kind=mediaKind(asset);
  if (kind==='image' && next.kind==='image' && next.imageAppearance) next.imageAppearance.src=url;
  else if (kind==='video' && next.videoAppearance) next.videoAppearance.src=url;
  else if (kind==='audio' && next.audioAppearance) next.audioAppearance.src=url;
  else for (const reference of documentAssets({elements:[next]} as CompositionDocument)) if (reference.kind===kind) reference.replace(url);
  return next;
}
export function mediaUsage(document: CompositionDocument, url: string) {
  return {
    elements:document.elements.filter(element=>documentAssets({elements:[element]} as CompositionDocument).some(a=>a.src===url)),
    scriptSegments:document.script?.segments.filter(segment=>segment.audioSrc===url)??[],
    background:documentAssets({...document,elements:[],script:undefined}).some(a=>a.src===url),
  };
}
