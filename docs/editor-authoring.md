# Editor authoring and engineering audit

The approved editor shell keeps Project/Media/Agent/History on the left, Inspector/Layers on the right, and one timeline toolbar. Media expands its left pane only while active. The selected preview sits above an independently scrolling collection. Upload, Download, Insert asset, compatible Replace selected asset and usage selection all live in Media. Image assets can replace an image or existing image-backed paint references; MP4 replaces video. Replacing media preserves identity, transforms, style and timing. Usage covers the visible composition, including image-backed paint and the canvas background.

Insert → SVG… opens the same modal as Polygon → Replace from SVG. Input supports one direct polygon, polyline or single-subpath path under an SVG root. Supply a viewBox, or finite numeric width/height. Nonzero viewBox origins are translated to local coordinates; insert uniformly fits the viewport to 40% of the composition and centers it. Replacement uniformly fits to the existing polygon box and changes only points.

Supported path commands are M/L/H/V/C/Q/Z, absolute or relative; quadratic curves convert exactly to cubic segments. Open polylines/paths require fill="none" and use the existing typed path representation with explicit closed: false. Closed straight paths can replace a Polygon. Curves cannot replace polygon points without approximation, so that action rejects them. Plain fill/stroke colours, stroke width, line join/cap and nonzero/evenodd fill rules are supported. Points, including curve control points, must remain within the viewBox. Input is capped at 100 KB and 1000 polygon/polyline points.

Groups, multiple shapes/subpaths, transforms, CSS style/class, arcs/smooth shorthand, gradients, filters, masks, external resources, clipping and other attributes are rejected explicitly. Preview is reconstructed from validated geometry. Raw SVG never enters the document or renderer. Focus trapping, Escape/Cancel and focus return use a native dialog.

For deterministic programmatic polygon replacement, use the existing SDK operation:

    import { updateElement } from './sdk/document';
    const next = updateElement(document, polygonId, element => ({
      ...element,
      points: [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 60 }, { x: 0, y: 60 }],
    }));

Coordinates are finite local pixels, with at least three points. The geometry capability now documents and exposes this helper. Persist through the existing source-write/build/complete session workflow. The browser qualification actually compiles SDK source, completes a session and checks the resulting points after reload.

File → Create History Checkpoint promotes saved edits through the existing commit endpoint and opens History. Autosave remains independent. Repeating it on an unchanged committed composition reuses that restore point rather than making an identical revision.

From the main checkout, run:

    npm run audit:package

The ZIP is written to the snapshots folder under the workspace sibling output directory (in this workspace, C:\dev\Eddy\output\snapshots\eddy-audit-YYYYMMDD-HHMMSS.zip). Filename timestamps use Australia/Adelaide; the manifest records UTC time and the timezone. The command requires the project's existing Node 22.17+ runtime and Git, with no new dependency or PowerShell requirement.

The package includes admitted tracked and non-ignored untracked source, an admitted binary working-tree patch, Git command receipts, recent history, refs, registered worktree HEAD/status/unique-commit counts, immediate workspace-child checkout detection, current migration chain, namespace checks, and archive/output inventories. Every subprocess receipt contains exit code, error, stdout and stderr; failed checks are recorded. Required HEAD/source/status discovery failures abort explicitly. Unique worktree and branch commits are informational. The physical h01-h02-stability checkout was intentionally retired after an equivalence review; its branch remains historically reachable and is inventoried without recreation. Audit never merges, removes or edits another worktree.

Credential paths/signatures, .env files, dependencies, caches, disposable builds, historical archives and generated media are excluded. Symlinks are never followed into source. Git history is bundled only when excluded paths (including historical ZIPs) and credential signatures are absent; otherwise the manifest explains why recoverable refs could not safely be embedded. The inventories record hashes for artifacts up to 16 MiB, sizes and timestamps for larger files. Existing audit ZIPs are inventoried and never embedded. Temporary staging is removed on completion or failure.

The default command automatically includes coherent, useful report sets under evidence/output/, preserving output-relative paths. Discovery considers .md/.txt/.json/.csv reports in output itself and the first directory level, prioritizing report, receipt, qualification, provenance, summary, failure-map, repair-order, case-matrix, manifest, live-identity, deployment, acceptance, metrics, verification, determinism and repro-index names. Related root reports from the same pass are grouped together while dated root sets remain distinct. It prefers reports for HEAD, then the latest set per engineering lane (valid deployment observations share one lane even when folder names differ), with up to eight automatic lanes; unknown-source reports older than 14 days are inventory-only. A newer unrelated file does not displace a named engineering set. Reports for a different commit are labelled HISTORICAL / DIFFERENT SOURCE REVISION in the manifest and evidence/README.md; original report bytes are retained. Explicit conflicting provenance is reported. A historical qualification does not qualify the audit HEAD.

