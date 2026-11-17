# Eddy MCP

The Worker exposes a stateless Streamable HTTP MCP endpoint at `/api/mcp`. Anonymous MCP clients can initialize, ping and list the 16 `eddy_` tools without touching project storage. Each tool advertises OAuth with the `eddy` scope. A `tools/call` without valid OAuth returns an MCP tool error with `mcp/www_authenticate` so ChatGPT can start account linking. Authenticated tool calls map each approved OAuth subject to an existing Site owner, then use the same D1 ProjectStore and CompositionSessionStore as the Site. Claims, version checks, build provenance, cancellation and completion remain in the shared store.

## Browser execution

MCP build creates a short-lived owner/session-scoped operation. An authenticated tab open on that composition session claims it and runs the existing sandboxed `buildSource()` browser compiler. The Worker validates the returned document and commits it through the normal build path. MCP frame and contact-sheet tools use the same bridge; the tab renders exact PNG frames with `DocumentRenderer` and Remotion's browser still renderer. The Worker returns real image content with build/source/document provenance. Completion uses this path to build current source when needed.

Open the relevant composition session in the signed-in Site before invoking browser-dependent MCP tools. A capable, authenticated and available executor receives a fenced assignment with a 30-second liveness lease and a 180-second total request deadline. A bounded 60-second wait preserves an unassigned request; retry the same request to reconcile its outcome. Accepted results remain available after lost acknowledgements. Terminal frame inspection needs no authoring claim. See [executor lifecycle](executor-lifecycle.md) for recovery, independent cleanup and measured control work.

Frame and contact-sheet inspections record telemetry without advancing the writer's session version. The next source write can use the same expected version after an inspection.

