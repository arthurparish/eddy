import { digest, policy } from './comparison-runtime.mjs';

// A scripted MCP client standing in for a model. Checks use it to drive the real runner, bridge, Eddy tools,
// browser compiler and PNG renderer without inference. `sourceFor(projectId)` supplies the files to write.
export function syntheticAdapter({ sourceFor, onRun = () => {} }) {
  const stats = { runs: 0, inspected: 0, projects: new Set() };
  return {
    id: 'synthetic', stats,
    defaultModel: 'synthetic-model', defaultThinking: 'none', models: ['synthetic-model'], thinkingLevels: ['none', 'high'],
    profileHome: () => '', checkProfile: async () => {}, status: async () => ({ signedIn: true, method: 'synthetic' }),
    describe: async () => ({ runtime: 'synthetic scripted agent (no inference)' }),
    qualify: async ({ tools, model, thinking }) => digest({ policy, adapter: 'synthetic', model, thinking, tools: tools.map(tool => tool.name) }),
    async compose({ mcpUrl, tools }) {
      let id = 0;
      const rpc = async (method, params) => {
        const response = await fetch(mcpUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
        const value = await response.json(); if (value.error) throw new Error(value.error.message); return value.result;
      };
      const call = async (name, args = {}) => { const result = await rpc('tools/call', { name, arguments: args }); if (result.isError) throw new Error(`${name}: ${result.content.map(item => item.text).join(' ')}`); return result; };
      await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'eddy-synthetic-agent', version: '1.0.0' } });
      const listed = (await rpc('tools/list', {})).tools.map(tool => tool.name).sort();
      if (JSON.stringify(listed) !== JSON.stringify(tools.map(tool => tool.name).sort())) throw new Error('Bridge exposed a different tool inventory.');
      const context = JSON.parse((await call('eddy_read_context')).content.find(item => item.type === 'text').text);
      const projectId = context.session.projectId;
      for (const sibling of stats.projects) if (JSON.stringify(context).includes(sibling)) throw new Error('A sibling run leaked into this context.');
      stats.projects.add(projectId); stats.runs++; onRun(context);
      if (context.session.request === 'Deliberately omit completion') return { model: 'synthetic-model', usage: null, cost: null };
      await call('eddy_write_source', { files: sourceFor(projectId) });
      await call('eddy_build');
      const frame = await call('eddy_preview_frame', { frame: 20 });
      if (!frame.content.some(item => item.type === 'image' && item.mimeType === 'image/png' && item.data.length > 100)) throw new Error('Preview frame returned no PNG.');
      stats.inspected++;
      await call('eddy_complete');
      return { model: 'synthetic-model', usage: null, cost: null };
    },
  };
}
