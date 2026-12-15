import { DatabaseSync, type StatementSync, type SQLInputValue } from 'node:sqlite';
import { statementsOf, type Statement } from './sql-statements.js';

/**
 * SQLite as Cloudflare runs it, which both an account's store and the register
 * are: its limits, what it refuses, and the words it refuses in. Everything here
 * was read off the simulation ("The stand-in does what Cloudflare does",
 * tests/integration/accounts/stand-in.test.ts holds the parts the app leans on).
 */

/** What the app may not exceed. A text's length and a value's are left as they are, since the simulation does not hold them either. */
const LIMITS = {
  column: 100,
  exprDepth: 100,
  compoundSelect: 5,
  functionArg: 127,
  likePatternLength: 50,
  variableNumber: 100,
  triggerDepth: 10,
} as const;

/** The `PRAGMA`s an account may use; every other is refused. */
const ALLOWED_PRAGMAS = new Set([
  'case_sensitive_like',
  'defer_foreign_keys',
  'foreign_key_check',
  'foreign_key_list',
  'foreign_keys',
  'index_info',
  'index_list',
  'index_xinfo',
  'legacy_alter_table',
  'optimize',
  'quick_check',
  'recursive_triggers',
  'table_info',
  'table_list',
  'table_xinfo',
]);

/** Functions Node's SQLite has and Cloudflare's has not, or refuses. */
const REFUSED_FUNCTIONS = /^(sqlite_|load_extension$|soundex$|median$|percentile)/i;

/** A text that could name something `refuses` is about. The rest skips the check, which is asked of every name a statement uses. */
const WORTH_CHECKING = /pragma|attach|detach|_cf_|temp|sqlite_|load_extension|dbstat|soundex|median|percentile/i;

/** SQLite's own codes for what a statement is about to do (sqlite3.h, "Authorizer Action Codes"). */
const ACTION = { createTable: 2, createTempIndex: 3, createTempTable: 4, createTempTrigger: 5, createTempView: 6, pragma: 19, read: 20, attach: 24, detach: 25, createVirtualTable: 29, function: 31 } as const;
const DENY = 1;
const OK = 0;

function refuses(action: number, first: string | null, second: string | null): boolean {
  switch (action) {
    case ACTION.createTempIndex:
    case ACTION.createTempTable:
    case ACTION.createTempTrigger:
    case ACTION.createTempView:
    case ACTION.attach:
    case ACTION.detach:
      return true;
    case ACTION.createTable:
    case ACTION.createVirtualTable:
    case ACTION.read:
      return first?.startsWith('_cf_') === true || first === 'dbstat';
    case ACTION.pragma:
      return !ALLOWED_PRAGMAS.has(first?.toLowerCase() ?? '');
    case ACTION.function:
      return REFUSED_FUNCTIONS.test(second ?? '');
    default:
      return false;
  }
}

const TRANSACTION_VERBS = new Set(['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE']);
const TRANSACTION_REFUSED =
  "To execute a transaction, please use the state.storage.transaction() or state.storage.transactionSync() APIs instead of the SQL BEGIN TRANSACTION or SAVEPOINT statements. The JavaScript API is safer because it will automatically roll back on exceptions, and because it interacts correctly with Durable Objects' automatic atomic write coalescing.";

/** Statements that change what a table holds, so the count of rows they changed is theirs; any other leaves the count of the last one that did. */
const CHANGES_ROWS = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE']);
/**
 * Statements that change no row. Cloudflare opens no transaction for one, which
 * a `PRAGMA` can tell: SQLite ignores `foreign_keys` inside a transaction.
 */
const ONLY_READS = new Set(['SELECT', 'EXPLAIN', 'VALUES', 'PRAGMA']);
const CHANGES_SHAPE = new Set(['CREATE', 'DROP', 'ALTER']);

