# Eddy MCP

The Worker exposes a stateless Streamable HTTP MCP endpoint at `/api/mcp` with the `eddy_*` tools. Every call acts as the configured local owner (`EDDY_LOCAL_OWNER`); there is no OAuth. Requests carrying a browser `Origin` other than the editor's own are rejected, and the standalone runner rejects browser-originated MCP requests entirely. Tool calls use the same D1 ProjectStore and CompositionSessionStore as the editor, so claims, version checks, build provenance, cancellation and completion behave identically.

Register the endpoint with any MCP client. `.mcp.json` does this for Claude Code; for other clients use `http://127.0.0.1:<EDDY_PORT>/api/mcp` (default port 4174).

## Browser execution

MCP build creates a short-lived owner/session-scoped operation. The editor tab open on that project claims it and runs the sandboxed `buildSource()` browser compiler; the Worker validates the returned document and commits it through the normal build path. Frame, contact-sheet and text-layout tools use the same bridge: the tab renders exact PNG frames with `DocumentRenderer` and Remotion's browser still renderer, and the Worker returns real image content with build/source/document provenance. Completion builds current source when needed.

`npm start` runs a headless executor (scripts/headless-executor.mjs): every 3 seconds it opens a hidden 1920×1080 editor tab in Remotion's bundled Chrome Headless Shell for each project with an active run, and closes it 10 minutes after the run ends. Chrome only runs while such a tab is open. A visible tab you have open also acts as an executor; operations go to whichever claims them first. Set `EDDY_HEADLESS_EXECUTOR=off` to rely on visible tabs only, in which case keep the project open in a visible tab before invoking browser-dependent tools. An executor holds a 30-second liveness lease within a 180-second request deadline; an unassigned request waits up to 60 seconds. Retrying identical arguments reconciles the same operation, including a terminal `interrupted` result, so change the request (for example the frame) to start a fresh one. A hidden or minimised tab can still build but cannot paint frames. Inspections never advance the writer's session version. See [executor lifecycle](executor-lifecycle.md).

Claims last 30 minutes and only the holder of the `claimToken` can write, build or complete. A lost token blocks those until the lease expires; `eddy_cancel` needs only the current version, so a stuck run can still be cancelled.

## Asset import

`eddy_import_asset` takes `{sessionId, claimToken, expectedVersion, file: {download_url, file_id, mime_type?, file_name?}}` and downloads the file over HTTPS into project media. Downloads are restricted to the exact hostnames in `MCP_FILE_HOSTS` (comma-separated; defaults to `files.oaiusercontent.com`; an empty value denies all). Redirects are rechecked against the same list, and IP literals and local hostnames are always rejected. Files go through `ProjectStore.putAssetStream`, which validates type and signature (PNG/JPEG/WebP up to 10,000,000 bytes, MP4 up to 100,000,000 bytes, WAV/MP3/M4A per [audio](audio-script-speech.md)).

For local files, upload through the editor's Media panel, or `POST` the bytes to `/api/projects/<id>/assets` with `Content-Type`, `X-Filename` and `Origin: http://127.0.0.1:<port>` headers.

MP4 export runs in the editor; there is no MCP export tool.

## Checks

`npm run mcp:check` covers attachment ingestion with disposable D1/R2 and mocked downloads, then local-owner discovery, browser build, PNG frame/contact-sheet output, auto-build completion and the no-browser timeout. Both stages need ffmpeg on PATH to generate fixture media.
