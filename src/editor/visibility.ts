import type { CompositionDocument, CompositionElement } from './document';
import { getElement, resolveProperty } from './document';

export const VISIBILITY_THRESHOLD = 0.005;

export type EffectiveVisibility = {
  active: boolean;
  effectiveOpacity: number;
  effectiveReveal: number;
  visible: boolean;
};

export const ROOT_VISIBILITY: EffectiveVisibility = {
  active: true,
  effectiveOpacity: 1,
  effectiveReveal: 1,
  visible: true,
};

const clampUnit = (value: number) => Math.max(0, Math.min(1, value));

export const resolveRevealProgress = (value: number) => {
  const reveal = clampUnit(value);
  return reveal * reveal * (3 - 2 * reveal);
};

/**
 * Resolves one element against an already-resolved ancestor. Renderer traversal
 * uses this form so an invisible group can stop its whole subtree immediately.
 */
export const resolveVisibilityStep = (
  element: CompositionElement,
  frame: number,
  inherited: EffectiveVisibility = ROOT_VISIBILITY,
  threshold = VISIBILITY_THRESHOLD,
): EffectiveVisibility => {
  const active = inherited.active
    && inherited.visible
    && element.visible
    && frame >= element.inFrame
    && frame < element.outFrame;
  if (!active) return { active: false, effectiveOpacity: 0, effectiveReveal: 0, visible: false };

  const effectiveReveal = inherited.effectiveReveal * resolveRevealProgress(resolveProperty(element, 'reveal', frame));
  const effectiveOpacity = inherited.effectiveOpacity
    * clampUnit(resolveProperty(element, 'opacity', frame))
    * resolveRevealProgress(resolveProperty(element, 'reveal', frame));
  return {
    active: true,
    effectiveOpacity,
    effectiveReveal,
    visible: effectiveOpacity > threshold && effectiveReveal > threshold,
  };
};

/** Authoritative full-chain visibility resolver for selection and diagnostics. */
export const resolveEffectiveVisibility = (
  composition: CompositionDocument,
  element: CompositionElement,
  frame: number,
  threshold = VISIBILITY_THRESHOLD,
) => {
  const chain: CompositionElement[] = [];
  const visited = new Set<string>();
  let current: CompositionElement | undefined = element;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    chain.unshift(current);
    current = current.parentId ? getElement(composition, current.parentId) : undefined;
  }
  return chain.reduce(
    (visibility, item) => resolveVisibilityStep(item, frame, visibility, threshold),
    ROOT_VISIBILITY,
  );
};

export const isCanvasVisibilityEligible = (
  composition: CompositionDocument,
  element: CompositionElement,
  frame: number,
) => element.kind !== 'group' && element.kind !== 'audio'
  && !element.locked
  && resolveEffectiveVisibility(composition, element, frame).visible;

export const colourHasVisibleAlpha = (value: string | undefined) => {
  if (!value) return false;
  const colour = value.trim().toLowerCase();
  if (!colour || colour === 'none' || colour === 'transparent') return false;
  const hex = colour.match(/^#([0-9a-f]{4}|[0-9a-f]{8})$/i)?.[1];
  if (hex) return Number.parseInt(hex.length === 4 ? hex.slice(3) + hex.slice(3) : hex.slice(6), 16) > 0;
  const functional = colour.match(/^(?:rgba|hsla)\((.*)\)$/);
  if (!functional) return true;
  const channels = functional[1].split(/[,/]/);
  const alpha = channels[channels.length - 1]?.trim();
  if (!alpha) return true;
  return alpha.endsWith('%') ? Number.parseFloat(alpha) > 0 : Number.parseFloat(alpha) > 0;
};

export const resolveShapePaintEligibility = (fill: string, borderColour: string, borderWidth: number) => ({
  fill: colourHasVisibleAlpha(fill),
  border: borderWidth > 0.01 && colourHasVisibleAlpha(borderColour),
});

export const resolvePathPaintEligibility = (fill: string, stroke: string, strokeWidth: number, pathProgress: number) => ({
  fill: colourHasVisibleAlpha(fill),
  stroke: strokeWidth > 0.01 && colourHasVisibleAlpha(stroke) && pathProgress > VISIBILITY_THRESHOLD,
});
