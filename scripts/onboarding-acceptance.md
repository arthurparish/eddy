# Offline onboarding and revocation acceptance preparation

Baseline: `0f5a8322cf39c5a2eb58e62d8be19297fbad54c5`. Ticket 07 is the contract; **Ticket 19 remains open**. These tools neither provision a real account nor change deployed configuration or project/session persistence.

Run from this worktree after installing the existing locked dependencies:

```text
npm run sites:build
npx --no-install tsx scripts/onboarding-acceptance-check.ts
```

The harness signs synthetic tokens in memory, mocks every provider/key request, and uses disposable local D1/R2. It checks the built Worker plus the current MCP validator. No signing keys or bearer/claim tokens are saved or printed. The fixed synthetic token expiry/nbf boundaries do not require waiting for expiry. Test directories are removed on completion.

The default command exits **nonzero** while runtime contract gaps remain. `--record` runs the same assertions and reports the gaps, exiting 0 only if the harness completes; it does **not** turn those gaps into acceptance passes. Unexpected assertion/runtime failures remain nonzero in either mode. Future fixes should make each gap probe pass without rewriting a test to expect the old failure.

| Case | Local automation |
| --- | --- |
| 1 | Anonymous, unmapped and missing configuration reject without an owner fallback or storage access. |
| 2 | Malformed mappings/manifest reject; probes also expose MCP array/string containers accepted for numeric subjects. |
| 3 | Manifest arrays and duplicate JSON keys reject conflicting/case-normalized principals; raw runtime duplicate-key behavior is probed separately. |
| 4–5 | Two independent Site logins and signed issuer+subject principals resolve to distinct owners. |
| 6 | Explicit evidence pairs converge on the intended owner; mismatches and silent owner transfer reject. |
| 7–11 | Wrong issuer/audience/scope, expired/not-yet-valid and invalid-signature tokens reject before storage. |
| 12 | Current configured issuer rejects another issuer; preflight rejects implicit issuer changes. A runtime issuer-replacement probe detects inherited subject mappings. |
| 13 | Copied project, session, revision/history and media IDs cannot enumerate/read/write/claim/publish across owners through Site or MCP. |
| 14 | Removing every mapping blocks subsequent Site/MCP authorization with a still-valid synthetic provider token; the other owner retains access. |
| 15 | An MCP completion revoked after initial auth cannot publish. Site completion and executor result requests paused after auth expose late-acceptance gaps. A separate live assignment renews before an explicit project execution fence, then rejects renewal/results without accepting a build. |
| 16 | Mapping removal retains exact project/revision/source/asset rows and R2 bytes; removed grants and retained data survive a local runtime restart. |

## Provisioning/revocation preflight

```text
npx --no-install tsx scripts/onboarding-preflight.ts --example
npx --no-install tsx scripts/onboarding-preflight.ts <manifest.json>
npx --no-install tsx scripts/onboarding-preflight.ts <manifest.json> --include-identities
```

The example contains only synthetic principals. A manifest supplies explicit `before`/`after` grant arrays, the configured issuer namespace, an opaque administrator reference, UTC observation time, intended Site/MCP owner pairs with opaque provider-verification evidence references, and any complete owner revocations. Every new/regranted principal requires a pair; no email/name inference is used. MCP subjects are case-sensitive; Site lookup keys are trimmed/lowercased to match the Worker. Duplicate keys/principals and owner transfer reject. An issuer replacement requires freshly declared pairs for that issuer; previous subject grants are never assumed to carry over.

For complete revocation, remove **all** Site and MCP mappings for each listed owner and include that owner in `revocations`. Remove the affected verification pairs too. A single-login unlink can be proposed without complete revocation and is reported with the remaining grants. A later regrant is a separate explicit manifest with new verification evidence. Provider verification references are administrator declarations, not locally authenticated proof.

Default output contains aliased before/after mapping proposals, explicit convergence coverage, remaining-grant counts, partial/complete revocation impact and a redacted operational evidence template. Existing unpaired grants can survive a narrower unlink; they are reported as lacking complete paired verification, never as completed onboarding. `--include-identities` additionally prints the explicit proposed `SITE_USER_MAP`, `MCP_USER_MAP` and issuer values for restricted administrator review. Neither mode writes files, changes mappings, deletes data, contacts providers or applies configuration. The validator accepts no token/credential fields or evidence contents.

## Local runtime blockers found at this baseline

These are engineering gaps, separate from external acceptance. Preflight prevents unsafe proposals; it does not install a runtime guard. This standalone lane leaves production files unchanged.

