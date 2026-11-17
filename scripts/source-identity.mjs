import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const digest = value => createHash('sha256').update(value).digest('hex');
export function sourceIdentity(root = process.cwd()) {
  root = path.resolve(root);
  const git = (...args) => execFileSync('git', ['-c', `safe.directory=${root.replaceAll('\\', '/')}`, ...args], { cwd: root });
  const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').toString().split('\0').filter(Boolean).sort();
  const tree = [...new Set(files)].map(file => [file, (() => { try { return digest(readFileSync(path.join(root, file))); } catch (error) { if (error.code === 'ENOENT') return 'DELETED'; throw error; } })()]);
  const dirty = git('status', '--porcelain', '-z').length > 0;
  const diff = git('diff', '--binary', 'HEAD');
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const engine = JSON.parse(readFileSync(path.join(root, 'node_modules', 'remotion', 'package.json'), 'utf8'));
  return { applicationName: 'Eddy', sourceCommit: git('rev-parse', 'HEAD').toString().trim(), dirtyTree: dirty, sourceTreeDigest: digest(JSON.stringify(tree)),
    dirtyDiffDigest: dirty ? digest(Buffer.concat([diff, Buffer.from(JSON.stringify(tree))])) : null,
    dependencyLockDigest: digest(readFileSync(path.join(root, 'package-lock.json'))), applicationVersion: pkg.version,
    engine: { name: 'Remotion', version: engine.version, build: 'installed package; part of application artifact' }, releaseId: null };
}
