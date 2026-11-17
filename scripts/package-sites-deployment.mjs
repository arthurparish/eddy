import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const option = name => process.argv[process.argv.indexOf(name) + 1];
assert.ok(process.argv.includes('--schema-file') && process.argv.includes('--archive'), 'Supply --schema-file and --archive.');
const schemaFile = path.resolve(option('--schema-file')), archive = path.resolve(option('--archive'));
const schema = JSON.parse(await readFile(schemaFile, 'utf8'));
assert.ok(Date.now() - Date.parse(schema.captured_at) < 600_000 && Date.parse(schema.captured_at) <= Date.now(), 'Refresh the read-only Sites schema before packaging.');
const git = (...args) => execFileSync('git', ['-c', `safe.directory=${process.cwd().replaceAll('\\', '/')}`, ...args], { encoding: 'utf8' }).trim();
assert.equal(git('status', '--porcelain'), '', 'Commit deployment changes before packaging.');
const commit = git('rev-parse', 'HEAD');
const run = (command, args) => execFileSync(command, args, { stdio: 'inherit', windowsHide: true });
run(process.execPath, ['node_modules/typescript/bin/tsc', '-b']);
run(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.sites.json']);
run(process.execPath, ['scripts/build-sites-worker.mjs', '--prepare']);
run(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--config', 'vite.sites.config.ts']);
run(process.execPath, ['scripts/build-sites-worker.mjs', '--migration-schema', schemaFile]);
const provenance = JSON.parse(await readFile('dist/build-provenance.json', 'utf8'));
assert.equal(provenance.sourceCommit, commit);
assert.equal(provenance.dirtyTree, false);
assert.equal(git('rev-parse', 'HEAD'), commit);
await mkdir(path.dirname(archive), { recursive: true });
// Archive generated migration SQL. The bundled packager overwrites it with source SQL.
run('tar', ['-czf', archive, 'dist']);
console.log(JSON.stringify({ project_id: schema.project_id, commit_sha: commit, archive }));