const CONSTRAINTS: Readonly<Record<number, string>> = {
  275: 'SQLITE_CONSTRAINT_CHECK',
  787: 'SQLITE_CONSTRAINT_FOREIGNKEY',
  1299: 'SQLITE_CONSTRAINT_NOTNULL',
  1555: 'SQLITE_CONSTRAINT_PRIMARYKEY',
  1811: 'SQLITE_CONSTRAINT_TRIGGER',
  2067: 'SQLITE_CONSTRAINT_UNIQUE',
  2579: 'SQLITE_CONSTRAINT_ROWID',
  3091: 'SQLITE_CONSTRAINT_DATATYPE',
};

/**
 * The error as Cloudflare words it. One difference stays: Cloudflare adds where
 * in the text a syntax error is (`at offset 7`), which Node does not tell.
 */
function asCloudflareSays(error: unknown): unknown {
  if (!(error instanceof Error) || !('errcode' in error) || typeof error.errcode !== 'number') return error;
  const code = error.errcode;
  if (code === 23) return new Error('not authorized: SQLITE_AUTH');
  if (code === 6) return new Error(`${error.message}: SQLITE_LOCKED`);
  if ((code & 0xff) !== 19) return new Error(`${error.message}: SQLITE_ERROR`);
  return new Error(`${error.message}: SQLITE_CONSTRAINT${CONSTRAINTS[code] ? ` (extended: ${CONSTRAINTS[code]})` : ''}`);
}

export type SqlValue = string | number | Uint8Array | null;
/** What SQLite hands back: a blob as bytes, which each side turns into its own shape. */
export type SqlRow = unknown[];

/** What one text answered: its columns, and its rows one at a time. */
export interface Answer {
  readonly columns: readonly string[];
  readonly rows: Iterator<SqlRow>;
  /** How many rows it changed. */
  readonly changes: number;
  readonly lastRowId: number;
}

interface Prepared {
  readonly statement: StatementSync;
  readonly columns: readonly string[];
  /** Whether an answer still being read is on it, so the same text asked again needs one of its own. */
  reading: boolean;
}

export class Sqlite {
  #db: DatabaseSync;
  readonly #prepared = new Map<string, Prepared>();
  /** Answers somebody has begun to read and not finished, each as the way to read the rest of it into memory. */
  readonly #unfinished = new Set<() => void>();

  constructor(copyOf?: Uint8Array) {
    this.#db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true, limits: LIMITS });
    if (copyOf) this.#db.deserialize(copyOf);
    this.connectAnew();
  }

  /** Puts back every setting a `PRAGMA` may have changed, as a new connection to the same database starts with. */
  connectAnew(): void {
    // `recursive_triggers` is on in Node's build of SQLite and off in Cloudflare's.
    this.#db.exec('PRAGMA recursive_triggers = OFF; PRAGMA foreign_keys = ON; PRAGMA case_sensitive_like = OFF; PRAGMA legacy_alter_table = OFF');
  }

  /**
   * Runs every statement of `text`, the values going to the last, and answers
   * for that one. `beforeWriting` is told before a statement that could write.
   */
  run(text: string, values: readonly SqlValue[], beforeWriting: () => void = () => {}): Answer {
    const statements = statementsOf(text);
    const last = statements.at(-1);
    if (!last || statements.some((one) => one.verb === '')) throw new Error('SQL code did not contain a statement.');
    for (const statement of statements) {
      if (TRANSACTION_VERBS.has(statement.verb)) throw new Error(TRANSACTION_REFUSED);
    }
    for (const statement of statements.slice(0, -1)) {
      if (statement.parameters > 0) {
        throw new Error('When executing multiple SQL statements in a single call, only the last statement can have parameters.');
      }
      if (!ONLY_READS.has(statement.verb)) beforeWriting();
      this.#runOne(statement, []);
    }
    // Compiled before the count is checked, so a text that is wrong in itself says that first.
    if (!ONLY_READS.has(last.verb)) beforeWriting();
    return this.#runOne(last, values);
  }

