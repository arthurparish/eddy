// Claude artifact build: Eddy's browser app, its unmodified Worker bundle and SQLite in one page.
// Run after `npm run sites:build`, which produces dist/server and dist/client/source-compiler.js.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fenceMediaPreviewSeeks, mediaPreviewEntry, mediaPreviewPlugin } from './scripts/media-preview-source';
import { completeWebRendererLayers, webRendererEntry } from './scripts/web-renderer-source';

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const read = (path: string) => readFileSync(local(path), 'utf8');
// The published artifact this build is for; agent request prompts point at it. Override with EDDY_ARTIFACT_URL.
const artifactUrl = process.env.EDDY_ARTIFACT_URL || 'https://claude.ai/artifact/FnVUE5DqepdkZnQ1TYHvFG';
const virtual: Record<string, () => string> = {
  'virtual:eddy-sql-wasm': () => `export default ${JSON.stringify(readFileSync(local('node_modules/sql.js/dist/sql-wasm.wasm')).toString('base64'))}`,
  'virtual:eddy-migrations': () => `export default ${JSON.stringify(JSON.parse(read('drizzle/meta/_journal.json')).entries.map((entry: { tag: string }) => ({ tag: entry.tag, sql: read(`drizzle/${entry.tag}.sql`) })))}`,
  'virtual:eddy-worker': () => read('dist/server/index.js'),
};
export default defineConfig(() => ({
  root: local('./artifact/app'), base: './', publicDir: false as const,
  define: { __EDDY_BUILD__: JSON.stringify(new Date().toISOString()), __EDDY_RELEASE__: JSON.stringify(process.env.EDDY_RELEASE ?? 'unreleased'), __EDDY_ARTIFACT_URL__: JSON.stringify(artifactUrl), __EDDY_CLIENT_BUILD_ID__: JSON.stringify(JSON.parse(read('dist/build-provenance.json')).clientBuildId), 'import.meta.env.VITE_REMOTION_LICENSE_KEY': 'undefined' },
  resolve: { alias: [{ find: /^\.\/speechTranscription$/, replacement: local('artifact/app/unavailableTranscription.ts') }] },
  optimizeDeps: { esbuildOptions: { plugins: [mediaPreviewPlugin] } },
  plugins: [react(), {
    name: 'eddy-artifact', enforce: 'pre' as const,
    resolveId(id: string) { if (id in virtual) return '\0' + id; },
    load(id: string) { if (id.startsWith('\0virtual:eddy')) return virtual[id.slice(1)](); },
    transform(source: string, id: string) {
      if (mediaPreviewEntry.test(id)) return { code: fenceMediaPreviewSeeks(source), map: null };
      if (webRendererEntry.test(id)) return { code: completeWebRendererLayers(source), map: null };
      if (/[\\/]src[\\/]/.test(id) && !/node_modules/.test(id) && /\.tsx?$/.test(id)) {
        let code = source;
        if (/DetachedPreview\.tsx$/.test(id)) code = code.replace(/window\.location\.search/g, 'globalThis.__eddyNav.previewSearch');
        code = code.replace(/(?<![\w.])(?:window\.)?location\.(search|origin|href)\b/g, 'globalThis.__eddyNav.$1')
          .replace(/(?<![\w.])(?:window\.)?history\.replaceState\(/g, 'globalThis.__eddyNav.replaceState(')
          .replace(/window\.open\(/g, 'globalThis.__eddyNav.open(');
        if (/imageSource\.ts$/.test(id)) {
          const seam = "return source.error ? '' : source.value;";
          if (code.split(seam).length !== 2) throw new Error('imageSource seam changed; requalify the artifact media mapping.');
          code = code.replace(seam, "return source.error ? '' : globalThis.__eddyAssetUrl?.(source.value) ?? source.value;");
        }
        if (code !== source) return { code: code.replace(/globalThis\.__eddy/g, '(globalThis as any).__eddy'), map: null };
      }
    },
  }],
  build: {
    outDir: local('./dist-artifact'), emptyOutDir: true, target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 6000,
    rollupOptions: { input: local('artifact/app/main.tsx'), output: { format: 'es' as const, entryFileNames: 'eddy.js', chunkFileNames: 'chunks/[name]-[hash].js', assetFileNames: (info: { names?: string[] }) => info.names?.some(name => name.endsWith('.css')) ? 'eddy.css' : 'assets/[name]-[hash][extname]' } },
  },
}));
