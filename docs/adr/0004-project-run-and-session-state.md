---
status: accepted
ticket: 04
date: 2026-09-29
---
# Ticket 04: Stable project, working state and authoring runs

Governing contracts: [01](<../../docs/adr/0001-canonical-project-data-and-history.md>), [02](<../../docs/adr/0002-supported-scale-and-resource-budgets.md>), [03](<../../docs/adr/0003-deletion-recovery-and-reclamation.md>) and the supplied Ticket 04. This is a decision only.

## Decision and authority
- One durable project ID and `?project=<id>` URL resolve independently to the last committed revision **C** (possibly none), saved working state **W**, and current authoring run **R** (possibly none).
- A run is an internal, supersedable execution lifecycle, not an ephemeral loss of its saved data/provenance. A browser execution session is replaceable presence attached to that work; neither is the user's navigation identity.
- New generation creates the project before authoring; no committed revision is implied by an empty initial workspace. Follow-up requests name the same project and reconcile its current state before creating another run.
- Manual edits/autosaves change W, not C. Manual work becomes meaningful history through explicit **Save version**, or when the user starts an agent revision from that manual draft: validate its exact W/base, atomically promote it to C and create R bound to that commit. Rejected handoff preserves W; retrying an accepted handoff cannot create another commit/run.
- Starting a run captures its accepted baseline and expected project/working version; an already committed baseline needs no duplicate promotion. Saved source is authoritative for that run's draft; a build is its recorded result, not publication. After manual edits, continuation source follows the edited document per 01.
- Completion atomically publishes the exact accepted source/build result as one new C, ends that run's authority and records the outcome. Repeating the same completion returns its established result, not another revision.
- Cancellation preserves C and the protected saved draft/provenance, without implicitly publishing the draft. Supersession ends old authority before new work becomes current. Run/operation failure preserves saved work and does not itself publish or discard it.
- Reload/reconnect resolves C/W/R from authoritative saved state at the same URL; writer expiry removes write authority, not the project or saved draft. Resume requires reconciliation and a valid claim under 05.
- C remains inspectable while W/R progress, with the displayed target explicit. Terminal work is inspectable with ordinary read authorization; rendering new inspection pixels must not renew a completed/cancelled run's writer claim.

## Combined project/execution model
```mermaid
stateDiagram-v2
  state "Same project URL; C and saved drafts persist" as Project {
    [*] --> Workspace
    Workspace --> ManualDraft: edit / autosave; C unchanged
    ManualDraft --> Workspace: accept manual version; advance C
    Workspace --> Run: initial or follow-up request
    ManualDraft --> Run: resolve and accept starting baseline
    Run --> Run: save source / build / inspect; C unchanged
    Run --> Interrupted: executor loss or writer expiry
    Interrupted --> Run: reconcile and claim safely
    Run --> Workspace: complete once; advance C
    Run --> Workspace: cancel or supersede; retain C and saved draft
    Interrupted --> Workspace: cancel or supersede; retain saved work
    Workspace --> Workspace: inspect / reload
  }
  Project --> Deleted: explicit Delete under 03
```

## Conflict and stale-completion invariants
- One authoritative authoring writer per project. Other tabs may inspect and preserve local edits, but cannot silently write through an active run or conflicting working version.
- Before a transition would replace dirty work, resolve its baseline explicitly: use/save that draft, keep it for later and use the committed version, or explicitly discard it. No automatic merge, forced overwrite or implicit acceptance of another tab's unseen edits; failure to preserve the only copy blocks the transition.
- Saved draft changes require the expected working version; commits require the expected C and current run/authoring authority. A changed baseline requires reconciliation, not merely refreshing a version token around stale payload.
- A late completion can become current only if project lifecycle, current run/authority, baseline, accepted source/build and request identity still match. Cancellation, supersession, newer committed/working state or Delete invalidates it; rejected results cannot replace C or W.

## Consequences
- **13:** resolve C/W/R in one stable project workspace; update all handoffs to target the project. Three successive runs follow `P → R1/C1 → R2/C2 → R3/C3` in the original tab, each based on the current accepted state. Retained session links cannot make old runs current. Test this sequence, dirty drafts, terminal inspection and stale completion.
- **05:** executor ownership is separate from authoring authority; its readiness/recovery decision follows this model. No unresolved human choice or production change remains in this pass.
- Evidence motivating the seam: [session links/handoff](<../../src/sites/sessionClient.ts>) navigate by run today; [session mutation/publication](<../../sites-worker/sessionStore.ts>) already checks project/run provenance but does not separate committed head from manual checkpoints.
