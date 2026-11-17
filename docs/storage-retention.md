# Local semantic retention

`0010_semantic_retention` adds explicit source/build linkage and a generated-source format, preserving legacy payloads unchanged. New run records opt into `semantic-v1`; pre-contract runs remain protected. The migration enables no pruning: `store_maintenance.retention_enabled` defaults to zero. Production enablement requires independent restore rehearsal acceptance.

Retained roots include every manual/agent/unclassified revision, current working/head state, captured run baselines, initial source, latest acknowledged source, last saved build and its source, and live transport dependencies. All acknowledged assets remain protected, including replaced and unused uploads. Benchmark projects/runs are excluded from ordinary compaction.

Generated source compaction removes only its explicitly classified, verified duplicate baseline; the exact wrapper is retained. Agent revision payloads share their recorded, byte-verified source/build records. Logical revision/source/build IDs and hashes remain intact. Known ordinary telemetry retains its latest representative and existing aggregate summary; publication, cancellation, run-start and unknown provenance events remain. Current build render-failure evidence continues to block publication.

The inventory exposes `keep`, `reclaimable`, and `uncertain` classifications and the same plan used by execution. A retained meaningful row can report `reclaimableBytes` for its verified duplicate representation while its identity/metadata stays protected; totals include that partial saving. Each transaction checks current writer/operation/root state. Changed plans refuse execution; a second unchanged compaction has no actions. Payload byte accounting excludes SQLite page/index/WAL overhead and backup bytes.

Initial disposable burst fixture: 236 D1 rows / 190,086 payload bytes became 56 rows / 34,281 bytes; both acknowledged R2 assets (136 bytes) remained. The repeatable check prints fresh measurements and verifies exact planned versus observed payload reduction.

Commands: `npx tsx scripts/history-retention-check.ts` and the existing migration, store, Project, session, inventory, bounded-read, media and MCP checks. No production storage was inspected or modified.
