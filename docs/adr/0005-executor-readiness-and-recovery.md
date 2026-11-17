---
status: accepted
ticket: 05
date: 2026-09-29
---
# Ticket 05: Executor readiness, continuity and bounded control work

Depends on [04](<../../docs/adr/0004-project-run-and-session-state.md>); resource and deletion constraints remain [02](<../../docs/adr/0002-supported-scale-and-resource-budgets.md>) and [03](<../../docs/adr/0003-deletion-recovery-and-reclamation.md>). The combined diagram is in 04. No transport, lease layout or timer architecture is prescribed.

## Readiness and dispatch
- Server and workspace distinguish **waiting for browser**, **ready**, **working**, **connection lost**, **authentication required**, **writer conflict**, and **build/render failure**. These describe execution availability/outcomes, not new project URLs or retention states.
- Ready means authenticated, authorized for the project, capable of the requested operation, recently responsive and able to accept it. An open tab, remembered claim or successful prior render is insufficient evidence. Presence freshness is bounded and must expire honestly.
- Accepting a request may leave it waiting, but dispatch/assignment requires ready capacity and current project/run/input authority. A busy executor is not available capacity unless it explicitly supports it. Preserve the request while waiting; cancellation remains available.
- A hidden tab may remain an executor only while its tested capabilities and liveness justify readiness. On loss of that ability, stop new dispatch and reconcile assigned work; neither “hidden always works” nor “hidden always cancels” is a product requirement.

## Claim, expiry and reconnect
- One current executor assignment per operation attempt, distinct from the project's authoring writer. Two tabs may compete; only the accepted assignment can submit a usable result. Read-only inspection of a committed/terminal target does not acquire or revive a terminal writer.
- Claims/attempts have finite liveness and execution deadlines, chosen and qualified by engineering for supported workloads. Expiry invalidates authority, not saved work. A vanished executor cannot monopolize an operation indefinitely; a slow but demonstrably live operation may extend within a declared bound.
- Reload/reconnect first reads the operation's authoritative outcome. Already accepted results/publications are returned; never recreate an operation merely because its acknowledgement was lost. Resume the existing assignment only if its identity, authorization, inputs and liveness remain valid.
- Retry/reassign after confirmed failure/release or expiry only once the previous attempt is fenced, acceptance is reconciled and the request/inputs remain current. Re-execution of build/inspection may occur, but only one result is accepted for that operation and publication remains at most once.
- Writer expiry requires a fresh valid authoring claim before mutation; it does not authorize takeover of another live writer. Executor loss pauses affected operations, not an otherwise valid independent authoring claim. Authentication failure stops dispatch/renewal until reauthenticated; writer conflict stops mutation until reconciled. Render failure is an operation failure, not disconnection or permission to publish invalid output.
- No automatic reconnect retry after cancellation, supersession or Delete. Deadlines bound automatic recovery attempts; exhaustion reports an interrupted/failed operation with saved work intact, not an endlessly renewing wait. Resumption after that requires a new authorized action.

## Result acceptance
- Check the authorized owner/project and live lifecycle; selected committed revision or current run/authoring authority and baseline; expected draft/source version and hash; build/document identity where applicable; operation identity and current unexpired assignment/attempt. These are semantic checks, not a mandated schema.
- Revalidate at result acceptance and publication, not only dispatch. A newer run/revision/input, cancelled request, reassignment or Delete rejects the obsolete result. Historical read-only inspection may target an older immutable revision explicitly, but can never promote it to current work.

## Control-plane expectations
- Retain 02's user-facing budgets: local feedback within **100 ms**; ordinary status/navigation response **p95 within 1 s** under its reference conditions. Measure readiness recognition, dispatch and loss detection separately; 14 must declare and test finite bounds before qualification, rather than inherit today's timers as promises.
- Unchanged idle/hidden observers do not refetch source/build/history. Presence traffic is coalesced and bounded per executor; no independent aggressive loops on both sides. Waiting duration must not drive repeated D1 reads/writes; database work follows actual state changes and bounded reconciliation, not elapsed milliseconds.
- Apply 02's provisional diagnostics: **6 scheduled observations/minute**, **3 statements/status**, **10 control statements/operation**, small status/control payload warnings. They are investigation thresholds, not architecture contracts; measure total requests, rows, CPU and bytes across all channels, including presence, retries and cleanup.
- No N+1/history-proportional summary work or whole-set base64 media transfer. Qualify bounded binary-transfer memory and two-workflow concurrency. Cleanup of expired operations/residue must progress independently of another create/claim request, under 03, without removing protected run evidence.

## Consequences
- **14:** prove ready-only dispatch, two-executor races, reload/background/network interruption, authentication loss, expiry/reassignment, lost completion acknowledgements and stale results after newer work/Delete. Terminal inspection must remain claim-free for authoring. Publish measured liveness/dispatch bounds and bounded retry behavior.
- **16:** replace measured busy-wait/idle database amplification and oversized inspection transport while preserving the same operation/provenance checks. Select the simplest delivery mechanism that satisfies these contracts; no user mechanism choice is required.
- No unresolved human policy choice. Existing [operation waiting](<../../sites-worker/browserOperations.ts>) and [browser polling](<../../src/sites/CompositionWorkspace.tsx>) are evidence to replace, not contracts to preserve. Stop after this decision; no production changes.
