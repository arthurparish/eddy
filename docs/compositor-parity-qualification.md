# Compositor parity qualification

Baseline: `0f5a8322cf39c5a2eb58e62d8be19297fbad54c5`. Branch: `qualification/compositor-parity`. This pass changes only the dedicated runner and evidence. No effects implementation, production edits, dependency changes, deployment, authentication, storage or benchmark work.

The results below are historical. The [current CP-6 investigation](cp6-video-native-paint.md) establishes that the warm Video discrepancy belongs to Chromium's native desynchronized-canvas paint under SwiftShader. Current qualification retains the raw failure and exit 2, but distinguishes `FAIL — BROWSER NATIVE PAINT` when the independent controls verify this exact condition.

**The first effects tranche is blocked.** Completed-group opacity and blur are reproducibly wrong in the pinned browser rasterizer. A passing ordinary parent-blur fixture was insufficient: an abutting-child seam fixture exposes the missing group isolation.

## Reproduce

From the isolated worktree root, with existing dependencies, FFmpeg and Remotion's Chrome available:

```powershell
node --import tsx scripts/compositor-parity.ts
node --import tsx scripts/compositor-parity.ts --cases=opacity-overlap,parent-blur-seam --no-mp4
```

Optional `--output=<directory>`, `--cases=<comma-separated-ids>`, `--no-mp4`, `--no-instrument`. Default evidence is `.cache/compositor-parity/<timestamp>`. A complete run writes fixture documents and expectations, native/transparent screenshots, lossless stills, selected encoder inputs, MP4s, decoded frames, detailed metrics and a portable summary. Exit 2 means a reproduced raw parity failure (including a verified browser-native condition), 0 means selected cases pass, 1 means harness failure. Run with `node --import tsx`; the `tsx` CLI can normalize nonzero child exit codes.

The final run is retained locally in `.cache/compositor-parity/final`. Its portable numerical evidence is checked in as `compositor-parity-evidence.json`. Images, caches and build output remain outside source control as required by AGENTS.md. This runner is deliberately absent from package.json and the normal regression suite.

Environment: Node 22.17.0, HeadlessChrome 149.0.7790.0, Windows, DPR 1, Remotion/web-renderer 4.0.489, FFmpeg 2024-06-13 build 0060a368b1. All scenes are synthetic, 320×240, 30fps, 12 frames. A localhost server serves the bundle and synthetic assets; HTTPS requests, including dependency usage telemetry, are blocked through CDP. No project API or credentials are involved.

## Paths, expectations and tolerances

* A is a real paused Remotion Player using current DocumentRenderer, captured through Chromium Page.captureScreenshot at native composition size. It never passes through the Canvas exporter.
* B is renderStillOnWeb with the same immutable document and DocumentRenderer. Additionally, the public renderMediaOnWeb onFrame callback captures the actual VideoFrame entering the encoder. B and actual encoder input are compared independently.
* C is renderMediaOnWeb with the production H.264/MP4/muted defaults, decoded by FFmpeg with exact selected frame numbers. This exercises the same rendering API as ExportButton, while excluding project revision fetching and authentication.
* Black-background documents are identical across A/B/C. Separate transparent-background documents are identical across A/B and check alpha. H.264 MP4 has no alpha; it is not used as an alpha oracle.

Expectations are written in each fixture before rendering. Presence is resolved first. Children paint in local coordinates and source-over; child effects precede parent effects; layer/group opacity multiplies a completed layer/subtree once. Current CSS filter output is clipped/masked in target local space before opacity. A white opaque group's .5 opacity therefore gives alpha 128 in both single-child and overlap regions. Two .5 ancestors give 64. A half-opacity child under .5 group gives 64 alone and 128 where an opaque sibling covers it. The seam inside two abutting opaque rectangles must remain 255 after their completed parent is blurred.

Lossless comparisons use premultiplied RGB and an independent alpha comparison: mean error ≤0.75, p99 ≤4, maximum ≤8 on a 0–255 scale. Analytic flat-region probes allow ≤3. Maximum error is mandatory: a whole-frame average can conceal a missing one-pixel edge. Differences between straight RGB under zero alpha are ignored because they are invisible.

