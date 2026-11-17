# BRIEF 07 COMPLETE

Ellipse parity is repaired. Rotated and nested transformed clipping are precisely narrowed to native CSS clip coverage; both remain strict canonical failures. The allowed repair-or-narrow completion criterion is met, with no new canonical regressions and unchanged authored geometry.

Base: final Brief 05 integrated HEAD `47a7e347a265d330a0d572b592a6d51e5b8ca70d`. Branch: `codex/clip-parity-repair`. Worktree: `C:\dev\Eddy\clip-parity-repair`. The main checkout remains clean at the base SHA. Commit identity is recorded in the external evidence's `provenance.json` and `report.md`.

Evidence: `C:\dev\Eddy\output\clip-parity-repair`. Qualification date: 9 October 2026, Australia/Adelaide. This report uses the actual final Brief 05 combined results, rather than historical isolated case counts.

| Current clip case | Before max RGB / alpha | Final max RGB / alpha | Final strict result |
|---|---:|---:|---|
| clip-rect | 0 / 0 | 0 / 0 | PASS |
| clip-ellipse | 141 / 141 | 8 / 8 | PASS |
| clip-inverted | 0 / 0 | 0 / 0 | PASS |
| clip-blur | 0 / 0 | 0 / 0 | PASS |
| clip-rotate | 198 / 198 | 67 / 67 | FAIL — IMPLEMENTATION, coverage narrowed |
| clip-transformed | 63 / 63 | 46 / 46 | FAIL — IMPLEMENTATION, coverage narrowed |

The six current clip cases ran before editing (`before/`). The regression was also run red before repair: `clip-composition-check.ts` rejected `clip-ellipse`'s FAIL classification. Final native/still, transparent alpha, actual encoder input and decoded MP4 evidence is in `canonical-final/`. The canonical runner and all its thresholds are unchanged: lossless mean ≤0.75, p99 ≤4, max ≤8; analytic tolerance 3; codec mean ≤2, p99 ≤12 and interior tolerance 6, including the existing Video colour-edge rule.

## Root cause and repair

On the pinned Chromium/Canvas backend, `CanvasRenderingContext2D.clip()` gives binary coverage for the tested curved/rotated boundaries. The old ellipse and rotated exports have zero partially covered edge pixels. Independent plain HTML/OffscreenCanvas controls reproduce this without React, Eddy, media or the exporter. Readback-oriented Canvas gives the same result. Filling the same path produces antialiased coverage.

The repository-controlled Remotion adapter now reuses CP-1's device-space completed-layer primitive for affine clipping. It temporarily suppresses the DOM clip and own opacity, renders the original content and filters, fills the existing local clip geometry with `destination-in` using the original total affine matrix, then applies own opacity once when merging. Existing cleanup restores DOM style values/priorities in `finally`; authored documents are untouched. The upstream path parser, Path2D fill rule, percentages, element/parent transforms and filter bounds remain unchanged. Every production Vite/esbuild exporter integration already calls this adapter.

This handles ellipse, inset, polygon, circle and path through the existing parser, rather than fixture branches. The evenodd hole remains exact. Clip-plus-blur remains exact and confirms filter-before-clip order. The renderer's dependency seam guards reject incompatible clip signatures/call counts.

## Residual coverage, independently reduced

Plain CSS `rotate(12deg)` with an inset clip agrees with filled Canvas geometry within 1. The editor's affine transform includes identity `rotateX(0deg)`/`rotateY(0deg)` terms and `preserve-3d`; native CSS clip coverage under that syntax differs from the geometrically equivalent native rectangle by 67. Canvas fill differs by the same amount. Local filled-surface resampling leaves max 75; serialized SVG/CSS clipping leaves max 67. These controls preserve effective geometry and isolate the native clip raster path.

A framework-free nested parent-scale/child-rotation/scale/opacity/blur control reproduces canonical native alpha mass exactly (421,997). Its equivalent native rectangle and direct Canvas fill both have alpha mass 414,323 and differ from the native clipped target by max 45. Eddy's final export matches the equivalent native rectangle within 1 at every RGB/alpha pixel; the simple rotated export matches its equivalent exactly. These are separate geometric oracles in `clip-composition-check.ts`, using the same independent RGB and alpha gates as qualification. They do not change canonical classifications.

