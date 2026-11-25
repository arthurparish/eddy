# Composition comparisons

Open **Comparisons** from the project library, or `/?comparisons`. This separate workflow prepares nine independent compositions and displays their completed animations in one read-only grid. Projects and intermediate drafts stay out of the editing library. Play/pause and relative seeking control the grid; enlarge a result and mark human picks without editing it.

Enter a shared brief and optional context/assets. Group sizes are any positive slash-separated counts totaling nine, such as `4 / 5`, `3 / 3 / 3`, `9`, or `2 / 2 / 5`. Presets preserve previously entered group configurations when hiding/showing groups.

Each group resolves its inputs before generation:

| Control | Effect on the composing agent |
| --- | --- |
| Brief: use / append / replace | Its saved composition request. Append joins shared and group text with a blank line. |
| Context: use / append / replace / none | Its optional project context, separate from the request. None removes that optional context. |
| References: use / replace / none | Copies only those explicit assets into its own project. Image references can be read as model-visible pixels. |
| Model / thinking overrides | The actual model and effort the runner's agent is launched with, not instructions suggesting those settings. Empty values inherit shared settings, then the adapter's defaults. |

**Preview exact run inputs** shows the resolution. The application’s composition contract/capability interface remains common to all nine. The runner rejects unsupported settings before launching any run and records the applied settings. Revealing settings exposes input hashes, runtime qualification and the application identity.

## Running a batch

Prepare once, then run the batch from the site folder while Eddy is running:

~~~powershell
node scripts/comparison-runner.mjs --login          # once: sign the dedicated agent profile in
node scripts/comparison-runner.mjs --status         # optional: adapter, executable and sign-in state
node scripts/comparison-runner.mjs --batch <comparison-id>
~~~

