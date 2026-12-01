// Cloudflare D1's statement API over an in-process SQLite (sql.js). Every call runs synchronously inside one
// turn, so a batch is atomic exactly as D1's is. Semantics are judged by Eddy's own store/session/executor checks.
type Value = string | number | null | Uint8Array;
export type SqlDatabase = {
  prepare(sql: string): { bind(values: Value[]): boolean; step(): boolean; get(): Value[]; getColumnNames(): string[]; free(): boolean };
  exec(sql: string): { columns: string[]; values: Value[][] }[];
  run(sql: string): unknown;
  export(): Uint8Array;
  close(): void;
};

const encode = (value: unknown): Value => {
  if (value === null || typeof value === 'string') return value;
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new Error(`D1_TYPE_ERROR: Type '${typeof value}' not supported for value '${String(value)}'`);
};
// D1 returns blobs as plain byte arrays.
const decode = (value: Value) => value instanceof Uint8Array ? [...value] : value;

export class SqlD1 {
  /** Called after any statement that may have written. */
  onWrite: () => void = () => {};
  constructor(public sql: SqlDatabase) { sql.run('PRAGMA foreign_keys = ON'); }
  replace(sql: SqlDatabase) { this.sql = sql; sql.run('PRAGMA foreign_keys = ON'); }
  private total() { return Number(this.sql.exec('SELECT total_changes()')[0].values[0][0]); }
  execute(text: string, params: Value[]) {
    const before = this.total(), started = performance.now();
    const statement = this.sql.prepare(text);
    try {
      statement.bind(params);
      const rows: Value[][] = [];
      while (statement.step()) rows.push(statement.get());
      const columns = statement.getColumnNames(), changes = this.total() - before;
      if (changes) this.onWrite();
      return { columns, rows, meta: { changes, duration: performance.now() - started, changed_db: changes > 0, last_row_id: 0, rows_read: rows.length, rows_written: changes, size_after: 0 } };
    } catch (error) { throw new Error(`D1_ERROR: ${error instanceof Error ? error.message : String(error)}: SQLITE_ERROR`); }
    finally { statement.free(); }
  }
  transaction<T>(task: () => T): T {
    // Migrations use PRAGMA defer_foreign_keys, which applies inside the transaction as it does on D1.
    this.sql.run('BEGIN IMMEDIATE');
    try { const result = task(); this.sql.run('COMMIT'); return result; }
    catch (error) { try { this.sql.run('ROLLBACK'); } catch { /* A RAISE(ROLLBACK) already ended it. */ } throw error; }
  }
  prepare(text: string) { return new SqlStatement(this, text, []); }
  async batch(statements: SqlStatement[]) {
    return this.transaction(() => statements.map(statement => statement.perform()));
  }
  async exec(text: string) {
    let count = 0;
    for (const line of text.split('\n').map(part => part.trim()).filter(Boolean)) { this.sql.run(line); count++; }
    this.onWrite();
    return { count, duration: 0 };
  }
  withSession() { return this; }
}

export class SqlStatement {
  constructor(private db: SqlD1, private text: string, private params: Value[]) {}
  bind(...values: unknown[]) { return new SqlStatement(this.db, this.text, values.map(encode)); }
  perform() {
    const { columns, rows, meta } = this.db.execute(this.text, this.params);
    return { success: true as const, meta, results: rows.map(row => Object.fromEntries(columns.map((column, index) => [column, decode(row[index])]))) };
  }
  async all() { return this.perform(); }
  async run() { return this.perform(); }
  async first(column?: string) {
    const row = this.perform().results[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    if (column === undefined) return row;
    if (!(column in row)) throw new Error('D1_COLUMN_NOTFOUND: Column not found');
    return row[column];
  }
  async raw(options?: { columnNames?: boolean }) {
    const { columns, rows } = this.db.execute(this.text, this.params);
    const values = rows.map(row => row.map(decode));
    return options?.columnNames ? [columns, ...values] : values;
  }
}

/** Applies Eddy's migration chain with the same bookkeeping as scripts/sites-runtime.mjs. */
export function migrate(db: SqlD1, migrations: { tag: string; sql: string }[]) {
  db.sql.run('CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)');
  for (const { tag, sql } of migrations) {
    if (db.execute('SELECT name FROM local_migrations WHERE name = ?', [tag]).rows.length) continue;
    db.transaction(() => {
      for (const statement of sql.split('--> statement-breakpoint').map(part => part.trim()).filter(Boolean)) db.execute(statement, []);
      db.execute('INSERT INTO local_migrations (name) VALUES (?)', [tag]);
    });
  }
}
