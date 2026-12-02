// Splits Eddy's SQLite store into one unit per project plus one shared unit, and rebuilds a store from such units.
// Each unit records the migrations its rows were written under, so units saved by different page versions load
// correctly: rows enter the store at their own schema level and later migrations transform them as usual.
import type { SqlDatabase } from '../platform/d1';

type Value = string | number | null | Uint8Array;
type Stored = string | number | null | { $b: string };
export type Unit = { format: 'eddy-store-unit'; formatVersion: 1; unit: string; migrations: string[]; tables: Record<string, { columns: string[]; rows: Stored[][] }> };
export type Migration = { tag: string; sql: string };
export const SHARED = 'shared';

/** Tables whose rows belong to the project in the named column. */
const byProject: Record<string, string> = {
  projects: 'id', revisions: 'project_id', assets: 'project_id', composition_sessions: 'project_id', asset_transfers: 'project_id',
  project_deletions: 'project_id', deleted_session_requests: 'project_id', benchmark_runs: 'project_id', benchmark_deletions: 'project_id', comparison_runs: 'project_id',
};
/** Tables whose rows belong to the project of the session in session_id. */
const bySession = new Set(['source_snapshots', 'composition_builds', 'session_events', 'session_summaries', 'browser_operations']);
/** Store-wide tables. Any table not named here or above fails the check, so a new migration must place it. */
export const sharedTables = new Set(['benchmark_campaigns', 'comparison_batches', 'owner_preferences', 'storage_limits', 'store_generation', 'store_maintenance']);
// storage_usage is per project for scope 'project' and shared otherwise. Bookkeeping tables are rebuilt, never stored.
const derived = new Set(['local_migrations', 'sqlite_sequence']);

const b64 = (bytes: Uint8Array) => { let text = ''; for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(text); };
const unb64 = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const store = (value: Value): Stored => value instanceof Uint8Array ? { $b: b64(value) } : value;
const restore = (value: Stored): Value => value !== null && typeof value === 'object' ? unb64(value.$b) : value;
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const rows = (db: SqlDatabase, sql: string) => db.exec(sql)[0] ?? { columns: [] as string[], values: [] as Value[][] };

