# Agent capability discovery and selection

The canonical editable model is `src/editor/document.ts`. The on-demand catalogue in `src/shared/compositionCapabilities.ts` supplies factual representation/editability differences, supported numeric properties, authoring interfaces and renderer/export limits. Startup receives only IDs and compact summaries, alongside `agent/composition-contract.md` and the real transport tools.

Exact IDs select their family. Exact kinds/types/helpers select their referencing families. Comma-separated alternatives return their union; comparative keyword phrases normalize common question words, plurals and point-level wording. Retrieval is bounded literal keyword matching, without an embedding service. An unknown/stale ID returns no entries; missing referenced SDK declarations fail rather than silently disappearing. Runtime query metadata comes from extracted canonical declarations, and checks assert every declared kind/property and referenced element field.

Both Site and MCP asset discovery expose the exact durable authoring URL; attachment import is an MCP interface. Agents copy the returned URL rather than inventing routes from asset IDs.

Human SVG insertion produces Polygon/FilledPath; direct agents author those fields. The SDK has no SVG parser or DOM. Polygon vertices and path endpoints/control points are editable static source fields, without morph tracks. First-class linear masks use the canonical typed element field and five numeric tracks on Shape, Polygon, FilledPath, Image and Text; see [mask contract](first-class-masks.md). Legacy Shape CSS masks and static clips remain distinct. Geometry import limitations do not redefine direct source geometry.

Run `npm run capabilities:check` and the existing `authoring:check`, typecheck, build and session/MCP checks when changing this surface. The checks accept alternative suitable document structures and reject technically valid raster flattening or unnecessary geometry for a plain rectangle.

The optional real-agent runner is separate from startup and ordinary checks:

```text
node --import tsx scripts/capability-selection-agent.ts --output=<absolute-output-directory> --photo=<absolute-photograph-path>
```

Use `--cases=editable-icon,traveller` to focus a run. It uses the installed `codex` default model without changing its configuration, independent ephemeral agent sessions, a stdio bridge to the real Site MCP endpoint, real browser compilation/PNG inspection and disposable local D1/R2. The default asset is a synthetic reference image; provide `--photo` to qualify photographic input. The MP4 fixture is generated locally. Agent prompts contain the user requests, real contract/context and product tools; the scoring module remains outside their context. No build/preview counts or exact source strings are used as representation answers.

The harness records queried capabilities, primitive counts, editable document/source snapshots, completion, actual model-visible images and range inspection. It evaluates observable document semantics and reports compilation and representation failures separately; it does not ask for private reasoning or grade aesthetics. Continuous playback is a Site tool; MCP range inspection supplies caller-selected PNG frames. Build/source revisions and receipts establish whether edits followed inspection.

The original ten selection cases are retained. Brief 17 adds only `image-fade` and `mask-reveal`, requiring typed mask discovery, retained Image pixels and ordinary animated mask tracks with multiple rendered inspection times. Registry checks cover canonical mask helpers, target validation and animation declarations; they reject stale legacy-only mask summaries. These requests and scorers remain qualification data, outside startup context.

Run evidence belongs outside the checkout under `C:\dev\Eddy\output\brief-16-agent-capability-selection`. PNG/video inspection payloads are counted but omitted from retained traces. Disposable resources are removed after the run; no production project, deployment or canonical checkout is changed.