Codec error is measured separately against actual encoder input: mean ≤2, p99 ≤12 and flat probe regions ≤6 per RGB channel. Saturated decoded-video edges have YUV420 subsampling/ringing, so that case requires mean ≤2 and interior ≤6 while still reporting all edge errors. This exception never relaxes lossless requirements. Its flat interiors differ by at most 5 from encoder input in the observed run. Video's independent oracle checks source trim, dominant red/green channel, presence and interior alpha; it does not assume a particular decoded-media colour matrix. For the grayscale opacity failure, MP4 overlap remains about 191 versus native 128, far outside the interior tolerance.

## Complete matrix

All PASS rows agree across A/B, actual encoder input and selected decoded MP4 within the stated thresholds. All failure rows are **FAIL — IMPLEMENTATION**; lossless evidence establishes the failure before codec tolerance is considered.

| Fixture | Result | Observation |
|---|---|---|
| control | PASS | Opaque overlapping children, exact pixels. |
| opacity-overlap | FAIL — IMPLEMENTATION | Native/expected overlap alpha 128; still 192. Non-overlap 128 in both. |
| opacity-nested | FAIL — IMPLEMENTATION | Expected/native 64; still overlap 112. |
| opacity-child | FAIL — IMPLEMENTATION | Expected/native overlap 128; still 160. |
| parent-blur | PASS | This geometry hides most isolation error; max difference 2. Does not qualify general group blur. |
| parent-blur-seam | FAIL — IMPLEMENTATION | Native seam alpha 255; still 192.67, max error 64. |
| nested-blur | FAIL — IMPLEMENTATION | Child blur plus ancestor blur, max error 74. |
| parent-blur-child-glow | FAIL — IMPLEMENTATION | Child drop-shadow path plus ancestor blur, max error 166. |
| parent-blur-child-colour | PASS | Paint colourMix then parent blur, max error 2. Paint interpolation is not a colour filter. |
| parent-glow-opacity | FAIL — IMPLEMENTATION | Native overlap alpha 128; still 240. Even isolated/drop-shadow path mishandles opacity. |
| nested-glow | PASS | Child then parent glow, exact pixels at opacity 1. |
| fill-border-blur | FAIL — IMPLEMENTATION | RGB max 60, alpha max 59; fill/border processed separately. |
| fill-border-control | PASS | Unfiltered fill/border exact. |
| clip-rect | PASS | Hard inset and independent interior/outside alpha. |
| clip-ellipse | FAIL — IMPLEMENTATION | Local boundary raster differences, max 141; frame mean .321. |
| clip-inverted | PASS | Evenodd path hole, independent hole/rim probes. |
| mask-linear | PASS | Local linear alpha, exact; independent quarter/three-quarter probes. |
| mask-linear-inverse | PASS | Reversed alpha stops, exact. |
| mask-opacity | PASS | Local mask then own .5; max error 1. |
| mask-parent-opacity | PASS | Single masked child, own .5 then ancestor .5; max 1. Does not prove overlapping siblings. |
| mask-blur | PASS | Untransformed blur then local gradient mask, exact. |
| clip-blur | PASS | Untransformed blur then hard inset, exact. |
| mask-scale | FAIL — IMPLEMENTATION | .8 scale, boundary max 158, mean .657. |
| mask-rotate | FAIL — IMPLEMENTATION | Rotation loses local geometry; max 253, mean 24.09. |
| clip-rotate | FAIL — IMPLEMENTATION | Rotated boundary, max 198, mean .397. |
| clip-transformed | FAIL — IMPLEMENTATION | Nested scale/translation, rotation, blur, own/parent opacity; boundary max 63. |
| mask-transformed | FAIL — IMPLEMENTATION | Same combined transforms on gradient; max 61, mean 2.718. |
| nested-transform | FAIL — IMPLEMENTATION | Pure nested centre-origin scales/translations have local edge max 16; interior agrees. |
| lifecycle-animation | FAIL — IMPLEMENTATION | Presence boundaries pass; overlap opacity fails at frames 3/5/8: 223/251, 159/219, 63/112 native/still. |
| text | PASS | Arial raster plus .6 opacity, max error 1. |
| polygon | FAIL — IMPLEMENTATION | Inline SVG overflow stroke missing outside viewport; RGB max 77, alpha max 153. |
| image-fill | PASS | Canonical full-box fill and .5 opacity, exact. |
| image | PASS | Standalone decoded Image and .5 opacity, exact. |
| video | FAIL — IMPLEMENTATION in full sequence; isolated PASS | Trim, dominant colour, interior alpha and active boundaries pass. Full-sequence bottom edge row differs up to alpha 41, also in encoder input. Running video alone, after image, or after control passes (max 1). |