export function tables(db: SqlDatabase) { return rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").values.map(r => String(r[0])); }
export function unplaced(db: SqlDatabase) { return tables(db).filter(t => !(t in byProject) && !bySession.has(t) && !sharedTables.has(t) && !derived.has(t) && t !== 'storage_usage'); }
export function appliedMigrations(db: SqlDatabase) { return rows(db, 'SELECT name FROM local_migrations').values.map(r => String(r[0])); }

const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
/** Rows of `table` that can belong to the given units, as a WHERE clause (the full partition then assigns them). */
function within(table: string, only: Set<string>) {
  const ids = [...only].filter(id => id !== SHARED).map(literal).join(',') || 'NULL', shared = only.has(SHARED);
  if (table in byProject) { const column = quote(byProject[table]); return `${column} IN (${ids})${shared ? ` OR ${column} IS NULL OR ${column} = ''` : ''}`; }
  if (bySession.has(table)) return `session_id IN (SELECT id FROM composition_sessions WHERE project_id IN (${ids}))${shared ? ' OR session_id IS NULL OR session_id NOT IN (SELECT id FROM composition_sessions)' : ''}`;
  if (table === 'storage_usage') return `(scope = 'project' AND id IN (${ids}))${shared ? " OR scope <> 'project' OR scope IS NULL OR id IS NULL OR id = ''" : ''}`;
  return shared ? '1' : '0';
}

/** The unit a stored row belongs to (by table and rowid), or undefined when the row is gone. */
export function unitOf(db: SqlDatabase, table: string, rowid: number): string | undefined {
  if (derived.has(table)) return SHARED;
  const one = (sql: string) => { const result = db.exec(sql)[0]; return result ? result.values[0] : undefined; };
  const id = (value: Value | undefined) => typeof value === 'string' && value ? value : SHARED;
  const where = `rowid = ${Math.trunc(rowid)}`;
  if (table in byProject) { const row = one(`SELECT ${quote(byProject[table])} FROM ${quote(table)} WHERE ${where}`); return row && id(row[0]); }
  if (bySession.has(table)) { const row = one(`SELECT (SELECT project_id FROM composition_sessions WHERE id = t.session_id) FROM ${quote(table)} t WHERE ${where}`); return row && id(row[0]); }
  if (table === 'storage_usage') { const row = one(`SELECT scope, id FROM storage_usage WHERE ${where}`); return row && (row[0] === 'project' ? id(row[1]) : SHARED); }
  return SHARED;
}

/** Every unit in the store, keyed by project id or SHARED. Rows whose project cannot be found are shared. With `only`,
 *  just those units, each exactly as the full partition would make it. */
export function partition(db: SqlDatabase, only?: Set<string>): Map<string, Unit> {
  const missing = unplaced(db); if (missing.length) throw new Error(`Storage does not know where to keep table(s) ${missing.join(', ')}.`);
  const migrations = appliedMigrations(db), units = new Map<string, Unit>();
  const unit = (id: string) => { let u = units.get(id); if (!u) units.set(id, u = { format: 'eddy-store-unit', formatVersion: 1, unit: id, migrations, tables: {} }); return u; };
  const sessions = new Map(rows(db, `SELECT id, project_id FROM composition_sessions${only ? ` WHERE ${within('composition_sessions', only)} OR id IN (SELECT session_id FROM (${[...bySession].map(t => `SELECT session_id FROM ${quote(t)} WHERE ${within(t, only)}`).join(' UNION ')}))` : ''}`).values.map(r => [String(r[0]), String(r[1])]));
  for (const id of rows(db, `SELECT id FROM projects${only ? ` WHERE id IN (${[...only].map(literal).join(',')})` : ''}`).values.map(r => String(r[0]))) unit(id);
  for (const table of tables(db)) {
    if (derived.has(table)) continue;
    const { columns, values } = rows(db, `SELECT * FROM ${quote(table)}${only ? ` WHERE ${within(table, only)}` : ''} ORDER BY rowid`);
    const at = (name: string) => columns.indexOf(name);
    const owner = table in byProject ? (r: Value[]) => r[at(byProject[table])]
      : bySession.has(table) ? (r: Value[]) => sessions.get(String(r[at('session_id')])) ?? null
      : table === 'storage_usage' ? (r: Value[]) => r[at('scope')] === 'project' ? r[at('id')] : null
      : () => null;
    for (const row of values) {
      const id = owner(row), target = unit(typeof id === 'string' && id ? id : SHARED);
      (target.tables[table] ??= { columns, rows: [] }).rows.push(row.map(store));
    }
  }
  if (!only || only.has(SHARED)) unit(SHARED);
  if (only) for (const id of [...units.keys()]) if (!only.has(id)) units.delete(id);
  return units;
}

/** Stable text of a unit, for change detection and saving. */
export const serialize = (unit: Unit) => JSON.stringify(unit);

function runMigration(db: SqlDatabase, migration: Migration) {
  db.run('BEGIN IMMEDIATE');
  try {
    for (const statement of migration.sql.split('--> statement-breakpoint').map(part => part.trim()).filter(Boolean)) db.run(statement);
    const s = db.prepare('INSERT INTO local_migrations (name) VALUES (?)'); s.bind([migration.tag]); s.step(); s.free();
    db.run('COMMIT');
  } catch (error) { try { db.run('ROLLBACK'); } catch { /* already ended */ } throw error; }
}
function insert(db: SqlDatabase, units: Unit[]) {
  if (!units.length) return;
  // Rows are restored exactly as saved: accounting and fence triggers must not fire again.
  const triggers = rows(db, "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY rowid").values.map(r => [String(r[0]), String(r[1])]);
  db.run('PRAGMA foreign_keys = OFF'); db.run('BEGIN IMMEDIATE');
  try {
    for (const [name] of triggers) db.run(`DROP TRIGGER ${quote(name)}`);
    for (const unit of units) for (const [table, { columns, rows: list }] of Object.entries(unit.tables)) {
      if (!tables(db).includes(table)) throw new Error(`Saved ${unit.unit === SHARED ? 'shared data' : 'project ' + unit.unit} has table ${table}, which this Eddy does not know.`);
      // Migrations seed some store-wide rows; the saved rows replace them.
      if (unit.unit === SHARED && sharedTables.has(table)) db.run(`DELETE FROM ${quote(table)}`);
      if (unit.unit === SHARED && table === 'storage_usage') db.run("DELETE FROM storage_usage WHERE scope <> 'project'");
      const statement = db.prepare(`INSERT INTO ${quote(table)} (${columns.map(quote).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
      try { for (const row of list) { statement.bind(row.map(restore)); statement.step(); } } finally { statement.free(); }
    }
    for (const [, sql] of triggers) db.run(sql);
    db.run('COMMIT');
  } catch (error) { try { db.run('ROLLBACK'); } catch { /* already ended */ } throw error; }
  finally { db.run('PRAGMA foreign_keys = ON'); }
}

/**
 * Fills an empty database from units. Units enter at the schema level they were saved under, then the remaining
 * migrations run. Throws when a unit was saved by a newer Eddy (a migration this page does not have).
 */
export function assemble(db: SqlDatabase, units: Unit[], migrations: Migration[]) {
  const known = migrations.map(m => m.tag);
  for (const unit of units) {
    if (unit.format !== 'eddy-store-unit' || unit.formatVersion !== 1) throw new Error(`Saved unit ${unit.unit} has an unknown format.`);
    if (unit.migrations.some((tag, i) => known[i] !== tag)) throw new Error(`Saved ${unit.unit === SHARED ? 'shared data' : 'project ' + unit.unit} was written by a newer or different Eddy. Reload to get the current version.`);
  }
  db.run('CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)');
  for (let level = 0; level <= migrations.length; level++) {
    insert(db, units.filter(u => u.migrations.length === level));
    if (level < migrations.length) runMigration(db, migrations[level]);
  }
  const broken = rows(db, 'PRAGMA foreign_key_check').values;
  if (broken.length) throw new Error(`Saved projects do not fit together (${broken.length} broken reference(s), first in ${broken[0][0]}).`);
}

export const titleOf = (unit: Unit) => {
  const table = unit.tables.projects; if (!table) return null;
  const value = table.rows[0]?.[table.columns.indexOf('title')]; return typeof value === 'string' ? value : null;
};
