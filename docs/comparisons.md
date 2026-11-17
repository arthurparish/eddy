# Composition comparisons

Open **Comparisons** from the project library, or `/?comparisons`. This separate workflow prepares nine independent compositions and displays their completed animations in one read-only grid. Projects and intermediate drafts stay out of the editing library. Play/pause and relative seeking control the grid; enlarge a result and mark human picks without editing it.

Enter a shared brief and optional context/assets. Group sizes are any positive slash-separated counts totaling nine, such as `4 / 5`, `3 / 3 / 3`, `9`, or `2 / 2 / 5`. Presets preserve previously entered group configurations when hiding/showing groups.

Each group resolves its inputs before generation:

| Control | Effect on the composing agent |
| --- | --- |
| Brief: use / append / replace | Its saved composition request. Append joins shared and group text with a blank line. |
| Context: use / append / replace / none | Its optional project context, separate from the request. None removes that optional context. |
| References: use / replace / none | Copies only those explicit assets into its own project. Image references can be read as model-visible pixels. |
| Model / thinking overrides | Actual Codex model and reasoning effort, not instructions suggesting those settings. Empty values inherit shared settings. |

**Preview exact run inputs** shows the resolution. The application’s composition contract/capability interface remains common to all nine. Model defaults are `gpt-6.1-sol` and that model’s catalogue default effort. The runner freezes one model catalogue, rejects unsupported combinations before launching any run, and records the applied settings. Revealing settings exposes input hashes, runtime qualification and the application identity.

Prepare once, then copy the single batch handoff to an agent. Keep the comparison browser window visible while it executes builds and visual inspections. The coordinator gets `eddy_comparison_runner_ticket` from the page, starts `node scripts/comparison-runner.mjs` (or the standalone Download runner), and passes the returned `{url, token}` as one JSON line on stdin. Tokens must never go in command arguments, source, or logs.

The local runner requires Node 22+ and the qualified Codex CLI (`codex-cli 0.169.0-alpha.11.1`). First run `node scripts/comparison-runner.mjs --login` to sign in to the separate `~/.codex-eddy-comparisons` authentication profile. `EDDY_COMPARISON_HOME` selects another empty dedicated profile; `EDDY_COMPARISON_CODEX` selects the executable. Custom profile configuration is rejected. Existing account authentication is never copied or read by the runner. A CLI update requires updating and requalifying the isolation policy before it will run.

Each assignment uses a separate process, fresh ephemeral thread and empty temporary working directory. No fork, parent conversation, memory, project instructions, filesystem/shell/browser/network tool, connector, delegation tool or sibling tool is supplied. The authentication profile and frozen catalogue are runtime inputs; composing agents cannot read them. Profile database startup is serialized to avoid Codex migration races, then all nine agent turns run concurrently. Browser compilation/inspection is limited to two simultaneous tasks to avoid overwhelming the page.

Before generation, a loopback fake provider captures the real tool inventory for each selected model/effort. It rejects unexpected tools/inherited instructions, proves the residual runtime execution wrapper is disabled, and proves a PNG tool result reaches model input. This check uses no paid inference. Each composing agent receives only run-scoped tool schemas; the server supplies its private writer/session/project authority and rejects target overrides. The coordinator keeps all batch credentials. Run credentials cannot read another run, the batch manifest, or the owner’s project library.

Definitions freeze at preparation. Each run retains its exact inputs, input hash, copied-asset hashes, source/build history, application identity and applied model/runtime. Launch and display order are randomized independently. Duplicate launches are rejected; failed/cancelled runs retain their evidence. Cancellation revokes grants and stops the local processes on their next five-second authority check. Interrupted preparation can resume with the same frozen inputs after its preparation lease expires; successful partial work is reused.

A batch supports exploration and human comparison; it does not establish a statistically reliable winner. Repeat promising settings across briefs and batches. No automatic visual-interest score or invented token/cost measurement is supplied. This first runner covers source authoring, capability lookup, supplied images, browser builds and PNG/text-layout inspection; it does not expose the primary editor’s import, speech or media-analysis services.

Validation: `node --import tsx scripts/comparison-check.ts` checks storage, scope, settings, runtime tool isolation and cancellation. After building, `node --import tsx scripts/comparison-browser-check.ts` runs nine real Codex processes against synthetic model responses, through the actual browser compiler/PNG renderer and completion path. It also checks presets/input preservation, read-only results, picks, playback, enlargement, reload and layout. These are transport/isolation checks; real visual-quality and authenticated generation require a signed-in dedicated profile.

## Headless empirical batches

Run the built production app unattended with disposable local D1/R2 and a headless Chromium executor:

```text
npm run build
npm run comparison:headless -- --definition scripts/comparison-example.json --output runtime-data/comparisons/pilot-01
```

The example compares low/medium/high reasoning with three independent attempts each. Edit its existing comparison definition to vary briefs, context, references or models. For local references, add a top-level `assets` map such as `{"logo":"./logo.png"}` and use `"asset:logo"` in the definition's reference arrays. Files resolve relative to the definition file. Generation has the same run-scoped tools and isolation qualification as the production ticket runner. The local adapter binds only to loopback, rejects foreign Host/Origin headers and uses an isolated synthetic owner. No hosted workspace, browser cookies or live user data are used.

The output directory must be new. Each batch retains its complete built application and migrations, disposable D1/R2, frozen inputs and asset hashes, per-run source/build/event exports, failures, actual settings and qualification hashes, browser/OS details and blind grid PNGs at 25/50/75% of each result's duration. New batches also generate `visual-review/` using the exact-frame method below. `results.json` records batch/run wall-clock intervals and tool HTTP round-trip intervals; these include queueing, browser polling, compilation/rendering and transfer, and are not model-compute or engine-only timings. Batch wall time includes evidence extraction; `visualReview.wallClockMs` reports the review extraction separately. Usage and cost remain unavailable. Screenshot samples supplement playback; they do not establish media export parity.

