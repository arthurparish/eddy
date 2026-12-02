# Eddy project backups

Backups of the Eddy Claude artifact (https://claude.ai/artifact/FnVUE5DqepdkZnQ1TYHvFG). This branch holds data only;
the source is on `artifact-app`.

- `backups/projects/<projectId>.eddy.json`: each project as an `eddy-project-snapshot` (bridge op `export_project`).
  Restore with the bridge op `import_project` (upload the file as an asset first).
- `backups/artifact-db/<time>/`: the artifact database documents at that time, and in `assets/` the stored SQLite
  snapshot parts they name (`{"data": base64(gzip(sqlite))}`). `2026-12-02T0125Z` is the state before the conversion
  to per-project storage: `eddy/state` generation 16 and its three previous generations.
- `2026-12-02T0343Z`: `eddy/state` generation 17 (saved 01:37 UTC), the last snapshot before release. It adds the
  project "Test 01" (d745c216…), which has no published revision yet, so it has no `.eddy.json` export; it is in the
  snapshot. Generations 14–16 are in `2026-12-02T0125Z/assets`.
- `2026-12-02T0830Z`: the per-project store before the UI consolidation (phase 5 adds migration 0019). `projects/` holds
  each `projects/<projectId>` document (version, title, parts) and `eddy/` the `shared` and `meta` documents; `assets/`
  holds the unit parts they name (`{"data": base64(gzip(eddy-store-unit JSON))}`), which carry each project's revisions,
  runs and sources. Restore by `import_project` from the `.eddy.json` exports; these units are the full-fidelity copy.
