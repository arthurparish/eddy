import assert from 'node:assert/strict';
import { cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Build representation only: preserve canonical SQL, snapshots and journal in source.
export async function packageDeploymentMigrations(source, target, schema = { tables: {} }) {
  await cp(source, target, { recursive: true });
  const journal = JSON.parse(await readFile(path.join(source, 'meta/_journal.json'), 'utf8'));
  const present = (table, column) => schema.tables[table]?.includes(column);
  const hasHeads = present('projects', 'committed_revision') && present('projects', 'working_revision');
  const completedAccounting = present('store_maintenance', 'reclamation_holders');
  assert.ok(!schema.tables.storage_usage || completedAccounting, 'Partial accounting migration requires reconciliation before packaging.');
  const changes = [];
  for (const entry of journal.entries.filter(e => e.idx >= 7)) {
    const file = path.join(source, entry.tag + '.sql');
    const statements = (await readFile(file, 'utf8')).split('--> statement-breakpoint').map(raw => {
      // A whole view/trigger must be one D1 exec line; internal semicolons stay intact.
      let sql = raw.split(/\r?\n/).filter(line => !/^\s*--/.test(line)).map(line => line.trim()).join(' ').trim();
      if (!sql) return null;
      const add = sql.match(/^ALTER TABLE `?(\w+)`? ADD (?:COLUMN )?`?(\w+)`? /);
      if (add && present(add[1], add[2])) { changes.push(`${entry.tag}: retain ${add[1]}.${add[2]}`); return 'SELECT 1;'; }
      if (entry.idx === 7 && hasHeads && /^UPDATE /.test(sql)) return 'SELECT 1;';
      if (entry.idx === 13 && completedAccounting && /^INSERT INTO /.test(sql)) return 'SELECT 1;';
      sql = sql.replace(/^CREATE (TABLE|VIEW|TRIGGER|(?:UNIQUE )?INDEX) (?!IF NOT EXISTS)/, 'CREATE $1 IF NOT EXISTS ');
      sql = sql.replace(/^DROP TRIGGER (?!IF EXISTS)/, 'DROP TRIGGER IF EXISTS ');
      if (entry.idx === 10) sql = sql.replace(/^INSERT INTO store_maintenance /, 'INSERT OR IGNORE INTO store_maintenance ');
      return sql;
    }).filter(Boolean);
    await writeFile(path.join(target, entry.tag + '.sql'), statements.join('\n--> statement-breakpoint\n') + '\n');
  }
  return changes;
}
