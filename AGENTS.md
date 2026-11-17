# Repository development

These instructions apply to engineering work in this repository. Read agent/composition-contract.md when changing agent behavior.

- `animation lib` is the sole local source checkout. The existing OpenAI Site in `.openai/hosting.json` is the product. After a Site-facing change, run relevant checks, publish to that same Site when authorized, and verify the live deployment. Remove temporary deployment archives afterward.
- User projects live in D1 (DB); uploaded media lives in R2 (BUCKET). Preserve both bindings and their data across deployments. Retain the applied D1 migration history.
- Preserve the editable CompositionDocument contract in src/editor/document.ts and current editor/agent behavior. Support the current Site format; migrate the retained Vizylab projects directly if necessary instead of adding compatibility paths for retired formats or runtimes.
- Shared session/context/validation code belongs in src/shared. Browser and D1/R2 adapters live in src/sites and sites-worker.
- Authored source, draft builds, completed revisions and exported media are separate state. Preserve one writer per project, exact build provenance, atomic revision publishing and stale-state rejection.
- Root instructions are not shipped to composing agents. Session startup context comes from the compact contract, actual project context/source and capability index.
- Use disposable local D1/R2 resources for tests. Keep checked-in fixtures synthetic and focused on engine behavior. Benchmark generation must not receive evaluator guidance or other runs.
- Build output, screenshots, caches and benchmark runs stay outside source control. Do not edit dist or node_modules manually.
- Run relevant checks from docs/checks.md. For Site session/storage changes, include migration, store, session, browser and MCP checks.
