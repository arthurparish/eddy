import type { CompositionDocument } from '../editor/document';
import { canMaskElement, validateBlendMode, validatePerspective } from '../editor/document';
import { documentAssets, shapeImageSource } from './documentAssets';

/** Limits of the pinned 4.0.489 browser rasterizer. Keep editable documents
 * readable; reject an inaccurate export/agent still with actionable detail. */
export function assertWebRenderSupported(document: CompositionDocument) {
  documentAssets(document);
  const groups = new Map(document.elements.filter(element => element.kind === 'group').map(element => [element.id, element]));
  // The shared renderer enables perspective scene-wide, including otherwise 2D targets.
  const perspective = document.elements.some(element => (['rotationX', 'rotationY'] as const).some(property =>
    element.base[property] !== 0 || element.tracks.some(track => track.property === property && track.segments.some(segment => segment.from !== 0 || segment.to !== 0))));
  if(perspective&&document.elements.some(element=>element.perspective?.enabled))throw new Error('Corner pin scenes support ordinary 2D transforms; legacy X/Y rotation is deferred.');
  if(document.elements.some(element=>element.perspective?.enabled)&&document.elements.some(element=>element.kind==='video'))throw new Error('Video in corner-pin scenes is deferred pending native decode/paint parity.');
  if (perspective && document.elements.some(element => element.effects?.length)) throw new Error('Structured effects currently require a 2D composition; remove X/Y rotation or the stack.');
  if (perspective && document.elements.some(element => element.blendMode && element.blendMode !== 'normal')) throw new Error('Blend modes currently require a 2D composition; remove X/Y rotation or use normal composition.');
  if (document.elements.some(element => element.blendMode && element.blendMode !== 'normal') && document.elements.some(element => element.kind === 'video')) throw new Error('Video blend scenes, including Video inside Groups, are deferred pending native paint parity.');
  if (/url\s*\(/i.test(document.background)) throw new Error('Browser export does not support a CSS image background. Use an image element.');
  for (const element of document.elements) {
    validateBlendMode(element);
    validatePerspective(element);
    if(element.kind==='video') {let parent=element.parentId;while(parent){const group=groups.get(parent);if(group?.perspective?.enabled)throw new Error('Video inside a perspective Group is deferred.');parent=group?.parentId??null;}}
    if (element.mask && element.mask.type !== 'none' && element.mask.enabled) {
      if (!canMaskElement(element.kind)) throw new Error(`“${element.name}” has a mask on an unsupported element type.`);
      if (perspective) throw new Error(`“${element.name}” uses a perspective mask. Typed masks currently require a 2D composition; remove X/Y rotation or disable the mask.`);
    }
    const appearance = element.shapeAppearance;
    if (!element.mask && appearance?.maskImage && appearance.maskImage !== 'none' && !/^linear-gradient\([^]*\)$/i.test(appearance.maskImage)) {
      throw new Error(`“${element.name}” uses a mask unsupported by browser export. Use a typed linear/radial mask, or retain a supported linear-gradient legacy mask.`);
    }
    if (appearance?.clipPath && /url\s*\(/i.test(appearance.clipPath)) throw new Error(`“${element.name}” uses an external clip path unsupported by browser export. Use a basic CSS shape.`);
    for (const fill of [appearance?.fill, appearance?.fillTo]) if (fill && /url\s*\(/i.test(fill) && !shapeImageSource(fill)) {
      throw new Error(`“${element.name}” (id ${element.id}) uses an unsupported CSS image fill. Use an image element or makeImageFill(assetUrl) from ./sdk/document for a full-box shape raster fill.`);
    }
    for (const style of [appearance, element.geometryAppearance, element.pathAppearance, element.textAppearance, element.imageAppearance, element.videoAppearance]) {
      for (const [field, value] of Object.entries(style ?? {})) {
        if (field !== 'src' && !(field === 'maskImage' && element.mask) && typeof value === 'string' && /url\s*\(/i.test(value) && !(style === appearance && ['fill', 'fillTo'].includes(field))) throw new Error(`“${element.name}” uses a CSS resource in ${field} unsupported by browser export. Use an image element.`);
      }
    }
    // The rasterizer paints DOM order and ignores CSS z-index. Sibling order
    // is sorted by our renderer, but cross-parent overrides cannot be honored.
    if (element.parentId !== null && element.zIndex !== undefined) {
      const parent = groups.get(element.parentId);
      const fixed = (property: keyof typeof element.base, predicate: (value: number) => boolean) => parent && !parent.tracks.some(track => track.property === property) && predicate(parent.base[property]);
      const isolated = parent && (parent.perspective?.enabled || document.elements.some(element => element.blendMode && element.blendMode !== 'normal') || parent.parentId === null || parent.zIndex !== undefined
        || ['rotation', 'rotationX', 'rotationY', 'skewX', 'skewY'].some(property => fixed(property as keyof typeof element.base, value => value !== 0))
        || ['scaleX', 'scaleY'].some(property => fixed(property as keyof typeof element.base, value => value !== 1))
        || fixed('opacity', value => value < 1) || fixed('reveal', value => value < 0.999)
        || fixed('blur', value => value > 0.01) || fixed('glow', value => value > 0.01));
      if (!isolated) throw new Error(`“${element.name}” has a cross-group z-index unsupported by browser export. Give its parent group an explicit z-index to contain its layers, or remove the child override and use layer order.`);
    }
  }
}
