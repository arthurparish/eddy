# CP-6: native desynchronized-canvas paint

Investigated from integrated HEAD `c04fb2ae684ae5eda0a41a9b41f272a6936ef633`, after reading the current `compositor-parity-current-d1c23e` report and failure map. The discrepancy still reproduces. Its owner is **D: Chromium's native desynchronized-canvas paint path under SwiftShader**, rather than Eddy's export compositor or media decoding. Remotion 4.0.489 selects `getContext('2d', {alpha:true, desynchronized:true})` for preview; that selects the affected browser path but is not necessary to reproduce the error with any media code.

## Evidence and correct surface

| Control | Native/still maximum alpha error |
|---|---:|
| Cold Video | 1 |
| Video after an ordinary rectangle | 1 |
| Video after a rotated rectangle | 41 |
| Same rotated precursor, native screenshots only | 41 |
| Plain white canvas after a 3D rotated div, no framework/media/exporter | 41 |
| Same canvas with a normal synchronized 2D context | 1 |
| Same canvas at 1:1 intrinsic/display dimensions | 1 |
| Plain 2D rotation, or identity 3D transform alone | 1 |
| Masked/clipped 3D rotated native precursor | 41 |
| 3D rotated precursor with no precursor screenshot | 41 |

The affected native row is **y=164, x=45..224**, exactly 180 pixels. Native alpha is 87; still alpha is 128. Native interior alpha is 127 (ordinary rounding); still interior alpha is 128. Both surfaces end at y=165. The source canvas has alpha 255 at every pixel. Its intrinsic dimensions are 64x36; CSS and DOMRect dimensions are 180x120 at (45,45); DPR is 1. All four world boundaries land on integer device pixels. Cover fitting scales the 64x36 source to 213.333..x120 and crops horizontally; the bottom boundary still lies exactly at 165. No DOM geometry, lifetime, trim, dominant-colour or interior-alpha error explains the missing native coverage.

**Export is the correct surface.** A fresh-page native capture agrees with the still within max 1. The native discrepancy can be generated without invoking any exporter. All selected encoder inputs match still pixels exactly (max 0), including the bottom row. Decoded H.264 satisfies the existing Video codec gate: mean error at most 1.1761 and interior channel error at most 5/255. YUV420 edge errors are separately reported, and decoded MP4 does not establish alpha correctness.

The qualification backend is HeadlessChrome 149.0.7790.0, ANGLE SwiftShader (Vulkan Subzero), Skia GaneshGL. The same Chromium binary using hardware ANGLE/D3D11 passes both the plain-canvas sequence and actual warm Video. Installed headless Chrome 155.0.8059.39 also passes the plain-canvas sequence under its observed D3D11 backend. That does **not** establish that a version update fixes SwiftShader. This is an observed backend-dependent paint-history condition, not a claim about all Chromium browsers or a located Chromium source-code defect.

## Smallest reproduction

In a fresh transparent page, paint and remove one white div with `transform: rotateX(12deg)`. Then paint one opaque white 64x36 canvas at CSS (45,45), 180x120, opacity .5, using `getContext('2d', {desynchronized:true})`. Wait two animation frames at each step and take a native screenshot. Under the qualification backend the last displayed row has alpha 87 instead of approximately 128. No clip, mask, object-fit, nesting, Player, React, video asset, decoder or export is required. Removing the precursor, desynchronization or intrinsic/display scaling eliminates the discrepancy. A 2D rotated precursor with `rotateX(0deg)` also reproduces the original Eddy transform-chain condition.

```text
node --import tsx scripts/native-canvas-paint-check.ts --output=<absolute-directory>
node --import tsx scripts/compositor-parity.ts --cases=video --output=<absolute-directory>
node --import tsx scripts/compositor-parity.ts --cases=mask-rotate,video --output=<absolute-directory>
```

The first command is an assert-based regression/ownership control. It writes an automatically replaying `repro.html`, native images, context attributes, device geometry and actual browser/GPU metadata. It accepts either the exact known artifact or correct output; an unfamiliar error fails. Negative guards verify that damaged export alpha, an unrelated native interior error and an unfamiliar edge signature cannot receive the known-artifact classification.

## Qualification change and resulting canonical case

The canonical runner preserves the existing fixtures, all thresholds, warm screenshots, stills, encoder inputs, decoded frames, failure strings and **exit 2 for any raw parity failure**. It adds `rawParity` separately from ownership. For Video, it may emit `FAIL — BROWSER NATIVE PAINT` only when:

- every original failure concerns native/still or native/encoder parity, with all independent content/codec checks passing;
- the framework-free browser controls reproduce the exact known signature on this runtime;
- fresh-page native Video agrees with export under the unchanged lossless thresholds;
- the warm/cold difference matches the specific bottom-row signature on active frames;
- source pixels are opaque and actual intrinsic/CSS/device geometry matches this canonical case.

Any failed condition retains `FAIL — IMPLEMENTATION`; no other case receives this distinction. `--no-mp4` explicitly reports still-only verification. The full default suite remains **16 PASS / 18 raw FAIL**, now distinguished as **17 FAIL — IMPLEMENTATION / 1 FAIL — BROWSER NATIVE PAINT**. CP-6 remains an observable preview limitation on the affected backend, but should cease to count as an Eddy export/compositor implementation defect. Its browser owner and correct export surface have been independently demonstrated.

No product renderer, exporter, shared SVG/Polygon geometry, media seek fence, dependency or deployment changed. No desynchronization/performance workaround is imposed on users. Physical headed-browser presentation and the exact Chromium shader/raster implementation were not qualified. `Page.captureScreenshot(fromSurface:false)` was attempted; this headless shell rejected it with `Unable to capture screenshot`, so that alternative cannot prove physical display behavior.

The [HTML canvas standard](https://html.spec.whatwg.org/multipage/canvas.html#concept-canvas-desynchronized) and [Chromium's explanation of desynchronized contexts](https://developer.chrome.com/blog/desynchronized) describe how this hint can bypass ordinary compositing. They support the path distinction; the exact edge defect is established by the local differential reproduction, not by those documents.

Local evidence: `C:/dev/Eddy/output/cp6-video-native-paint/` (full before/after suites, reduced sequences, native controls, platform controls, source/DOM data, PNGs, encoder inputs and decoded MP4s). Image/build artifacts remain outside source control. Historical qualification evidence is retained as historical evidence.
