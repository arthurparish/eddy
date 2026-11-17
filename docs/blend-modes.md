# Static completed-layer compositing

`CompositionElement.blendMode?: BlendMode` supports `normal`, `multiply`, `screen`, `overlay`, `darken`, `lighten`, and `difference`. Omission means normal and keeps existing documents unchanged. Unknown values fail document validation. Shape, Polygon, FilledPath, Text, Image, and Group support the field. Direct SDK authoring uses `updateElement(document, id, element => ({...element, blendMode: 'multiply'}))`. Selecting Normal in the contextual Inspector removes the field. No animation property or automatic selection is introduced.

Rendering completes content/children, historical blur/reveal focus, historical glow, ordered structured Effects, and mask/clip. Element opacity/reveal and its local transform precede the blend into its parent. Group modes process the completed Group exactly once. Child modes interact with previous siblings inside that Group. In a scene containing non-normal blending, every Group is isolated, including normal nested Groups. With no blending, historical Group behavior is unchanged. Stack order remains meaningful.

Preview uses CSS `mix-blend-mode`; the repository's guarded Remotion 4.0.538 source transform applies the corresponding Canvas `globalCompositeOperation` at each completed-layer merge. It captures/neutralizes the current layer's blend while rendering content, restores styles, and scopes the Canvas state. The existing opacity, filter, and mask paths supply their completed surfaces. A plain blend target or otherwise unprocessed isolated Group requires one viewport-sized intermediate and one extra merge draw. Normal leaf elements require neither. Isolation does not retain cross-frame surfaces. Native browser/GPU memory is not measured by counting exporter RGBA surfaces.

The existing surface gates also cover blend scenes: 4096 pixels per side, 16,777,216 pixels per surface, and 256 MiB instrumented frame allocation. Preview estimates frame resources; export checks actual allocations before creating new surfaces. Deep or large scenes fail explicitly. Blend scenes containing Video (including Video inside Groups) are rejected until the established browser-native Video paint residual is resolved. Direct open Path blending, scene-wide perspective, discrete blend tracks, adjustment layers, backdrop filters, shared effect nodes, and channel masks remain deferred.

`scripts/blend-fixtures.ts` defines independent encoded-RGB separable blend/source-over analytic expectations. Each mode covers opaque overlap, partial foreground opacity, partially transparent backdrop, Image, historical/structured effects, linear/radial masks, completed Group, child versus parent mode, nested Group, parent opacity, transformed child, reversed order, Polygon, compound cubic/evenodd FilledPath, and Text. Two additional controls prove ordinary stacking authors no blend and a normal parent isolates child blending from the external backdrop. Geometry/Text controls use neutral RGB and the canonical text metrics so H.264 chroma subsampling does not dominate their coverage measurement; flat colour fixtures test nonneutral channels. Initial saturated-edge/font diagnostics are retained separately in the qualification output, including their raw failures.

Reproduce from the isolated checkout:

```text
node --import tsx scripts/blend-check.ts
npm run capabilities:check
npm run typecheck
npm run sites:build
node --import tsx scripts/blend-browser-check.ts --output=<output>/browser
node --import tsx scripts/compositor-parity.ts --blends --output=<output>/qualified-parity
node --import tsx scripts/compositor-parity.ts --output=<output>/compositor
node --import tsx scripts/compositor-parity.ts --typed-masks --output=<output>/linear-masks
node --import tsx scripts/compositor-parity.ts --radial-masks --output=<output>/radial-masks
node --import tsx scripts/compositor-parity.ts --effects --output=<output>/effects
node --import tsx scripts/compound-svg-check.ts --output=<output>/vectors
node --import tsx scripts/compositor-parity.ts --documents=<output>/vectors/vector-documents.json --cases=import-two-paths,import-cubic,import-subpaths,edited-cubic --output=<output>/vector-parity
node --import tsx scripts/capability-selection-agent.ts --suite=blends --output=<output>/agents
```

The real-agent briefs supply only desired visual/editability outcomes. Neither names a mode. The interaction evaluator permits supported blending or sufficient alpha interaction, and the ordinary control rejects unnecessary mode fields. Evaluator guidance never enters the composing-agent context. Evidence lives outside source control at `C:\dev\Eddy\output\brief-33-blend-modes`.
