import { resolveProperty, type CompositionDocument, type CompositionElement } from './document';
import { resolveImageSource } from './imageSource';

export const canFitContentSize = (element: CompositionElement) => {
  const media = element.kind === 'video' ? element.videoAppearance : element.kind === 'image' ? element.imageAppearance : undefined;
  const values = (property: Parameters<typeof resolveProperty>[1]) => [resolveProperty(element, property, -1), ...element.tracks.filter(track => track.property === property).flatMap(track => track.segments.flatMap(segment => [segment.from, segment.to]))];
  // ponytail: fitting keeps one constant position offset; animated text pivots and 3D/reveal need a renderer anchor before they can be fitted safely.
  return ['text', 'image', 'video'].includes(element.kind)
    // shortcut: box fitting would change the corner-pin source rectangle; upgrade with projective anchor-preserving fitting.
    && !element.perspective?.enabled
    && !element.textAnimation?.enabled && !element.textCues?.length
    // shortcut: explicit glyph/baseline anchors need an anchor-preserving fit, so retain their authored box.
    && (!element.textAppearance?.alignment || element.textAppearance.alignment === 'layout')
    // ponytail: rounded contain media keeps its box until fitting can preserve its clipping geometry.
    && !((media?.radius ?? 0) > 0 && media?.fit !== 'cover')
    && !element.tracks.some(track => ['width', 'height'].includes(track.property) && track.segments.length)
    && ['rotationX', 'rotationY'].every(property => values(property as 'rotationX' | 'rotationY').every(value => value === 0))
    && values('reveal').every(value => value === 1)
    && !(element.kind === 'text' && (element.textAppearance?.textAlign ?? 'center') !== 'center'
      && element.tracks.some(track => ['rotation', 'skewX', 'skewY', 'scaleX', 'scaleY'].includes(track.property) && track.segments.some(segment => segment.from !== segment.to || segment.from !== resolveProperty(element, track.property, -1))));
};

/** Preserve the painted content and its motion when its centre-based box changes. */
export function fitContentToSize(composition: CompositionDocument, element: CompositionElement, size: { width: number; height: number }): CompositionElement {
  const dw = element.base.width - size.width, dh = element.base.height - size.height;
  const align = element.kind === 'text' ? ({ left: 0, center: 0.5, right: 1 }[element.textAppearance?.textAlign ?? 'center']) : 0.5;
  const matrix = new DOMMatrix().rotate(element.base.rotation).multiply(new DOMMatrix([1, Math.tan(element.base.skewY * Math.PI / 180), Math.tan(element.base.skewX * Math.PI / 180), 1, 0, 0])).scale(element.base.scaleX, element.base.scaleY);
  const pathCentred = Boolean(element.motionPathId && composition.paths?.some(path => path.id === element.motionPathId));
  const dx = (pathCentred ? 0 : dw / 2) + matrix.a * (align - 0.5) * dw;
  const dy = (pathCentred ? 0 : dh / 2) + matrix.b * (align - 0.5) * dw;
  const offset = { x: dx, y: dy };
  return { ...element, base: { ...element.base, ...size, x: element.base.x + dx, y: element.base.y + dy },
    tracks: element.tracks.map(track => track.property === 'x' || track.property === 'y'
      ? { ...track, segments: track.segments.map(segment => ({ ...segment, from: segment.from + offset[track.property as 'x' | 'y'], to: segment.to + offset[track.property as 'x' | 'y'] })) } : track) };
}

/** Local content size. Translation, rotation and scale do not enlarge its box. */
export async function contentSize(composition: CompositionDocument, element: CompositionElement) {
  if (!canFitContentSize(element)) throw new Error('Fit size needs fixed dimensions, a fixed 2D text transform, no text choreography/content changes or Reveal animation, and no rounded contained media.');
  if (element.kind === 'text') {
    if (!element.text?.trim()) throw new Error('Add text before fitting its size.');
    await document.fonts.ready;
    const appearance = element.textAppearance;
    const measure = document.createElement('span');
    Object.assign(measure.style, {
      position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden',
      display: 'inline-block', whiteSpace: 'pre-wrap', width: `${element.base.width}px`, fontFamily: appearance?.fontFamily ?? 'sans-serif',
      fontWeight: String(appearance?.fontWeight ?? 400), fontStyle: appearance?.italic ? 'italic' : 'normal',
      lineHeight: String(appearance?.lineHeight ?? 1.2),
    });
    measure.textContent = element.text;
    document.body.append(measure);
    let width = 0, height = 0;
    const metrics = new Set<string>();
    const first = Math.max(0, element.inFrame), last = Math.min(composition.duration - 1, element.outFrame - 1);
    try {
      await document.fonts.load(`${appearance?.italic ? 'italic ' : ''}${appearance?.fontWeight ?? 400} ${element.base.fontSize}px ${appearance?.fontFamily ?? 'sans-serif'}`, element.text);
      for (let frame = first; frame <= last; frame++) {
        const fontSize = resolveProperty(element, 'fontSize', frame), spacing = resolveProperty(element, 'letterSpacing', frame);
        const key = `${fontSize}:${spacing}`;
        if (!metrics.has(key)) {
          metrics.add(key); measure.style.fontSize = `${fontSize}px`; measure.style.letterSpacing = `${spacing}px`;
          const bounds = measure.getBoundingClientRect();
          const textRange = document.createRange(); textRange.selectNodeContents(measure);
          width = Math.max(width, textRange.getBoundingClientRect().width); height = Math.max(height, bounds.height);
        }
        if ((frame - first) % 64 === 63) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
    } finally { measure.remove(); }
    if (!width || !height) throw new Error('The text has no content in its time range.');
    // One pixel protects explicit lines against fractional font rounding.
    return { width: Math.ceil(width) + 1, height: Math.ceil(height) };
  }
  const video = element.kind === 'video';
  const source = resolveImageSource(video ? element.videoAppearance?.src ?? '' : element.imageAppearance?.src ?? '');
  if (!source) throw new Error('Add a media source before fitting its size.');
  const media = document.createElement(video ? 'video' : 'img');
  return await new Promise<{ width: number; height: number }>((resolve, reject) => {
    const timer = window.setTimeout(() => finish(new Error('Media could not load. Try again.')), 15000);
    function finish(error?: Error) {
      window.clearTimeout(timer); media.onload = media.onerror = null;
      if (media instanceof HTMLVideoElement) { media.onloadedmetadata = null; media.removeAttribute('src'); media.load(); }
      if (error) reject(error);
    }
    const loaded = () => {
      const width = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
      const height = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
      if (!width || !height) { finish(new Error('The media has no size.')); return; }
      const fit = video ? element.videoAppearance?.fit : element.imageAppearance?.fit;
      const scale = Math.min(element.base.width / width, element.base.height / height);
      finish(); resolve(fit === 'cover' ? { width: element.base.width, height: element.base.height } : { width: width * scale, height: height * scale });
    };
    media.onerror = () => finish(new Error('Media could not load. Check its source.'));
    if (media instanceof HTMLVideoElement) { media.preload = 'metadata'; media.onloadedmetadata = loaded; }
    else media.onload = loaded;
    media.src = source;
  });
}
