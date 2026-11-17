# Local Archive, Delete and reclamation

Archive changes workspace placement only. Restore returns the same Project, revisions and media. Delete requires explicit confirmation that recovery is permanently unavailable, including administrator recovery.

`0011_project_lifecycle` introduces an opaque deletion receipt. Its insertion atomically fences the Project, cancels active writers and invalidates executor assignments. The fence survives removal of payload rows and refuses insertion of the same Project ID. Lost acknowledgements reconcile this receipt; ancillary cleanup failures do not reverse acceptance.

`0014_deleted_session_requests` preserves accepted request identities alongside the irreversible fence, including after physical session removal and current-authority restore. Identical new-Project input without `requestId` reconciles its accepted run; supply a fresh opaque `requestId` for an intentionally separate run. A deleted accepted request returns 410 rather than creating another Project. Stream failure keeps its producer registered until both input pumping and R2 acknowledgement settle.

Physical reclamation defaults off pending restore approval. When enabled on disposable resources, it removes every retained Project revision, working state, run/source/build/event root and acknowledged asset. Registered uploads and browser producers must stop before cleanup completes. Exact asset/transfer keys and operation identities prove scope; unexplained prefix objects remain uncertain. Missing bytes are idempotent removals, and missing asset metadata can be reconciled through retained transfer provenance. Cleanup receipts keep only opaque enforcement/unfinished-outcome information; titles, prompts, documents and media are removed.

Proved failed, inactive, never-acknowledged uploads can be reclaimed independently. Accepted transfers and unused/replaced assets stay protected while their Project is retained. Protected benchmark Projects and independent source/build roots cannot enter ordinary Delete.

`npx tsx scripts/project-lifecycle-check.ts` covers owner isolation, transactional rollback, lost receipts, partial/lost R2 removal, D1 cleanup interruption, retries, stale tabs/writers/executors, late uploads, missing halves, staging and uncertainty, plus the real browser Archive/restore/Delete controls. No account deletion, Trash, recovery window, deployment or production cleanup is provided.
