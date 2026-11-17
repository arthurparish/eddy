# Transformed mask parity repair

Brief 08 starts at final Brief 05 integrated HEAD `47a7e347a265d330a0d572b592a6d51e5b8ca70d` in isolated branch `codex/brief08-transformed-mask-parity`, worktree `C:/dev/Eddy/brief08-transformed-masks`. The canonical checkout is untouched. Nothing is merged or deployed.

## Current reproduction

Read `C:/dev/Eddy/output/compositor-parity-integrated/report.md` before implementation. Two independent current runs reproduce all three transformed-mask failures, while mask-linear, mask-linear-inverse, mask-opacity, mask-parent-opacity and mask-blur pass. Their native/export pixels and metrics match Brief 05. Brief 02's integrated completed-layer repair did not change these CP-2 failures.

| Case | Before mean / p99 / max RGB and alpha | After mean / p99 / max | Result |
| --- | --- | --- | --- |
| mask-scale | 0.656862 / 2 / 158 | 0.116667 / 1 / 1 | PASS |
| mask-rotate | 24.089896 / 249 / 253 | 0.000039 / 0 / 1 | PASS |
| mask-transformed | 2.717578 / 57 / 61 | 0.075573 / 1 / 8 | PASS |

Qualification thresholds are unchanged: lossless mean <=0.75, p99 <=4, max <=8; analytic tolerance 3. The maximum of 8 in mask-transformed is retained rather than rounded away.

## Coordinate spaces and root cause

Let `P` be the current destination cutout's document-space origin, `C` the mask surface's cutout origin, `S` the export scale, and `M` the accumulated affine matrix.

| Space | Representation and relationship |
| --- | --- |
| Document/world | CSS layout coordinates measured after calculateTransforms temporarily removes applicable transforms. Element dimensions and cutouts use this common untransformed layout space. |
| Element local | Content and gradient coordinates relative to the element's border box, including its width/height and centre transform origin. |
| Parent/group | Each ancestor contributes its transform conjugated around its layout-space transform origin. calculateTransforms multiplies ancestor-to-child matrices into `M`; layouts/translations remain in the measured coordinates. |
| Temporary surface | `createLayer` completes content with the outer transforms and mask removed. A layout point `u` occupies pixel `S * (u - C)`. Child effects/opacity use the integrated Brief 02 adapter. |
| Mask geometry | `handleMask` creates the local gradient at `S * (dimensions.origin - C)` with dimensions scaled by `S`, then multiplies the completed local content with destination-in. |
| Destination/composite | `setTransform` installs `S * T(-P) * M * T(P)`. Drawing the surface into `(C - P, cutout.width, cutout.height)` gives the intended output point `S * (M(u) - P)`. |

The old 2D path reset the context matrix to identity, transformed the surface rectangle's corners into an axis-aligned bounding rectangle, rounded that rectangle, and stretched the local texture into it. Corner bounds cannot preserve rotation, shear, reflection or the local gradient direction. Even scale-only geometry changed because the rounded destination rectangle independently rescaled its transparent padding. The 3D path already had a distinct projective operation and is unchanged.

The repair uses the existing guarded dependency transform shared by Vite and every esbuild exporter harness. For a 2D mask it merges the completed local surface through `M`, with the precise local cutout as the source/destination relationship. It uses the mask's own local box instead of unrelated outline/subtree padding. The isolated affine-merge experiment reduced rotation max 253 to 22; exact local bounds then reduced it to 1. This distinguishes the affine error from the texture-padding coverage error.

## Completed layers and bounds

The integrated CP-1 opacity and filter paths remain the source of truth. Local blur/glow completes before masking; child paint/effects complete before own filtering; own opacity remains applied once. The masked layer then feeds the parent layer's filter/opacity. Reinstating a precomposited local filter before `createLayer` lets the existing guarded CP-1 path perform this operation; outer transform disposal restores the original style. The mask merge does not apply that filter a second time after masking.

Culling checks the affine-transformed cutout against the destination viewport. An untransformed box outside the viewport can still scale/rotate into visible output. The `mask-entering-viewport` regression demonstrates that omission and its repair (max 255 to 1).

The mask clips filtered output to its local border box, so the mask surface needs no rotated-world bounding allocation. Filter intermediates retain CP-1's calculated expansion before cropping through the mask; no arbitrary large padding or document/schema change is introduced.