Totals: **16 PASS, 18 FAIL — IMPLEMENTATION**. The Video samples are frames 0/1/4/9/10; lifecycle samples 1/2/3/5/8/9/10; other cases use frame 4.

**UNSUPPORTED:** URL/image masks, radial-gradient masks and external URL clip paths are deliberately rejected by assertWebRenderSupported; each rejection is asserted by the runner. A child brightness filter is also unavailable in the current document vocabulary, rather than an observed rendering failure. No new effect or arbitrary style property was added to simulate it.

No tested current semantic contract required a PRODUCT DECISION REQUIRED verdict. Future decisions still required: effect-stack position relative to masks, colour processing space/range, effect bounds/feather policy, surface limits, and whether a documented one-pixel native/Canvas raster difference is acceptable. The qualification retains strict failures for the edge cases; a future approved edge policy must remain separate from clear opacity, filter-order and transform defects.

## Reproduced defects and cause confidence

1. **Completed-layer/subtree isolation is missing for ordinary opacity and blur.** Exact analytic opacity and seam probes prove this. Dependency source setOpacity multiplies context globalAlpha; drawElement leaves it active for descendants. Ordinary blur stays a context filter for separate child/fill/border draws. Only masks, drop-shadow and non-2D transforms trigger the pinned precomposition path. Fill/border failure is consistent with separate paint operations. Parent glow/opacity demonstrates that merely forcing an existing isolation path is not an adequate workaround.
2. **Nested filters lose ancestor processing.** Source setFilter assigns ctx.filter when a child has a filter, replacing the ancestor string; nested-blur and parent-blur-child-glow reproduce the pixel error. A paint-only colourMix control passes. This is not evidence that brightness/contrast/hue stacks work.
3. **Precomposed gradient targets lose affine geometry.** mask-rotate reproduces a material rotation error independently of blur and opacity. Source processNode resets the destination transform and draws the temporary surface into rectAfterTransforms, an axis-aligned bounding rectangle; it uses a projective transform only for the separate 3D path. This explains the observed 2D rotation failure. Scale-only also fails at its edge; its exact bounds/padding cause needs further debugging.
4. **Smaller raster-boundary mismatches remain.** Ellipse and rotated hard clips, nested scales, Polygon overflow stroke and the full-sequence decoded-Video bottom row are observed lossless failures. Polygon loses two rows of bottom stroke outside the SVG viewport (native alpha mass 2,084,280 versus 2,028,884). Video's bottom y=164 row differs while interior alpha is approximately 128. Unlike the other minimized cases, Video passes standalone and after only image/control; its warm-state trigger has not yet been minimized beyond the full sequence. These facts are established; exact fixes for clip antialiasing, fractional geometry and Video source bounds are not yet established. No source-colour fidelity claim is inferred from the synthetic video's dominant-channel test.

## Surface/resource observations

These are instrumented **exporter OffscreenCanvas allocations for one still**, not native GPU memory, peak live memory or a throughput benchmark. Four bytes per pixel are approximate RGBA payload only; decoded media, GPU copies, encoder buffers and allocator overhead are excluded. Instrumentation counts drawing calls separately from composition passes; it does not equate a draw with a full-frame pass. The pinned internal drawn3dPixels counter also includes ordinary precomposition and does not prove 3D was used.

