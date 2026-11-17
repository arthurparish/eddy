# First-class linear and radial masks

An optional `CompositionElement.mask` adds a fade to Shape, Polygon, filled path (including supported SVG imports), Image or Text. The document version remains 1; existing documents require no migration. Preview, agent stills and browser MP4 use the same renderer and qualified affine compositor.

```ts
import { makeLinearMask, updateElement, authorTransition, makeTransition, isMaskProperty } from './sdk/document';
document = updateElement(document, id, element => ({
  ...element, mask: makeLinearMask(element.base.width, element.base.height),
}));
document = updateElement(document, id, element => element.mask?.type === 'linear'
  ? { ...element, mask: { ...element.mask, angle: 35, inverted: true, strength: 0.8 } }
  : element);
document = authorTransition(document, id, 'maskX', makeTransition('mask-slide', 0, 30, 0, 80));
// Removal also removes the mask's numeric tracks. Undo restores both.
document = updateElement(document, id, element => ({
  ...element, mask: { type: 'none' }, tracks: element.tracks.filter(track => !isMaskProperty(track.property)),
}));
```

`LinearMask` has explicit fields `type:'linear'`, `enabled`, `x`, `y`, `angle`, `extent`, `inverted`, and `strength`. Position and extent are **local pixels**, independent of world/parent translation, scale, rotation, reflection and shear. Angle 0 points right and 90 points down. At the origin alpha is 1; after the positive extent it is `1-strength`. Inversion swaps those endpoints. Strength is in [0,1] and controls how much alpha the fade removes, separately from element opacity. An origin at (0,height/2), angle 0, extent width and strength 1 visibly fades left to right. Disabling leaves all paint intact and retains parameters/tracks.

The renderer projects the origin onto CSS's centred gradient line and emits equivalent stops within 0–100%, including when the origin or extent lies outside the box. The pinned parser ignores pixel stops and clamps percentages outside that range. Its existing guarded dependency transform also accepts Chromium's scientific-notation serialization of very small stops, which occurs at animation boundaries. Filtering completes before masking; own opacity applies once before parent effects. It never rewrites the stored geometry. `mask:{type:'none'}` and disabled typed masks override retained legacy `shapeAppearance.maskImage`; omission retains legacy behavior. The Inspector identifies retained raw masks as Custom (legacy), without attempting a lossy conversion. Choosing None suppresses them. Other legacy appearance and document fields remain intact.

The compact Mask section appears in the selected visual object's Inspector. None shows only the selector. Linear reveals five numeric fields, Enabled/Invert and Edit on canvas. Focused editing reuses the geometry canvas arrangement, displaying the actual renderer in local coordinates and a guide with origin/end handles. It fits even tiny targets, has screen-sized handles, arrow/Shift-arrow nudging, a Focus action, and Done/Escape. Numeric fields remain available. One drag/nudge gesture uses the ordinary coalesced history operation. Selection, locking, read-only views or removal close editing.

`maskX`, `maskY`, `maskAngle`, `maskExtent` and `maskStrength` use existing property tracks, easing, lifecycle, timeline and transition previews. Defaults live in the mask object. No mask defaults are required in old `base` objects. Positive extent and [0,1] strength endpoints are validated; their easing overshoot is clamped when rendering. While spatial mask tracks exist, the canvas guide is read-only and directs authors to edit the transitions. Removing a mask removes its tracks; disabling retains them. All edits use normal undo/redo, autosave, History and JSON paths.

V1 deliberately defers resource/layer masks, Group, Path, Video and perspective masks. Typed masks require a 2D composition: the current renderer enables perspective scene-wide when X/Y rotation is present, even on an unrelated element. Video's existing browser-native paint-history qualification does not establish a reliable product mask promise. Affine edge raster discrepancies remain subject to the unchanged compositor gates; see the Brief 14 evidence report for the independent browser controls and raw stress results. There is no Effects stack or new top-level toolbar section.

## Radial / elliptical masks

`RadialMask` adds `type:'radial', enabled, x, y, radiusX, radiusY, angle, softness, inverted, strength`. Centre and positive radii use target-local pixels; angle rotates the elliptical axes clockwise in degrees. It supports the same Shape, Polygon, FilledPath / supported SVG geometry, Text and Image targets in 2D affine scenes. Geometry and old documents stay unchanged.

