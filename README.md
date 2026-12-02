# Eddy project backups

Backups of the Eddy Claude artifact (https://claude.ai/artifact/FnVUE5DqepdkZnQ1TYHvFG). This branch holds data only;
the source is on `artifact-app`.

- `backups/projects/<projectId>.eddy.json`: each project as an `eddy-project-snapshot` (bridge op `export_project`).
  Restore with the bridge op `import_project` (upload the file as an asset first).
- `backups/artifact-db/<time>/`: the artifact database documents at that time, and in `assets/` the stored SQLite
  snapshot parts they name (`{"data": base64(gzip(sqlite))}`). `2026-12-02T0125Z` is the state before the conversion
  to per-project storage: `eddy/state` generation 16 and its three previous generations.