| Case | Output + intermediate dimensions | Intermediate count / merges | Allocated RGBA bytes |
|---|---|---:|---:|
| ordinary opacity, blur, fill/border | 320×240 output only | 0 | 307,200 |
| linear mask, mask blur, transformed mask | 320×240 + 206×146 | 1 precompose/merge; gradient destination-in is an additional paint | 427,504 |
| parent blur + child glow | 320×240 + 150×130 | 1 | 385,200 |
| parent glow + opacity | 320×240 + 334×234 | 1 | 619,824 |
| nested glow | 320×240 + 334×234 + 150×130 | 2 | 697,824 |

The mask target is nominally 200×140 but its allocation is 206×146: an extra 6px in each dimension is observed, while the exact computed-style contributor to that allowance was not independently instrumented. Adding 6px blur does not enlarge that allocation; this mask intentionally clips the filter result to target-local alpha. Ordinary blur creates no intermediate surface, so this run cannot quantify the correct isolated blur allocation. The nominal 280×180 parent glow becomes 334×234; child glow's 120×100 becomes 150×130. The pinned drop-shadow bounds code adds 3×radius per side plus existing bounds allowance. Nested effects increase measured surface count and payload. Correct future isolation will add surfaces to ordinary opacity/blur cases; this pass supplies evidence, not a peak-memory estimate or optimization.

## First-tranche gates

| Candidate | Gate | Prerequisite |
|---|---|---|
| Ordered per-element filter stack | BLOCKED | Completed-layer processing and nested child→parent filter order. Exact future permutations then need qualification. |
| Blur | BLOCKED | Group seams, nested filters, fill/border and bounds. |
| Brightness | NEEDS QUALIFICATION | No current document primitive; after isolation repair, qualify identity and nonidentity values across parent/child combinations. |
| Contrast | NEEDS QUALIFICATION | Same; thresholds/clamping and colour space are untested. |
| Saturation | NEEDS QUALIFICATION | Same; colour/media fixtures required. |
| Hue | NEEDS QUALIFICATION | Same; colour/media fixtures required. |
| Target-owned rectangle masks | BLOCKED | Untransformed hard inset passes, transformed clips and generic group opacity do not. |
| Target-owned ellipse masks | BLOCKED | Local ellipse boundary already fails strict lossless tolerance. |
| Inversion | BLOCKED | Evenodd hole and reversed gradient pass in tested local forms, but editable-mask inversion under transforms is not qualified. |
| Structured linear alpha fades | BLOCKED | Plain fades pass; scaled/rotated masked target does not. |

No general first-class capability is READY. The narrow untransformed hard-rectangle, evenodd-hole and linear-fade backend forms are proven controls, not a qualification of their unrestricted editable equivalents.

## Follow-up engineering tickets

These are proposed tickets/implementation briefs, not issues created in an external tracker. No production fixes belong in this qualification branch.

