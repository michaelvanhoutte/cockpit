import type { D1Database, D1PreparedStatement, D1Result } from '@cloudflare/workers-types';
import { nextTurn } from './real-time.js';
import { Sqlite, type Answer, type SqlRow, type SqlValue } from './sqlite.js';
import { statementsOf } from './sql-statements.js';
import { onlyOptions, unsupported } from './unsupported.js';

/** An error the register answers with: its own prefix, and the bare message as the cause. */
function registerError(prefix: 'D1_ERROR' | 'D1_TYPE_ERROR' | 'D1_COLUMN_NOTFOUND', message: string, shown = message): Error {
  return new Error(`${prefix}: ${shown}`, { cause: new Error(message) });
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A value bound to the register's statement, which takes fewer kinds than an account's and refuses the rest. */
function asRegisterValue(value: unknown): SqlValue {
  if (value === null || typeof value === 'string') return value;
  // Sent as JSON, which has no way to write NaN or Infinity.
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  if (Array.isArray(value) && value.every((one) => typeof one === 'number')) return Uint8Array.from(value);
  throw registerError('D1_TYPE_ERROR', `Type '${typeof value}' not supported for value '${String(value)}'`);
}

/** A blob comes back from the register as a list of numbers. */
const asRegisterAnswer = (row: SqlRow): unknown[] => row.map((value) => (value instanceof Uint8Array ? [...value] : value));

function everyRow(answer: Answer): unknown[][] {
  const rows: unknown[][] = [];
  for (let next = answer.rows.next(); !next.done; next = answer.rows.next()) rows.push(asRegisterAnswer(next.value));
  return rows;
}

interface Ran {
  readonly answer: Answer;
  readonly rows: unknown[][];
}

/** One statement, with the values bound to it. */
class RegisterStatement {
  readonly #db: Sqlite;
  readonly #sql: string;
  readonly #values: readonly SqlValue[];

  constructor(db: Sqlite, sql: string, values: readonly SqlValue[] = []) {
    this.#db = db;
    this.#sql = sql;
    this.#values = values;
  }

  bind(...values: unknown[]): RegisterStatement {
    return new RegisterStatement(this.#db, this.#sql, values.map(asRegisterValue));
  }

  /** Runs it where it stands, inside the transaction the caller holds open. */
  runNow(): Ran {
    try {
      if (statementsOf(this.#sql).length === 0) throw new Error('No SQL statements detected.');
      const answer = this.#db.run(this.#sql, this.#values);
      return { answer, rows: everyRow(answer) };
    } catch (error) {
      throw registerError('D1_ERROR', messageOf(error));
    }
  }

  async #run(): Promise<Ran> {
    await nextTurn();
    return inOneTransaction(this.#db, () => this.runNow());
  }

  async all(): Promise<D1Result> {
    return asResult(this.#db, await this.#run());
  }

  async run(): Promise<D1Result> {
    return this.all();
  }

  async first(column?: string): Promise<unknown> {
    const { results } = await this.all();
    const row = results[0] as Record<string, unknown> | undefined;
    if (!row) return null;
    if (column === undefined) return row;
    if (!(column in row)) throw registerError('D1_COLUMN_NOTFOUND', 'Column not found', `Column not found (${column})`);
    return row[column];
  }

  async raw(options?: { columnNames?: boolean }): Promise<unknown[][]> {
    onlyOptions('D1PreparedStatement.raw', options, ['columnNames']);
    const { answer, rows } = await this.#run();
    return options?.columnNames ? [[...answer.columns], ...rows] : rows;
  }
}

function asResult(db: Sqlite, { answer, rows }: Ran): D1Result {
  const results = rows.map((row) => Object.fromEntries(answer.columns.map((name, at) => [name, row[at]])));
  const meta = {
    duration: 0,
    changes: answer.changes,
    last_row_id: db.lastRowId(),
    changed_db: answer.changes > 0,
    size_after: db.sizeInBytes,
    // Cloudflare counts the rows it looked at and every index it wrote, which Node does not.
    rows_read: rows.length,
    rows_written: answer.changes,
  };
  return { success: true, meta, results } as unknown as D1Result;
}

/** All of it or none of it: what Cloudflare does for one call, a batch of statements included. */
function inOneTransaction<T>(db: Sqlite, work: () => T): T {
  db.transaction('BEGIN');
  try {
    const result = work();
    db.transaction('COMMIT');
    return result;
  } catch (error) {
    if (db.open) db.transaction('ROLLBACK');
    throw error;
  }
}

/** The register: one SQL database shared by every account, reached over the network. */
export function register(): D1Database {
  const db = new Sqlite();
  // Cloudflare's own table, which anything listing the register's tables meets.
  db.own('CREATE TABLE _cf_METADATA (key INTEGER PRIMARY KEY, value BLOB)').run();
  const database = {
    prepare: (sql: string) => new RegisterStatement(db, sql),
    batch: async (statements: RegisterStatement[]): Promise<D1Result[]> => {
      await nextTurn();
      if (statements.length === 0) throw registerError('D1_ERROR', 'No SQL statements detected.');
      return inOneTransaction(db, () => statements.map((statement) => asResult(db, statement.runNow())));
    },
    exec: unsupported('D1Database.exec'),
    withSession: unsupported('D1Database.withSession'),
    dump: unsupported('D1Database.dump'),
  };
  return database as unknown as D1Database;
}

/** One migration as `readD1Migrations` hands it over. */
interface Migration {
  readonly name: string;
  readonly queries: readonly string[];
}

/** Brings the register up to date, each migration and the record of it in one batch, skipping those it has had. */
export async function applyD1Migrations(db: D1Database, migrations: readonly Migration[]): Promise<void> {
  await db
    .prepare('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)')
    .run();
  const { results } = await db.prepare('SELECT name FROM d1_migrations').all<{ name: string }>();
  const applied = new Set(results.map((row) => row.name));
  for (const migration of migrations) {
    if (applied.has(migration.name)) continue;
    const statements: D1PreparedStatement[] = migration.queries.map((query) => db.prepare(query));
    await db.batch([...statements, db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(migration.name)]);
  }
}
