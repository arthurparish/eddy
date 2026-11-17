# Browser MP4 export

The Project workspace exports the selected immutable saved working/committed revision or explicitly viewed run build. It fetches that target from D1 through the Worker and renders its `CompositionDocument` with the same `DocumentRenderer` used by preview. Image and video assets load from project-owned, same-origin R2 URLs. Changing the visible composition after export starts cannot retarget that export.

`@remotion/web-renderer` checks browser capabilities before rendering silent H.264 MP4. Export shows progress, offers cancel, and returns a browser Blob download. Reloading or closing the tab cancels work. Unsupported WebCodecs/H.264 combinations show a capability error. Export does not claim a writer, modify a revision, or store the resulting MP4 in R2. Local editor changes must finish autosaving before MP4 export is available; explicit Save version is not required.

If the browser reclaims the video encoder, export releases the failed encoder and restarts once with software encoding preferred, retaining the original document, timescale and cancellation signal. Progress says “Rendering again” during recovery. A second reclamation stops with advice to keep the tab open and retry. Storage quota and other rendering failures are not retried. The pinned renderer transform awaits output cancellation and lets it force-close failed sources, preventing cleanup from leaking a rejected promise.

`npm run export:codec-check` injects codec reclamation into the real browser export path. It checks successful recovery, bounded repeated failure, unrelated encoding/storage failures, cancellation during recovery, encoder release, exact H.264 frame count, one revision read/download and valid canvas text settings.

Opacity, clipping and blend isolation use intermediate canvases bounded to visible paint, aligned to the parent device-pixel grid. Layers with filter outsets retain the full parent viewport. A solid background with no children, border, shadow or outline applies opacity directly. This avoids allocating a full-resolution canvas for every small translucent detail. Progress includes rendered and total frame counts, pinned to the exported revision and timescale and reset on encoder recovery.

The renderer scaffold lives in a closed shadow root with its own Remotion preview CSS. This isolates its temporary style changes from the full editor and prevents host selectors from changing export paint. Normal renderer yielding and cancellation remain enabled.

`npm run export:latency-check` exports a synthetic 1080p scene containing 128 translucent bars, with and without borders. It requires all frames and an MP4 within 30 seconds, and less than 20 million composited source pixels per frame. A conflicting host stylesheet must not change the encoder input pixels. The pixel-work limit catches full-frame intermediate canvases independently of machine speed. Use `--document=<path>` to replay a captured composition/project outside source control, `--frames=3` to measure startup, and `--budget-ms=<milliseconds>` for a complete long export. `--editor` runs the full editor against disposable local D1/R2 resources; `--serve` keeps the reproduction open for testing another browser. A frame limit applies only to export, preserving the full editor timeline. Metrics and MP4 output stay in `.cache/export-latency/` unless `--output=<directory>` is supplied.

`npm run export:site-smoke` exercises primitives, still images, uploaded H.264 video and a 1920×1080 30 fps export in a real browser. Its generated files and temporary D1/R2 store are disposable.

`npm run export:fidelity-check` compares a native Player screenshot with the actual browser encoder input and a decoded H.264 frame. It uses the real `DocumentRenderer` and `ExportButton`, a synthetic immutable revision served over localhost, and no database, session or migrations. The 1000×600 fixture contains 18px Arial text, a filled rounded rectangle and a transparent 2px purple border under a 1920×1080 group scaled by `0.5555555556`. It also checks that animated X/Y rotation keeps perspective on scaled ancestors. Chromium, ffmpeg and ffprobe are test tools only; production export remains in the browser.

The check asserts exact output dimensions, text raster agreement and stroke retention in each quadrant. It allows H.264 chroma loss on thin colored strokes, while checking the lossless encoder input more tightly. Artifacts and raster instrumentation stay in `.cache/mp4-fidelity/` (ignored). Run these independent PowerShell controls from this checkout:

```powershell
npm run export:fidelity-check
$env:EDDY_REPRO_SCALE='1'; npm run export:fidelity-check
$env:EDDY_REPRO_NO_PARENT='1'; npm run export:fidelity-check
Remove-Item Env:EDDY_REPRO_SCALE, Env:EDDY_REPRO_NO_PARENT
$env:EDDY_REPRO_BORDER='opaque'; npm run export:fidelity-check
Remove-Item Env:EDDY_REPRO_BORDER
$env:EDDY_REPRO_RADIUS='36'; npm run export:fidelity-check
Remove-Item Env:EDDY_REPRO_RADIUS
```

## Renderer constraints

Flat frames omit perspective so the browser renderer draws text directly at the output resolution. Frames with X/Y rotation retain perspective, including on scaled ancestors. Transparent shape borders use CSS borders; the previous SVG raster path lost border geometry during export. The fidelity check protects both behaviors.

H.264 chroma subsampling can soften thin colored edges. Actual 3D frames use the existing WebGL path; they do not gain the flat-frame text sharpness. Validate downloaded fonts and the final export in the target browser when publishing creative work.
