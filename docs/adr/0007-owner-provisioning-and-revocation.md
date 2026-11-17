---
status: accepted
ticket: 07
date: 2026-09-29
---
# Ticket 07: Owner provisioning and revocation

Decision only, governed by the supplied roadmap and Ticket 07. Project lifecycle remains [03](0003-deletion-recovery-and-reclamation.md).

## Provisioning rule

- Use admin-assisted provisioning. A new person receives a new opaque Eddy owner ID; no default owner, first-owner fallback, email-domain match or copied sample mapping may grant access.
- Adding another login to an existing owner requires verification that it belongs to that intended person and explicit selection of that owner. Shared ownership, owner transfer and account deletion are outside this decision.
- Before changing either mapping, verify the authenticated identity through its trusted provider, the intended owner, and that the identity is not already assigned elsewhere. Conflicts fail closed; do not silently move identities or merge workspaces.
- Record the acting administrator, time, intended owner, verified identity references, before/after authorization and verification outcome in restricted operational evidence. Never record bearer tokens or session cookies. Provisioning is complete only after both intended access paths are verified.

## Identity-mapping rule

- **Owner** is the durable workspace/data identity. **Site login** and **MCP OAuth identity** are independently authenticated principals. **Application mappings** grant those principals access to an owner. **Provider tokens/sessions** prove authentication; they do not themselves grant Eddy ownership.
- Site identity must come from the authenticated hosting boundary, never a client-supplied owner ID or an untrusted copy of its identity headers. Ticket 19 must prove that direct requests cannot spoof that boundary.
- MCP identity is issuer plus subject, after signature, issuer, audience, expiry and required-scope validation. A configured issuer may supply the namespace; replacing it must not silently reuse subject mappings from another issuer.
- Site and MCP mappings explicitly converge on the same intended owner. Do not auto-link them by matching names, email addresses or token text. The current Site email key is an authentication lookup, not the durable owner ID; changed/reassigned login identities require verified administrative relinking.
- Every data path applies current authorization and owner scope, including asset delivery, history, runs, executor operations, benchmarks and exports. An identifier or possession of a stable project URL is not authorization.

## Revocation rule

- Revoking a person's Eddy access disables every application mapping granting that person access, across Site and MCP. An intentional single-login unlink is narrower and must not be reported as complete revocation.
- Revocation has an authoritative effective point. Subsequent authorization, dispatch, claim renewal and result/publication acceptance must reject the revoked principal, including work dispatched earlier. Recheck authority at mutation/acceptance; cached grants must not outlive completed revocation.
- Provider tokens or Site sessions may remain technically valid until provider expiry/revocation. Their continued validity must not authorize Eddy. Provider-side revocation is additional protection, not a prerequisite for application revocation.
- Stop future delivery and writes; bytes already delivered cannot be recalled. Preserve projects, history and saved drafts. Revocation neither deletes data nor starts a retention clock; regrant requires a new explicit administrative decision.

## Mandatory negative isolation cases

- Reject anonymous/unmapped identities, forged Site identity headers, invalid/expired OAuth, wrong issuer/audience/scope, and identical subjects from another issuer; missing/malformed mappings never fall back to an owner. A reassigned Site login identifier must not inherit its previous person's grant; provider/admin evidence must establish continuity or the affected mapping needs revocation and fresh verification.
- Owner B cannot enumerate, read, mutate, claim, publish, download media/history, export or evaluate owner A's resources, even with valid A resource IDs or copied URLs. Errors must not reveal A's private data.
- Old tabs, valid old tokens and in-flight executor results fail after revocation; reconnect, deployment and restore cannot reactivate removed grants. Relinking one principal must not move project ownership or grant access to another person's workspace.

## Evidence for Ticket 19

- Record two distinct people/devices and opaque owner IDs; restricted evidence links each verified Site/MCP principal to its intended owner, with successful positive checks and the negative cases above. Synthetic route tests alone do not prove the real hosting/OAuth boundary.
- The second person completes Site + ChatGPT creation, inspection, publication, PNG/MP4 upload, manual edit, follow-up revision, export, expiry/reconnect and a Site update. Verify the first owner's data remains inaccessible throughout.
- Record real provider reconnect/expiry, available metadata/key-refresh cases, and the exact required ChatGPT attachment host chain. Revoke access while a token is still valid and work is outstanding; prove both channels and late acceptance deny access without deleting projects.
- Current evidence: [Site mapping](../../sites-worker/index.ts), [MCP validation/mapping](../../sites-worker/mcpAuth.ts) and [boundary checks](../../scripts/site-auth-boundary-check.ts). These use environment mappings; they do not yet prove complete revocation or real second-user acceptance. This contract unblocks 06 and the policy portion of 19; no human choice remains in scope.