All final errors greater than 8 are confined to boundary pixel centres: within 0.465 pixels of the rotated boundary and 0.876 pixels of the nested boundary. Pixel centres more than 2 pixels inside/outside have zero native/export error. `edge-analysis.json` computes these distances independently from the authored rectangle/ellipse and affine equations.

| Case | Native alpha mass | Old export mass | Final export mass | Pixels with alpha error >8, old → final |
|---|---:|---:|---:|---:|
| clip-ellipse | 3,135,276 | 3,135,480 | 3,135,187 | 408 → 0 |
| clip-rotate | 3,558,751 | 3,569,745 | 3,568,484 | 428 → 216 |
| clip-transformed | 421,997 | 414,336 | 414,295 | 229 → 345 |

The nested case has lower maximum error but more pixels above tolerance and almost unchanged alpha-mass discrepancy. It is still a meaningful strict failure. Whole-frame means do not certify it. The reduction establishes different native clip raster coverage for equivalent geometry; it does not prove that every possible renderer could never reproduce that coverage. Exact matching needs qualification of the native 3D-syntax clip raster primitive. This change retains original geometry, transforms and strict failures without offsets, snapping, pixel compensation or a platform exemption.

## Full canonical result and regressions

| Result | Brief 05 baseline | This branch |
|---|---:|---:|
| PASS | 24 | 25 |
| EDDY IMPLEMENTATION FAIL | 9 | 8 |
| BROWSER-NATIVE / PLATFORM FAIL | 1 | 1 |
| Total | 34 | 34 |

The runner retains exit 2 for nine raw failures. Remaining implementation cases: clip-rotate, clip-transformed, mask-scale, mask-rotate, mask-transformed, nested-transform, lifecycle-animation and polygon. Video retains its independently verified CP-6 native-paint classification.

`verification.json` asserts unchanged thresholds and case order, all 34 fixture/document JSON hashes, all 88 native reference PNG hashes, and all 114 non-clip still/encoder-input PNG hashes against integrated Brief 05. All 24 baseline passes remain PASS. All encoder inputs equal their still outputs exactly, and separate codec gates pass. CP-1's eight repaired cases retain zero RGB/alpha error. Text/image/video, Polygon, timing and all mask outputs are unchanged.

CP-2's mask-scale/mask-rotate/mask-transformed remain at max 158/253/61 respectively. Gradient-mask and genuine 3D roots retain their existing renderer path. There is no transformed-mask repair or new CP-2 shared primitive; clipping reuses only the already-qualified CP-1 device-space layer. SVG importing and stored path/point data are unchanged.

## Checks, source files and reproduction

Passed: both TypeScript projects; production Vite client/Worker build; clip-composition-check; layer-composition-check; native-canvas-paint-check; SVG import/render/decoded MP4; Polygon editor and export; namespace and namespace migration; evidence comparison; git diff --check. The full canonical run retains expected raw failures as above. The build retains its existing chunk-size warning.

```powershell
node --import tsx scripts/clip-composition-check.ts
node --import tsx scripts/compositor-parity.ts --output=C:/dev/Eddy/output/clip-parity-repair/repeat
```

Changed files: `scripts/web-renderer-source.ts`, `scripts/clip-composition-check.ts`, `docs/checks.md`, this report. Dependencies, qualification fixtures and thresholds are unchanged. Raw screenshots, videos, metrics, diagnostic source and logs stay outside source control. `probes/` retains the diagnostic sources; copy its TypeScript probes into the worktree's `.scratch/` directory to rerun their relative imports. Run commands from the isolated worktree with installed dependencies and FFmpeg.

Environment: Node 22.17.0, Remotion 4.0.489, HeadlessChrome 149.0.7790.0, DPR 1, ANGLE SwiftShader/GaneshGL, FFmpeg 2024-06-13 build 0060a368b1, Windows. The runner's historical baseline literal is unchanged; `provenance.json` identifies the actual source and adapter/runner hashes.

Resource limit: each affine clipped target adds one parent-viewport-sized intermediate tile; a 320×240 simple clip adds 307,200 allocated RGBA bytes. The tile is reused for coverage fill, with no extra mask canvas. This follows CP-1's existing device-space isolation and preserves raster placement. Large-scene memory/throughput and physical headed-browser/GPU coverage were not qualified.

Skipped: mask UI/CP-2 repairs, effects, SVG importer changes, general CP-5, deployment/storage/media-performance campaigns. Two strict clip coverage residuals remain. Work is committed on the isolated branch; nothing is merged or deployed.
