---
status: accepted
ticket: 08
date: 2026-09-29
---
# Ticket 08: Release and benchmark evidence

Decision only, governed by the supplied roadmap and Ticket 08. History/deletion requirements remain [01](0001-canonical-project-data-and-history.md)/[03](0003-deletion-recovery-and-reclamation.md); performance claims use [02](0002-supported-scale-and-resource-budgets.md).

## Required release identity

- Give each release one stable release ID and record its creation/deployment times, application source commit and exact built artifact identity. If built from a dirty tree, preserve the source difference and artifact digest; a commit or friendly version alone must not misidentify that build.
- Record the engine build/version separately where independently built, or explicitly identify it as part of the application artifact. Include dependency-lock identity, schema/migration version and relevant non-secret build/runtime configuration sufficient to interpret behavior.
- Record deployment/environment identity and explicit known exclusions, unsupported configurations and failed/not-run checks. A later deployment under the same URL is not the same release.

## Required benchmark provenance

- Each campaign/run records its stable IDs, release/build identity, exact corpus/fixture revision or content digest, case/repeat, request/constraints, baseline document/source hashes where applicable, and referenced media identities/hashes. Mutable case names alone are insufficient.
- Record the final evaluated document/source/build linkage and the actual output presented for evaluation. Bind the evaluation to that immutable target and rubric version; later edits require a new target/evaluation, not relabeling the old score.
- Record browser/version, OS, relevant device/CPU/memory/GPU and rendering mode, viewport/output dimensions and frame rate, plus network/cache/concurrency conditions relevant to the measurement. Distinguish observed values from declarations and unknowns; do not claim cross-platform comparability from missing environment evidence.
- Record host/model identity when reliably available, its source, run outcome, measurement definitions/version and sample scope. Keep failed, cancelled, excluded and incomplete cases visible; denominators and exclusion reasons must be explicit.
- Token usage and cost remain explicitly unavailable when no reliable source supplies them. Neither timings, source size, model labels nor price estimates may fill those fields. Unknown legacy build/evaluator information remains unknown rather than being backfilled by guesswork.

## Evaluation amendment rule

- Shared/exported records use a stable pseudonymous evaluator ID, consistent across runs and amendments. Administrators alone can access the verified mapping to the actual human, stored outside ordinary benchmark exports. Names/email addresses are not required in shared evidence.
- Attribute submissions to the authenticated human evaluator, not a client-supplied identity or the owning workspace alone. Independent human scoring must not be presented as the generating agent's evaluation; generation cannot receive evaluator guidance or other runs.
- Preserve every submitted evaluation with submission ID, evaluator ID, target/run, rubric, complete submitted values and timestamp. Amendments append a new submission with the amending evaluator, amendment time and predecessor reference; prior scores/notes/attribution remain inspectable. Another evaluator's submission does not overwrite the first person's judgment.
- Summaries identify which submissions/amendments they use and their evidence cutoff. Updating a summary must not silently rewrite a previously retained release report or erase the original submission.

## Timing terminology

- **Handoff wall-clock duration:** elapsed time from recorded accepted handoff/start to terminal outcome; includes waiting for people, model, browser, network and retries. Record endpoints; an unfinished run has an observation window, not a completion duration.
- **Instrumented operation duration:** measured interval for a named operation/attempt, with explicit boundaries and measurement method. Distinguish queue/wait time, execution and transfer when instrumented; overlapping intervals are not additive wall time.
- Current event-derived `elapsedMs` is a recorded run-event span, not instrumented engine execution or necessarily the full handoff interval. Preserve that label/boundary until instrumentation supplies the intended endpoints; never infer unobserved model compute or cost from it.

## Minimum retained release evidence

- Canonical retrieval convention: `docs/releases/<release-id>/index.md`, a small version-controlled index linking the identity manifest, check outcomes, acceptance evidence and benchmark report by stable artifact ID/location and integrity digest. Raw benchmark runs, screenshots and build artifacts remain outside source control under the repository rule; links must survive workspace/session cleanup.
- Retain the manifest; commands/procedure versions and dated pass/fail/not-run results; relevant live/disposable acceptance receipts; unresolved items with explicit disposition; and the small human pilot's run provenance, raw measured samples, evaluated outputs, rubric, submissions and amendment history needed to inspect or recompute its reported conclusions.
- Preserve exact fixture/media and evaluated-output dependencies by immutable reference or retained artifact; a screenshot, aggregate score or mutable live project URL alone is insufficient. Existing reliable copies may be referenced without duplicating every artifact in the release record.
- This minimum does not require every frame, intermediate build, provider transcript or environment image. It does not authorize deletion of existing protected benchmark data or invent a retention TTL. Release evidence cannot become a hidden project-recovery route after Delete under 03; use synthetic benchmark fixtures and explicitly scoped evidence, and report unavailable evidence honestly.

## Constraints for Tickets 20 and 21

- **20:** persist/export these identities and amendment history; enforce evaluator attribution/privacy; distinguish timing fields and preserve unavailable usage/cost. Prove exact build/fixture linkage, amendment preservation, cross-run evaluator stability and exports without private identity mappings.
- **21:** populate the canonical release index through one repeatable procedure linking deterministic checks and relevant live/disposable acceptance. Run a small independent human pilot first, retain failures/exclusions, and use its results to choose the larger matrix; every outstanding item needs evidence or an explicit accepted disposition. This decision builds neither CI nor the gate.
- Evidence: [evaluation overwrite](../../sites-worker/benchmarkStore.ts), [event-derived timings](../../src/shared/runMetrics.ts) and [unavailable host usage](../../sites-worker/sessionStore.ts) identify the current gaps. Evaluator privacy is explicitly approved by the user; no unresolved human choice remains in this scope. Stop after 08.
