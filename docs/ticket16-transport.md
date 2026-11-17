# Ticket 16: bounded inspection and operation transport

Implemented from base `9bc9d7a`, against ADR 0002/0003 and Ticket 14's executor contract, then consolidated with Ticket 13/15 and H01/H02 on 1 October 2026. Verification uses disposable local D1/R2 and synthetic Chromium fixtures; it needs no production login. See the current integration record in [consolidation](consolidation.md). No general history compaction or new media admission limit is introduced.

## Transport and authoritative state

Browsers render and upload one PNG Blob at a time using an authenticated binary PUT. Each frame retains its requested index, frame number, owner/run/operation/attempt, immutable object key, byte count and SHA-256. The final submission is a small ordered manifest. Frame admission remains the equivalent of the former 12,000,000-character base64 bound: 9,000,000 raw bytes. One producer per operation bounds overlapping retries.

Dispatch and acceptance retain Ticket 14's conditional owner/project/run/version/writer/source/build/revision/attempt/deadline checks. Authority is checked before and after asynchronous upload and again at manifest acceptance. Missing objects, reordered/wrong-attempt objects and stale results cannot be accepted. A completed operation reconciles its original receipt without replaying uploads. Renewed delivery retries keep the same identity across calendar boundaries while their delivery window remains open.

`browser_operations.payload` now contains input identity/hash, creation time and authoritative source/build references. SDK input is reconstituted from the bundled declarations and checked against its hash. `result` contains acceptance time, outcome reference/hash and an idempotent receipt. Build documents are written once to `composition_builds` in the same D1 transaction that accepts the browser outcome. This does not promote a session draft or publish a revision: those steps still require the existing caller authorization and session CAS. Expired known Ticket 14 rows are converted independently; source/build content is preserved in the authoritative stores before removing duplicate operation content. Unknown/conflicting legacy content is held.

MCP still returns actual labelled PNG image content in requested order. Its required base64 encoding happens incrementally at the protocol boundary, one R2 reader at a time, with at most 48,000 input bytes / 64,000 encoded bytes per emitted chunk. There is no whole-set image array or JSON response serialization in Worker memory. The receiving MCP client may still buffer its protocol response; that client is outside this Worker/browser transport.

## Ownership and release

| Artifact | Owner and lifetime | Cleanup / retry behavior |
| --- | --- | --- |
| New inspection PNG objects | D1 owner/run/operation/attempt plus matching R2 metadata; explicit delivery window ends 24 hours after the 180-second request deadline | Cleanup fences consumers before deletion and waits for registered producers/readers. Accepted and abandoned ordinary transport is removed; D1 hashes/receipts remain. A fresh explicit inspection after expiry can render again without rewriting the old receipt. |
| Benchmark and uncertain legacy PNGs | Existing benchmark/session/project evidence roots or unresolved legacy delivery obligations | Protected, including benchmark-run links independently of the session flag. Expiry does not discard this evidence. |
| Executor signal/outcome hints | Owner/run/operation; no full content or credentials | Removed on acceptance or after the delivery window. Repeated acceptance after cleanup cannot recreate a permanent hint; D1 remains the reconnect authority. |
| Executor state hints | Owner/run; version only | Removed on terminal transition or after the writer lease window. Legacy hints are reconciled against D1 before release. |
| `executor-cleanup/cursor` | System-owned, replaceable cursor for a 100-object hint scan page | Updated during a partial pass and deleted at the end. Ticket 09 inventory recognizes it as technical metadata. |
| Operation receipt / source / build / project / revision / run evidence | Existing authoritative ownership and retention | Transport cleanup never deletes these records. |

Cleanup fences at most 20 expired operations, converts at most one old full-content transport row, reclaims at most 20 compact quiescent operation namespaces and scans one 100-hint page per invocation. `cleaned=-1` fences new readers while removal is in progress; failed removal is retried under the same identities. Repeated cleanup is idempotent. A crashed producer/consumer with an unresolved counter remains held rather than being declared quiescent from age alone.

Migration `0008_transport_cleanup` adds two partial indexes over legacy and compact operation transport. Retained receipts stay out of the legacy scan; adding 500 completed receipts leaves an empty cleanup pass at 3 SQL statements, 7 rows read, 0 written and 3 R2 calls. These indexes do not compact history or change project state.

## Deployment preflight

Managed Sites does not expose native scheduler state through the supported workflow. `npm run sites:deployment-preflight` returns **SKIPPED — managed Sites scheduler state not exposed** when evidence is unavailable, stale, mismatched or does not establish the native schedule. Fresh matching evidence of the 15-minute trigger returns PASS. Unavailable evidence alone does not block ordinary development or release checks. Local scheduled-handler cleanup tests remain required where relevant. Escalate only with concrete evidence that cleanup is failing and causing a functional or storage problem.

Historical Ticket 16 qualification originally blocked absent evidence; that recorded result below describes the earlier verifier, not the current release policy.

The local scheduler fixture disables Miniflare's asset-routing facade, which does not forward scheduled events, and invokes the built Worker's actual scheduled handler. It removes expired upload residue without browser create/claim traffic. Browser fixtures still use the same Worker API through a streaming local proxy.

## Portable media

