// The request prompt Eddy copies for an agent. In the artifact there is no local server, port or MCP endpoint, so the
// prompt names the artifact and its bridge instead of a page link (the frame's own origin is not openable elsewhere).
import type { SessionView } from '../../src/sites/sessionProtocol';

export const artifactUrl = __EDDY_ARTIFACT_URL__;

export function artifactHandoff(session: SessionView) {
  const call = (name: string, args: Record<string, unknown>) => JSON.stringify({ op: 'tool', name, arguments: args, status: 'pending' });
  return [
    `This Eddy runs inside the Claude artifact ${artifactUrl}. It is not on any computer: there is no local server, port 4174 or eddy MCP server to connect to, and nothing to clone, install or attach. Do not try to reach localhost or ask for the user's machine.`,
    `Drive it from this conversation with the ArtifactData tool on that URL, collection "bridge": set a new document with a fresh doc_id, for example ${call('eddy_read_context', { sessionId: session.id })}, then get it until status is "done" and read result. isError: true means the call failed and result says why; resultAsset means the answer was large, so read that asset with the Artifact tool (action "read", path = the asset id). Images also come back as asset ids. {"op":"tools","status":"pending"} lists every eddy_* tool with its arguments. Delete each bridge document when you are finished with it. The Eddy page must stay open in a browser or the Claude app (it may be hidden); if a request stays pending, ask the user to open ${artifactUrl}.`,
    `Project ${session.projectId}, run (sessionId) ${session.id}. Start with eddy_read_context for the request, project context, current source and composition contract. Edit the saved source with the eddy_* tools through the bridge and inspect rendered work as appropriate. Query capabilities when needed. eddy_complete builds the latest saved source and publishes it. Follow-up revisions stay in this project.`,
    `Request: ${session.request}`,
  ].join('\n\n');
}

(globalThis as { __eddyHandoff?: typeof artifactHandoff }).__eddyHandoff = artifactHandoff;
