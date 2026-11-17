import { useEffect, useMemo, useState } from 'react';
import { useBufferState, useRemotionEnvironment } from 'remotion';
import type { CompositionDocument } from './document';
import { documentAssets } from '../shared/documentAssets';
import { resolveImageSource } from './imageSource';

// Per mounted preview, never persistent or shared between accounts. Videos use
// Remotion's frame decoder. Limit both compressed retention and decoded pixels.
export const PREVIEW_IMAGE_LIMIT = 8;
export const PREVIEW_IMAGE_BYTES = 32_000_000;
export const PREVIEW_IMAGE_PIXELS = 8_000_000;

export function usePreviewImages(document: CompositionDocument) {
  const { isPlayer } = useRemotionEnvironment();
  const buffer = useBufferState();
  const sources = useMemo(() => JSON.stringify(isPlayer
    ? [...new Set(documentAssets(document).filter(asset => asset.kind === 'image').map(asset => asset.src))].slice(0, PREVIEW_IMAGE_LIMIT)
    : []), [document, isPlayer]);
  const key = document.id + sources;
  const [cache, setCache] = useState<{ key: string; urls: Map<string, string> }>({ key: '', urls: new Map() });
  useEffect(() => {
    const selected = JSON.parse(sources) as string[];
    if (!selected.length) { setCache({ key, urls: new Map() }); return; }
    const controller = new AbortController(), urls = new Map<string, string>();
    const buffering = buffer.delayPlayback();
    const timeout = setTimeout(() => {
      controller.abort(); buffering.unblock();
      setCache({ key, urls });
    }, 15_000);
    let bytes = 0, pixels = 0;
    void (async () => {
      try {
        for (const src of selected) {
          try {
            const response = await fetch(resolveImageSource(src), { signal: controller.signal, credentials: 'same-origin' });
            if (!response.ok) { await response.body?.cancel(); continue; }
            const reader = response.body?.getReader();
            if (!reader) throw new Error('Image response has no content.');
            const chunks: Uint8Array<ArrayBuffer>[] = []; let size = 0, tooLarge = false;
            while (true) {
              const next = await reader.read(); if (next.done) break;
              size += next.value.byteLength;
              if (size > 10_000_000 || bytes + size > PREVIEW_IMAGE_BYTES) { tooLarge = true; await reader.cancel(); break; }
              chunks.push(new Uint8Array(next.value));
            }
            // Over-budget images keep the normal load-aware path; never retain
            // unbounded blobs just because a project references many images.
            if (tooLarge) continue;
            const blob = new Blob(chunks, { type: response.headers.get('Content-Type') ?? 'image/png' });
            const bitmap = await createImageBitmap(blob);
            const area = bitmap.width * bitmap.height; bitmap.close();
            if (controller.signal.aborted) return;
            if (pixels + area > PREVIEW_IMAGE_PIXELS) continue;
            bytes += size; pixels += area;
            urls.set(src, URL.createObjectURL(blob));
          } catch {
            // Retention is optional. The visible Img owns retries/error UI;
            // an offscreen prefetch failure must not disable the whole Player.
            if (controller.signal.aborted) return;
          }
        }
        if (!controller.signal.aborted) setCache({ key, urls });
      } finally { clearTimeout(timeout); buffering.unblock(); }
    })();
    return () => { clearTimeout(timeout); controller.abort(); buffering.unblock(); urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [key, sources, buffer]);
  const ready = sources === '[]' || cache.key === key;
  const composition = useMemo(() => {
    if (!ready || !cache.urls.size || cache.key !== key) return document;
    const copy = structuredClone(document);
    for (const asset of documentAssets(copy)) { const url = cache.urls.get(asset.src); if (url) asset.replace(url); }
    return copy;
  }, [document, cache, key, ready]);
  return { composition, ready };
}
