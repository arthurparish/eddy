# Eddy

Eddy is an editable motion composition editor. The [hosted Site](https://eddy-engineering-preview.igs-group-4819.chatgpt.site/) is the product workspace. Its Worker stores projects, revisions and sessions in D1 (DB) and uploaded media in R2 (BUCKET). Browser code handles preview, source compilation, exact-frame inspection and MP4 export.

## Use the Site

Sign in, create or open a project, then edit its document in the browser. **File → Import JSON…** accepts a portable project with packaged media. The Media panel handles image/MP4 upload, preview, download, insertion, replacement and usage. Insert → SVG… imports supported editable geometry. File → Create History Checkpoint creates an occasional restore point; autosave remains normal persistence. Saved revisions remain editable. Export MP4 renders the selected completed revision in a supported browser and downloads the result without adding an MP4 to R2.

Composition sessions begin from a new request or **Revise with agent**. Source writes persist as drafts. A successful browser build records exact source provenance. Completion builds current source when needed and atomically publishes the next revision. A single writer controls each project. Site browser tools and the OAuth MCP edge use the same D1/R2 records. MCP build and visual inspection require an authenticated session tab open in the Site to execute browser-only work.

## Develop

Requires Node 22.17 or newer and npm for builds and checks. The Site preview uses temporary local D1/R2 resources and a development identity:

~~~powershell
npm install
npm run sites:dev
~~~

`npm run build` typechecks and packages the Site. It does not publish. `.openai/hosting.json` identifies the existing deployment and its DB/BUCKET bindings. See [deployment](docs/deployment.md), [Sites](docs/sites.md), [exporting](docs/exporting.md), [MCP](docs/mcp.md) and [checks](docs/checks.md) and [authoring/audit](docs/editor-authoring.md).