Current HEAD admits an individual MP4 up to 100,000,000 bytes. Its base64 alone is 133,333,336 bytes, so **one maximum MP4 fits** the 150,000,000-byte importer with an admitted document. The incompatibility occurs with multiple individually admitted assets: two such MP4s require 266,666,672 base64 bytes before metadata. Even 112.5 MB aggregate raw media exhausts the nominal JSON budget before document/manifest overhead.

Export checks known media lengths and actual Blob sizes before base64 encoding, then checks the exact UTF-8 output Blob before downloading. Both import entry points use the same 150 MB boundary. The fixture exports/parses/unpacks a package exactly at the boundary, checks both admitted MP4 transports and remapped references, and rejects the next byte. Asset admission remains unchanged.

Broader portable-media redesign is explicitly deferred: a streaming binary archive/object manifest needs a new portable file representation, streamed import and recoverable staged project/media publication. That extends beyond replacing inspection/executor transport and cannot safely be added as an incidental JSON encoding change. The deterministic guard prevents a misleading guaranteed-to-fail export meanwhile.

## Qualification and measurement

Run `npm run sites:transport-check` after the Site build. It covers valid high-entropy 1080p PNGs at 1/12 frames, requested ordering, two concurrent Chromium 12-frame workflows sharing one local Worker, partial/cancelled uploads, missing objects before/after acceptance, stale acceptance, active-stream protection/cancellation, cleanup interruption/retry/repetition, retained benchmark/project/run evidence, accepted-result reconnect, fresh inspection after expiry, maximum admitted source/build, portable export/import boundary and scheduler preflight.

Measurements are recorded outside source control in `../output/ticket16-before.json` and `../output/ticket16-after.json`. D1 byte figures are logical UTF-8 column content, excluding page/index/WAL overhead; statement counts include operation persistence/cleanup and are reported separately from browser HTTP route work. Node RSS/heap figures describe the harness, not the Worker isolate. Browser heap samples exclude decoded surfaces/GPU/native memory. No production isolate peak/reserve, real minimum-device qualification or MCP-client memory claim is made.

| Fixture | Before | After |
| --- | --- | --- |
| One high-entropy 1080p frame | 8.30 MB raw → 11.06 MB base64 JSON | 8.30 MB binary + 390-byte final control manifest; one R2 PNG; 1,461-byte operation |
| Twelve high-entropy frames | 99.56 MB raw → 132.75 MB base64 JSON; **HTTP 413** | 99.58 MB binary + 3,617-byte final control manifest; twelve R2 PNGs; 4,712-byte operation; streamed MCP chunks ≤64 KB |
| Maximum admitted source/build | 900,000-byte source + 14,868-byte SDK + 898,616-byte document; 1,813,942 duplicate content bytes in the old operation representation | 1,141-byte operation; source/build content stays in authoritative stores; old completed fixture row actually compacts from 1,814,394 to 988 bytes |
| Small build control lifecycle (create/claim/one renewal/accept/wait) | Ticket 14: 9 SQL, 27 rows read / 9 written, 6 R2 calls | 13 SQL, 33 rows read / 13 written, 6 R2 calls; includes authoritative output persistence and reference reads |
| Idle / waiting control | Ticket 14: 0 idle D1; 6 R2 wait observations then 2 D1 reconciliation statements | Same fixed bounds; no elapsed-time D1 polling |
| Retained ordinary inspection transport after cleanup | Accepted PNGs and outcome hints remained | **0 PNG transport objects**; hashes/receipts remain (about 4.7 KB for twelve frames); protected benchmark pixels survive |
| Two concurrent Chromium workflows | Whole-set request cannot admit the twelve-frame case | Both twelve-frame uploads/retrievals complete; approximately 99.93 MB binary/workflow. Reported browser JS heap samples are coarse 10 MB values, not total memory or an isolate reserve proof. |

The before HTTP probe used signature-prefixed high-entropy compressed RGBA; the after probe uses complete valid PNG chunks/filter rows, explaining the small raw-size difference. Node twelve-frame heap was roughly 74→314 MB before (failed oversized JSON), versus roughly 76→77 MB in the final recorded streamed harness; these are endpoint samples, not peak isolate measurements. Upload buffering is bounded to one admitted frame per operation, and retrieval to one R2 stream plus chunk/carry state. Existing build-size warnings remain.

Operation-store qualification records 16 SQL / 8 R2 calls for one-frame creation through streamed consumption, and 60 SQL / 52 R2 calls for twelve frames. The local browser HTTP path adds one generation lookup per API call; normal source/build setup and preview-provenance writes remain separately exercised by the session/MCP regressions. These are disclosed accounting boundaries, not a certification of total production billing.

## Check status

Type checking, Site build, migration/store/session/executor/transport/inventory/auth checks, static consolidation checks and the MCP metadata/attachment/browser integration checks passed on disposable resources. The absent-evidence deployment preflight fails as intended. The portable boundary uses signature-valid transport fixtures rather than qualifying playable codecs.

The two shared checks previously affected by concurrent Ticket 13 work now pass on the consolidated implementation: `sites:check` checks the accepted Project routing, and `consolidation:browser-check` verifies recovery plus dirty-source completion with exact provenance. Their earlier failures are superseded by the current runs; no safety assertion was weakened.
