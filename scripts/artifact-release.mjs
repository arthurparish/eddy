// Prepares a release of the Claude artifact. Publishing itself is done by a Claude conversation with the Artifact
// tool, from the manifest this script writes; this script makes sure what gets published is checked and tagged.
//
//   node scripts/artifact-release.mjs            checks, builds, tags and writes .cache/artifact-release/<tag>/
//   node scripts/artifact-release.mjs --push     also pushes the tag
//   node scripts/artifact-release.mjs --dry-run  any branch, no tag (to rehearse; never publish a dry run)
//
// Refuses unless: the branch is artifact-app, the tree is clean, and HEAD is what origin/artifact-app holds.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const args = new Set(process.argv.slice(2)), dry = args.has('--dry-run'), push = args.has('--push');
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const fail = message => { console.error(`Release refused: ${message}`); process.exit(1); };

const branch = git('rev-parse', '--abbrev-ref', 'HEAD'), commit = git('rev-parse', 'HEAD');
if (git('status', '--porcelain')) fail('the working tree has uncommitted changes.');
if (!dry) {
  if (branch !== 'artifact-app') fail(`releases come from artifact-app, not ${branch}.`);
  git('fetch', 'origin', 'artifact-app');
  if (git('rev-parse', 'origin/artifact-app') !== commit) fail('HEAD is not what origin/artifact-app holds; push or pull first.');
}
const day = new Date().toISOString().slice(0, 10), taken = new Set(git('tag', '--list', `artifact-${day}.*`).split('\n').filter(Boolean));
let n = 1; while (taken.has(`artifact-${day}.${n}`)) n++;
const tag = dry ? `dry-run-${commit.slice(0, 8)}` : `artifact-${day}.${n}`;

const run = (label, command, commandArgs, env = {}) => {
  console.log(`\n== ${label}`);
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', env: { ...process.env, ...env } });
  if (result.status !== 0) fail(`${label} failed.`);
};
run('typecheck', 'npm', ['run', 'typecheck']);
run('executor checks', 'npm', ['run', 'sites:executor-check']);
run('artifact build', 'npm', ['run', 'artifact:build'], { EDDY_RELEASE: `${tag} (${commit.slice(0, 12)})` });
run('storage check', 'npx', ['tsx', 'scripts/artifact-storage-check.ts']);
run('page check', 'node', ['scripts/artifact-page-check.mjs']);

// The publish set: the page, every built file, and the source compiler under the name the page fetches.
const out = path.join('.cache/artifact-release', tag), files = {};
await rm(out, { recursive: true, force: true }); await mkdir(out, { recursive: true });
for (const entry of await readdir('dist-artifact', { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const file = path.join(entry.parentPath, entry.name), published = path.relative('dist-artifact', file).split(path.sep).join('/');
  await mkdir(path.dirname(path.join(out, published)), { recursive: true }); await copyFile(file, path.join(out, published)); files[published] = path.join(out, published);
}
await copyFile('dist/client/source-compiler.js', path.join(out, 'source-compiler.txt')); files['source-compiler.txt'] = path.join(out, 'source-compiler.txt');
await copyFile('artifact/page.html', path.join(out, 'page.html'));
const capabilities = JSON.parse(await readFile('artifact/capabilities.json', 'utf8'));
const manifest = { tag, commit, branch, preparedAt: new Date().toISOString(), url: 'https://claude.ai/artifact/FnVUE5DqepdkZnQ1TYHvFG', file_path: path.join(out, 'page.html'), files, capabilities };
await writeFile(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

if (!dry) {
  git('tag', '-a', tag, '-m', `Artifact release ${tag}\n\nChecks passed: typecheck, executor, storage, page.`);
  if (push) git('push', 'origin', tag);
}
console.log(`\nRelease ${tag} is ready${dry ? ' (dry run: do not publish)' : ''}.`);
console.log(`Publish with the Artifact tool: url, file_path, files and capabilities from ${path.join(out, 'manifest.json')}.`);
if (!dry && !push) console.log(`Then push the tag: git push origin ${tag}`);
