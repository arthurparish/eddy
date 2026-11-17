---
status: accepted
ticket: 06
date: 2026-09-29
---
# Ticket 06: Backup, restore and identity durability

Decision only. Depends on [01](0001-canonical-project-data-and-history.md), [03](0003-deletion-recovery-and-reclamation.md) and newly resolved [07](0007-owner-provisioning-and-revocation.md); restored execution obeys [04](0004-project-run-and-session-state.md)/[05](0005-executor-readiness-and-recovery.md).

## Stable identities

- Restore preserves logical owner and project IDs; revision identities/order and committed-head selection; run, source-version, build and asset identities; provenance, ownership and all retained relationships. A revision number is scoped to its project, and a source version to its run.
- Restore is continuation of the same project, not import into a new owner/project. Original hashes remain interpretable against their original representation; changed encodings need a verified mapping, not silently rewritten historical identity.
- Hosting origin, D1 database ID, R2 bucket/key layout and provider credentials are environment details. They may change without changing logical identity; asset references and project routing must still resolve correctly. No Jordan-specific identifier is required.

## Backup contents versus environment configuration

- A recoverable set contains a coherent D1 logical snapshot, schema/migration identity, and the exact R2 bytes/dependencies needed by its retained roots: meaningful history, authored source, protected saved drafts/checkpoints, ordinary provenance, benchmark evidence and acknowledged assets under their governing contracts.
- Include ownership/linkage metadata, original non-regenerable bytes, integrity hashes, and a manifest identifying the recovery point, representations and dependency coverage. Current-head media alone is insufficient. Physical duplication is not required by 01.
- Browser-only unsent edits are not part of D1/R2 backup; do not label them protected by it. Preserve captured recovery state still required by the approved retention policy; no new checkpoint expiry is invented here. Caches may be rebuilt only where required meaning/provenance survives.
- Site/MCP authorization mappings currently live in environment configuration, not these databases. Preserve restricted mapping evidence and a secure configuration recovery procedure separately: intended owner/principal bindings, issuer/audience/trust configuration, resource bindings and required secret references. Do not place credentials in ordinary evidence or assume provider accounts, tokens or sessions are backed up.
- Current grants/revocations must be reconciled under 07, not blindly restored from old configuration. Missing owner/configuration evidence blocks affected access; never substitute the restoring administrator, a default owner or newly authenticated person.

## Restore invariants and order

1. Capture an identified consistent metadata recovery point and all exact object versions it needs. Protect dependencies from concurrent replacement/reclamation until capture is verified; a D1 export followed by an uncoordinated bucket listing is not proof of consistency.
2. Restore into isolated resources with serving and executor mutation disabled. Install a compatible application/schema and restore metadata plus required objects. Physical import order is an engineering choice; availability follows joint verification, not completion of either import alone.
3. Reconcile against authoritative deletion and revocation decisions through the cutover point, including decisions newer than the backup. Fence concurrent old-environment writers; a cutover race must not miss a deletion or grant removal.
4. Verify logical ownership, retained history/head/draft selection, source/build provenance, dependency closure and byte integrity. Establish intended current identity mappings. Unverified projects remain unavailable; do not present missing media as an apparently valid restored composition.
5. Invalidate old writer/executor authority and reconcile durable operation/publication receipts before accepting fresh claims. Recovered saved work may resume safely; restoring a lease or replaying a lost acknowledgement cannot duplicate publication or revive cancelled/deleted work.
6. Enable access only for verified scope with isolation checks passing. Record the recovery point and any excluded/failed scope honestly; partial verification is not a successful full restore.

- Minimum deletion evidence identifies the opaque owner/project, authoritative irreversible deletion decision/order and enforcement coverage. It must survive independently of rolling D1/R2 back to an older point; project payload or a recoverable tombstone is unnecessary. If evidence is unavailable or incomplete, affected scope stays offline.
- Keep that fence until no usable backup, replica or stale writer can resurrect the identity, or equivalent verified enforcement remains. Ticket 17 must demonstrate that condition before safe forgetting can be claimed. No conventional tombstone TTL or backup expiry is authorized here; older bytes may exist but cannot provide project recovery under 03.

## Missing-half handling

- **D1 reference, absent/corrupt R2 object:** restore the exact verified dependency from an authorized copy or hold affected projects unavailable and report incompleteness. Do not drop references, insert placeholder media or silently accept only the current revision as complete history.
- **R2 object, absent D1 ownership/linkage:** quarantine from user access and record uncertainty. Do not infer ownership from its key/prefix, attach it to another owner or automatically delete it; reclamation requires 03's evidence.
- **Unavailable mappings/configuration:** retain logical ownership and deny access until explicitly verified under 07. Provider reauthentication alone cannot establish the intended restored owner.

## Verification required from Ticket 17

- In disposable resources, restore two synthetic owners with distinct logins, active/archived projects, multiple meaningful revisions, manual saved working state, authored-source provenance, runs, acknowledged unused uploads and PNG/MP4 dependencies used by both current and older history.
- Compare source/restored IDs, ordering, heads, protected drafts, relationships and byte hashes; open historical/current compositions and exercise PNG display and MP4 decoding. Check both permitted access and cross-owner denial through Site/MCP/media/export paths.
- Inject D1-only, R2-only, corrupt bytes and absent/wrong configuration; prove honest incomplete status and no ownership reassignment or exposure. Exercise interruption during capture/restore and concurrent mutation/reclamation protection.
- Restore a backup predating Delete and access revocation: prove neither project nor grant returns, including stale tabs/executors, late uploads/results and incomplete physical cleanup. Missing deletion evidence must prevent availability; lost completion acknowledgement must not create another publication.
- Record snapshot/manifest identity, application/schema/configuration references, integrity comparisons, exclusions and outcomes after 11/12's final storage changes. This unblocks 17's policy design, not production destructive work before its successful rehearsal. Backup frequency, numeric recovery-time/data-loss promises and physical expiry remain unselected; this pass creates none.
