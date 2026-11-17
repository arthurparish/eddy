# Ticket 14 executor lifecycle

Implemented against accepted ADRs 01–05. This is local engineering evidence, not a production release or a qualification of Ticket 16's binary transport.

## Mechanism and bounds

A browser proves compiler and still-render capability once per page, then offers available capacity in an authenticated assignment request. There is no persisted `ready` flag that an old tab or authoring claim can reuse. The assignment CAS revalidates project/run/input authority at that request. Executor identity and attempt tokens are independent of the authoring writer token.

The executor checks a compact owner-scoped R2 wake channel at most once per 10 seconds. An editor with a pending/active authoring run also observes and qualifies queued work while its tab is hidden, so returning to ChatGPT does not disable execution. Hidden executors without an unfinished run make no scheduled requests. The open project's compact status observer continues at the same bounded interval behind chat to discover follow-up runs; unchanged status does not refetch project content. Busy signals carry the lease expiry, so other idle tabs do not repeatedly ask D1 for an already assigned payload. Source, build and context refresh only on a changed version hint or a real operation outcome. R2 hints cannot authorize assignment or acceptance; D1 is authoritative.

- Assignment liveness: 30 seconds; one coalesced renewal every 10 seconds while working. A reload reconciles the outcome first, then resumes only an unexpired matching assignment after capability checks.
- Request deadline: 180 seconds from creation, including time waiting for capacity. Live work can renew up to that deadline, with at most three assignments. Reassignment atomically replaces the expired attempt token. No expired attempt can renew or submit.
- Ready capacity is recognized at the next observation, within 10 seconds plus request/probe latency on a responsive page. Hidden authoring execution still requires successful capability checks and current server authority; closing, suspending or severely throttling the browser does not extend its lease. Server authority expires after 30 seconds without successful renewal; another responsive executor can observe that expiry within another 10 seconds.
- Each MCP wait has six R2 observations over at most 60 seconds of deliberate delay, then one D1 reconciliation. It preserves a waiting request and reports its operation ID. Repeating the same request reconciles that identity; it does not extend the deadline. A new explicitly authorized writer claim/version is required after exhaustion.
- Network recovery stops after three consecutive failed observations. Authentication/owner failures stop immediately. Online/focus actions can initiate reconciliation, never bypass cancellation, supersession, expiry or Delete.

The existing session page displays waiting for browser, ready, working, connection lost, authentication required, writer conflict and build/render failure. No new project navigation identity or workspace URL was added.

## Acceptance and shared-store changes

A single conditional D1 update checks owner, project existence/execution fence, run/version/status, current writer and lease, baseline revision/project mutation, source revision/hash, build/document identity, operation identity, executor/attempt and both deadlines. Inspection repeats this check after asynchronous uploads. Upload keys include operation, attempt and submission identity; duplicate or obsolete uploads cannot overwrite accepted bytes. Only one result wins, and repeats of the accepted submission return its receipt.

The narrowly scoped `sessionStore.ts` changes are owner/execution-fence checks at mutation/inspection, change notifications, a deterministic build ID for browser results, completion reconciliation, and claim-free terminal inspection. Completion retries (including concurrent submissions and auto-build acknowledgement loss) return the already accepted run outcome. Publication still uses the existing atomic project/revision transaction. No list/summary/query, benchmark, or editor/media implementation was changed by Ticket 14.

`projects.execution_revoked_at` is the execution fence that the future project Delete transition must stamp atomically with its authoritative deletion decision. Tests stamp it directly and verify rejection even when it changes during a PNG upload. Ticket 14 does not add a project Delete UI, reclamation workflow, or stable project workspace. Terminal inspection pins the retained build/source hashes and never advances the project revision or renews an authoring lease, even after a newer project revision exists.

## Ownership, retention and independent cleanup

| State | Owner / lifecycle / reachability | Retention and cleanup |
| --- | --- | --- |
| New operation authority, executor attempt, lease and upload-counter columns | Existing `browser_operations.owner_id`; attached to the existing session/project and exact source/build identities | Deadline revokes authority. Retain outcome/identity receipts for reconciliation; never remove protected sources, builds, runs or revisions. Legacy rows with unknown authority remain untouched. |
| `projects.execution_revoked_at` | Existing project owner; lifecycle is the project's authoritative execution revocation | Preserved with the project. It is not an expiry or a cleanup hint. |
| R2 `executor-signals/<owner>/<session>/<operation>` | Owner-scoped operation wake hint; no source or credentials | Removed after acceptance or independent expired-operation cleanup. Repeated request creation repairs a lost wake write. |
| R2 `executor-state/<owner>/<session>` | Owner-scoped, replaceable session version hint | One small object per observed run; retained with that run. Never authorizes a read or write. |
| R2 `executor-outcomes/<owner>/<operation>` | Owner-scoped accepted-outcome hint; points to the retained D1 receipt | Retained with the receipt for lost-acknowledgement reconciliation; not project content. |
| R2 attempt/submission PNGs | Owned through the D1 operation's owner and exact run/build/source | Accepted result keys remain protected, including uncertain consumer/evidence obligations. Unaccepted residue is reclaimed only after producer accounting is quiescent and at least 24 hours after the deadline. |