1. **CP-1 — Correct completed-layer/subtree effects and opacity.** At the DocumentRenderer/browser-export integration seam, evaluate a pinned upstream fix or a focused shared precomposition operation. Composite children and a Shape's fill/border before applying their layer filters and opacity; child filters must feed parent filters, and presence must resolve before allocation. Do not fake isolation with a glow or repair only opaque groups. Acceptance: opacity-overlap/nested/child, parent-blur-seam, nested-blur, parent-blur-child-glow, parent-glow-opacity, fill-border-blur and lifecycle-animation pass A/B/encoder/C; controls retain current behavior. Start with `--cases=opacity-overlap,parent-blur-seam --no-mp4`. Likely integration modules: DocumentRenderer.tsx and export adapter/dependency configuration. Coordinate with the renderer/document lane; no schema work is necessary for this fix.
2. **CP-2 — Preserve affine local space for precomposed masks.** Fix the 2D merge's actual affine transform and local mask bounds/padding rather than stretching into a transformed bounding rectangle. Investigate the scale-only boundary independently. Acceptance: mask-scale, mask-rotate, mask-transformed and existing local mask controls pass; add off-axis nested rotations and gradients in other directions. Likely shared renderer/export adapter or pinned dependency fix. Depends on a stable compositing contract from CP-1, but transform investigation can proceed independently.
3. **CP-3 — Qualify and repair clip/scale boundary rasterization.** Minimize clip-ellipse, clip-rotate, clip-transformed and nested-transform. Determine actual coordinate/coverage errors versus native/Canvas antialiasing; retain max-error and alpha-mass evidence. Repair deterministic geometry errors. Any narrowly relaxed edge policy needs an explicit product decision and must exclude interior opacity/filter defects. Accept current strict runner or a reviewed spatial edge criterion, never a whole-frame mean alone. Can investigate independently of CP-1/CP-2.
4. **CP-4 — Preserve SVG overflow stroke in browser rasterization.** Keep the serialized Polygon/FilledPath drawable's paint bounds outside its nominal viewBox without moving/scaling authored geometry. Acceptance: polygon retains native bottom/side strokes and alpha mass; add a FilledPath curve/stroke with overflow, including scale and opacity. Likely DocumentRenderer SVG wrapper or export SVG raster adapter. Coordinate with polygon editor owner; independent investigation, integration after CP-1 contract.
5. **CP-5 — Minimize the warmed-preview Video edge mismatch.** Reproduce with the full runner: the 180×120 video draw's bottom y=164 row differs (alpha max 41). Standalone `--cases=video` and shorter control/image→video sequences pass; preserve these as cold controls. Minimize the prior scene/render state and check source-canvas display versus exporter drawImage rounding/resampling before proposing a fix. Do not add caching, seeking or decode-performance work. Acceptance: full and isolated video frames 0/1/4/9/10 pass tight lossless alpha/RGB while trim, presence and codec interiors remain correct. Exact responsible module is not proven; involve Video.tsx owner only if source paint is causal. Independent of CP-1; no edits to media internals in this branch.
6. **CP-6 — Qualify the proposed filter/mask vocabulary after repairs.** Decide filter/mask order, colour space and bounded surface policy, then create isolated structured-fixture qualification for brightness/contrast/saturation/hue, ordered permutations, rectangle/ellipse inversion, all element kinds and nesting. Do not declare a CSS string valid because its API exists. Mandatory gate after CP-1/CP-2 and relevant edge/overflow fixes; this ticket supplies prerequisites for effects implementation, not authorization to implement effects now.
7. **CP-7 — Promote resolved cases to mandatory regressions.** For each fixed family, move its passing oracle into the relevant renderer/export checks; keep remaining known-failure cases in this standalone runner. Record runtime/dependency versions, preserve alpha and actual encoder-input checks, and establish allocation/bounds ceilings from corrected surfaces. Can proceed per family as its owning ticket passes.

## Hostile self-review

The comparisons use distinct native DOM, Canvas still, actual encoder input and decoded-codec paths. The same documents are used within each comparison, and opaque analytic overlap probes land inside actual intersections. Transparent captures verify outside alpha 0. Codec noise is assessed against input and cannot erase any lossless failure. A stricter max check corrected earlier false PASS labels for local edges. The seam fixture corrected an overly reassuring parent-blur control. Unsupported masks are never rendered past the guard. Brightness was never simulated with an invented document property.

Repeated opacity, seam and rotated-mask PNGs are byte-identical with instrumentation disabled; both native and exporter hashes matched the instrumented full run. A complete uninstrumented repeat also reproduces every verdict, including the warmed-preview Video failure. Isolated Video and shorter control/image→video sequences pass; those cold-control results are preserved in the numerical evidence. Pixel facts and likely source causes are distinguished above. This is one pinned browser/OS qualification, not proof for all browsers, fonts, media, 3D, blend modes or custom shaders. No files owned by other active production lanes were changed.
