# Autonomous composition baseline

This new corpus contains ten generation briefs, four fixed synthetic revision baselines with separate requests, and one still asset. Generation receives only an assignment's input and selected assets/context. Revision agents receive only their assigned baseline and request. Keep this evaluator guide, other runs and scores out of composition context; these baselines are never normal agent startup examples.

The production workflow lives under **Benchmarks** in the Site project library. Choose cases and repeats, optionally label the host/model, then copy a handoff for each independent `benchmark: true` session. Eddy does not invoke the model. The Site stores and exports the complete retained run trace; no local SQLite collector is required. The supplied still is uploaded to the run project automatically. Keep host/model metadata optional and never infer token or cost usage.

The corpus is defined in `schema.ts`. The supplied still is the canonical 640 × 480 PNG at `briefs/archive-study.png`. Fixed revision compositions live in `revisions/baselines.ts`; requests and private evaluation scopes live in `revisions/core.json`.

| Case | Baseline and requested scope |
| --- | --- |
| local-alignment | Three squares on a guide; the middle square is 12 pixels too low. Correct that square only. |
| repeated-alignment | Four squares on individual guides, each 14 pixels too low. Repair every instance. |
| middle-sequence | Three 90-frame sections. Change the middle blocks' simultaneous reveal to a staged left-to-right reveal; preserve opening and ending. |
| later-redesign | Two 120-frame sections of separate blocks. Freely reinterpret the later section as gathering; preserve the earlier section exactly. |

Each Site assignment creates an independent project and session from its fixed baseline. Only the root project ID changes; composition values, element IDs, timing and source otherwise remain identical. Baseline hashes and structural differences are retained as evaluation evidence, not a visual-equivalence verdict.

Site **Export run** produces the canonical `.eddy-run.json` bundle from D1. It includes all retained benchmark source snapshots, builds and events, the final source/document, operation and self-revision metrics, playback ranges, optional host/model label, and structural revision evidence.

## Blind evaluation

Open **Evaluate** for a Site run. The isolated evaluator view shows a random blind ID, brief, explicit constraints and the rendered result with playback/scrubbing; revision runs also show the canonical baseline and private scope criterion. It omits the host/model label, assignment mapping and other scores before submission.

For revision runs, also score **requested-change accuracy** and **collateral preservation** from 1–5. Compare baseline/final frames throughout requested and protected ranges; alternative constructions are allowed.

Score each dimension from 1 (fails) through 3 (usable with substantial changes) to 5 (strong, usable result): brief fit; visual composition; motion quality; pacing/flow; legibility/polish; visual interest; originality/distinctiveness; usability. Record whether the evaluator would keep working from/use the result and concise observed reasons. Apply the same rubric across runs; never add it to generation prompts.

After individual scoring, compare repeated runs of the same brief side by side. Describe differences in concept, visual language, temporal structure and motion strategy. Assess conceptual diversity from rendered results, not code distance. Unblind after scoring. No quality or diversity conclusions are claimed until independent agent runs and evaluations occur.
