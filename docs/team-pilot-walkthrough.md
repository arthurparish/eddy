# Team pilot walkthrough

Use disposable projects for this walkthrough. Record observations in your own notes; this guide creates no scores, diagnostics or editor UI.

Site: <https://eddy-engineering-preview.igs-group-4819.chatgpt.site>

## Before the meeting

The pilot needs a separate Eddy owner and verified access through the browser and, if used, the OAuth agent connection. Project ownership is personal. Super-admin access, shared projects and simultaneous same-project editing are not part of this pilot.

1. Have the pilot sign in using their own ChatGPT account. Record the verified Site principal through the trusted hosting boundary. An unprovisioned person should receive an access denial; do not map them to your owner to get past it.
2. Verify the pilot's MCP provider issuer and subject independently when they connect. Browser email and OAuth subject are separate identities; never infer one from the other. Use the current Eddy connection, rather than the retired diagnostic connectors.
3. Allocate a new opaque owner ID. Use [onboarding preflight](../scripts/onboarding-preflight.ts) with the verified before/after mappings, intended owner, verification references and administrator/time. Run `node --import tsx scripts/onboarding-preflight.ts --example` for the synthetic manifest format, then validate the real manifest in restricted local storage. Do not put real identities or credentials in Git.
4. Apply only the reviewed mapping changes using Sites runtime configuration, preserving all other users. `SITE_USER_MAP` and `MCP_USER_MAP` must explicitly converge on the intended owner. `MCP_USER_MAP_ISSUER` must match the verified provider issuer. Deploy to apply the configuration. Keep the before/after evidence and effective deployment reference in restricted operational records.
5. Check browser `/api/me` and an authenticated agent project listing both resolve to the intended separate workspace. A browser-only pilot may proceed with agent tasks explicitly pending; do not report both channels as accepted.
6. Prepare one small PNG and a short MP4, plus an innocuous disposable project belonging to your own owner for the copied-link isolation test. Establish a production recovery point using the supported provider/operator procedure before using valuable material. The local restore rehearsal alone is not a production backup.

You can provide the pilot's sign-in email when ready and have the setup prepared then. No teammate has been granted access by this engineering release.

### Adding users when existing maps are write-only secrets

Keep the existing `SITE_USER_MAP` and `MCP_USER_MAP` values. Configure `SITE_USER_MAP_ADDITIONS` and `MCP_USER_MAP_ADDITIONS` as separate JSON objects with the newly verified Site principal and OAuth subject pointing to the same new opaque owner ID. Set `MCP_USER_MAP_ADDITIONS_ISSUER` to the exact verified current `MCP_AUTH_ISSUER`; retain `MCP_USER_MAP_ISSUER`. Store real identities only in restricted runtime configuration, never source. Deploy the configuration with a Worker that supports these bindings.

Both sets of grants use the same authorization, owner isolation and acceptance checks. Existing base configuration remains required. Malformed additional maps, overlapping principals (including normalized Site emails), and missing/mismatched additional issuer pins fail closed; additional grants cannot override an existing owner. If existing additional maps are themselves write-only, this mechanism does not merge into them automatically: preserve their current verified grants before replacing them.

Revocation must remove every grant for the owner from both the base and additional maps. Removing an additional map removes its grants without changing base users or stored projects. Recovery evidence must cover the effective combined maps, and hosted cutover/revocation still needs the effective-point checks below. Run the offline onboarding gate both normally and with `--additional-grants`; the latter exercises its first owner entirely through additional grants, including isolation, late acceptance and restart.

## Walkthrough with the pilot

Allow roughly 20–30 minutes, with recovery/isolation checks afterward. Let the pilot attempt each task before offering help.

| Task | What to observe |
| --- | --- |
| Sign in and open the project list | The pilot sees their own list. Your projects are absent. |
| Create a project, add a title and a shape, and adjust timing | The pilot can find the existing controls and see their changes. Note unclear labels or navigation. |
| Add the PNG and MP4 through Media, then insert them | Actual media appears; changing timing and seeking shows the expected content. |
| Save a version, refresh and reopen the project | The same project, editable elements and media survive. History identifies the saved version. |
| Start an agent revision in the same project | In Agent, describe one visible change and choose Copy request for agent. Paste into the selected agent conversation and keep the project open. Built changes appear on the same canvas; completion returns to editing. The project identity and earlier version survive. |
| Make a manual edit and ask for a second agent revision | The agent starts from the chosen saved working state. No silent overwrite or duplicate project. |
| Export MP4 and open the downloaded file | Check the visible result, duration and media frames. Composition audio is currently silent; audio playback/export is a separate roadmap milestone. |

Suggested first revision: “Keep this project and its media. Animate the title entering over the first second, then hold it. Leave every element editable.”

For each task, record completion, help required, errors, lost work, navigation detours and the pilot's comments. Judge visual design by looking at the output; backend text metadata supplies geometry to agents without judging taste or adding manual controls.

## Recovery and access checks

Use your own browser/account separately from the pilot's.

- Refresh during an agent run, reopen the original project and reconcile the existing run before starting another. Existing progress should remain available.
- Cancel a disposable run, then start a fresh revision in that project. The cancelled run must remain terminal.
- Open your disposable project link while signed in as the pilot, and the pilot's link while signed in as you. Each must deny access without showing private content. Also check the corresponding media/history and agent access paths using the [acceptance checklist](../scripts/onboarding-acceptance.md).
- Test agent reconnect using the real current connection. Record expiry/provider cases that were not exercised; a successful sign-in alone does not establish reconnect acceptance.
- For a controlled revocation test, remove every browser/MCP grant for the disposable pilot owner, apply the configuration and establish the hosted effective point. Check old tabs, valid old tokens, queued work and late result/publication acceptance. Preserve the pilot's projects and media. Regrant is a separately verified configuration change.

The running request's environment may be an older deployment snapshot. The new acceptance checks do not by themselves establish a cross-deployment revocation boundary. Keep this test pending until cutover/draining or explicit durable execution fences are established; never mark it passed solely because the offline race harness passes.

## When something fails

- **No workspace access:** confirm the signed-in principal and reviewed mapping. Keep their owner separate.
- **Agent cannot build or inspect:** keep the relevant signed-in project tab open, restore its connection and reconcile the existing operation. Do not start duplicate projects to recover it.
- **OAuth state/connection error:** record the connection name and time, reconnect through the current Eddy setup and retain the real provider result. The retired diagnostic connection's error is not evidence that the current connection works or fails.
- **Save or export failure:** retain the original project and browser recovery copy; retry/reconcile using the existing recovery action. Record the project/run ID, action and visible error. Never include tokens, cookies or signed media URLs.
- **Unexpected private content or lost work:** stop the pilot and retain the minimum restricted evidence needed to reproduce it.

## Acceptance record

Record the deployed version/commit, browser/device, participants, verified owner references and date. Mark each task PASS, FAIL or NOT RUN with a short observation. Keep provider identity and configuration evidence restricted, and link to it by opaque reference.

The automated preparation covers the five previously documented runtime authorization gaps, synthetic two-owner isolation, retained data/restart and the existing disposable recovery checks. Real people/devices, hosting identity protection, provider reconnect/expiry, deployment survival, production restore and hosted revocation still require observed evidence. See [onboarding acceptance](../scripts/onboarding-acceptance.md), [restore](storage-restore.md) and [release recording](release-recorder.md).
