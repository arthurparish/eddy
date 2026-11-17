import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';

const ledger = 'eddy_migration_recovery';
const canonical = sql => sql.trim().replace(/;$/, '').replace(/\s+/g, ' ');

// Operator-only, with writers stopped. Never called by the Worker or deployment build.
// This ledger does not replace or reconcile the inaccessible Sites migration ledger.
export async function recoverSitesMigrations(db, completedThrough, directory = 'drizzle') {
  assert.ok([6, 9].includes(completedThrough), 'Recovery requires a verified 0006 or 0009 prefix.');
  const journal = JSON.parse(await readFile(path.join(directory, 'meta/_journal.json'), 'utf8'));
  const migrations = readMigrationFiles({ migrationsFolder: directory });
  assert.equal(journal.entries.at(-1).tag, '0015_reclamation_holders');
  const prefixHash = createHash('sha256').update(migrations.slice(0, completedThrough + 1).map(m => m.hash).join('')).digest('hex');
  const exists = await db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?').bind('table', ledger).first();
  if (exists) {
    assert.deepEqual(await db.prepare(`SELECT name, hash FROM ${ledger} WHERE name LIKE 'baseline_%'`).all().then(r => r.results), [{ name: `baseline_${completedThrough}`, hash: prefixHash }], 'Recovery baseline/history changed.');
  } else {
    const snapshot = async head => JSON.parse(await readFile(path.join(directory, `meta/${String(head).padStart(4, '0')}_snapshot.json`), 'utf8'));
    const base = await snapshot(completedThrough), allowed = await snapshot(completedThrough === 9 ? 10 : 6);
    const names = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()).results.map(r => r.name);
    assert.ok(names.every(name => allowed.tables[name] || ['_cf_METADATA', 'local_migrations'].includes(name)), 'Unknown schema: reconcile it before recovery.');
    for (const table of Object.values(allowed.tables)) {
      const columns = (await db.prepare(`PRAGMA table_info(${table.name})`).all()).results;
      if (!columns.length) { assert.ok(!base.tables[table.name], `Missing prefix table ${table.name}`); continue; }
      for (const column of columns) {
        const expected = table.columns[column.name];
        assert.ok(expected, `Unknown column ${table.name}.${column.name}`);
        assert.equal(column.type.toLowerCase(), expected.type);
        assert.equal(!!column.notnull, expected.notNull);
        assert.equal(column.dflt_value, expected.default === undefined ? null : String(expected.default));
      }
      for (const name of Object.keys(base.tables[table.name]?.columns ?? {})) assert.ok(columns.some(c => c.name === name), `Missing prefix column ${table.name}.${name}`);
      for (const index of Object.values(base.tables[table.name]?.indexes ?? {})) assert.ok(await db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?").bind(index.name).first(), `Missing prefix index ${index.name}`);
    }
    await db.batch([
      db.prepare(`CREATE TABLE ${ledger} (name TEXT PRIMARY KEY, hash TEXT NOT NULL)`),
      db.prepare(`INSERT INTO ${ledger} (name, hash) VALUES (?, ?)`).bind(`baseline_${completedThrough}`, prefixHash),
    ]);
  }
  const recordedMigrations = (await db.prepare(`SELECT name, hash FROM ${ledger} WHERE name NOT LIKE 'baseline_%' ORDER BY name`).all()).results;
  assert.deepEqual(recordedMigrations, recordedMigrations.map((_, offset) => ({ name: journal.entries[completedThrough + 1 + offset]?.tag, hash: migrations[completedThrough + 1 + offset]?.hash })), 'Recovery ledger is not a contiguous, unchanged migration prefix.');
  const applied = [];
  for (let i = completedThrough + 1; i < migrations.length; i++) {
    const migration = migrations[i], name = journal.entries[i].tag;
    const recorded = await db.prepare(`SELECT hash FROM ${ledger} WHERE name = ?`).bind(name).first();
    if (recorded) { assert.equal(recorded.hash, migration.hash, `Changed recovery migration ${name}`); continue; }
    const statements = [];
    for (const raw of migration.sql) {
      const sql = raw.trim();
      if (!sql) continue;
      if (i === 10) {
        // Complete uncertain 0010 effects without replaying 0007's C/W backfill.
        const add = sql.match(/^ALTER TABLE `(\w+)` ADD `(\w+)` /);
        if (add && (await db.prepare(`PRAGMA table_info(${add[1]})`).all()).results.some(c => c.name === add[2])) continue;
        const create = sql.match(/^CREATE (TABLE|VIEW|INDEX) `?(\w+)`? /);
        if (create) {
          const current = await db.prepare('SELECT sql FROM sqlite_master WHERE type = ? AND name = ?').bind(create[1].toLowerCase(), create[2]).first();
          if (current) { assert.equal(canonical(current.sql), canonical(sql), `Conflicting schema ${create[2]}`); continue; }
        }
        if (sql.startsWith('INSERT INTO store_maintenance ')) {
          statements.push(db.prepare(sql.replace('INSERT INTO', 'INSERT OR IGNORE INTO')));
          continue;
        }
      }
      statements.push(db.prepare(sql));
    }
    // Each full view/trigger is one prepare(); effects and recovery fence commit together.
    await db.batch([...statements, db.prepare(`INSERT INTO ${ledger} (name, hash) VALUES (?, ?)`).bind(name, migration.hash)]);
    applied.push(name);
  }
  return applied;
}
