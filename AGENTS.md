# Repository development

These instructions apply to engineering work in this repository. Read agent/composition-contract.md when changing agent behavior.

- Eddy also runs as a Claude artifact (docs/claude-artifact.md). A project link on `*.claudeusercontent.com` or `claude.ai/artifact/…` is that artifact, not a local server: drive it through the artifact's `bridge` collection with the ArtifactData tool. The `eddy` MCP server in `.mcp.json` (127.0.0.1:4174) exists only where `npm start` is running; in a cloud session it is expected to fail to connect.
- Eddy runs locally through `npm start` (scripts/standalone.mjs) for one configured owner (`EDDY_LOCAL_OWNER`). Do not reintroduce provider-specific sign-in or OAuth; any future remote access belongs in a neutral layer in front of, or alongside, that owner.
- Local projects and uploads persist together under `runtime-data/` by default. Preserve both storage bindings and the D1 migration history; add migrations rather than editing applied ones. Use disposable data when testing.
- Preserve the editable CompositionDocument contract in src/editor/document.ts and current editor/agent behavior.
- Shared session/context/validation code belongs in src/shared. Browser and D1/R2 adapters live in src/sites and sites-worker.
- Authored source, draft builds, completed revisions and exported media are separate state. Preserve one writer per project, exact build provenance, atomic revision publishing and stale-state rejection.
- Root instructions are not shipped to composing agents. Session startup context comes from the compact contract, actual project context/source and capability index.
- Use disposable local D1/R2 resources for tests (scripts/sites-runtime.mjs). Keep checked-in fixtures synthetic and focused on engine behavior.
- Build output, screenshots and caches stay outside source control. Do not edit dist or node_modules manually.
- Owner's standing instruction: finish every requested change end to end without asking. After the checks pass, push, open a PR into `artifact-app`, merge it, run `npm run artifact:release` and publish the release to the live artifact (docs/claude-artifact.md), then tell the owner to refresh.
- Run relevant checks from docs/checks.md. For session/storage changes, include migration, store, session, browser and MCP checks.
