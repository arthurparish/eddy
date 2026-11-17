# Ticket 20: retained benchmark evidence

Implemented locally from `0f5a8322cf39c5a2eb58e62d8be19297fbad54c5`. No migration or deployment is required for the version-1 `kinemotion-evaluations` envelope in `benchmark_runs.evaluation_json`.

Current writers use the version-1 `eddy-evaluations` envelope. Historical submissions and their provenance remain unchanged.

Legacy single objects are read as one retained submission with unknown evaluator, predecessor, target, rubric, corpus and application/environment identity. Existing scores, notes and timestamps survive the first new submission. Their evaluation packet uses the retained session request, even when the original brief has changed or disappeared; legacy revision scope remains unknown. New campaigns retain creation-time fixture content, a corpus digest (briefs, fixed baselines and supplied asset), rubric content/digest and application source provenance.

Each submission has a UUID, server timestamp, authenticated human pseudonym, predecessor, scores/use/choices/notes, exact run/session/build/source/document identity, output width/height/fps, rubric/corpus identity, evaluation application identity and environment observation. The output is explicitly a document Player presentation; no rendered-file digest is invented. Only the same evaluator's latest submission for the same target can be amended. Concurrent changes fail with 409 rather than erase either submission. Reload and retry using the refreshed predecessor.

The summary retains selected submission IDs and cutoff. It averages the latest judgment per evaluator for the most recently evaluated target; historical targets remain in the submission array. Campaign statistics aggregate those run means, with rounding only for score distribution bins, and include each run's selected submission IDs and cutoff from the same query. Exports are snapshots; later amendments do not rewrite downloaded reports. Preserve reports in release evidence storage if a historical aggregate must remain independently inspectable.

The trusted Site email header, after the existing Site allowlist check, identifies the human independently of their workspace owner. A random pseudonym is retained in the private R2 namespace `benchmark-evaluators/<sha256(normalized-authenticated-email)>` using conditional creation. The mapping contains the actual identity and is available only to bucket administrators. API export paths never include it, and form-supplied evaluator IDs are ignored. Retain this namespace across deployments/cleanup to retain cross-run attribution. The reserved storage-inventory lane will need to classify these objects as protected technical identity metadata; its current read-only report can label them R2-only objects. They must not be reclaimed as staging uploads.

Before a human's first submission, the evaluation packet hides other judgments. After submission/reload, the evaluator sees retained submissions and predecessors. Administrators with workspace access inspect all history through Export run. Agent generation context remains free of rubric/history/model labels.

Build-time provenance includes exact Git commit, dirty state, source-tree digest, diff-plus-source identity, dependency-lock digest, application and installed Remotion versions and a digest over every built client file, including the source compiler. A unique client build ID is embedded in the actual browser bundle and its `benchmark-build.json` manifest. The Worker checks that the source snapshot stayed unchanged during the client build and retains the same client ID. Evaluation targets include this presentation application ID; a cached browser from a different build cannot submit a judgment to the current Worker. Generation application identity remains unknown. The generated `dist/build-provenance.json` sidecar additionally records the final Worker artifact digest for release recording. Worker artifact digest remains null inside the Worker itself (a bundle cannot embed its own final hash); release ID remains null until supplied. No source differences or private runtime configuration are exported. Corpus digest encoding is documented in the record, so it can be reproduced from the source/fixture version. Creation request environment is labelled as such, with execution environment unknown; evaluation user-agent is a client-reported request header. The browser supplies validated window dimensions/device pixel ratio, marked as client-reported. Browser version, OS/hardware/network/cache/concurrency remain null; viewport is also null when absent. Token usage and cost stay null.

Run export records assignment preparation time and separates first-accepted-claim-to-terminal time from the first-event-to-terminal/last-event span. Actual handoff wall-clock start/duration and instrumented operations remain null because neither is recorded reliably. UI and manifest label `elapsedMs` as an event-derived span.

Campaign `/export` returns a manifest page of at most 50 assignments with retained evaluation history, compact metrics and per-run `evidenceUrl`. Follow `nextCursor` until null and retrieve each run link sequentially to obtain all retained source/build/event evidence. Campaign export never loads full run bundles. The UI downloads one manifest page at a time. A single run still uses the existing complete bundle export; this change bounds campaign-wide retrieval, not the size of an individual run's history. H01's explicit disposable-only deletion and receipts are preserved.

Focused local commands:

```text
npm run typecheck
npm run sites:build
npm run sites:benchmark-check
npm run sites:bounded-reads-check
npx tsx scripts/benchmark-browser-check.ts
npm run sites:auth-check
npm run sites:migration-check
npm run sites:store-check
npm run sites:session-check
npm run mcp:check
npm run sites:partial-failure-check
npm run sites:check
```

The browser check uses the actual benchmark components with controlled delayed requests and a stubbed renderer, testing campaign refresh/pagination, selection/amendment state and stale client rejection without claiming rendering or human quality acceptance. Store checks use disposable local D1/R2 and synthetic identities. Real human pilot, durable release artifact retention, production acceptance/scheduling and environment qualification remain Ticket 21 evidence work.
