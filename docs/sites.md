# Sites

The Site is the Eddy product. React/Remotion Player, browser source compilation, frame inspection and MP4 export run in the client. A Cloudflare Worker owns APIs and persists projects, revisions, sessions and browser operations in D1 (`DB`), with assets and short-lived inspection PNGs in R2 (`BUCKET`).

## Local preview

~~~powershell
npm run sites:dev
~~~

The loopback preview runs on port 4174 with a development identity and disposable local D1/R2 resources. It requires no separately started Eddy server.

## Composition sessions

The durable address is `?project=<id>`. The workspace resolves committed revision C (`projects.committed_revision`), saved working state W (`working_revision`), and current run R (`active_session_id`) independently. `projects.revision` remains the monotonic workspace concurrency token and revision allocator used by executor fencing; it is not the committed head. New generation creates P with no C. A retained `?session=` link resolves to its project and current work, never reinstates that run. `?project=<id>&inspect=<run>` explicitly inspects terminal work in the same project without renewing an authoring claim.

Autosaves create `checkpoint` rows and advance W only; revision history excludes those checkpoints. **File → Create History Checkpoint** copies the exact saved W into a `manual` committed revision. Starting a revision requires the expected workspace token and accepts an expected C. Dirty W requires **commit/use it**, **preserve while operating from C**, or **explicit discard**. Manual handoff promotion and run creation share one D1 transaction. A persisted owner-scoped request key and exact input hash make handoff retries return the established run. An already committed baseline creates no duplicate commit. Completion publishes one exact accepted source/build as an `agent` revision and advances C atomically; preserved W stays selected and dirty. Cancellation/failure retains C and saved draft/provenance. No branches, named drafts or merge workflows are introduced.

Migration 0007 preserves existing payloads and leaves historical saves `unclassified`. Only an exact document/source match joined to a completed run's recorded publication proves an older `agent` commit; labels such as “Editor save” are never classifiers. New commits copy ambiguous W rather than reclassifying its historical row. Subsequent integrated migrations add semantic retention, project deletion/restore fences, storage accounting and reclamation holders; meaningful manual/agent history remains protected. See [deployment](deployment.md) for the current chain.

Manual promotion uses faithful generated continuation source from the exact document. Earlier authored files remain with their original historical rows. An index excluding checkpoints keeps meaningful-history pages bounded even after many autosaves.

One Project workspace contains the canvas, playback controls, timeline, inspector/assets and agent activity. **New project → Create blank project** needs only a name; its initial saved W has no C or run. Manual authoring, History checkpoints and later agent revisions stay at the project URL. The state bar shows Saved/pending/error and the composition being viewed. The default canvas follows agent builds and published work, including runs completed between browser observations; project status reconciles on focus and every ten seconds while visible. Deliberately selected history and saved views stay pinned. Completion/cancellation updates saved project state in the same shell, and **Load latest composition** fetches the current saved composition for manual authoring. Unsaved local edits block automatic replacement. Preserved W remains distinct from a newer C. Source, hashes, claims, capabilities and run telemetry live behind Diagnostics. Transition curve handles also have keyboard-editable numeric X/Y coordinates; Enter/Space on a timeline transition focuses those controls.

The activity panel exposes status, context, source, write, build, preview, capability and completion tools to Site browser agents. Source compiles in an opaque-origin sandboxed iframe/worker using the supplied SDK. The Worker validates the returned document and exact source revision/hash before recording a build. Completion automatically builds a stale source and atomically publishes it. Reload reconciles the same project's saved source/build and current C/W/R. The existing executor supplies readiness, working, loss, authorization, conflict and failure states; the workspace adds concise recovery actions without another lifecycle.

Ordinary ChatGPT MCP uses the same D1/R2 state and an owner/session-scoped operation bridge to an authenticated open session tab for browser-only build and PNG inspection. The Worker runs neither authored TypeScript nor a separate render engine. See [MCP](mcp.md).

The blank source has no authored elements and uses a white export-safe background. Its dimensions, duration and background are technical scaffolding; the compact agent contract tells the agent to replace them when the brief calls for it. Transparent output is not assumed because browser preview and video export need a determinate field.

## Agent runs

Open a project and choose **Agent → Diagnostics → Run telemetry**. Telemetry opens inside the workspace. Retained `?runs=` links resolve to that project's workspace with telemetry open. The owner-scoped view lists historical sessions newest first. Selecting another run cancels/guards the previous detail request, and export only uses the selected detail. A run shows status, request, revisions, event counts, elapsed time, source/build history actually retained, and a chronological event timeline. The **self revision passes** count means a recorded inspection was followed by a source write and successful build before completion. It establishes operation order, not model reasoning or visual quality.

**Export agent run** downloads `<project-title>-<session-id>.eddy-run.json`. Version 1 contains `format`, `formatVersion`, `exportedAt`, `project`, `session`, `request`, `projectContext`, `metrics`, `events`, `retainedSources`, `retainedBuilds`, `finalSource`, `finalBuild`, `finalDocument`, `assetManifest`, `host`, `model`, `tokenUsage`, `cost`, and `retention`. Asset bytes are excluded. Unknown host/model/usage/cost values are `null`. Ordinary sessions may prune older source/build intermediates; benchmark sessions retain all snapshots and builds. Event traces remain available for both.

## Benchmarks

Choose **Benchmarks** from the project library. Create a generation or fixed baseline revision campaign, select core cases and repeats, and optionally enter a host/model label and notes. The Site prepares independent benchmark projects and `benchmark: true` sessions; it never launches a model. Copy a Codex/Work or ChatGPT handoff and run it through the usual open Site session tab. Benchmark projects stay in the same D1/R2 store but are hidden from the ordinary library.

The campaign lists status and operation metrics for each assignment, with links to its session, project, telemetry and run export. The evaluator route uses an isolated blind packet: it displays the blind ID, request, constraints, normal renderer with playback controls, and for revision runs the fixed baseline and protected/requested scope. Model labels and other scores are absent from this view until submission. Human evaluators enter 1–5 dimension scores, `wouldUse`, conceptual choices and notes. Results include score distributions, mean/median, operation counts, failure rates and elapsed times. JSON/CSV exports come from the Site. Campaign and run removal require confirmation and delete only benchmark-managed projects and their R2 assets. Interrupted R2 cleanup leaves D1 records for a retry.

Uploaded PNG/JPEG/WebP and MP4 assets use project-owned URLs and remain in R2. Video uses Remotion media for continuous playback. Paused exact-frame inspection waits for the requested decoded frame. Source-start, in/out bounds, fit, radius, transforms, opacity, reload and detached preview retain the document's timing semantics. Audio is muted. The editor autosaves document JSON with asset references, never embedded MP4 bytes.

Export MP4 pins the selected saved working/committed revision or explicitly viewed immutable run build and renders a silent H.264 Blob in a supported browser. Later selection/autosave changes cannot retarget an export already in progress. See [exporting](exporting.md).

## Deployment

`npm run sites:build` produces one `dist` tree containing the client, Worker and migration metadata; it does not publish. Bind the existing DB, BUCKET and ASSETS identified in `.openai/hosting.json`. Migrations `0000` through `0015` upgrade the existing D1 store. See [deployment](deployment.md).
