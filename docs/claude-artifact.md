# Eddy as a Claude artifact

Live page (private to its owner): https://claude.ai/artifact/FnVUE5DqepdkZnQ1TYHvFG

The page runs Eddy's real Worker (`sites-worker/`), unmodified, in the browser: SQLite (sql.js) replaces D1 and an in-memory
store replaces R2. Data is saved to the artifact's `db` and `assets`, so it follows the owner's account between devices and
survives republishing. One page edits at a time; other views open read only.

## Storage

| Document | Holds |
| --- | --- |
| `projects/<projectId>` | One project: `version`, `title`, `parts` (asset ids of its gzipped rows), `savedAt`, `holder`, the previous three versions in `history`, `deleted: true` once its rows are gone |
| `eddy/shared` | Store-wide rows (limits, maintenance, owner totals), versioned the same way |
| `objects/<hash>` | One media object each |
| `locks/<projectId>`, `locks/shared` | Short save leases (no body of interest) |
| `eddy/meta` | `format: 2` once the store uses project documents |
| `eddy/state` | The single snapshot used before 2 Dec 2026. Retired: `parts` deliberately names no asset, so a page still running older code fails to open instead of writing there; the last snapshot is `snapshotParts` (also on the `project-backups` branch) |
| `eddy/page` | Heartbeat of the page answering the bridge (see below) |

A page saves a project only if its `version` is still the one the page loaded: it takes the project's lease, reads the
version, and writes `version + 1`. If another window or device saved first, the page stops saving, says so, and keeps its
changes in the browser; a reload offers the saved copy or this browser's changes. Only projects whose rows changed are
uploaded. Each unit records the migrations it was saved under, so an older unit loads and is migrated; a unit from a newer
Eddy is refused. The page also stops saving when it loses the editing lease (a laptop that slept, a lost connection).
A store still in the snapshot layout is converted by the editing page on its first save; the snapshot is left in place and
its generation moves on, so a page still running older code stops saving instead of writing to it.

Conversations must not write `projects/`, `eddy/shared`, `eddy/meta` or `locks/`; change projects through the bridge.

## Driving it from a conversation

The page must be open in a browser or the Claude app. It may be hidden. Any Claude conversation signed in to the owner's
account can use it, including cloud sessions, with the `ArtifactData` tool on the URL above.

0. `get` `eddy/page`. If it is missing or its `at` is more than two minutes old, no Eddy page is open: requests wait
   until one opens. Builds, renders and exports run only in an open page (it may be hidden); there is no server.
1. `set` a document in collection `bridge` with a fresh `doc_id`:
   `{"op": "tool", "name": "create_session", "arguments": {…}, "status": "pending"}`
2. `get` that document until `status` is `done`, then read `result`. `isError: true` means it failed and `result` says why.

| `op` | What it does |
| --- | --- |
| `tools` | Lists every `eddy_*` tool with its schema |
| `tool` | Calls one (`name`, `arguments`). Images come back as asset ids |
| `status` | Visibility, executor states, save state and recent errors of the open page |
| `open` | Shows a project: `{projectId}`, or `{}` for the library |
| `export_mp4` | `{projectId}`, optional `revision` and `quality` (`low`, `medium` (default), `high`, `very-high`). Renders like the editor's Export (capability check, one software-encoder retry). Up to 20 MB returns `asset`; larger returns `parts`, asset ids to read and join in order. `bytes` is the total |
| `cancel` | `{id}`: stops the running `export_mp4` request with that document id |
| `export_project`, `import_project` | A whole project as JSON; import takes `asset` or a published `projects/` path |
| `start_round` | `{brief, takes?, name?, context?}` starts a new take set of `takes` (1–16, default 4). Add `projectId` (any take in a set) to add another round to that set; the brief then defaults to the set's. Answers `setId`, `roundId` and each take's `label`, `runId` and `projectId` |
| `fork_take` | `{projectId, direction?, takes?, spread?}` forks a finished take. Each new take starts from its saved source. `spread` goes from 0 (stay close) to 1 (take liberties), default 0.5. Answers like `start_round` |
| `takes` | `{projectId}` lists the set that take belongs to: rounds, labels, each take's status (`pending`, `active`, `completed`, `failed`) and which take is starred |

Rounds start building at once when the answering page can run Claude (`building: true`). Otherwise they are prepared and wait, and `note` says how to run them. Poll `takes` to follow them, then `open` a take or `export_mp4` it.

- Read an asset with the `Artifact` tool: `action: "read"`, `path: <asset id>`.
- `resultAsset` in an answer means it was too large for a document: read that asset.
- A request holds 256 KiB. For more, upload a JSON file with the `Artifact` tool (`asset: true`) and send its id as
  `argumentsAsset`. `write_source` also accepts `keep: ["baseline.json"]` for unchanged files.
- Add `"deadline": "<ISO time>"` to a request that is not worth running later: a page that finds it after the deadline
  answers `expired: true` and runs nothing.
- Delete finished `bridge` documents that hold a `claimToken`.
- Results are kept for 7 days. The answering page then deletes the assets a request returned (`asset`, `parts`,
  `resultAsset`, images) and marks the request `resultExpired: true`; the request document itself stays.
- An MP4 renders fastest while the page is visible: a hidden tab is throttled by the browser.
- A build that waits for an executor says so (`waiting for browser`); one that expired before any page claimed it says
  `expired before any browser executor picked it up`. Calling the tool again starts a fresh attempt.

## Build, check, release

    npm run artifact:build
    npm run artifact:storage-check [store.sqlite]
    npm run artifact:page-check [project.eddy.json]
    node scripts/artifact-media-agent-check.mjs <clip.mp4> <sound.wav>

The checks run the page under the content policy recorded from a live artifact.

Release only from `artifact-app`, after changes arrive there through a pull request:

    git checkout artifact-app && git pull
    npm run artifact:release -- --push

The script refuses a dirty tree, another branch, or a commit origin does not hold; runs the typecheck, executor, storage
and page checks; builds with the release name embedded (the `status` op and `eddy/page` report it); tags
`artifact-YYYY-MM-DD.N`; and writes `.cache/artifact-release/<tag>/manifest.json`. A conversation then publishes with the
Artifact tool using that manifest's `url`, `file_path` (`page.html`), `files` and `capabilities`. The capabilities come from
`artifact/capabilities.json`, which declares the database access rules: every path the page writes is admin-only. Pass them
whenever they change (a full declaration); otherwise omit `capabilities` to keep the stored ones.

## Project backups

Back up each project's JSON with the bridge op `export_project` (one per project), read the asset with the Artifact tool,
and commit the file as `backups/projects/<projectId>.eddy.json` on the `project-backups` branch.

## Not available in the artifact

Speech transcription and ElevenLabs speech (external hosts are blocked) and external image URLs. Comparison runs record the model and effort requested; the page cannot prove which
model answered. Effort is low, medium or high.

## Getting the source in a cloud conversation

The source is the private repository `arthurparish/eddy` (`artifact-app` is what the artifact runs). The copy published
in the artifact at `source/eddy-source.tar.gz.b64.txt` is an outdated snapshot from 1 Dec 2026.
