import { resolveProperty, EFFECT_SURFACE_DIMENSION, EFFECT_SURFACE_PIXELS, EFFECT_FRAME_BYTES, type CompositionDocument, type CompositionElement, type LinearMask, type RadialMask } from './document';
import { resolveEffectiveVisibility } from './visibility';

export const resolvedRadialMask = (element: CompositionElement, frame: number): RadialMask | undefined => {
  if (element.mask?.type !== 'radial') return undefined;
  return { ...element.mask, x: resolveProperty(element, 'maskX', frame), y: resolveProperty(element, 'maskY', frame),
    angle: resolveProperty(element, 'maskAngle', frame) % 360, radiusX: Math.max(0.01, resolveProperty(element, 'maskRadiusX', frame)),
    radiusY: Math.max(0.01, resolveProperty(element, 'maskRadiusY', frame)),
    softness: Math.max(0, Math.min(1, resolveProperty(element, 'maskSoftness', frame))),
    strength: Math.max(0, Math.min(1, resolveProperty(element, 'maskStrength', frame))) };
};

/** Inward, normalized elliptical distance: alpha transitions over [1-softness,1]. */
const radialMaskSampler = (mask: RadialMask) => {
  const radians = (mask.angle % 360) * Math.PI / 180, c = Math.cos(radians), s = Math.sin(radians);
  const ax = c / mask.radiusX, ay = s / mask.radiusX, bx = -s / mask.radiusY, by = c / mask.radiusY;
  const innerSquared = (1 - mask.softness) ** 2;
  return (x: number, y: number) => {
    const dx = x - mask.x, dy = y - mask.y, u = dx * ax + dy * ay, v = dx * bx + dy * by;
    const squared = u * u + v * v;
    // Interior/exterior samples need no square root; only the soft transition does.
    const inside = mask.softness === 0 ? Number(squared <= 1) : squared >= 1 ? 0 : squared <= innerSquared ? 1 : (1 - Math.sqrt(squared)) / mask.softness;
    return 1 - mask.strength * (mask.inverted ? inside : 1 - inside);
  };
};
export const radialMaskAlpha = (mask: RadialMask, x: number, y: number) => radialMaskSampler(mask)(x, y);

export const radialSurfaceSize = (width: number, height: number) => {
  if (![width, height].every(Number.isFinite) || width <= 0 || height <= 0 || Math.ceil(width) > EFFECT_SURFACE_DIMENSION || Math.ceil(height) > EFFECT_SURFACE_DIMENSION || Math.ceil(width) * Math.ceil(height) > EFFECT_SURFACE_PIXELS)
    throw new Error('Radial mask surface exceeds 4096px / 16777216 pixels or has invalid dimensions. Reduce target bounds.');
  return { width: Math.ceil(width), height: Math.ceil(height) };
};

/** Account bitmap, RGBA staging and local content before allocating any mask. */
export const assertRadialFrameResources = (composition: CompositionDocument, frame: number) => {
  let bytes = composition.width * composition.height * 4;
  for (const element of composition.elements) {
    if (element.mask?.type !== 'radial' || !element.mask.enabled || resolveProperty(element, 'maskStrength', frame) <= 0 || !resolveEffectiveVisibility(composition, element, frame).visible) continue;
    radialSurfaceSize(composition.width, composition.height);
    const size = radialSurfaceSize(resolveProperty(element, 'width', frame), resolveProperty(element, 'height', frame));
    bytes += size.width * size.height * 12;
    if (bytes > EFFECT_FRAME_BYTES) throw new Error('Radial mask estimated frame allocation exceeds 256 MiB. Reduce target bounds or simultaneous masks.');
  }
  return bytes;
};

/** One transient local alpha bitmap, shared unchanged by native CSS and the exporter. */
export const radialMaskImage = (mask: RadialMask, width: number, height: number) => {
  const size = radialSurfaceSize(width, height);
  const canvas = document.createElement('canvas'); canvas.width = size.width; canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create radial mask alpha surface.');
  const pixels = context.createImageData(size.width, size.height);
  const sample = radialMaskSampler(mask);
  const stepX = width / size.width, stepY = height / size.height;
  for (let y = 0; y < size.height; y++) {
    const y0 = (y + 0.25) * stepY, y1 = (y + 0.75) * stepY;
    for (let x = 0; x < size.width; x++) {
      const x0 = (x + 0.25) * stepX, x1 = (x + 0.75) * stepX;
      const alpha = sample(x0,y0) + sample(x1,y0) + sample(x0,y1) + sample(x1,y1);
      const offset = (y * size.width + x) * 4;
      pixels.data[offset] = pixels.data[offset + 1] = pixels.data[offset + 2] = 255;
      pixels.data[offset + 3] = Math.round(alpha * 255 / 4);
    }
  }
  context.putImageData(pixels, 0, 0);
  return `url("${canvas.toDataURL('image/png')}")`;
};

export const resolvedLinearMask = (element: CompositionElement, frame: number): LinearMask | undefined => {
  if (element.mask?.type !== 'linear') return undefined;
  return { ...element.mask, x: resolveProperty(element, 'maskX', frame), y: resolveProperty(element, 'maskY', frame),
    angle: resolveProperty(element, 'maskAngle', frame), extent: Math.max(0.01, resolveProperty(element, 'maskExtent', frame)),
    strength: Math.max(0, Math.min(1, resolveProperty(element, 'maskStrength', frame))) };
};

/** Convert local geometry to CSS's centred gradient line, shared by preview and export. */
export const maskImageForElement = (element: CompositionElement, frame: number, width: number, height: number): string | undefined => {
  if (!element.mask) return element.kind === 'shape' ? element.shapeAppearance?.maskImage : undefined;
  const radial = resolvedRadialMask(element, frame);
  if (radial) return radial.enabled && radial.strength > 0 ? radialMaskImage(radial, width, height) : undefined;
  const mask = resolvedLinearMask(element, frame);
  if (!mask?.enabled || mask.strength === 0) return undefined;
  const angle = ((mask.angle % 360) + 360) % 360;
  const radians = angle * Math.PI / 180, dx = Math.cos(radians), dy = Math.sin(radians);
  const length = Math.max(0.01, Math.abs(width * dx) + Math.abs(height * dy));
  const start = length / 2 + (mask.x - width / 2) * dx + (mask.y - height / 2) * dy;
  // The pinned gradient parser ignores px stops and clamps out-of-range percentages.
  // Sample the same alpha ramp at its box intersections to keep every emitted stop in [0,100%].
  const positions = [0, ...[start, start + mask.extent].filter(position => position > 0 && position < length), length];
  const stops = positions.map(position => {
    const progress = Math.max(0, Math.min(1, (position - start) / mask.extent));
    const alpha = 1 - mask.strength * (mask.inverted ? 1 - progress : progress);
    return `rgba(0,0,0,${alpha.toFixed(8)}) ${(position / length * 100).toFixed(8)}%`;
  });
  return `linear-gradient(${(angle + 90).toFixed(8)}deg, ${stops.join(', ')})`;
};

export const maskEndpoints = (mask: LinearMask) => [
  { x: mask.x, y: mask.y },
  { x: mask.x + Math.cos(mask.angle * Math.PI / 180) * mask.extent, y: mask.y + Math.sin(mask.angle * Math.PI / 180) * mask.extent },
];
