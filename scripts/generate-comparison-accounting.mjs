import { readFile, writeFile } from 'node:fs/promises';
// Generates the accounting section of one migration (default 0018; `node scripts/generate-comparison-accounting.mjs 0019`).
// Applied migrations are immutable: run it only for the newest migration, before it is applied anywhere.
const version = process.argv[2] ?? '0018';
const file = { '0018': 'drizzle/0018_ambitious_tattoo.sql', '0019': 'drizzle/0019_take_tree.sql' }[version], marker = `-- Comparison storage accounting (${version} snapshot)`;
const schema = JSON.parse(await readFile(`drizzle/meta/${version}_snapshot.json`, 'utf8'));
let sql = (await readFile(file, 'utf8')).split(marker)[0].replace(/\s*--> statement-breakpoint\s*$/, '');
let first = true;
const append = statement => { sql += `${first ? '' : '\n--> statement-breakpoint\n'}${statement};\n`; first = false; };
sql += `\n--> statement-breakpoint\n${marker}\n`;
if (version === '0019') {
  // Existing rounds become scratch rounds of their own set. The old triggers (without the new columns) see no change.
  append('UPDATE comparison_batches SET set_id = id WHERE set_id IS NULL');
  // Count the new columns' bytes for existing rows once, so later updates and deletes balance.
  const added = ['set_id', 'kind', 'parent_run_id', 'direction', 'spread'].map(column => `coalesce(length(cast(${column} AS blob)),0)`).join('+');
  for (const [scope, id] of [['project', 'assets_project_id'], ['owner', 'owner_id']])
    append(`UPDATE storage_usage SET d1_bytes=d1_bytes+(SELECT coalesce(sum(${added}),0) FROM comparison_batches b WHERE b.${id}=storage_usage.id) WHERE scope='${scope}' AND id IN (SELECT ${id} FROM comparison_batches)`);
  for (const action of ['INSERT', 'UPDATE', 'DELETE']) append(`DROP TRIGGER IF EXISTS account_comparison_batches_${action}`);
}
for (const table of version === '0019' ? ['comparison_batches'] : ['comparison_batches', 'comparison_runs']) {
  const identity = row => table === 'comparison_batches' ? { project: `${row}.assets_project_id`, owner: `${row}.owner_id` }
    : { project: `${row}.project_id`, owner: `(SELECT owner_id FROM comparison_batches WHERE id=${row}.batch_id)` };
  const size = row => Object.keys(schema.tables[table].columns).map(column => `coalesce(length(cast(${row}.${column} AS blob)),0)`).join('+');
  for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
    const row = action === 'DELETE' ? 'OLD' : 'NEW', ids = identity(row);
    const delta = action === 'INSERT' ? size('NEW') : action === 'DELETE' ? `-(${size('OLD')})` : `(${size('NEW')})-(${size('OLD')})`;
    const releasing = action === 'UPDATE' && table === 'comparison_batches' ? "(NEW.state='cancelled' AND NEW.definition=OLD.definition AND NEW.application=OLD.application AND NEW.name=OLD.name AND NEW.runner_hash IS NULL AND NEW.runner_until=0)" : '0';
    const statements = ['project', 'owner'].flatMap(scope => [
      `INSERT OR IGNORE INTO storage_usage (scope,id,owner_id) VALUES ('${scope}',${ids[scope]},${ids.owner})`,
      `UPDATE storage_usage SET d1_bytes=d1_bytes+(${delta}),releasing=${releasing} WHERE scope='${scope}' AND id=${ids[scope]}`,
    ]);
    append(`CREATE TRIGGER account_${table}_${action} AFTER ${action} ON ${table} BEGIN ${statements.join('; ')}; END`);
  }
}
await writeFile(file, sql);