The Worker exports a `scheduled` cleanup handler. Each invocation fences at most 20 expired pending/claimed operations and processes at most 20 quiescent expired records. It deletes only unaccepted attempt residue and wake hints, then marks cleanup complete. Failed deletes are retry-safe. An upload increments a guarded producer counter before writing and releases it in `finally`; cleanup holds records with outstanding producers. A process crash with an uncertain producer is deliberately held for reconciliation, not guessed safe from age. Accepted inspection media and outcome compaction remain for Ticket 16.

The handler is verified with an independent Miniflare scheduled event, with no create/claim traffic. Production scheduled delivery is not configured in the existing `.openai/hosting.json`; its host-side provisioning must be confirmed when releasing this change. No production settings or data were changed in this parallel-safe task.

## Measurements (disposable local fixtures, 2026-09-29)

| Scenario | Requests and storage work | Rows / payload |
| --- | --- | --- |
| Foreground idle minute with one pending wake hint | 6 HTTP observations, 12 R2 metadata/list reads, **0 D1 statements** | 0 rows read/written; 768 response bytes total. An empty queue is smaller. No source/build/history fetch. |
| Hidden idle | **0 scheduled requests** | 0 rows and bytes. |
| No-capacity MCP wait | 6 R2 metadata observations; 2 D1 statements in one final reconciliation | 7 rows read, 0 written; 777 bytes of measured D1 result data. Waiting length does not multiply D1 reads. |
| Small build: create, assign, renew once, accept and consume | 9 operation-store SQL statements, 6 R2 calls | 27 D1 rows read, 9 written (including index work); 6,236 bytes of D1 result data. |
| Same small build's browser claim/renew/submit HTTP requests | 3 requests; 35–51 ms summed local request time in recorded runs | 1,195 request bytes and 885 response bytes. Route generation checks add 3 SQL statements / 3 rows beyond the operation-store figures above. |
| Independent expired cleanup fixture batch | 4 SQL statements, 5 R2 calls | 16 rows read, 8 written; 2,903 D1 result bytes. Protected outcomes and active producers survive. |
| Two claimants, acceptance, duplicate submission, outcome reads | 10 operation-store SQL statements, 5 R2 calls | 31 rows read, 4 written; 9,861 D1 result bytes. |

The active store counts exclude normal session setup, provenance and publication queries, which remain exercised by existing session/MCP checks; HTTP route overhead is stated separately. These are exact small-fixture observations, not a maximum document or binary-memory certification. D1 metadata reports row/index work; HTTP elapsed time is not Worker CPU billing. Ticket 16 still owns oversized image transfer and broader control-plane efficiency qualification.

## Checks

`EDDY_TEST_BROWSER=<full Chrome/Edge executable> node --import tsx scripts/executor-background-check.ts` uses ordinary headless Chrome scheduling without background-throttling overrides. It switches to a separate chat tab, asserts the editor is actually hidden throughout build, nonblank PNG inspection and publication, then creates a follow-up run and verifies that the same hidden editor discovers it. This qualifies the active-run path, not browser sleep/discard or indefinite background liveness.

`npm run sites:executor-check` runs actual disposable D1/R2 races with an injected clock and deterministic browser-client checks. Coverage includes two executors, two independent workflows, disappear/reload, valid and expired reconnect, three-attempt exhaustion, slow live renewal, stale first attempts, wrong document identity, lost/duplicate acknowledgement, concurrent publication, cancellation, source/baseline/run/owner changes, Delete fencing during upload, caller auth loss before build acceptance, historical terminal inspection, independent/idempotent cleanup, producer protection and bounded idle/hidden activity.

Relevant existing checks: typecheck, Site build, migration, store, session, auth, Site protocol, consolidation (including browser recovery/dirty-source completion), MCP metadata/attachments and actual browser PNG/auto-build completion. The MCP browser check also repeats accepted build/completion requests and renders a terminal frame without a writer claim. External font and Remotion telemetry requests are blocked in the local sandbox; this does not prevent these correctness checks. Existing build-size warnings remain.

Ticket 13 owns stable project workspace integration. Ticket 16 owns binary inspection transport, accepted-media/receipt reclamation and remaining control-plane qualification. No further ticket is implemented here.

Final regression results: the executor/client suites, typecheck/build, migration/store/session/auth/Site, consolidation/browser, full MCP, benchmark and bounded-read checks passed, as did `git diff --check`. The bounded-read suite initially stopped in Miniflare bulk fixture seeding while other checks were active; its isolated retry passed without changes to Ticket 10 files. No production deployment or scheduler provisioning was performed.
