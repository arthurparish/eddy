# Ticket 09: read-only storage inventory

Run against a **disposable local D1/R2 copy** with the existing schema:

```text
npx tsx scripts/storage-inventory.ts --persist=<local-data-directory> > inventory.json
npx tsx scripts/storage-inventory.ts --persist=<local-data-directory> --totals
npx tsx scripts/storage-inventory-check.ts
```

The command opens local D1/R2 bindings and emits JSON. It has no delete or mutation path. `--totals` skips document reference parsing; SQL measures D1 row content with `length(cast(... as blob))`, and R2 listing supplies object sizes. The full report scans saved documents to identify assets used by historical revisions but absent from the current head. This reference scan does not prove that other source/context/import references are absent.

An optional `--evidence=<reviewed-release-evidence.json>` file supplies exact object keys, approved Ticket 03 release rules, owner/project scope, proof text, and all `inventoryRoots` checks. Without it, no item is proposed for reclamation. Evidence does not execute reclamation or confer authority to delete; a later executor would need durable authorization, complete dependency proof, freshness/revalidation and the Ticket 17 restore gate. A key prefix, age, missing row, duplicate hash, or completed run is never accepted as release evidence by itself. Do not use this command to infer a production deletion plan from a disposable copy.

Classes include project identity, agent completions proved by linked completion events, current saved/recovery revision, ambiguous historical revisions, sessions, events, sources, builds, assets, benchmark evidence, browser operations, technical metadata, R2-only objects and D1-only asset metadata. Each item records disposition, rule, roots checked, store, location, known owner/project, byte estimate and uncertainty. Findings flag possible partial imports, failed staging, historical media, replaced acknowledged assets, expired operations, deleted-project residue supplied by external evidence, and incomplete D1/R2 pairs.

Executor authority/assignment columns and the project execution fence are included in D1 payload totals. R2 executor wake, state and outcome hints are attributed only when their owner and run/operation match D1; missing or mismatched provenance stays uncertain. The fixture runs through the current migration journal, including Tickets 10 and 14.

Byte totals are **live logical payload estimates**, not exact D1 file billing: SQLite page/index/WAL overhead cannot be attributed per row. R2 sizes are listed object bytes, excluding backup copies and storage overhead. Accurate per-class physical D1 billing would require recorded row/page allocation or a measured export with an approved attribution method. The current schema still lacks commit/checkpoint roles, import/upload outcome markers, a complete project Delete workflow, and complete source/context/media dependency metadata. Later representation work must address these semantic gaps before executable reclamation.
