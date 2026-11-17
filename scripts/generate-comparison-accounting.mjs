import { readFile, writeFile } from 'node:fs/promises';
// Only this new migration is generated. Previously applied accounting migrations remain immutable.
const file = 'drizzle/0018_ambitious_tattoo.sql', marker = '-- Comparison storage accounting (0018 snapshot)';
const schema = JSON.parse(await readFile('drizzle/meta/0018_snapshot.json', 'utf8'));
let sql = (await readFile(file, 'utf8')).split(marker)[0].replace(/\s*--> statement-breakpoint\s*$/, '');
let first = true;
const append = statement => { sql += `${first ? '' : '\n--> statement-breakpoint\n'}${statement};\n`; first = false; };
sql += `\n--> statement-breakpoint\n${marker}\n`;
for (const table of ['comparison_batches', 'comparison_runs']) {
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
