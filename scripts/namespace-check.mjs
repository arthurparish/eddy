import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = process.cwd().replaceAll('\\', '/');
const files = [...new Set(execFileSync('git', ['-c', `safe.directory=${root}`, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter(Boolean))];
const allowlist = JSON.parse(readFileSync('docs/namespace-allowlist.json', 'utf8'));
const categories = ['HISTORICAL_EVIDENCE', 'HISTORICAL_MIGRATION', 'BOUNDED_NAMESPACE_MIGRATION', 'THIRD_PARTY_OPAQUE_ID'];
const used = new Set(), failures = [], totals = {};
for (const entry of allowlist) assert.ok(categories.includes(entry.reason), `Invalid reason: ${entry.file}`);
for (const file of files) {
  if (/kinemotion|eddie/i.test(file)) failures.push(`${file}: former namespace in filename/directory`);
  let bytes;
  try { bytes = readFileSync(file); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
  if (bytes.includes(0)) continue;
  bytes.toString('utf8').split(/\r?\n/).forEach((line, index) => {
    const count = [...line.matchAll(/kinemotion|eddie/gi)].length;
    if (!count) return;
    const sha256 = createHash('sha256').update(line).digest('hex');
    const entry = allowlist.find(e => e.file === file && e.line === index + 1 && e.sha256 === sha256 && e.count === count);
    if (!entry) failures.push(`${file}:${index + 1}: ${count} unclassified reference(s)`);
    else { used.add(entry); totals[entry.reason] = (totals[entry.reason] ?? 0) + count; }
  });
}
for (const entry of allowlist) if (!used.has(entry)) failures.push(`${entry.file}:${entry.line}: stale allowance`);
assert.deepEqual(failures, [], 'Namespace gate failed. Review each reference; do not broaden an allowance.');
console.log('Eddy namespace gate passed:', JSON.stringify(totals), 'zero unclassified current references or paths.');