| Still case | Output and intermediate dimensions | Approximate allocated RGBA bytes |
| --- | --- | ---: |
| Linear, inverse, scale, rotate | 320x240 + 200x140 | 419,200 |
| Mask opacity | 320x240 + 2 x 200x140 | 531,200 |
| Parent opacity + mask | 2 x 320x240 + 2 x 200x140 | 838,400 |
| Mask blur | 320x240 + 200x140 + 2 x 242x182 | 771,552 |
| Canonical mask-transformed | 2 x 320x240 + 200x140 + 2 x 224x164 | 1,020,288 |
| 100x80 scale / 0.001x0.002 scale | 320x240 + 200x140 in both cases | 419,200 |
| Child mask plus parent blur/opacity | 320x240 + 2 x 332x251 + 200x140 + 2 x 224x164 | 1,379,744 |
| Mask glow | 320x240 + 200x140 + 2 x 230x170 | 732,000 |

Previously the ordinary mask intermediate was 206x146. The repaired surface saves 8,304 RGBA bytes per corresponding allocation. The glow case adds the correctly completed local filter intermediates. These observations sum instrumented OffscreenCanvas dimensions times four bytes; they are not peak-live, browser-process or GPU memory measurements. Extreme affine transforms do not grow the local mask allocation. Large authored local boxes and CP-1's parent-viewport opacity allocation retain their existing limits.

## Qualification and residuals

Canonical 34: **27 PASS / 6 Eddy implementation FAIL / 1 verified browser-native FAIL**, compared with Brief 05's 24/9/1. The raw runner still exits 2. All 24 previous passes remain passing; all eight CP-1 repair cases remain exact. The remaining canonical Eddy cases are clip-ellipse, clip-rotate, clip-transformed, nested-transform, lifecycle-animation and polygon. Video retains the exact independently verified browser-native classification. Existing supplemental SVG remains 3 PASS / 3 FAIL, outside the canonical denominator.

All eight canonical masks pass opaque/transparent native-vs-still, actual encoder input and decoded MP4 gates. No canonical mask failure remains. Canonical fixtures, unsupported guards, thresholds and denominator are unchanged.

Seven separate synthetic stress cases use `--mask-regressions`. Viewport entry, extreme scales and completed image-child/parent effects pass. Three pre-existing failures are materially reduced to localized boundary coverage residuals; they retain raw FAIL classifications under the original thresholds:

| Stress case | Before alpha mean / max | After mean / p99 / max | Pixels with error >8 | Farthest such pixel from a transformed mask edge |
| --- | --- | --- | ---: | ---: |
| mask-nested-rotate | 20.840052 / 253 | 0.109010 / 1 / 69 | 136 | 1.170 px |
| mask-skew-inverse | 61.589141 / 253 | 0.177305 / 1 / 112 | 197 | 0.845 px |
| mask-glow | 44.580859 / 255 | 0.028307 / 0 / 22 | 56 | 0.505 px |

Inverse affine mapping locates these errors at mask boundaries: beyond two destination pixels from an edge, interior alpha max is 1 and outside alpha max is 0. The regression also checks premultiplied RGB there. These are observed coverage residuals; this brief does not claim a proven upstream rasterizer cause or unrestricted mask parity. Neither their low means nor the separate interior gate replaces the strict raw qualification.

## Reproduction and evidence

```powershell
node --import tsx scripts/mask-composition-check.ts
node --import tsx scripts/compositor-parity.ts --mask-regressions --output=<evidence-directory>
node --import tsx scripts/compositor-parity.ts --output=<evidence-directory>
```

Retained local evidence: `C:/dev/Eddy/output/brief08-transformed-masks/`. `before/` and `before-repeat/` reproduce the integrated failure; `affine-merge/` and `tight-local-bounds/` distinguish the causes. `canonical/`, `supplemental-mask/`, `supplemental-svg/`, `residual-localization.json`, `verification.json`, `provenance.json`, command logs and `report.md` contain final qualification, regression comparisons, identities and allocation observations. Build output and pixel evidence remain outside source control.

Checks: all TypeScript projects, Vite client/Worker build, namespace and namespace migration, mask regression, CP-1 layer regression, CP-6 native paint/negative ownership regression, SVG import, Polygon editor/export, canonical 34, supplemental mask and SVG qualification, and whitespace check. The build retains its existing chunk-size warning. Runtime remains Remotion 4.0.489, HeadlessChrome 149.0.7790.0, Windows/DPR 1/SwiftShader.

Skipped: mask product UI, new effects/schema, storage campaigns, deployment and merge. Limits: the three supplemental mask edge residuals above, existing six canonical Eddy residuals and one native preview artifact; physical headed-browser and large-scene/GPU memory qualification were not performed.
