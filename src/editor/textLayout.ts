import { resolveProperty, textAtFrame, type CompositionDocument, type CompositionElement } from './document';
import { textLayoutElements, textLayoutLimits, type TextMeasurement, type TextRect } from '../shared/textLayout';

/** The same untransformed flex text box used by the renderer and typography measurement. */
export async function measureTextLayout(composition: CompositionDocument, frame: number, ids: string[], signal?: AbortSignal): Promise<TextMeasurement[]> {
  const elements = textLayoutElements(composition, frame, ids), result: TextMeasurement[] = [];
  for (const element of elements) {
    result.push(await measureTextElement(element, frame, signal));
  }
  return result;
}

/** Shared by agent inspection and opt-in rendering; never measures transformed editor DOM. */
export async function measureTextElement(element: CompositionElement, frame: number, signal?: AbortSignal): Promise<TextMeasurement> {
    signal?.throwIfAborted();
    const appearance = element.textAppearance!, fontSize = resolveProperty(element, 'fontSize', frame), text = textAtFrame(element, frame);
    await document.fonts.load(`${appearance.italic ? 'italic ' : ''}${appearance.fontWeight} ${fontSize}px ${appearance.fontFamily}`, text || 'M');
    await document.fonts.ready;
    signal?.throwIfAborted();
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    Object.assign(host.style, {
      position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden', pointerEvents: 'none',
      width: `${resolveProperty(element, 'width', frame)}px`, height: `${resolveProperty(element, 'height', frame)}px`,
      display: 'flex', alignItems: 'center', justifyContent: appearance.textAlign === 'left' ? 'flex-start' : appearance.textAlign === 'right' ? 'flex-end' : 'center',
      boxSizing: 'border-box', overflow: 'visible', fontFamily: appearance.fontFamily, fontWeight: String(appearance.fontWeight),
      fontStyle: appearance.italic ? 'italic' : 'normal', fontSize: `${fontSize}px`, lineHeight: String(appearance.lineHeight),
      letterSpacing: `${resolveProperty(element, 'letterSpacing', frame)}px`, textAlign: appearance.textAlign, whiteSpace: 'pre-wrap',
    });
    let source: HTMLElement = host;
    if (element.textAnimation?.enabled && element.textAnimation.mode !== 'counter') {
      source = document.createElement('span'); source.style.cssText = 'display:block;max-width:100%;min-width:0'; host.append(source);
    }
    source.textContent = text; document.body.append(host);
    try {
      const origin = host.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(source);
      const local = (rect: DOMRect): TextRect => ({ x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height });
      const lines = new Map<string, TextRect>();
      for (const rect of range.getClientRects()) {
        if (!rect.height) continue;
        const key = `${rect.top}:${rect.bottom}`, box = local(rect), previous = lines.get(key);
        if (previous) { const right = Math.max(previous.x + previous.width, box.x + box.width); previous.x = Math.min(previous.x, box.x); previous.width = right - previous.x; }
        else lines.set(key, box);
      }
      const textBounds = lines.size ? local(range.getBoundingClientRect()) : null, lineRects = [...lines.values()];
      // An inline zero-height marker supplies the browser's alphabetic baseline without guessing ascent ratios.
      const calibration = document.createElement('span'), marker = document.createElement('span');
      calibration.style.cssText = 'position:absolute;white-space:pre'; calibration.textContent = 'M';
      marker.style.cssText = 'display:inline-block;width:0;height:0'; calibration.append(marker); host.append(calibration);
      range.setStart(calibration.firstChild!, 0); range.setEnd(calibration.firstChild!, 1);
      const baselineInset = marker.getBoundingClientRect().top - range.getBoundingClientRect().top;
      const canvas = document.createElement('canvas'), context = canvas.getContext('2d')!;
      context.font = `${appearance.italic ? 'italic ' : ''}${appearance.fontWeight} ${fontSize}px ${appearance.fontFamily}`;
      context.textAlign = 'left'; context.textBaseline = 'alphabetic'; context.direction = getComputedStyle(host).direction as CanvasDirection;
      context.letterSpacing = `${resolveProperty(element, 'letterSpacing', frame)}px`;
      const union = (a: TextRect | null, b: TextRect): TextRect => a ? {
        x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
        width: Math.max(a.x + a.width, b.x + b.width) - Math.min(a.x, b.x),
        height: Math.max(a.y + a.height, b.y + b.height) - Math.min(a.y, b.y),
      } : b;
      const lineBaselines = lineRects.map(r => r.y + baselineInset), lineGlyphBounds: (TextRect | null)[] = [];
      const node = source.firstChild;
      let start = 0, glyphBounds: TextRect | null = null;
      for (const [index, line] of lineRects.entries()) {
        signal?.throwIfAborted();
        // Find actual browser line breaks, retaining shaping/ligatures within each line.
        const afterLine = (end: number) => {
          range.setStart(node!, start); range.setEnd(node!, end);
          const rects = range.getClientRects(), last = rects[rects.length - 1];
          return !!last && last.top - origin.top > line.y + 0.5;
        };
        // Bracket nearby breaks first; scanning every remaining line at each probe is quadratic.
        let step = 1, low = start + 1, high = Math.min(text.length, start + step);
        while (high < text.length && !afterLine(high)) { low = high + 1; step *= 2; high = Math.min(text.length, start + step); }
        if (!afterLine(high)) high = text.length + 1;
        while (low < high) {
          const end = Math.floor((low + high) / 2);
          if (afterLine(end)) high = end; else low = end + 1;
        }
        const end = low - 1;
        let glyphs: TextRect | null = null;
        // Tabs use native tab stops; measure each shaped run at its actual browser position.
        for (const match of text.slice(start, end).matchAll(/[^\t\r\n]+/g)) {
          if (!match[0].trim()) continue;
          range.setStart(node!, start + match.index!); range.setEnd(node!, start + match.index! + match[0].length);
          const rect = local(range.getBoundingClientRect()), m = context.measureText(match[0]);
          if (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent <= 0) continue;
          glyphs = union(glyphs, { x: rect.x - m.actualBoundingBoxLeft, y: lineBaselines[index] - m.actualBoundingBoxAscent,
            width: m.actualBoundingBoxLeft + m.actualBoundingBoxRight, height: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent });
        }
        lineGlyphBounds.push(glyphs); if (glyphs) glyphBounds = union(glyphBounds, glyphs);
        start = end;
        if (index % 128 === 127) await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      const alignmentOffset = { x: 0, y: 0 }, width = resolveProperty(element, 'width', frame), height = resolveProperty(element, 'height', frame);
      if (appearance.alignment === 'baseline' && lineBaselines.length) alignmentOffset.y = appearance.baseline! - lineBaselines[0];
      if (appearance.alignment === 'visual' && glyphBounds) {
        const anchor = { left: 0, center: 0.5, right: 1 }[appearance.textAlign];
        alignmentOffset.x = anchor * width - glyphBounds.x - anchor * glyphBounds.width;
        alignmentOffset.y = height / 2 - glyphBounds.y - glyphBounds.height / 2;
      }
      const translate = (r: TextRect): TextRect => ({ ...r, x: r.x + alignmentOffset.x, y: r.y + alignmentOffset.y });
      return { elementId: element.id, textBounds: textBounds && translate(textBounds),
        lineRects: lineRects.slice(0, textLayoutLimits.lines).map(translate), lineCount: lineRects.length, truncated: lineRects.length > textLayoutLimits.lines,
        glyphBounds: glyphBounds && translate(glyphBounds), lineGlyphBounds: lineGlyphBounds.slice(0, textLayoutLimits.lines).map(r => r && translate(r)),
        lineBaselines: lineBaselines.slice(0, textLayoutLimits.lines).map(y => y + alignmentOffset.y), alignmentOffset };
    } finally { host.remove(); }
}
