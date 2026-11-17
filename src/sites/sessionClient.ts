import type { SessionView } from './sessionProtocol';

export async function sessionApi<T>(path: string, data?: unknown, token?: string): Promise<T> {
  const response = await fetch(`/api/composition/${path}`, data === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Composition-Claim': token } : {}) }, body: JSON.stringify(data),
  });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error ?? 'Composition request failed.'), { status: response.status });
  return value as T;
}
export function projectLink(id: string) { return `${location.origin}/?project=${encodeURIComponent(id)}`; }
export function handoff(session: SessionView, target: 'codex' | 'chatgpt' = 'codex') {
  if (target === 'chatgpt') return `@Eddy\n\nContinue Eddy project ${session.projectId} at ${projectLink(session.projectId)}. Resolve its current working state and authoring run before editing. Current request run: ${session.id}. Read its saved request, project context and source, inspect rendered work as appropriate, and complete the run when finished. Follow-up revisions stay in this project.`;
  return `Open ${projectLink(session.projectId)} in the browser. Resolve the project's current run (request run: ${session.id}). Use eddy_read_context for the request, project context, current source and composition contract. Edit the saved source with the Site tools and inspect rendered work as appropriate. Query capabilities when needed. eddy_complete builds the latest saved source and publishes it. Follow-up revisions stay in this project.\n\nRequest: ${session.request}`;
}
type SiteTool = { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: { readOnlyHint: boolean }; execute: (input: any) => Promise<unknown> };
export function registerSessionTools(tools: SiteTool[]) {
  const context = (document as Document & { modelContext?: { registerTool: (tool: SiteTool) => void | Promise<void>; unregisterTool?: (name: string) => void } }).modelContext;
  if (!context?.registerTool) return () => {};
  for (const tool of tools) {
    try { Promise.resolve(context.registerTool(tool)).catch(() => {}); }
    catch { /* Normal browser controls remain available when Site tools are disabled. */ }
  }
  return () => { tools.forEach(tool => { try { context.unregisterTool?.(tool.name); } catch { /* Page is closing. */ } }); };
}
export const schema = (properties: Record<string, unknown> = {}, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
