import { build } from 'esbuild';
import { cp, mkdir, readFile, realpath, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { extractDocumentDeclarations } from '../src/shared/compositionDeclarations.mjs';
import { digest, sourceIdentity } from './source-identity.mjs';
import { packageDeploymentMigrations } from './sites-deployment-migrations.mjs';
if (process.argv.includes('--prepare')) {
  const root = await realpath('.');
  const target = path.resolve('dist');
  const resolved = await realpath(target).catch(() => target);
  if (!resolved.startsWith(root + path.sep) || resolved !== target) throw new Error('Unsafe generated output directory.');
  await rm(target, { recursive: true, force: true });
  process.exit(0);
}
await build({ entryPoints: ['src/sites/sourceCompiler.ts'], outfile: 'dist/client/source-compiler.js', bundle: true, platform: 'browser', format: 'iife', target: 'es2022', minify: true });
await build({ entryPoints: ['scripts/comparison-runner.mjs'], outfile: 'dist/client/comparison-runner.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node22' });
const clientFiles = (await readdir('dist/client', { recursive: true })).sort();
const clientDigests = [];
for (const file of clientFiles) if ((await stat(path.join('dist/client', file))).isFile()) clientDigests.push([file, digest(await readFile(path.join('dist/client', file)))]);
const { clientBuildId, ...clientSource } = JSON.parse(await readFile('dist/client/benchmark-build.json', 'utf8'));
if (JSON.stringify(clientSource) !== JSON.stringify(sourceIdentity())) throw new Error('Source changed during the client build. Rebuild before recording provenance.');
const identity = { ...clientSource, clientBuildId, clientArtifactDigest: digest(JSON.stringify(clientDigests)), workerArtifactDigest: null };
const result = await build({ entryPoints: ['sites-worker/index.ts'], outfile: 'dist/server/index.js', bundle: true, platform: 'browser', format: 'esm', target: 'es2022', metafile: true, loader: { '.png': 'base64' }, define: { __EDDY_BENCHMARK_BUILD__: JSON.stringify(identity) }, plugins: [{ name: 'agent-resources', setup(plugin) {
  plugin.onResolve({ filter: /^eddy:agent-resources$/ }, () => ({ path: 'resources', namespace: 'agent' }));
  plugin.onLoad({ filter: /.*/, namespace: 'agent' }, async () => {
    const documentTypes = await readFile('src/editor/document.ts', 'utf8');
    return { contents: JSON.stringify({ contract: await readFile('agent/composition-contract.md', 'utf8'), documentTypes, documentDeclarations: extractDocumentDeclarations(documentTypes) }), loader: 'json' };
  });
} }] });
if (Object.keys(result.metafile.inputs).some((file) => /^(server|src\/projects)\//.test(file))) throw new Error('Node or project source leaked into the Sites Worker.');
await mkdir('dist/.openai', { recursive: true });
await cp('.openai/hosting.json', 'dist/.openai/hosting.json');
// Headless batches need this build's canonical migrations, before deployment projection.
await cp('drizzle', 'dist/comparison-migrations', { recursive: true });
const hosting = JSON.parse(await readFile('.openai/hosting.json', 'utf8'));
if (hosting.static || hosting.d1 !== 'DB' || hosting.r2 !== 'BUCKET') throw new Error('Sites storage bindings are missing.');
const schemaArgument = process.argv.indexOf('--migration-schema');
const schema = schemaArgument < 0 ? undefined : JSON.parse(await readFile(process.argv[schemaArgument + 1], 'utf8'));
if (schema && schema.project_id !== hosting.project_id) throw new Error('Migration schema belongs to another Site.');
const migrationProjection = await packageDeploymentMigrations('drizzle', 'dist/.openai/drizzle', schema);
await writeFile('dist/migration-package.json', JSON.stringify({ project_id: hosting.project_id, schema, changes: migrationProjection }, null, 2) + '\n');
if (JSON.stringify(clientSource) !== JSON.stringify(sourceIdentity())) throw new Error('Source changed during the Worker build. Rebuild before recording provenance.');
await writeFile('dist/build-provenance.json', JSON.stringify({ ...identity, workerArtifactDigest: digest(await readFile('dist/server/index.js')), recordedAt: new Date().toISOString() }, null, 2) + '\n');
console.log('Sites Worker/client and migration history built in dist.');
