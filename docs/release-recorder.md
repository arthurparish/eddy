# Local release-evidence recorder

From the repository root:

```text
node scripts/release-record.mjs --release-id=candidate-001 --evidence=release-evidence.json
node scripts/release-record-check.mjs
```

The first command creates `docs/releases/candidate-001/index.md` and `manifest.json`. It assembles explicitly supplied evidence, performs no deployment or external authentication, and never infers the source commit from the current checkout. It refuses to overwrite an existing release ID; use a new ID for an amended record. `--root=<repository>` changes the output repository, and `--help` prints the invocation.

Begin with `{}` to create an honestly incomplete scaffold. Populate the evidence JSON using the following fields; omit information that is unavailable. Missing required evidence is rendered as **MISSING** or **UNVERIFIED**, including individual receipt fields. A claimed PASS without a complete reference, date and required procedure/measurement fields becomes UNVERIFIED. Performance PASS requires a finite numeric measurement and no null, empty or explicitly unavailable result values. Zero is a valid measurement. FAIL and NOT_RUN remain visible.

| Field | Supplied evidence |
| --- | --- |
| `releaseId` | Optional consistency check against the command's release ID. |
| `releaseCreatedAt` | Supplied release creation date/time, separate from the recorder's local timestamp. |
| `buildConfiguration` | Retained build configuration identity/reference; omit secrets. |
| `deployment` | `{ "at", "identity": reference, "environment": reference, "configuration": reference }` from supplied deployment evidence. Unknown deployment fields stay MISSING; the recorder performs no deployment. Retain redacted configuration evidence. |
| `source.commit` | Exact 40-hex commit of the source that produced the artifact. |
| `source.dirtyTree` | Boolean observed for that build; omit if unknown. |
| `source.sourceTreeDigest`, `source.dirtyDiffDigest` | Exact source/diff identity for that build. Ticket 20's dirtyDiffDigest identifies the binary Git diff plus per-file source hashes, including untracked files. |
| `source.dirtyDiff` | Reference to the retained dirty source difference/snapshot, including relevant untracked content. Required for a dirty build; a declaration of a clean tree marks it NOT_APPLICABLE. |
| `source.dependencyLock` | Retained dependency-lock reference. |
| `source.applicationVersion`, `source.engineVersion` | Versions relevant to the artifact; source/build identity remains separate. |
| `builtArtifact` | Immutable built artifact reference, including its integrity digest. The generated `dist/build-provenance.json` provides local client/Worker digests; retain the artifact and sidecar externally and supply their references. |
| `migrations` | `{ "ids": ["migration-id"], "evidence": reference }`; an explicitly empty ID array declares none. |
| `benchmarkCorpus` | Immutable corpus/fixture reference and content digest. |
| `checks` | Array of `{ "name", "command", "status", "at", "evidence": reference, "notes" }`. Retain dated command/procedure receipts. |
| `performance` | Array of `{ "name", "measurementDefinition", "result": { supplied measurements }, "status", "at", "evidence": raw-sample-reference, "environment": reference, "notes" }`. No metrics, tokens or costs are inferred. |
| `failuresExclusions` | Array of explicit failures, excluded cases/configurations and dispositions. An empty array declares none; an omitted field is MISSING. |
| `externalGates` | Object keyed by the six gates below, each with `{ "status", "at", "evidence": reference, "notes" }`. Missing gates stay UNVERIFIED, except unavailable managed Sites productionScheduler evidence, which is SKIPPED. |

A reference is `{ "id": "stable-artifact-id", "location": "durable-artifact-location", "sha256": "64-hex-content-digest" }`. References/digests and reported outcomes are **supplied declarations**, not independently fetched or authenticated by this local recorder. This limitation is stated in every record. Use retained artifact locations that survive workspace/session cleanup. Relative locations resolve from the generated release index, so prefer stable artifact URLs or paths relative to `docs/releases/<release-id>/`. Raw runs, builds, images and measurements remain outside source control; only the small index and manifest should be committed. The CLI caps supplied manifest JSON at 256 KiB.

Default external gate keys (additional named gates are also preserved):

- `ticket17Restore`: restore acceptance evidence.
- `ticket18OperationalLimits`: operational limits evidence.
- `ticket19SecondUser`: real second-user acceptance.
- `productionScheduler`: observed production cleanup scheduling when available. Unavailable managed Sites scheduler evidence is SKIPPED; it does not block ordinary release preflight.
- `remotionLicensing`: resolved licensing disposition.
- `humanBenchmarkPilot`: independent human scoring with retained outputs, provenance, raw samples, failures/exclusions, rubric and amendment history.

Ticket 21 remains incomplete. This recorder supplies the repeatable local indexing procedure; it does not run a human pilot, establish durable evidence storage, prove the external gates, choose the larger benchmark matrix, or accept dispositions on a person's behalf. Every generated record retains an UNVERIFIED qualification statement even when supplied receipts say PASS.
