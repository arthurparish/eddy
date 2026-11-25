# Eddy

Eddy is an editable motion composition editor that runs locally. A Cloudflare Worker, run on your machine by Miniflare (`workerd`), stores projects, revisions and agent runs in a SQLite-backed D1 database and uploaded media in an R2-style object store. Browser code handles preview, source compilation, exact-frame inspection and MP4 export.

## Run

Requires Node 22.17 or newer and Git. Keep the checkout on a short path (for example `C:\Users\<you>\dev\Eddy`); deep Windows paths break the esbuild install.

~~~powershell
npm ci
npm run build
npm start
~~~

Open <http://127.0.0.1:4174/>. Eddy listens only on loopback and uses one fixed local owner, so there is no sign-in.

| Variable | Default | Purpose |
| --- | --- | --- |
| `EDDY_PORT` | `4174` | Loopback port. The agent URL in `.mcp.json` must match. |
| `EDDY_DATA_DIRECTORY` | `runtime-data` | Database and media. Stop Eddy before copying it for a backup; keep both folders together. |
| `EDDY_HEADLESS_EXECUTOR` | on | `off` disables the headless agent executor. |
| `ELEVENLABS_API_KEY` | unset | Optional speech generation (billed by ElevenLabs). `ELEVENLABS_MODEL_ID` and `ELEVENLABS_VOICES` are optional. |

## Use

Create or open a project from the library. **More → Import project JSON…** accepts a portable Eddy package or any JSON file with a `document` field. The Media panel handles image/video/audio upload, preview, insertion, replacement and usage. Insert → SVG… imports supported editable geometry. Autosave is normal persistence; File → Create History Checkpoint records a restore point. Export MP4 renders the selected saved revision in the browser and downloads it.

**Comparisons** (`/?comparisons`) prepares nine independent agent runs from one brief and shows the results in a read-only grid. `node scripts/comparison-runner.mjs --batch <id>` runs each assignment as an isolated agent (Claude Code by default, or any adapter) behind its own MCP bridge; see [comparisons](docs/comparisons.md).

## Agents (MCP)

`/api/mcp` is a standard Streamable HTTP MCP endpoint exposing the `eddy_*` tools. `.mcp.json` registers it for Claude Code and other MCP clients that read that file. Requests from a browser origin other than the editor are rejected.

An agent run follows: `eddy_create_session` → `eddy_claim_session` → `eddy_write_source` → `eddy_build` → `eddy_preview_frame` / `eddy_preview_contact_sheet` → `eddy_complete`. Builds and rendered previews execute in an editor tab. `npm start` provides one automatically: a headless executor opens a hidden tab for any project with an active agent run, so agents can build and inspect frames with no browser open. Your own visible tab works too. Set `EDDY_HEADLESS_EXECUTOR=off` to disable the headless executor; then keep the project open in a **visible** tab, since a hidden or minimised tab cannot paint preview frames.

See [MCP](docs/mcp.md), [Sites](docs/sites.md), [exporting](docs/exporting.md), [checks](docs/checks.md) and [authoring](docs/editor-authoring.md).