Automatically included reports are limited to 1 MiB each and 8 MiB combined; unusually large reports and budget omissions appear as warnings. Screenshots, videos, frame corpora, fixtures, caches, database files, previous audit/recovery archives and non-curated files remain inventory-only. evidence-index.json records output/archive paths, evidence groups, sizes, hashes where practical, provenance, embedding decisions and omission reasons. manifest.json format v2 contains evidence groups, embedded paths, inventory-only counts, limits, warnings, explicit arguments and the live-identity source. evidence/README.md gives local/live identities and links to included report sets.

Repeated --evidence=<absolute output file or folder> arguments remain supported. A file request includes the safe requested file (up to 16 MiB); folders use the same small-report rules and budgets, considering reports at their first two levels. --evidence-full=<absolute output folder> explicitly permits safe media and other regular files up to 16 MiB each and 64 MiB total. Secrets, symlinks, caches, databases and prior archives remain excluded even with that override. Nothing outside output is admitted as evidence. Explicit historical evidence keeps its source-revision label.

Optional observed live provenance uses:

    npm run audit:package -- --live-identity=C:\dev\Eddy\output\eddy-live-identity.json --evidence=C:\dev\Eddy\output\eddy-editor-pass-qualification.json

The command automatically considers safe identity files and successful deployment receipts for the configured Site. It accepts flat observed identities (projectId, deploymentId, observedAt, status: "succeeded") and the recorded nested deployment/savedVersion receipt shape. The latest valid observation supplies sourceCommit, versionNumber, deploymentId and other allowlisted identity fields. If a newer receipt conflicts with an older identity file, the newer observed deployment wins and the superseded file is identified explicitly; both original reports may be included as context. Equally recent conflicting observations yield UNAVAILABLE and MATCH UNKNOWN. This is the latest recorded observation, not a fresh network check. A local tooling commit can therefore differ from the source deployed and qualified in the included historical reports.

--live-identity=<observed identity> remains available. It must identify a successful deployment of this Site with projectId, deploymentId, observedAt, status: "succeeded", and available versionNumber/sourceCommit/environmentRevision fields. Supplied identities participate in the same chronological reconciliation. Only allowlisted fields populate evidence/live-identity.json; credential signatures cause exclusion or an explicit argument failure. The original observation timestamp remains visible. With no usable recorded identity the manifest states LIVE DEPLOYMENT IDENTITY: UNAVAILABLE and MATCH is UNKNOWN. The command never contacts the Site or infers a deployment from build metadata.

Targeted qualification: sites:media-panel-check, scripts/svg-import-check.ts, scripts/audit-package-check.mjs and sites:workspace-check. Broader engine, compositor, masks, effects, vector Boolean operations, persistence redesign and deployment are outside this pass.

## Entrance, In and Out

The Animation section offers an Entrance style (None, Fade, Fade up, Fade down, Slide left, Slide right, Pop), In (entrance length) and Out (exit length, 0 for none). They are a shorthand over ordinary property tracks, not a separate animation type. A style writes plain segments whose ids start `entrance-` (from Start) and `exit-` (ending at End). The exit continues the entrance's motion, so a layer that fades up into view fades up out of it. The fields read back from those segments, so retiming one on the timeline changes In or Out. Segments the shorthand didn't write are never touched, and the shorthand settles on the value the layer has without it. If its segments are edited by hand the style reads Custom: In and Out then only change their length, and choosing a style again replaces them. Moving Start or End carries a known style with it. Agents can write the same segment ids to produce an entrance the inspector understands.

## Motion path

When a layer's X or Y is animated, **Path…** in the Animation section opens its motion as one route on the canvas. The route is the layer's centre over time: a dot per frame (close dots are slow, spread dots fast) and a handle at every key, meaning every frame where an X or Y segment starts or ends. Dragging a handle, or using the arrow keys (⇧ ×10), moves X and Y together at that key. The document keeps ordinary X and Y tracks. If only one axis has a key there, the other gains a segment with the same timing and easing. An axis whose segment spans that frame stays put. Moving the first key also moves the layer's own position, so nothing jumps before the animation starts. A drag is one Undo step. Top-level layers show the frame; nested layers use their parent's coordinates. Layers that follow a path layer ("Follow path") keep that separate model.
