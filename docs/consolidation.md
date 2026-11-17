# Consolidation baseline and M0–M3 delivery

28 September 2026. Audit baseline: `8a01c75`. This ledger separates code-confirmed defects, measured regressions, and untraced user incidents. Owners below are engineering responsibilities, not staffing assignments.

The ledger below is historical. The current local consolidation is recorded in the [1 October integration](#local-integration-1-october-2026), which supersedes its workspace-continuity and migration status.

## Finding ledger

| Finding | Owner / milestone | Reproduction and expected result | Check / rollout | Status |
| --- | --- | --- | --- | --- |
| F01 10 Hz transport | Frontend / M3 | Playback playhead should follow display/player frames | `editor:browser-check`, before/after trace | Fixed; imperative transport paints every Player notification without editor renders |
| F02 centre/visibility scale failure | Frontend / M3 | 200 objects × 1,800 frames must not overflow argument stack | `editor:check`, `editor:browser-check` | Audit crashes fixed; display-bounded visibility; exact animated Centre can still take about 0.5 s cold at 500 × 3,600 |
| F03 image disappearance | Media / M2 | Seek repeatedly across opacity and ancestor in/out boundaries; images load once and remain available | `media:parity-check`; preview cache only, authenticated requests unchanged | Synthetic and affected-project checks pass; historical cause remains unverified. Large mixed-media warm readiness p95 ~133 ms exceeds provisional 100 ms target |
| F04 unmanaged CSS media | Media / M2 | Shape fills/masks must be owner-checked, packaged and remapped | `consolidation:check`, `sites:store-check`; no schema migration | Fixed for direct URL references; indirect/escaped resource syntax rejected |
| F05 static video context | Media / M2 | Reframe and transition previews must decode paused video frames | `media:parity-check`, `video:check` | Fixed with explicit Player-backed `DocumentPreview` |
| F06 source wrapper limit | Persistence / M1 | 1,200-element document survives save → source → build → publish; unsupported historical source cannot re-enter through restore/start | `consolidation:check`, `sites:session-check`; reject before revision/session mutation | Fixed for supported snapshots; unsupported history remains readable and unchanged |
| F07 dirty completion | Session / M1 | Editing visible source then Complete must publish that source/build | `consolidation:browser-check` | Fixed; save visible draft before build/complete |
| F08 autosave cancels export | Frontend / M1 | Export N while autosaving N+1; retain playable download of N | `export:menu-check` | Fixed; export lifetime depends on project, not latest revision |
| F09 renderer fidelity | Media / M2 | Compare actual preview/still/export output; never silently omit unsupported features | `media:parity-check`, `export:site-smoke`; pinned Remotion 4.0.489 | Supported fixture pixels pass; unsupported masks/cross-group z-index explicitly block export/stills |
| F10 polling cost | Frontend/backend / M3–M5 | Unchanged status should not fetch/deserialize full libraries | `editor:browser-check`, store/session checks | Ordinary editor polling fixed: owner-scoped status, coalesced requests, no unchanged-state renders. Session/library/history work remains M4–M5 |
| F11 fragmented UI | Product/frontend / M4 | One project workspace with one primary next action | Flow sketch below; later UX acceptance | Proposed, implementation deferred |
| F12 invalid parents | Persistence / M1 | Text cannot contain children which silently disappear | `consolidation:check`, validation on save/build | Fixed; parent must be a group |
| F13 unbounded storage | Backend / M5 | Bounded library/history responses and safe retained-asset accounting | Scale fixtures, dry-run retention, restore rehearsal | Open; shared asset traversal now available |
| F14 onboarding | Identity / M6 | Distinct user/device completes lifecycle after Site upgrade | Real account/provider acceptance | Requires second user; no identity configuration changed |
| F15 browser executor/session continuity | Session / M4 | Three successive revisions in original project tab without new links | End-to-end browser/MCP lifecycle | Open; one-session browser/MCP checks remain passing |
| F16 release evidence | Integrator / M0/M7 | Deterministic regressions and explicit performance baselines | Commands in `docs/checks.md` | M0 commands and evidence added; full M7 program remains open |
| F17 direct-link recovery | Persistence / M1 | Failed save → reload/direct URL → offer original draft before editor mounts | `consolidation:browser-check`; storage failures shown explicitly | Fixed; explicit saved-version choice resolves recovery |

## Lifetime and ownership contract

| Concept | Lifetime / authority |
| --- | --- |
| Project | Durable user-owned D1 identity. R2 asset URLs belong to that project. |
| Published revision | Immutable saved document/source pair. Manual editor changes create a new revision and its generated baseline. |
| Composition session | One authoring run against a specific project revision; completion/cancellation ends that run. A ChatGPT conversation may contain several runs. |
| Source snapshot | Authored files with revision/hash; visible unsaved textarea content is a browser draft until saved. Complete now saves that draft first. |
| Build | Validated document tied to exact source revision/hash; stale builds cannot publish. |
| Writer claim | Expiring authorization to mutate one session. CAS checks and atomic publication remain server-enforced. |
| Browser operation | Build/inspection work requested by the server, performed by a signed-in browser; it is not a writer or project identity. |
| Authentication | Site email mapping and MCP OAuth subject mapping authorize the same owner data independently of any composing run. |
| Export | Pins an immutable saved revision at start; later saves do not cancel it. Cancel/project change/unmount terminate it; starting another export replaces its download. |
| Recovery copy | Browser draft retained until restored or explicitly resolved. Read failure gates opening; write failure is visible and never promises recovery. |

Manual document edits remain authoritative. Starting a new agent revision after manual editing uses the generated baseline of the latest saved document. Completing dirty source does not impose a visual review gate; source/build provenance, ownership and hard constraints still apply.

## Support envelope and rendering contract

- Encoded source snapshot: at most **900,000 UTF-8 bytes**, including JSON representation of filenames and source strings; at most 100 TS/JSON files and a required `project.ts`. Generated baseline JSON is compact. Save/restore and session startup enforce this contract before mutating state. Unsupported historical snapshots remain readable and unchanged; restore/start rejects them with instructions to select a supported revision or import its document as a new project. Per the owner's decision, only Vizylab projects require migration if incompatible; no general legacy converter or automatic source rewrite is maintained.
- Validation ceilings remain 5,000 elements, 1,000,000 frames, 16,000 × 16,000 dimensions and 120 fps. These are admission ceilings, **not demonstrated interactive performance limits**. The scale results below distinguish the original failures from the measured M3 fixtures.
- Assets: uploaded PNG/JPEG/WebP up to 10 MB; silent MP4 up to 100 MB (existing 32 MB fallback when upload length is absent). Durable Site documents require project-owned URLs. Portable packages contain every supported direct reference, including shape `fill`/`fillTo` and masks. CSS comments/escapes and indirect resource functions are rejected to prevent hidden references.
- Browser preview retains at most 8 distinct images, 32 MB compressed and 8 million decoded pixels per mounted preview. Retention is per preview, in memory, and released when asset set/project changes or preview unmounts. Authenticated delivery remains `private, no-store`. No persistent/shared-account cache is introduced. Over-budget assets use ordinary load-aware rendering. The pixel cap bounds retained images, not temporary browser decoding memory.
- Cold image retention is optional and has a 15-second deadline. Failed/offscreen prefetch never trips the Player error boundary. Visible images use Remotion's retries and a local Retry button; replacement resets the failed image without reloading the Player. The visible load also has a 15-second deadline (up to 30 seconds total after stalled prefetch). Paused inspection reports failure rather than accepting missing media; still/MP4 rendering retains fatal image errors. Static reframe/transition inspection uses the same Player/decoder contract.
- Browser export and agent stills use pinned Remotion **4.0.489**. Supported CSS full-box image fills use `url("…") center / 100% 100% no-repeat`. Prefer explicit image elements for other fitting. Export/stills reject URL backgrounds, arbitrary CSS URL paints, external clip paths, non-linear-gradient masks and z-index overrides crossing a non-isolated parent. Documents remain editable; nothing is flattened or discarded to hide a fidelity limitation. Root z-index, sibling source order, and child z-index inside isolated parents are supported. Root groups, an explicit parent z-index, and constant stacking transforms/effects provide that isolation. This is a conservative capability boundary, not complete CSS feature coverage.
- License wiring accepts build-time `VITE_REMOTION_LICENSE_KEY` in both MP4 export and agent still rendering. No key or free-tier declaration is assumed. The operator must provide the applicable setting; it is a browser-visible license value, not an API secret. Changing it requires a client rebuild/deployment.
- Reference platform: Windows, Node 22.17.0 and the Chromium selected by installed `@remotion/renderer`. H.264 export additionally requires the browser's WebCodecs capability check to pass. Safari/Firefox and mobile performance are not certified by these checks. External fonts and Remotion telemetry are network-restricted in the local runner; fixture pixels use local/system fonts.

## Reference fixtures and baseline

`tests/consolidation-fixtures.ts` supplies 73/200/500-object scale fixtures, the 1,200-object source baseline and the legacy image-fill fixture. `media:parity-check` adds nested groups, image opacity/in-out transitions, video offsets, cold loading, warm seeks and selected pixel comparisons. Existing video/export suites cover real H.264, source trim, end hold, reload, still images, moving overlays and 1920 × 1080 export.

Single diagnostic run on the reference host (not a median or a release budget):

| Objects × frames | Cold visibility calculation | Warm cached calculation | Timeline point characters | Centre |
| --- | ---: | ---: | ---: | --- |
| 73 × 360 | 20 ms | 0.04 ms | 853,516 | Pass |
| 200 × 1,800 | 190 ms | 0.23 ms | 12,162,800 | Stack overflow |
| 500 × 3,600 | 567 ms | 0.15 ms | 61,907,000 | Stack overflow |
| 1 × 200,000 | Stack overflow | — | — | Stack overflow |

The original small media fixture made one image request over repeated forward/reverse seeks. Maximum observed warm seek including paint waits was ~66 ms; retained fixture image was 110 compressed bytes / 2,304 decoded RGBA bytes. This small fixture validates readiness/lifetime, not large-project performance or a general memory benchmark. The larger M3 experiment is recorded below.

Provisional M3 targets: p95 warm seek/input ≤100 ms; no 10 Hz transport cap; no recurring >50 ms main-thread task from unchanged status refresh or ordinary selection. Keep cold loading, warm seeks, cache invalidation and memory separate. Centre and long-duration visibility must stop crashing before declaring a supported performance envelope.

## M3 measured delivery

Compared with v26 (`99c2ef9`), the editor removes the deliberate 100 ms transport throttle and the inherited per-frame CSS property that invalidated every timeline row. One body playhead and one ruler marker now move with transforms. Responsive label width, horizontal scrolling, zoom and search-muted rows have browser regression coverage.

Visibility profiles retain lifecycle and authored transition boundaries, sample changing curves at timeline display resolution, and collapse constant runs. This changes timeline visualization density, not composition/render evaluation. Cache keys include relevant visibility state, parent relationships, element kind and zoom resolution. Centre accumulates extrema directly and evaluates constant transforms once; animated transforms retain exact frame scanning. Both former stack-overflow paths now pass the audit fixtures, including a one-million-frame static composition and a one-frame visibility pulse.

The Site editor no longer writes undo history to sessionStorage that it never restores. In-memory undo remains. Save deduplication uses immutable document identity rather than serializing the initial document on every render. Immediate local recovery writes remain before the autosave debounce; failed-save, reload, quota and dirty-completion checks still pass.

Direct project opening and ordinary editor polling use an owner-scoped `revision`/`active_session_id` status read. Overlapping focus/interval requests coalesce, hidden pages skip requests, and unmount aborts pending reads. The observer still follows the existing active-session route; this is not the M4 continuous workspace.

Production-built Chromium fixture run on the reference Windows host, 28 September 2026. Fixtures have 20% opacity tracks and synthetic positioned text; timings include two animation-frame paint waits. Each p95 is from ten warm samples, and each opening is a single observation, not a statistical service guarantee.

| Objects × frames | Open before → after | Transport value changes / 1.5 s before → after | Warm seek p95 before → after | Selection p95 before → after | Timeline point characters before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| 73 × 360 | 434 → 377 ms | 13 → 66 | 34 → 34 ms | 51 → 34 ms | 865,756 → 44,788 |
| 200 × 1,800 | 335 → 181 ms | 14 → 71 | 34 → 35 ms | 35 → 34 ms | 12,195,440 → 70,880 |
| 500 × 3,600 | 1,012 → 267 ms | 14 → 69 | 67 → 37 ms | 49 → 50 ms | 61,988,600 → 132,800 |

Every Player frame notification painted transport (66/71/71), with zero App renders during playback. A five-focus burst previously made five full-library requests and five editor renders; it now makes one 39-byte status request, at most one in flight and zero editor renders. No >50 ms interactive/unchanged-poll task appeared in the final trace; cold opening still had 107/56/98 ms tasks. These are transport notifications and visible value changes, not a claim about video decoder/display FPS. Ten samples do not establish long-run tail latency.

Pure view-model checks reduce the static 500 × 3,600 timeline to 31,500 characters, taking about 6–10 ms including Centre. The fully animated Centre check takes approximately 126–139 ms at 200 × 1,800 and 510–530 ms at 500 × 3,600. It no longer crashes, but still blocks synchronously on a cold calculation. A cancellable/asynchronous Centre path remains a measured follow-up if these compositions are required to meet the input budget.

The additional media stress fixture uses four images (1,920 × 1,080, two 1,254-square, one 690-square) plus a 1080p H.264 video, nested layering and opacity/lifecycle boundaries. One isolated run completed 100 forward/reverse seeks with all expected images and decoded video pixels, only four image fetches, cold readiness 788 ms and warm median/p95/max 100/133/165 ms. Compressed image payload was 641,418 bytes; decoded RGBA accounting was 22,778,928 bytes. JS heap used decreased from ~6.50 MB to ~5.56 MB across the loop, which is not proof against a leak and excludes renderer/GPU memory. A later full regression run alongside other checks also passed all 100 seeks (p95 156 ms; heap ~5.41 → ~6.12 MB); that timing is not an isolated performance baseline. Media readiness still misses the provisional 100 ms p95 target. Neither this fixture nor the successful v26 affected-project inspection identifies the historical Vizylab disappearance's cause.

The authenticated bundle remains about 1.125 MB raw / 322 KB gzip. CPU profiling and the before/after traces prioritized timeline geometry and per-row style work. Bundle splitting and row virtualization are deferred until they address a measured remaining bottleneck; neither is claimed implemented. This delivery establishes the tested editor envelope, not certification of all validation ceilings or closure of M2/M4–M7.

| Surface | Current check |
| --- | --- |
| Editor/Player playback | `video:check`, `export:site-smoke` |
| Manual forward/reverse seek and visibility boundaries | `media:parity-check`, `video:check` |
| Static reframe/transition renderer | Shared `DocumentPreview`; static-video pixel check |
| Agent still/range inspection | `mcp:check`, selected browser/still pixel parity |
| Portable media round trip | `consolidation:check`, owner/path rejection in `sites:store-check`, real D1/R2 image/video import → reopen → MP4 in `export:site-smoke`, with original asset access blocked |
| Immutable saved-revision MP4 | `export:menu-check`, `export:site-smoke` including selected decoded frames |

## Proposed continuous workspace flow (M4, not implemented here)

Use the project URL as the durable address. Keep preview/editor and agent activity in one shell; the active run is data observed by the shell, not a replacement page.

```mermaid
flowchart LR
  New[New project: brief or manual start] --> Workspace[One project workspace]
  Workspace -->|Generate / Revise| Agent[Agent activity beside last saved preview]
  Agent -->|Build ready| Draft[Inspect draft in same canvas]
  Draft -->|Complete| Editor[Saved revision / manual editor]
  Editor -->|Revise| Agent
  Agent -->|Interrupted| Recovery[Resume / resolve writer or connection]
  Recovery --> Agent
  Editor -->|Export saved revision| Export[Progress / pinned download]
```

| Workspace state | Primary action | Secondary / advanced |
| --- | --- | --- |
| Empty | Generate from brief | Start manually; import |
| Agent waiting for browser | Resume execution | Explain sign-in/connection/writer problem |
| Agent working | Observe progress | Cancel; last saved preview remains accessible |
| Draft ready | Complete into editor | Inspect/play; request revision; source diagnostics tucked away |
| Editor saved | Continue editing | Revise with agent; export from File |
| Unsaved/offline | Retry save | Export local JSON; clear recovery warning |
| Recovery conflict | Restore draft after explicit choice | Download draft; open saved version |

Low-fidelity shell: top bar = project name + save status + File; centre = canvas and transport; lower area = timeline; right panel = inspector or agent activity. Source, leases, hashes and capability queries belong in advanced diagnostics. M4 should remove superseded holding pages after the stable project route and executor lifecycle pass the three-revision test.

The reported three-URL incident remains untraced. Code confirms terminal session pages do not follow later sessions; this implementation deliberately does not claim to fix that M4 behavior. Preserve the actual conversation/URLs if available for later attribution.

## Release and remaining input

No D1 migration, asset deletion, OAuth mapping change, Remotion upgrade or production-project rewrite is part of this change. Publish to the existing Site with the same DB/BUCKET bindings and audience after the regression suite passes. The capability guards can newly reject exports that previously produced silently incorrect output; the error tells the author how to resolve them without mutating saved content.

Manual inputs still needed: applicable Remotion license setting, a distinct user/device for M6 onboarding, and optional historical ChatGPT URLs/Vizylab reproduction for incident attribution. These do not block deterministic engineering work. Larger UI/session continuity and storage growth remain M4–M5 work; the M3 transport/scaling fixes are delivered within the measured limits above. Large mixed-media readiness and cold fully animated Centre latency remain explicit follow-ups.

## Local integration, 1 October 2026

This is a local consolidation of completed work, with no deployment, external authentication or additional ticket scope. The final integration commit is the commit introducing this dated record; its hash and raw check results are also recorded in the ignored `.scratch/consolidation/final-state.json` after committing.

Sources: mainline base `9bc9d7a3063fa228d417672f54a2f1c953fdbd4c`; pre-integration working tree protected by `safety/consolidation-20261001` at `d72f3f2b7bacd6c9541686d9629220ecb57be329`; H01/H02 ported from `3cd81ab6b497763d61b2c02611e44fe9687209cd`. The safety checkpoint is off the integrated mainline; unrelated history is unchanged.

Integrated work:

- Ticket 13/15: durable Project URL and C/W/R state, exact manual handoff and one writer, checkpoints versus explicit Save version, blank manual creation, dirty choices, one mounted workspace across three revisions, terminal inspection, keyboard curve editing and stale run-detail protection.
- Ticket 16: binary inspection uploads, streamed MCP retrieval, bounded source/build/operation references, retry-safe transport expiry, protected evidence, inventory compatibility and portable-package guards, retaining Ticket 14 executor and stale-result fences.
- Authoring hardening: actionable field/closure diagnostics, multi-capability lookup, `makePathBase()`, `makeImageFill()`, accurate mask guidance and unchanged historical rendering defaults.
- Ticket 22: frame-accurate source offsets, readiness polling and qualification/evidence tooling. The 100 ms performance target is unchanged and qualification remains OPEN.
- H01/H02: durable disposable-benchmark deletion receipts precede R2 reclamation; retained evidence, shared scopes and active producers remain protected. Private claim request identities recover the same live claim after lost acknowledgement, with owner, expiry, revocation, Delete and current-project fences intact.

Migration resolution: shipped `0000`–`0006` are unchanged. Retained `0007_project_workspace` and `0008_transport_cleanup` precede generated `0009_benchmark_deletion_receipts`, which contains exactly H01's former `0007_swift_spirit` schema change. The generated snapshot links to `0008`, and the journal names the single coherent sequence. Drizzle reports no further schema changes. Checks upgrade populated historical and current `0008` databases, preserve C/W/R and compact transport, keep existing campaigns non-disposable, restart idempotently, create fresh databases and compare runtime schema.

Semantic overlap resolutions: H02 claim CAS/recovery is added to the newer Project store without replacing request-id handoff or C/W/R publication. Advisory notification failures cannot invalidate accepted D1 state, while Ticket 16 expiry metadata and compact transport remain intact. Inventory counts and retains the new deletion authority after project/run removal. Browser claim and video checks now wait for initialized source inside the accepted collapsed Diagnostics UI; their claim-isolation, lost-response, playback and pixel assertions are retained. The two formerly disputed Site routing/recovery checks pass. All 55 pre-integration changed/new source paths remain; unaffected implementations, migration snapshots and qualification scripts match the checkpoint.

Regression results (disposable local D1/R2, synthetic fixtures):

| Checks | Result |
| --- | --- |
| `typecheck`, production `sites:build` (via `build`) | PASS |
| `sites:migration-check`, `sites:store-check`, `sites:session-check` | PASS |
| `sites:project-check`, `sites:workspace-check` | PASS, including three successive revisions in the original tab/shell |
| `sites:executor-check`, `sites:partial-failure-check` | PASS; H01/H02 covers 69 fault/isolation groups |
| `sites:transport-check`, `sites:bounded-reads-check`, `sites:inventory-check`, `sites:benchmark-check` | PASS |
| `authoring:check`, `sites:check`, `sites:auth-check` | PASS |
| `consolidation:check`, `consolidation:browser-check`, `stability:check` | PASS |
| `editor:check`, `editor:centre-check`, `editor:browser-check` | PASS; shape-editor seek/selection p95 remains below 100 ms |
| `media:parity-check`, `video:check` | PASS correctness; mixed-media readiness p95 131.4 ms |
| `export:site-smoke`, `export:menu-check`, `export:raster-check`, `export:fidelity-check` | PASS |
| Full `mcp:check` (metadata, attachments, browser adapter) | PASS |
| Migration metadata regeneration and `git diff --check` | PASS |

Ticket 22 qualification: **OPEN**. Isolated headless Chrome `154.0.8037.58` measurements of the actual editor (60 seeks per case) produced readiness p95 **115.0 / 221.1 / 488.9 ms** for **1 / 2 / 4** independent video layers, with all 180 requested media-frame samples correct. A separate four-layer standard-launch qualification produced **472.1 ms** p95 and zero wrong frames across 60 seeks; its composited screenshot at frame 206 verified source markers **206 / 209 / 212 / 215**. The performance-gated commands intentionally fail the unchanged 100 ms budget. These are local headless measurements, not headed/minimum-device qualification. Correct-frame/resource assertions remain correctness gates; p95 over 100 ms is an unresolved performance qualification, not a redefined correctness regression. Raw logs, CPU profiles, media and local databases are excluded from the commit.

Reproduction: `npx tsx scripts/editor-media-profile.ts --output=.scratch/consolidation/ticket22-editor-media.json --fixtures=../output/ticket22-local-fixtures`; `npx tsx scripts/media-qualification.ts --output=.scratch/consolidation/ticket22-frame-qualification.json --fixtures=../output/ticket22-local-fixtures --cases=document:4:true:true:30 --exports= --skip-cycles --standard-launch --browser="C:/Program Files/Google/Chrome/Application/chrome.exe" --gl=angle`. Existing deterministic fixtures were reused. Lifecycle and export coverage comes from the separately passing media parity/video/export regressions; this focused qualification does not claim the full campaign's open/close or 15/30-second four-layer export cases.

Focused follow-ups remain: session-start and cancellation event/notification writes can fail after authoritative D1 acceptance, leaving callers uncertain about an operation that succeeded; that ambiguity is deliberately not broadened into this integration. Production cleanup-schedule evidence remains unverified until the deployment provisioner supplies it; local scheduling/preflight fixtures pass. Tickets 11/12/17/18/20/21 and deployment remain outside this consolidation.