1. `mcpOwner` accepts JSON arrays/strings as maps for numeric subjects.
2. Site and MCP runtime JSON parsing silently chooses the last duplicate principal key.
3. Replacing `MCP_AUTH_ISSUER` while retaining a subject-only map inherits an identical subject under the replacement issuer.
4. A Site completion already past authentication can publish after its application mappings are removed.
5. An executor result request already past Site authentication can accept a build after mapping removal. The existing project execution fence rejects late work when explicitly set; mapping removal does not set it.

Re-run the default gate after the owning runtime lanes resolve these. A live session cannot substitute for resolving reproducible local failures.

## External acceptance checklist

Only the following items require a real hosted/provider session:

- [ ] **Hosting identity boundary:** prove hosting strips/replaces untrusted Site identity headers and direct requests cannot spoof authenticated identity.
- [ ] **OAuth reconnect:** reconnect the real MCP client/provider and verify the intended owner through both channels without silently relinking principals.
- [ ] **OAuth expiry:** let a real provider token expire; verify rejection, refresh/reconnect behavior, and retained project access after verified reconnect.
- [ ] **Provider metadata/key refresh:** exercise the real protected-resource/authorization metadata and available provider key rotation/refresh cases; record unavailable provider cases explicitly.
- [ ] **Second person/device:** two distinct people/devices and opaque owners; the second completes Site + ChatGPT creation, inspection/publication, PNG/MP4 upload, manual edit, follow-up revision and export while copied first-owner IDs/URLs remain denied.
- [ ] **Actual mapping update:** verify identities at their providers, explicitly select owners, review before/after proposals, apply both Site and MCP mappings, and record administrator/time/effective point plus positive and negative authorization evidence.
- [ ] **Real attachment host chain:** record the exact initial and redirect hostnames used by actual ChatGPT attachments; verify approved-host downloads and rejection outside the reviewed chain, without retaining signed URLs/tokens.
- [ ] **Live revocation:** remove every application mapping while a real token/session is valid and work is outstanding; prove old tabs, both channels, dispatch/renewal, late uploads/results and publication reject while projects/history/drafts/media remain present.
- [ ] **Site update survival:** through a real Site update, retain both owners' data, owner isolation and removed grants; repeat the relevant lifecycle and revocation checks after the update.

Later manual sign-in is limited to the real Site identities and OAuth client/provider sessions used for this checklist. No credentials, MFA or second person are needed for these offline tools. Do not record bearer tokens, cookies, signing material or private secrets in the evidence template.

## Runtime follow-up — 23 October 2026

The five runtime gaps listed at the preparation baseline now pass the default offline gate. Site and MCP use a strict flat mapping parser that rejects array/string containers, duplicate decoded keys and duplicate Site keys after case/whitespace normalization. Valid numeric MCP subjects remain supported through explicit object keys.

`MCP_USER_MAP_ISSUER` pins the existing subject map to its verified HTTPS issuer. Configure it to the exact current `MCP_AUTH_ISSUER` before deploying this change; the old runtime ignores the additional binding. A missing/mismatched pin rejects MCP access without changing any owner or stored project. A provider replacement needs verified new grants and a corresponding pin; changing only the authentication issuer cannot inherit the prior subjects. Preflight now emits this binding for both configurations.

Site requests recheck their original owner's mapping after reading input and before returning JSON/media. Project, session, benchmark and executor mutation boundaries recheck before accepting work; analysis/transcription dispatch and generated speech share the check. MCP verifies the signature once, then rechecks current mappings, the original owner, trust configuration and expiry at acceptance and while streaming inspection results. Cleanup of a failed upload retains its internal authority to release the reservation; revocation does not acknowledge the asset or erase retained media.

The default harness additionally checks escaped/normalized duplicate keys, missing issuer pins, changed trust/expired in-flight tokens, revocation after Site body parsing during build validation, and upload acceptance/reservation release. It still reports `ticket19Complete:false` because the external checklist above has not been completed.

**Hosted effective point remains an external gate.** The local race tests change the environment seen by the running request. Managed deployments may leave an older Worker running with its earlier environment snapshot; rereading that snapshot does not prove it observes a later configuration deployment. Complete production revocation still requires independently observed cutover/draining or explicit durable execution fences, plus the old-tab/in-flight checks. This release adds no administrative endpoint, role, automatic mapping-to-fence integration, or promise of instantaneous revocation across deployments.
