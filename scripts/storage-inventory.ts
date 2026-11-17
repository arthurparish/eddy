import { Miniflare } from 'miniflare';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { storageInventory, type Release } from '../sites-worker/storageInventory';

const option = (name: string) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const persist = option('persist');
if (!persist) throw new Error('Usage: npx tsx scripts/storage-inventory.ts --persist=<disposable local D1/R2 directory> [--evidence=<reviewed-release-evidence.json>] [--totals]');
const runtime = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("inventory only") } }',
  compatibilityDate: '2026-05-15', d1Databases: { DB: 'eddy-local-projects' }, r2Buckets: { BUCKET: 'eddy-local-assets' },
  d1Persist: path.join(path.resolve(persist), 'd1'), r2Persist: path.join(path.resolve(persist), 'r2') });
try {
  const evidence = option('evidence');
  const releases = evidence ? JSON.parse(await readFile(evidence, 'utf8')) as Release[] : [];
  if (!Array.isArray(releases)) throw new Error('Release evidence must be a JSON array.');
  const report = await storageInventory(await runtime.getD1Database('DB'), await runtime.getR2Bucket('BUCKET'), { now: Date.now(), releases, referenceScan: !process.argv.includes('--totals') });
  console.log(JSON.stringify(process.argv.includes('--totals') ? { observedAt: report.observedAt, owners: report.owners, projects: report.projects, gaps: report.gaps } : report, null, 2));
} finally { await runtime.dispose(); }