  #runOne(statement: Statement, values: readonly SqlValue[]): Answer {
    try {
      const prepared = this.#prepare(statement);
      if (values.length !== statement.parameters) throw new Error('Wrong number of parameter bindings for SQL query.');
      const { statement: compiled, columns } = prepared;
      const bound = values as SQLInputValue[];
      if (columns.length === 0) {
        const { changes, lastInsertRowid } = compiled.run(...bound);
        return { columns, rows: [][Symbol.iterator](), changes: CHANGES_ROWS.has(statement.verb) ? Number(changes) : 0, lastRowId: Number(lastInsertRowid) };
      }
      const rows = compiled.iterate(...bound) as unknown as Iterator<SqlRow>;
      if (!ONLY_READS.has(statement.verb)) {
        // A write that also answers is run to its end at once: left half read, it would hold the transaction open.
        const all: SqlRow[] = [];
        for (let next = rows.next(); !next.done; next = rows.next()) all.push(next.value);
        return { columns, rows: all[Symbol.iterator](), changes: CHANGES_ROWS.has(statement.verb) ? all.length : 0, lastRowId: this.lastRowId() };
      }
      return { columns, rows: this.#reading(prepared, rows), changes: 0, lastRowId: 0 };
    } catch (error) {
      throw asCloudflareSays(error);
    } finally {
      if (CHANGES_SHAPE.has(statement.verb)) this.#prepared.clear();
    }
  }

  /**
   * Reads every unfinished answer to its end, into memory, so it holds no table.
   * While one does, dropping that table is refused, here and on Cloudflare.
   */
  finishReading(): void {
    for (const finish of this.#unfinished) finish();
    this.#unfinished.clear();
  }

  /** The rows of a read, the first of them looked up now, as Cloudflare does, so a failing read fails where it is asked. */
  #reading(prepared: Prepared, rows: Iterator<SqlRow>): Iterator<SqlRow> {
    prepared.reading = true;
    const ahead: IteratorResult<SqlRow>[] = [];
    const step = (): IteratorResult<SqlRow> => {
      let next: IteratorResult<SqlRow> | undefined;
      try {
        next = rows.next();
        return next;
      } catch (error) {
        throw asCloudflareSays(error);
      } finally {
        if (!next || next.done) {
          prepared.reading = false;
          this.#unfinished.delete(finish);
        }
      }
    };
    const finish = () => {
      while (prepared.reading) ahead.push(step());
    };
    this.#unfinished.add(finish);
    ahead.push(step());
    return { next: () => ahead.shift() ?? step() };
  }

  #prepare({ sql }: Statement): Prepared {
    const known = this.#prepared.get(sql);
    if (known && !known.reading) return known;
    const checked = WORTH_CHECKING.test(sql);
    if (checked) this.#db.setAuthorizer((action, first, second) => (refuses(action, first, second) ? DENY : OK));
    try {
      const statement = this.#db.prepare(sql);
      statement.setReturnArrays(true);
      const prepared: Prepared = { statement, columns: statement.columns().map((column) => column.name), reading: false };
      if (!known) this.#prepared.set(sql, prepared);
      return prepared;
    } finally {
      if (checked) this.#db.setAuthorizer(null);
    }
  }

  lastRowId(): number {
    return Number(this.own('SELECT last_insert_rowid() AS id').get()?.['id'] ?? 0);
  }

  /** A statement of the stand-in's own, held to none of the above. */
  own(sql: string): StatementSync {
    return this.#db.prepare(sql);
  }

  /** Begins, keeps or undoes a transaction, or a part of one by name. */
  transaction(step: string): void {
    try {
      this.#db.exec(step);
    } catch (error) {
      throw asCloudflareSays(error);
    } finally {
      // What is undone may be a change of shape.
      if (step.startsWith('ROLLBACK')) this.#prepared.clear();
    }
  }

  /** Whether a transaction is open. */
  get open(): boolean {
    return this.#db.isTransaction;
  }

  get sizeInBytes(): number {
    return Number(this.own('SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size').get()?.['bytes'] ?? 0);
  }

  /** The whole database as bytes, to open another from. */
  copy(): Uint8Array {
    return this.#db.serialize();
  }

  /** Replaces everything it holds with `copy`. */
  become(copy: Uint8Array): void {
    this.finishReading();
    this.#prepared.clear();
    this.#db.deserialize(copy);
  }

  close(): void {
    this.finishReading();
    this.#prepared.clear();
    this.#db.close();
  }
}
