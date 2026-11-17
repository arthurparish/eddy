import { effectMeta, effectProperty, resolveProperty, type CompositionElement } from './document';

/** Legacy filters run first; CSS/Canvas apply this ordered list before mask and opacity. */
export const effectFilter = (element: CompositionElement, frame: number) => (element.effects ?? [])
  .filter(effect => effect.enabled)
  .map(effect => {
    const meta = effectMeta[effect.type];
    const value = Math.min(meta.max, Math.max(meta.min, resolveProperty(element, effectProperty(effect.id, meta.parameter), frame)));
    const cssType = effect.type === 'saturation' ? 'saturate' : effect.type;
    return `${cssType}(${value}${effect.type === 'blur' ? 'px' : effect.type === 'hue-rotate' ? 'deg' : ''})`;
  }).join(' ');