`--batch` asks the local Eddy (`EDDY_ORIGIN`, default `http://127.0.0.1:<EDDY_PORT>`) for the coordinator ticket itself, so the token never appears in arguments, logs or the clipboard. **Copy batch handoff** gives an agent the same command. Without `--batch` the runner still accepts a `{url, token}` ticket as one hidden JSON line on stdin (from the page's `eddy_comparison_runner_ticket` tool). Eddy's headless executor opens the batch page while runs are active and performs their builds and inspections; an open comparison page also acts as an executor.

## Runner design

The runner is agent-neutral. For each of the nine assignments it starts a **per-run MCP bridge**: a loopback Streamable HTTP MCP server at a random secret path that exposes only that run's tool schemas and forwards each call to Eddy with the run's grant. The agent sees a local URL, never an Eddy credential. The server supplies each run's writer/session/project authority and rejects target overrides. The coordinator keeps all batch credentials; run credentials cannot read another run, the batch manifest or the owner's project library.

An **adapter** launches the agent against that bridge. Its contract is `{ id, defaultModel, defaultThinking, thinkingLevels?, models?, profileHome(), describe(), checkProfile(home), status(home), login(home), qualify({ tools, model, thinking }), compose({ mcpUrl, cwd, home, tools, model, thinking, signal, timeout }) }`; `compose` returns the applied model and, where the agent reports them, usage and cost. Set `EDDY_COMPARISON_ADAPTER` to a module exporting `adapter` to use another agent. `scripts/comparison-synthetic-adapter.mjs` is a scripted, inference-free adapter used by the checks.

The built-in adapter is **Claude Code**. It uses `claude` on PATH, else the newest copy bundled with the Claude desktop app, else `EDDY_COMPARISON_CLAUDE`. Defaults are `claude-opus-5-5` at `high` effort (`EDDY_COMPARISON_MODEL`, `EDDY_COMPARISON_THINKING`); effort is one of low, medium, high, xhigh or max. Each run is a separate `claude -p` process in an empty temporary folder with:

- a dedicated profile (`CLAUDE_CONFIG_DIR`, default `~/.eddy-comparisons/claude-code`, override with `EDDY_COMPARISON_HOME`) that holds only sign-in state. Settings, CLAUDE.md, agents, commands, skills, plugins and hooks in it are refused, so your own Claude Code memory and settings are never read. `EDDY_COMPARISON_ANTHROPIC_API_KEY` uses an API key instead of the profile sign-in;
- an allow-listed environment. Host apps export identity variables (the Claude desktop app exports the signed-in email, for example) that would otherwise reach the model;
- no built-in tools (`--tools ""`), only the run's bridge (`--strict-mcp-config`), no setting sources, no saved session, `dontAsk` permissions limited to the assigned tools, and Eddy's own system prompt.

Before generation, the runner **qualifies** each selected model/effort without paid inference. It points the real agent binary at a loopback fake Messages API and inspects the exact request it would send. The request must contain only the assigned Eddy tools with unchanged schemas (Claude Code's inert deferred-loading placeholder is the one permitted extra), only Eddy's system prompt plus Claude Code's fixed preamble, the exact assigned request with no added context, and the requested model and effort. CLAUDE.md and AGENTS.md files planted in the run folder and its parents must not appear. A scripted tool call then proves a PNG returned by an Eddy tool reaches model input. During a real run the runner re-checks the agent's live tool inventory at start-up and stops the run if it differs. A Claude Code update that changes any of this fails qualification instead of running.

Definitions freeze at preparation. Each run retains its exact inputs, input hash, copied-asset hashes, source/build history, application identity and applied model/runtime. Launch and display order are randomized independently. Duplicate launches are rejected; failed/cancelled runs retain their evidence. Cancellation revokes grants and stops the local processes on their next five-second authority check. Interrupted preparation can resume with the same frozen inputs after its preparation lease expires; successful partial work is reused.

A batch supports exploration and human comparison; it does not establish a statistically reliable winner. Repeat promising settings across briefs and batches. There is no automatic visual-interest score; cost is recorded only as the agent reports it. The runner covers source authoring, capability lookup, supplied images, browser builds and PNG/text-layout inspection; it does not expose the primary editor’s import, speech or media-analysis services.

Validation: `node --import tsx scripts/comparison-check.ts` checks storage, scope, settings, cancellation and, when Claude Code is installed, its real loopback qualification against the actual assigned tools. After building, `node --import tsx scripts/comparison-browser-check.ts` drives the real comparison UI and runner with nine synthetic agents through per-run bridges, the browser compiler/PNG renderer and completion, then checks presets/input preservation, read-only results, picks, playback, enlargement, reload and layout. These need no inference; visual quality needs a signed-in run.

## Headless empirical batches

Run the built production app unattended with disposable local D1/R2 and a headless Chromium executor:

```text
npm run build
npm run comparison:headless -- --definition scripts/comparison-example.json --output runtime-data/comparisons/pilot-01
```

The example compares low/medium/high effort with three independent attempts each, using the adapter's default model. Edit its existing comparison definition to vary briefs, context, references or models. For local references, add a top-level `assets` map such as `{"logo":"./logo.png"}` and use `"asset:logo"` in the definition's reference arrays. Files resolve relative to the definition file. Generation has the same run-scoped tools and isolation qualification as the production ticket runner. The local adapter binds only to loopback, rejects foreign Host/Origin headers and uses an isolated synthetic owner. No hosted workspace, browser cookies or live user data are used.

The output directory must be new. Each batch retains its complete built application and migrations, disposable D1/R2, frozen inputs and asset hashes, per-run source/build/event exports, failures, actual settings and qualification hashes, browser/OS details and blind grid PNGs at 25/50/75% of each result's duration. New batches also generate `visual-review/` using the exact-frame method below. `results.json` records batch/run wall-clock intervals and tool HTTP round-trip intervals; these include queueing, browser polling, compilation/rendering and transfer, and are not model-compute or engine-only timings. Batch wall time includes evidence extraction; `visualReview.wallClockMs` reports the review extraction separately. Usage and cost appear per run when the adapter reports them. Screenshot samples supplement playback; they do not establish media export parity.

Reopen the retained application and results without regenerating:

```text
npm run comparison:headless -- --review runtime-data/comparisons/pilot-01
```

Open the printed loopback URL to play, enlarge, blind-review and pick results. Stop with Ctrl+C. Review uses the retained app and data, so a later checkout or build does not relabel old outputs. Run a fresh batch with `--dist <another-built-app>` to compare a different production compiler/renderer build; inspect each batch's application identity before comparing. This is production application code running locally, not a hosted production performance measurement. Browser/render capacity remains nine agents and two browser operations, matching the existing comparison workflow. There is no automatic aesthetic judge. Repeat promising settings across representative briefs and retain failures in the denominator.

After building, `npm run comparison:headless-check` exercises the packaged runner and browser with nine synthetic agents through per-run bridges, including a deliberate incomplete output, unsupported configuration, retained artifacts, restart and loopback access checks. It performs no inference.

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
