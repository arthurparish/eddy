# Structured effects

Optional `CompositionElement.effects` is an ordered array of at most eight typed records.
IDs are stable and unique within the owning element, using 1–100 ASCII letters,
digits, underscores or hyphens. Each record includes `id`, `type`, `enabled` and
exactly its type's numeric parameter. Unknown types, extra fields, missing values,
nonfinite numbers, invalid endpoints and orphan tracks are rejected.

| Type | Parameter | Neutral | Bounds |
| --- | --- | --- | --- |
| blur | radius (px) | 0 | 0–80 |
| brightness | multiplier | 1 | 0–4 |
| contrast | multiplier | 1 | 0–4 |
| saturation | multiplier | 1 | 0–4 |
| hue-rotate | degrees | 0 | −360–360 |

Shape, Polygon, FilledPath / supported SVG geometry, Text, Image and Group are
supported in 2D scenes. Group processing receives the completed child composite.
Video, open Path and perspective effect scenes are deferred and rejected.

The fixed preview/export contract is:

1. Paint content and appearance colour interpolation; complete children for a Group.
2. Apply historical focus blur (`max(base.blur, reveal focus blur)`), then historical glow.
3. Process enabled structured effects in persisted array order.
4. Apply the local typed/legacy mask and clip.
5. Apply element opacity, including historical reveal opacity, and local transform.
6. Compose into the parent, whose processing then follows the same contract.

Reveal also retains its historical lift and scale. No historical blur, glow,
reveal or blur track is migrated. Omitted effects use the historical renderer path.
CSS filter syntax is derived at rendering time; it is never a persisted effect record.
Highlight/selection decoration is editor-only.

SDK operations are `makeEffect`, `addEffect`, `updateEffect`, `reorderEffect` and
`removeEffect`. `updateEffect` takes an immutable updater and preserves ID/type.
`effectProperty(id, parameter)` returns `effect:<id>:<parameter>` for existing
`authorTransition` / `makeTransition` tracks. All five parameters animate with
existing cubic easing and hold semantics; eased overshoot clamps to the bounds.
Reordering preserves tracks. Removing deletes only that ID's effect tracks.
Copies use independent records and tracks within independent element ID scopes.

The contextual Inspector has an Add Effect selector and collapsed rows. A row
contains enable, parameter, up/down, remove and Animate controls. Each up/down
action is one existing history transaction, immediately updating preview and
persisted order. Numeric edits use existing continuous edit transactions.
Effects and Mask remain separate sections. Agents directly author the SDK/document
and query the factual `effects` capability family.

Effect compositions are bounded to 4096 pixels per side / 16,777,216 pixels per
intermediate surface. Native preview checks conservative filter bounds and estimates
RGBA work; the exporter checks actual layer dimensions before creating a surface
and cumulatively admits at most 256 MiB of layer/filter RGBA allocation per frame.
The limits include legacy filters inside an effect scene. Blur padding sums across
the ordered filter list. These are surface/work bounds, not a total browser/GPU
memory guarantee. Font/media caches and browser internals remain platform-owned.
The five effects use one ordered CSS/Canvas filter draw per completed layer,
without a retained surface per array item. Masks and nested Groups add passes.

Run `npm run effects:check`, `node --import tsx scripts/compositor-parity.ts --effects`,
and `node --import tsx scripts/effects-browser-check.ts` after the Site build.
The unchanged canonical fixtures, typed-mask suite (`--typed-masks`), and supplemental
mask diagnostics remain independent regression gates with their existing thresholds.
Real-agent qualification uses `capability-selection-agent.ts --cases=effect-desaturate,effect-group-blur,effect-sharpen,effect-order`.
