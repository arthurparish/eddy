import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { randomUUID } from 'node:crypto';
import { sourceIdentity } from './scripts/source-identity.mjs';
import { fenceMediaPreviewSeeks, mediaPreviewEntry, mediaPreviewPlugin } from './scripts/media-preview-source';
import { completeWebRendererLayers, webRendererEntry } from './scripts/web-renderer-source';

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(({ command }) => {
  const identity = command === 'build' ? { ...sourceIdentity(local('.')), clientBuildId: randomUUID() } : null;
  return {
    root: local('./sites'),
    define: { __EDDY_CLIENT_BUILD_ID__: JSON.stringify(identity?.clientBuildId ?? null) },
    publicDir: false,
    optimizeDeps: { esbuildOptions: { plugins: [mediaPreviewPlugin] } },
    plugins: [react(), {
      name: 'media-preview-seek-fence',
      enforce: 'pre',
      transform(source, id) {
        if (mediaPreviewEntry.test(id)) return { code: fenceMediaPreviewSeeks(source), map: null };
        if (webRendererEntry.test(id)) return { code: completeWebRendererLayers(source), map: null };
      },
    }, {
      name: 'verify-document-only-sites-bundle',
      generateBundle() {
        const forbidden = [...this.getModuleIds()].filter((id) =>
          /\/benchmarks\/|\/src\/projects\/|\/server\/|node:|\/node_modules\/@remotion\/(bundler|renderer)\//.test(id.replaceAll('\\', '/')));
        if (forbidden.length) this.error(`Sites bundle contains source/runtime-only modules: ${forbidden.join(', ')}`);
        this.emitFile({ type: 'asset', fileName: 'benchmark-build.json', source: JSON.stringify(identity) });
        console.log('Sites isolation verified: no project TypeScript factories, Node server, or Remotion render worker.');
      },
    }],
    server: { host: '127.0.0.1', port: 4174, strictPort: true },
    preview: { host: '127.0.0.1', port: 4174, strictPort: true },
    build: { outDir: local('./dist/client'), emptyOutDir: true },
  };
});