Let `d = hypot(rotatedDX/radiusX, rotatedDY/radiusY)`. Softness is a normalized inward fraction in [0,1]: interior coverage is `clamp((1-d)/softness,0,1)`. At softness 0, coverage is 1 inside the ellipse and 0 outside, with four subpixel samples per local raster pixel. At 0.2, the transition occupies the outer 20% of each elliptical radius; increasing it widens the transition inward. This is separate from strength. Alpha is `1-strength*(1-coverage)`, or `1-strength*coverage` when inverted. Both are bounded by the finite target box.

The shared renderer generates an 8-bit PNG alpha bitmap at `ceil(width) × ceil(height)` in local coordinates. Native preview uses that bitmap as alpha; the guarded pinned exporter decodes the same bitmap and applies destination-in to the completed filtered local paint, then composes its full affine transform and opacity. This is Eddy-owned coverage, independent of CSS radial gradient parsing, WebGL and WebGPU. Only the current React-render URL is memoized; no canvas or frame-indexed mask cache survives unrelated frames.

The contextual Inspector offers None, Linear fade and Radial. Radial shows Centre X/Y, Radius X/Y, Angle, Softness %, Strength %, Enabled and Invert. Focused editing reuses the existing canvas mode: screen-sized centre, two radius and rotation handles, arrow/Shift-arrow nudges, outer ellipse plus dashed inner softness boundary, Focus and Done/Escape. Animated spatial masks retain the ordinary read-only guide policy.

`maskX`, `maskY`, `maskRadiusX`, `maskRadiusY`, `maskAngle`, `maskSoftness` and `maskStrength` use ordinary Eddy tracks. Radius endpoints must be positive; softness/strength endpoints must lie in [0,1]. Easing overshoot clamps at rendering. `maskProperties(element)` lists the applicable type-specific properties. Switching type replaces the record and removes mask tracks in one ordinary edit; Undo restores the exact prior record and tracks. Disable retains parameters/tracks; None suppresses legacy Shape masks.

```ts
import {makeRadialMask,updateElement,authorTransition,makeTransition,isMaskProperty} from './sdk/document';
document = updateElement(document, id, e => ({...e, mask: {
  ...makeRadialMask(e.base.width,e.base.height), x: 90, y: 70,
  radiusX: 80, radiusY: 45, angle: 25, softness: 0.3, strength: 0.9, inverted: false,
}}));
document = authorTransition(document,id,'maskRadiusX',makeTransition('expand-x',0,30,1,100));
document = authorTransition(document,id,'maskRadiusY',makeTransition('expand-y',0,30,1,70));
// Type changes/removal also remove incompatible mask tracks in the same edit.
document = updateElement(document,id,e=>({...e,mask:{type:'none'},tracks:e.tracks.filter(t=>!isMaskProperty(t.property))}));
```

Radial alpha surfaces are limited to 4096 pixels per side / 16777216 pixels. The preallocation estimate charges 12 bytes per target pixel (bitmap, staging RGBA, local content) plus frame output, rejecting above 256 MiB. The existing structured-surface exporter guard also checks actual cumulative allocations. Large targets, excessive simultaneous masks and pathological animated dimensions fail explicitly before alpha allocation. Normalized geometry coordinates/radii do not enlarge a target's local surface.

Qualification: `radial-mask-authoring-check.ts`, `mask-browser-check.ts --radial`, `radial-mask-resource-check.ts`, and `compositor-parity.ts --radial-masks`. The unchanged canonical and 15-case linear gates remain independent. `--radial-image-diagnostic` selects a saturated high-contrast stretched image; add `--unmasked-image-control` to isolate existing source resampling from mask alpha. These diagnostic failures remain visible separately from the qualified matrix; no lossless or codec threshold is relaxed.

Compound SVG children retain their native geometry when masked. Integration fixtures cover edited FilledPath controls, Polygon, native ellipse, ordered effects, animation and an affine interior focus region. A sheared radial region intersecting a sharp vector boundary retains a separate raw lossless residual. `radial-vector-native-edge-check.ts` reproduces it using standalone CSS/SVG and Canvas primitives, with no Eddy rendering or alpha generator: CSS matches preview exactly, Canvas matches export within one alpha level, and all smoothing controls retain the raw failure. The original failure remains recorded; this does not relax the qualified lossless gates or change effects-before-mask ordering.
