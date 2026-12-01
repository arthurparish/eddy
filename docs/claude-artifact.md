# Eddy as a Claude artifact

Live page (private to its owner): https://claude.ai/artifact/FnVUE5DqepdkZnQ1TYHvFG

The page runs Eddy's real Worker (`sites-worker/`), unmodified, in the browser: SQLite (sql.js) replaces D1 and an in-memory
store replaces R2. Data is saved to the artifact's `db` (`eddy/state`, `objects`) and `assets`, so it follows the owner's
account between devices and survives republishing. One page edits at a time; other views open read only.

## Driving it from a conversation

The page must be open in a browser or the Claude app. It may be hidden. Any Claude conversation signed in to the owner's
account can use it, including cloud sessions, with the `ArtifactData` tool on the URL above.

1. `set` a document in collection `bridge` with a fresh `doc_id`:
   `{"op": "tool", "name": "create_session", "arguments": {…}, "status": "pending"}`
2. `get` that document until `status` is `done`, then read `result`. `isError: true` means it failed and `result` says why.

| `op` | What it does |
| --- | --- |
| `tools` | Lists every `eddy_*` tool with its schema |
| `tool` | Calls one (`name`, `arguments`). Images come back as asset ids |
| `status` | Visibility, executor states, save state and recent errors of the open page |
| `open` | Shows a project: `{projectId}`, or `{}` for the library |
| `export_mp4` | `{projectId}`; returns an asset id. 20 MB limit |
| `export_project`, `import_project` | A whole project as JSON; import takes `asset` or a published `projects/` path |

- Read an asset with the `Artifact` tool: `action: "read"`, `path: <asset id>`.
- `resultAsset` in an answer means it was too large for a document: read that asset.
- A request holds 256 KiB. For more, upload a JSON file with the `Artifact` tool (`asset: true`) and send its id as
  `argumentsAsset`. `write_source` also accepts `keep: ["baseline.json"]` for unchanged files.
- Delete finished `bridge` documents that hold a `claimToken`.

## Build, check, publish

    npm run build && npm run artifact:build
    node scripts/artifact-page-check.mjs <project.eddy.json>
    node scripts/artifact-media-agent-check.mjs <clip.mp4> <sound.wav>

The checks run the page under the content policy recorded from a live artifact. Publish `artifact/page.html` with the
files in `dist-artifact/`, plus `dist/client/source-compiler.js` served as `source-compiler.txt`. Pass the URL above to
update in place; omit `capabilities` to keep the stored ones.

## Not available in the artifact

Speech transcription and ElevenLabs speech (external hosts are blocked), external image URLs, and MP4s over 20 MB through
the bridge (the editor's own export has no such limit). Comparison runs record the model and effort requested; the page cannot prove which
model answered. Effort is low, medium or high.

## Getting the source in a cloud conversation

The artifact carries a copy of this repository's files (no Git history) at `source/eddy-source.tar.gz.b64.txt`. Read that
path with the `Artifact` tool, then `base64 -d <saved file> | tar xz`. Run `npm ci`, then the commands above. It is a
snapshot: republish it after changing the source.