The handoff selector offers Codex / Work and ChatGPT. ChatGPT receives a short @Eddy instruction and session ID; request/context remains in the Site store. `eddy_import_asset` accepts approved HTTPS file downloads into project R2 assets. Its top-level file parameter follows the [OpenAI file parameter reference](https://developers.openai.com/plugins/reference). Redirect hosts are rechecked. A session page also offers direct upload when the host cannot transfer a file.

### Chat-first authoring

The OAuth MCP connection discovers the signed-in owner's projects and current runs; users do not need to paste workspace links into chat. MCP initialization supplies the editor origin from the configured `MCP_AUTH_AUDIENCE`. Project lookup and run responses return an absolute `projectUrl` on that origin, including nested session responses and inspection metadata. Agents must use those returned links instead of guessing a domain.

Before the first build, the agent sends the returned composition link and asks the user to open it while signed in and keep that tab open for builds and previews. The agent retains the project/run IDs and continues through MCP without the user copying the URL back. The current browser executor is still required: saving source alone leaves an unfinished run, and completion must follow a successful `eddy_complete`. MP4 export currently runs through the editor; the connector has no MP4 export/file-delivery tool.

## External activation

1. Deploy the Site client/Worker with its existing D1/R2 bindings and the additive browser-operation migration. Configure `SITE_USER_MAP` as JSON mapping approved Sign in with ChatGPT email addresses to their existing owner IDs; only then make the Site audience public so `/api/mcp` and `/.well-known/oauth-protected-resource` bypass the audience gate. Ordinary Site routes remain behind this server-side mapping.
2. Configure an OAuth provider for authorization code with PKCE S256 and the `eddy` scope. It must issue RS256 JWT access tokens with issuer, subject, audience, expiry and scope, and expose HTTPS discovery/JWKS. Use the client registration and redirect details shown during connection setup. [OpenAI OAuth requirements](https://developers.openai.com/plugins/build/auth).
3. Obtain each existing Site owner ID from the current signed-in `/api/me` or the existing D1 project `owner_id`, then explicitly map each provider subject to that owner. Configure the Worker bindings below through the deployment secret/configuration mechanism.

| Worker binding | Value |
| --- | --- |
| MCP_AUTH_ISSUER | Exact HTTPS issuer in access tokens |
| MCP_AUTH_JWKS_URL | Provider's HTTPS signing-key URL |
| MCP_AUTH_AUDIENCE | Canonical MCP resource URL |
| MCP_USER_MAP | JSON mapping OAuth subjects to Site owner IDs |
| SITE_USER_MAP | JSON mapping approved ChatGPT email addresses (lowercase) to the same existing Site owner IDs |
| MCP_FILE_HOSTS | Comma-separated exact approved attachment hostnames; defaults to files.oaiusercontent.com only when unset. Whitespace, DNS case and a final DNS dot are normalized. No URLs, ports or wildcards. An explicit empty list denies all downloads. |

4. Verify unauthenticated/wrong-audience/expired/unmapped-subject responses, then initialize and list tools using MCP Inspector. Register the connection in the ChatGPT workspace and complete OAuth. [Official connection instructions](https://developers.openai.com/plugins/deploy/connect-chatgpt).
5. Run a real initial authoring, mockup-plus-assets, and post-manual-edit revision conversation with an authenticated Site session tab open. Check returned PNGs and completed editable revisions. Confirm the host's actual file type support.

`npm run mcp:check` covers signed synthetic OAuth, D1/R2 state, browser execution, PNG output, auto-build completion, cross-owner access and no-tab timeout locally. It cannot substitute for real workspace OAuth/ChatGPT activation.

## Attachment ingestion and validation

The tool input is `{sessionId, claimToken, expectedVersion, file: {download_url, file_id, mime_type?, file_name?}}`. The file fields use snake case. Size and host metadata are not accepted file fields; download size comes from the HTTP Content-Length header and the bounded body stream. The existing session writer contract is intentional: ownership, claim and version are checked before download and the lease/version are rechecked before storage. Import itself needs no browser, source build or rendered composition.

The downloader accepts only HTTPS on the standard port, with no URL userinfo, and checks every redirect against the same exact host list. IP literals, numeric IP spellings and local hostnames are rejected even if configured. Provision only trusted attachment-delivery DNS names; never add a user-controlled hostname or a generic storage-provider wildcard. The allowlist does not perform DNS resolution or pin IP addresses. It relies on the operator trusting the configured provider's DNS, as before.

`ProjectStore.putAssetStream` remains the only ingestion path. It validates MIME and file signatures with the shared asset rules (PNG/JPEG/WebP up to 10,000,000 bytes, MP4 up to 100,000,000 bytes). Headerless downloads retain the existing 32,000,000-byte ceiling, further limited by media type. Supplied MIME or response Content-Type is normalized; extensions do not determine validity. Filename metadata is capped at 200 characters, defaulting to `attachment`. Files use the normal project-owned R2 keys, asset rows, listing and URLs.

Build locally, then run `npm run mcp:attachment-check` for disposable D1/R2 integration checks with mocked downloads and real synthetic PNG/JPEG/WebP/MP4 files. It covers host normalization, explicit/default/empty configuration, approved and escaping redirects, URL tricks, unsupported content, limits, owner/lease/version checks and normal asset persistence without a browser. It also runs as part of `npm run mcp:check`.

### Evidence and live follow-up (2026-09-25)

The original code compared the URL parser's lowercase hostname against a trimmed but otherwise unnormalized `MCP_FILE_HOSTS`. The new harness failed on the original Worker with status 400 and `Attachment URL host is not configured for downloads.` for `https://files.oaiusercontent.com/image.png?sig=synthetic` when configured with ` FILES.OAIUSERCONTENT.COM `. That configuration regression now passes. A different, unconfigured delivery hostname still correctly fails and is reported in the error without the URL path, userinfo or query.

This reproduction establishes a code defect, **not the cause of the reported production request**. The read-only production environment response shows `MCP_FILE_HOSTS` exists but masks its value. The retrieved recent logs contain no MCP attachment payload. The current [OpenAI file parameter reference](https://developers.openai.com/plugins/reference) establishes the four fields and temporary download URLs, but supplies no delivery-hostname guarantee. Neither a current production hostname, its redirect chain, nor its signing mechanism has been established. `files.oaiusercontent.com` is the existing code default; `attachments.test` is a synthetic alternative. Do not expand production configuration based on these tests alone.

Local validation passed (exit 0): the four TypeScript projects (`tsconfig.app.json`, `tsconfig.node.json`, `tsconfig.server.json` with no emit, and `tsconfig.sites.json`; build-info caches kept in this worktree), `sites:build`, `mcp:attachment-check` (17 groups), the full `mcp:check`, `sites:store-check`, `sites:session-check`, `sites:migration-check`, `sites:auth-check`, `sites:check`, and `git diff --check`. The build retains its existing bundle-size warning; the MCP browser check passed despite blocked external font/Remotion telemetry requests. All database fixtures were disposable local stores. No production settings, migrations or deployments were changed.

After an authorized release, use a fresh ordinary-ChatGPT conversation to import a PNG and an MP4 into a **disposable** claimed Eddy session, then list its assets and verify the returned normal project URLs and media. Record only initial/redirect hostnames and status codes from the file transfer, never signed URLs or credentials. If a trusted observed delivery hostname is absent, preserve the existing allowlist and add that exact hostname (and any independently verified redirect host); no exact production config change can yet be specified.

### Historical read-only Codex / Work exposure audit (2026-09-25)

This Codex task's available tools include both `mcp__codex_apps__kinemotion_discovery_audit_*` (Kinemotion discovery audit) and `mcp__codex_apps__kinemotion_v1_*` (Kinemotion OAuth acceptance 2026-09-25), including `kinemotion_import_asset`. Their file arguments are exposed to Codex as local paths by the connector; the server receives the documented file object. Thus ordinary-ChatGPT MCP tools are visible here and can be chosen by a Codex agent. Visibility in every Work task was not independently verified.

`src/sites/sessionClient.ts` explicitly directs the Codex / Work handoff to open the session URL and use **Site tools**, registered through `document.modelContext`. The ChatGPT handoff instead selects `@Eddy`. The shared composition contract does not prefer MCP. MCP initialization instructions are host-agnostic, and the surfaces share `eddy_*` names, so exposed connectors can cause ambiguous tool selection. The intended local path is Codex / Work → Site-scoped tools, ordinary ChatGPT → OAuth MCP. Registration/exposure is a separate follow-up; this branch changes neither connector publication nor authoring behavior.

### Issuer-pinned owner grants

`MCP_USER_MAP_ISSUER` is required and must equal the exact verified issuer associated with the existing `MCP_USER_MAP`. Set it to the current provider issuer before deploying the authorization follow-up. The subject map itself and existing owner IDs are preserved. Missing/mismatched pins fail closed. Replacing a provider requires freshly verified grants and an explicit pin update; changing only `MCP_AUTH_ISSUER` cannot reuse the previous provider's subjects. See [onboarding acceptance](../scripts/onboarding-acceptance.md) for in-flight checks and the remaining hosted revocation gate.