Reopen the retained application and results without regenerating:

```text
npm run comparison:headless -- --review runtime-data/comparisons/pilot-01
```

Open the printed loopback URL to play, enlarge, blind-review and pick results. Stop with Ctrl+C. Review uses the retained app and data, so a later checkout or build does not relabel old outputs. Run a fresh batch with `--dist <another-built-app>` to compare a different production compiler/renderer build; inspect each batch's application identity before comparing. This is production application code running locally, not a hosted production performance measurement. Browser/render capacity remains nine agents and two browser operations, matching the existing comparison workflow. There is no automatic aesthetic judge. Repeat promising settings across representative briefs and retain failures in the denominator.

After building, `npm run comparison:headless-check` exercises the packaged runner and browser with nine independent real CLI processes and synthetic responses, including a deliberate incomplete output, unsupported configuration, retained artifacts, restart and loopback access checks. It performs no paid inference. Requalification of `.11.2` retains the existing isolation policy and wrapper digest; tool/instruction/disabled-execution/PNG probes pass against the installed binary.

2026-10-26 authenticated smoke: batch `789127fb-faa8-40e0-87ba-74edbdd896d4` qualified low/medium/high and retained seven completed outputs, one agent that stopped without completion, and one operator-cancelled invalid-build retry stall. Evidence is in `C:/dev/Eddy/output/comparison-headless-pilot-20261026` (`results.json`, `operator-cutoff.json`, all nine run exports and three blind grid samples). The 254-second batch interval includes that explicit cutoff. This is a transport/generation smoke, not a model ranking; invalid generated-document submission/recovery remains an observed production-pipeline defect. MP4/audio export and hosted performance were not qualified by this pilot.

## Exact-frame visual review

Use a whole-composition overview to find the important intervals, then inspect native frames in explicit windows. Percentage grid screenshots are an orientation aid. They omit the opening, ending and short events and make typography too small to judge reliably.

`comparison-review.mjs` samples the **retained production editor preview** through its existing `eddy_preview_frame` tool. That tool seeks, waits for fonts/images/video, checks the Player frame and returns a revision-linked receipt. The harness binds each capture to the final build/document/source revision, removes only editor viewport chrome and fits the preview at 1:1 document dimensions. It verifies authoring state stayed unchanged. Native PNGs are the detailed evidence; contact sheets contain smaller copies for navigation. This exercises the editor preview surface; WebRenderer inspection/MP4 parity and sound remain separate checks.

The default capture plan has three layers:

- Whole-duration overview at up to six samples/second, capped at roughly 240 overview frames for long clips. First and last frames are always included; the maximum sampling gap is printed on the sheet.
- Frames immediately before, at and after visible-element lifecycle, numeric-transition and text-cue markers. These catch events such as a one-frame flash that a uniform cadence misses. Source markers are candidate inspection points, not an exhaustive detection of visual beats or a quality score.
- Every frame of clips up to three seconds. Longer clips default to dense half-second opening/closing windows; inspect further intervals explicitly. Windows are zero-based **[from,to)** frames. Each capture plan reports exactly how many frames remain unsampled, and each dense window preserves the composition's native frame rate.

Create a new review generation from retained results, without another model call:

```text
npm run comparison:review -- --campaign <retained-directory> --output <new-review-directory>
npm run comparison:review -- --campaign <retained-directory> --output <another-new-directory> --run 5 --window 24:36
```

Repeat `--run` and `--window` to select more results/windows. If the campaign is already open through `--review`, pass its printed `--origin http://127.0.0.1:<port>` to reuse that server. Otherwise the sampler opens and closes its own retained-app loopback server. Native captures are capped at 1,800 per result. Ctrl+C stops sampling, retains partial evidence and reports incomplete coverage. Existing review generations cannot be overwritten.

Each result has `brief.json`, `plan.json`, native `frames/fNNNNNN.png`, chronological labelled sheets and capture receipts. `manifest.json` retains failures, frame/time mappings, actual coverage, source/build/export linkage, browser identity and raw-file SHA-256 values. It omits model/reasoning fields and assignment order from reviewer metadata. Identical consecutive captured PNGs are reported as `[from,to)` intervals; those establish unchanged captured pixels, not readability or aesthetic quality.

Review in this order: read the exact brief; inspect the overview and ending; inspect dense motion windows where reading order, clipping, overlap, settling or discontinuities are unclear; open native frames for typography/containment; then record observations, subjective preferences and unresolved questions with result/frame references. Keep completion and brief compliance separate from creative preference. Check model settings only after recording the visual verdict. Dense frame sequences support timing/pose judgments; real-time smoothness and sound require playback/listening evidence. Generation agents never receive this rubric or sibling results.

Qualification: `npm run comparison:review-check` verifies the sampling plan, a pixel-calibrated one-frame flash and moving marker, native dimensions/cropping, frame/build receipts, standard file checksums, source/version preservation, cancellation and wrong-build rejection. `comparison:headless-check` covers automatic review extraction after generation, including an incomplete output. No paid inference is needed.

The first exact-frame pilot review captured all **420 frames** of the seven completed two-second results at `C:/dev/Eddy/output/comparison-pilot-frame-review-verified-20261026`. The earlier pilot's binary artifact checksum fields used SHA-256 of serialized Node buffers; they are not raw-file checksums. Original receipts remain unchanged. The verified review generation uses standard raw-byte hashes and rebinds the original build evidence; source/tool qualification hashes were unaffected.
