# Remaining compositor parity repair

Brief 10 starts at `2f4d3b45bfde7f1df24b8ba89dbf8b808b635a90`. The five owned failures were reproduced before editing with the unchanged canonical runner.

`DocumentRenderer` previously sent every transformed 2D element through identity X/Y rotations, `preserve-3d` and hidden backfaces. These declarations select a different native paint/coverage path despite the same affine geometry. Keep ordinary 2D geometry in the 2D path. Frames with authored X/Y rotation retain the original perspective, transform order and backface behavior. Text and masks retain their composited coverage: changing text to the ordinary paint path enables native LCD rendering, and changing masks alters native texture resampling.

SVG raster conversion clips paint to its image viewport. Give Polygon, imported filled/open paths and motion paths a transient stroke viewport with an equal negative offset. Expand by half the stroke, the default miter limit or diagonal square-cap extent as applicable. Round only this padding outward to whole pixels so CSS margin quantization cannot shift the geometry. Keep points, path data, wrapper dimensions, placement, pivots, animation values and saved documents unchanged. Motion-path padding is converted to its existing viewBox units.

Canonical qualification: **33 PASS / 0 Eddy implementation failures / 1 browser-native platform failure**. The repaired cases are `clip-rotate`, `clip-transformed`, `polygon`, `nested-transform` and `lifecycle-animation`. Video remains the independently verified CP-6 native-paint failure. Strict thresholds and fixtures are unchanged.

No compositor buffers or layers were added. The canonical Polygon's SVG paint viewport grows from 180×140 to 184×144; its existing OffscreenCanvas allocations remain unchanged. Extreme-scale mask controls retain 200×140 local surfaces. Supplemental `mask-glow` improves from maximum error 22 to 1; nested-rotate and skew-inverse stress edges remain outside the canonical denominator.

Current evidence, provenance, metrics, resource observations and reduced controls live under `C:/dev/Eddy/output/brief-10-compositor-repair/`. Qualification is on the installed Chromium/SwiftShader backend; it does not certify all browsers or arbitrary 3D raster parity. Nothing is merged or deployed.
