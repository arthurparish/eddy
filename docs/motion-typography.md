# Springs and editable typography

The Inspector and timeline magnifier offer Spring, Bounce and Elastic alongside existing cubic easing. Start/end frames define the complete finite duration. Spring has a Bounce control and advanced stiffness, damping, mass and settling controls. Numeric endpoints, timing, stable track IDs and the retained cubic curve remain editable. Choosing a cubic preset removes only the alternate easing.

The SDK exposes `makeSpring(bounce = 0.35)`, `makeSpringTransition(id,start,end,from,to,spring?)` and `motionProgress(progress,curve,easing?)`. Spring records contain `type`, `stiffness` (1–1000), `damping` (0.1–1000), `mass` (0.1–10) and `settling` (0.0001–0.1). The closed-form damped step response handles underdamped, critical and overdamped motion. Its envelope determines a time scale for the authored interval; at the final frame the exact target is held. There is no integrated playback state, real-time clock or dependence on seek order. Existing alpha, mask and effect clamps remain in force.

Text elements retain their original `text` and `textAppearance`. Optional `textAnimation` describes presentation and can be disabled without losing its settings. `makeTextAnimation(mode,start)` supplies the canonical defaults; `setTextAnimation(document,id,animation)` validates and copies the settings.

- **Stagger:** animate characters, words or laid-out lines from editable X/Y offsets, scale, rotation and opacity to their ordinary appearance. Duration is per unit; stagger is the gap between unit starts. Cubic, spring, bounce and elastic easing are available.
- **Typewriter:** reveal characters, words or lines over one total duration. Unicode graphemes preserve combining marks, emoji sequences and flags. Whitespace and the complete original layout remain reserved.
- **Counter:** interpolate from/to with 0–6 decimal places and editable prefix/suffix, retaining the original text for later ordinary editing. Values stay within ±1e12 and the combined affixes within 200 characters. Start and end values are exact.
- **Text changes:** retain up to 200 ascending, unique `{frame,text}` cues. The base text applies before the first cue. Counter mode takes presentation precedence; disabling it restores the ordinary text/cues.

Timing is in composition frames. Element and ancestor active ranges still gate output. Original copy, text settings, cues and easing survive Undo/Redo, autosave, History, duplication, JSON packaging and source/browser builds. Stagger and typewriter allow up to 2000 graphemes per text state; longer copy can use multiple Text elements.

Font loading and native Range measurements establish the shaped positions, wrapping and reading order from the complete text. Word and line pieces preserve their original spacing; character pieces use grapheme boundaries. Text/font/weight/line-height/tracking/box changes trigger a fresh measurement. Splitting into individual characters can change joining/ligature appearance during choreography; the completed state uses the original complete text. Fit size is disabled while choreography or text cues are present, because a single static content size cannot preserve all those states.

New text defaults to glyph-aware authoring: every composing agent's startup contract directs standalone labels/headings to use `textAppearance.alignment: 'visual'`, and shared baselines or changing copy that must stay anchored to use `'baseline'` with an explicit baseline Y. Agents build and inspect `glyphBounds` and `lineBaselines` with `eddy_get_text_layout` at settled/text-change frames. This is part of the normal workflow rather than optional capability discovery. Human Insert → Text and fresh type conversions also set `'visual'` explicitly.

Existing compositions retain their alignment. Omitted `textAppearance.alignment` and `alignment: 'layout'` use the original rendering path and preserve existing pixels, source, boxes and transform pivots. The Inspector offers **Line box (default)** for this legacy behavior, **First baseline**, and **Visible glyphs**, plus horizontal alignment. Agents preserve unrelated existing typography in revisions.

- `alignment: 'baseline', baseline: 60` places the first line's alphabetic baseline at Y=60 in the text box. Later lines retain normal spacing, including explicit blank lines. Baseline Y is a finite local pixel coordinate; it can lie outside the box. Text changes retain this anchor.
- `alignment: 'visual'` aligns full glyph-outline bounds to the left/centre/right of the box according to `textAlign`, and centres those bounds vertically. It accounts for ascenders, descenders, italic overhang and trailing letter spacing. This is geometric alignment, not optical balancing; changing the string can move its baseline. Layout width, wrapping and animation unit positions are established before this shared content translation.

`eddy_get_text_layout` retains `textBounds` and `lineRects` as browser layout rectangles and adds `glyphBounds`, `lineGlyphBounds`, `lineBaselines` and `alignmentOffset`. Baselines come from a browser inline baseline marker; glyph bounds use Canvas shaped-text metrics at the browser's actual line/run positions. Bounds describe full text after its chosen alignment and before choreography, element/ancestor transforms, clipping, masks and effects. They exclude whitespace-only runs, effect extents and antialias fringes. Empty/whitespace text has null glyph bounds. Per-line arrays share the existing 128-line truncation; aggregate bounds still cover all lines. Reads preserve source, document, preview position and build provenance. Alignment uses the same measurements in native preview, arbitrary seeking and PNG/MP4 rendering, with font/layout readiness participating in render delays.

Fit size is disabled for baseline/visual alignment so it cannot silently move an authored anchor. Existing line-box text remains eligible under the original guards. New fields are ordinary editable document data retained through Undo/Redo, autosave, project history, source handoff and portable JSON; existing compositions are not migrated or rewritten.

Live 2D motion and typography previews use native browser paint so playback does not wait for a full-scene asynchronous snapshot. PNG and encoder input retain completed-scene rasterization; authored Corner Pin scenes retain their existing surface path. They remain editable document data; transient canvases are never saved into the document. The same raster surface constraints apply: 2D scenes, 4096 pixels per side, 16,777,216 pixels and 256 MiB instrumented transient frame allocation. Video overlays wait for the actual requested decoded frame before capture. Arbitrary seek/cancellation of raster surfaces retains the last completed preview while the replacement frame is prepared. H.264 encoding remains lossy; codec metrics are reported separately from lossless comparisons. This is not Ticket 22 performance certification.

Checks:

```text
node --import tsx scripts/motion-typography-check.ts
node --import tsx scripts/motion-typography-parity.ts
node --import tsx scripts/motion-typography-browser-check.ts
node --import tsx scripts/text-layout-check.ts
node --import tsx scripts/typography-alignment-check.ts
node --import tsx scripts/motion-playback-check.ts
```

The parity adapter leaves canonical fixtures and thresholds unchanged and adds exact text/surface readiness for new fixtures. It records native/transparent PNG, actual encoder inputs and decoded H.264. Browser acceptance uses disposable local D1/R2 and the actual editor/source compiler. Evidence belongs outside source control at `C:/dev/Eddy/output/springs-typography`.

The playback check serves a local browser harness at port 4185. Run its normal Player check for the one-element control and the original workload (`--document=<project-snapshot.json>`). It samples displayed DOM/canvas frame markers during playback and fails if the displayed frame falls more than three frames behind. Paused frame correctness alone cannot establish live playback correctness.
