import type { CompositionDocument } from '../editor/document';

/** Durable authoring URL shared by asset upload and discovery. */
export const projectAssetUrl = (projectId: string, assetId: string) => `/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}`;

export type DocumentAsset = { src: string; kind: 'image' | 'video' | 'audio'; replace: (src: string) => void };
const cssUrl = /url\(\s*(?:"([^"\\]*)"|'([^'\\]*)'|([^\s)'"\\]*))\s*\)/gi;
const cssFields = ['fill', 'fillTo', 'maskImage', 'clipPath', 'stroke', 'strokeTo', 'color', 'colorTo', 'borderColor', 'borderColorTo', 'glowColor'];

/** One traversal for validation, packaging, remapping and media readiness. */
export function documentAssets(document: CompositionDocument): DocumentAsset[] {
  const assets: DocumentAsset[] = [];
  const css = (object: Record<string, unknown>, key: string, field: string) => {
    const value = object[key]; if (typeof value !== 'string') return;
    // Escaped/indirect CSS resource syntax cannot evade reference accounting.
    if (/\\|\/\*|\b(?:image|image-set|cross-fade|var|env)\s*\(/i.test(value)) throw new Error(`Unsupported CSS resource syntax in ${field}: ${JSON.stringify(value.slice(0, 120))}. Expected a direct url() or colour/gradient; use makeImageFill(assetUrl) for a shape raster fill.`);
    if (/url\s*\(/i.test(value.replace(cssUrl, ''))) throw new Error(`Invalid asset URL in ${field}: ${JSON.stringify(value.slice(0, 120))}. Expected a direct, unescaped url(); use makeImageFill(assetUrl) for a shape raster fill.`);
    for (const match of value.matchAll(cssUrl)) {
      const src = match[1] ?? match[2] ?? match[3]; if (!src) continue;
      assets.push({ src, kind: 'image', replace: next => {
        if (!next) { object[key] = key === 'maskImage' || key === 'clipPath' ? 'none' : 'transparent'; return; }
        object[key] = String(object[key]).replace(cssUrl, (whole, quoted, single, bare) => (quoted ?? single ?? bare) === src ? `url(${JSON.stringify(next)})` : whole);
      } });
    }
  };
  css(document as unknown as Record<string, unknown>, 'background', 'document.background');
  for (const [index, element] of document.elements.entries()) {
    const at = `elements[${index}] (id ${JSON.stringify(element.id)}).`;
    for (const [appearance, kind] of [[element.imageAppearance, 'image'], [element.videoAppearance, 'video'], [element.audioAppearance, 'audio']] as const) {
      if (appearance?.src !== undefined && typeof appearance.src !== 'string') throw new Error(`${at}${kind}Appearance.src: got ${String(appearance.src)}; expected a media source string. Use a project asset URL.`);
      if (appearance?.src) assets.push({ src: appearance.src, kind, replace: src => { appearance.src = src; } });
    }
    for (const field of ['shapeAppearance','imageAppearance','videoAppearance','geometryAppearance','pathAppearance','textAppearance'] as const) {
      const appearance = element[field];
      if (appearance) for (const key of cssFields) css(appearance as unknown as Record<string, unknown>, key, `${at}${field}.${key}`);
    }
  }
  for (const segment of document.script?.segments ?? []) if (segment.audioSrc) assets.push({src:segment.audioSrc,kind:'audio',replace:src=>{ segment.audioSrc=src || undefined; }});
  return assets;
}

/** Canonical legacy full-box image fill, shared with the renderer. */
export function shapeImageSource(fill: string): string | undefined {
  return /^url\(\s*(?:"([^"\\]*)"|'([^'\\]*)'|([^\s)'"\\]*))\s*\)\s+center\s*\/\s*100%\s+100%\s+no-repeat\s*$/i.exec(fill)?.slice(1).find(value => value !== undefined);
}
