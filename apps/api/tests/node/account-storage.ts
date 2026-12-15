import { deserialize, serialize } from 'node:v8';
import type {
  DurableObjectStorage,
  SqlStorage,
  SqlStorageCursor,
  SqlStorageValue,
  SyncKvListOptions,
  SyncKvStorage,
} from '@cloudflare/workers-types';
import { afterMs, onNextTurn, realNow, type Timer } from './real-time.js';
import { Sqlite, type Answer, type SqlRow, type SqlValue } from './sqlite.js';
import { onlyOptions, unsupported } from './unsupported.js';

/** Where an account's key-value entries are, in its own database, so a transaction undone takes them back too. */
const KEYS_TABLE = 'CREATE TABLE IF NOT EXISTS _cf_KV (\n        key TEXT PRIMARY KEY,\n        value BLOB\n      ) WITHOUT ROWID';

const LEFT_BROKEN = 'Durable Object was reset and rolled back to its last known good state because the application left the database in a state where constraints were violated: ';

/** One account's own storage: its SQL database, its key-value entries and its alarm. */
export class AccountStorage {
  #db = new Sqlite();
  #alarm: number | null = null;
  #timer: Timer | null = null;
  #depth = 0;
  /** Whether no statement has reached the database since it was made or emptied. */
  #untouched = true;
  /** Why what was written last could not be kept, until the event that wrote it is told. */
  #broken: Error | null = null;

  /** Told before the first statement ever to reach an empty database, and may fill it (`ready-made-account.ts`). */
  readonly #beforeFirst: (sql: string, storage: AccountStorage) => void;
  readonly #whenDue: () => void;

  constructor(on: { beforeFirst: (sql: string, storage: AccountStorage) => void; whenDue: () => void }) {
    this.#beforeFirst = on.beforeFirst;
    this.#whenDue = on.whenDue;
  }

  // --- what is written in one turn is kept together

  /**
   * Cloudflare keeps everything an object writes in one turn as one transaction,
   * closed before anybody is answered. A row left pointing at nothing is only
   * found then, and takes the whole turn back with it.
   */
  readonly #begin = (): void => {
    if (this.#db.open) return;
    this.#db.transaction('BEGIN');
    onNextTurn(() => this.#keep());
  };

  #keep(): void {
    if (!this.#db.open || this.#depth > 0) return;
    try {
      this.#db.transaction('COMMIT');
    } catch (error) {
      this.#db.transaction('ROLLBACK');
      this.#broken = new Error(`${LEFT_BROKEN}${(error as Error).message}`);
    }
  }

  /** Closes what the event wrote, and throws where it could not be kept. */
  settle(): void {
    this.#db.finishReading();
    this.#keep();
    const broken = this.#broken;
    this.#broken = null;
    if (broken) throw broken;
  }

  /** What an object let go and made again finds: everything it stored, and none of the settings it changed. */
  reopen(): void {
    this.#db.connectAnew();
  }

  readonly transactionSync = <T>(closure: () => T): T => {
    this.#begin();
    const savepoint = `_cf_sync_savepoint_${this.#depth}`;
    const alarm = this.#alarm;
    this.#db.transaction(`SAVEPOINT ${savepoint}`);
    this.#depth += 1;
    try {
      const result = closure();
      this.#db.transaction(`RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      this.#db.transaction(`ROLLBACK TO ${savepoint}`);
      this.#db.transaction(`RELEASE ${savepoint}`);
      this.#arm(alarm);
      throw error;
    } finally {
      this.#depth -= 1;
    }
  };

  // --- the database

  readonly sql: SqlStorage = this.#sqlStorage();

  #sqlStorage(): SqlStorage {
    const size = () => this.#db.sizeInBytes;
    const sql = {
      exec: (query: string, ...values: unknown[]) => {
        if (this.#untouched) {
          this.#untouched = false;
          this.#beforeFirst(query, this);
        }
        return new Cursor(this.#db.run(query, values.map(asAccountValue), this.#begin));
      },
      get databaseSize() {
        return size();
      },
      Cursor: unsupported('SqlStorage.Cursor'),
      Statement: unsupported('SqlStorage.Statement'),
    };
    return sql as unknown as SqlStorage;
  }

  /** Everything the database holds, to open another account from. */
  copy(): Uint8Array {
    this.settle();
    return this.#db.copy();
  }

  /** Replaces the database with a copy of another. */
  become(copy: Uint8Array): void {
    this.#db.become(copy);
  }

  // --- the key-value entries

  readonly kv: SyncKvStorage = {
    get: <T>(key: string) => this.#read(key) as T | undefined,
    put: (key: string, value: unknown) => {
      // Serialised first: what cannot be kept is refused before anything is written.
      const bytes = serialize(value);
      this.#begin();
      this.#db.own(KEYS_TABLE).run();
      this.#db.own('INSERT INTO _cf_KV (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, bytes);
    },
    delete: (key: string) => {
      if (!this.#hasKeys()) return false;
      this.#begin();
      return Number(this.#db.own('DELETE FROM _cf_KV WHERE key = ?').run(key).changes) > 0;
    },
    list: <T>(options?: SyncKvListOptions) => this.#list(options)[Symbol.iterator]() as Iterable<[string, T]>,
  };

  #hasKeys(): boolean {
    return this.#db.own("SELECT 1 FROM sqlite_master WHERE name = '_cf_KV'").get() !== undefined;
  }

  #read(key: string): unknown {
    if (!this.#hasKeys()) return undefined;
    const row = this.#db.own('SELECT value FROM _cf_KV WHERE key = ?').get(key);
    return row && deserialize(row['value'] as Uint8Array);
  }

  #list(options: SyncKvListOptions = {}): [string, unknown][] {
    onlyOptions('SyncKvStorage.list', options, ['prefix']);
    if (!this.#hasKeys()) return [];
    return this.#db
      .own('SELECT key, value FROM _cf_KV ORDER BY key')
      .all()
      .map((row) => [String(row['key']), row['value'] as Uint8Array] as const)
      .filter(([key]) => key.startsWith(options.prefix ?? ''))
      .map(([key, value]) => [key, deserialize(value)]);
  }

  // --- the alarm

  #arm(at: number | null): void {
    this.#alarm = at;
    this.#timer?.cancel();
    this.#timer = at === null ? null : afterMs(at - realNow(), this.#whenDue);
  }

  /** Takes the alarm off, as it going off does. Answers when it was set for. */
  takeAlarm(): number | null {
    const at = this.#alarm;
    this.#arm(null);
    return at;
  }

  // --- the calls that answer later

  readonly getAlarm = async (): Promise<number | null> => this.#alarm;

  readonly setAlarm = async (scheduledTime: number | Date): Promise<void> => {
    if (typeof scheduledTime !== 'number' && !(scheduledTime instanceof Date)) {
      throw new TypeError("Failed to execute 'setAlarm' on 'DurableObjectStorage': parameter 1 is not of type 'date'.");
    }
    const at = Math.trunc(Number(scheduledTime));
    if (Number.isNaN(at)) throw new TypeError('The value cannot be converted because it is not a valid Date.');
    if (at <= 0) throw new TypeError('setAlarm() cannot be called with an alarm time <= 0');
    // One already due goes off now, and says it was set for now.
    this.#arm(Math.max(at, realNow()));
  };

  readonly deleteAlarm = async (): Promise<void> => this.#arm(null);

  readonly deleteAll = async (): Promise<void> => {
    this.settle();
    this.#arm(null);
    this.#db.close();
    this.#db = new Sqlite();
    this.#untouched = true;
  };

  readonly get = async (key: string): Promise<unknown> => {
    if (typeof key !== 'string') unsupported('DurableObjectStorage.get of several keys')();
    return this.#read(key);
  };

  readonly put = async (key: string, value: unknown): Promise<void> => {
    if (typeof key !== 'string') unsupported('DurableObjectStorage.put of several keys')();
    this.kv.put(key, value);
  };

  readonly delete = async (key: string): Promise<boolean> => {
    if (typeof key !== 'string') unsupported('DurableObjectStorage.delete of several keys')();
    return this.kv.delete(key);
  };

  readonly list = unsupported('DurableObjectStorage.list');
  readonly sync = unsupported('DurableObjectStorage.sync');
  readonly transaction = unsupported('DurableObjectStorage.transaction');
  readonly getCurrentBookmark = unsupported('DurableObjectStorage.getCurrentBookmark');
  readonly getBookmarkForTime = unsupported('DurableObjectStorage.getBookmarkForTime');
  readonly onNextSessionRestoreBookmark = unsupported('DurableObjectStorage.onNextSessionRestoreBookmark');

  /** The same object under Cloudflare's own name for it, whose overloads a class cannot state. */
  asCloudflare(): DurableObjectStorage {
    return this as unknown as DurableObjectStorage;
  }
}

/** A value bound to an account's statement. Cloudflare reads whatever is no number, text or bytes as its text, `true` included. */
function asAccountValue(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (typeof value === 'bigint') throw new TypeError('Cannot convert a BigInt value to a number');
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return String(value);
}

const asAccountAnswer = (row: SqlRow): SqlStorageValue[] => row.map((value) => (value instanceof Uint8Array ? new Uint8Array(value).buffer : (value as SqlStorageValue)));

type Row = Record<string, SqlStorageValue>;

/** The rows of one read, handed over as they are asked for. */
class Cursor implements SqlStorageCursor<Row> {
  readonly columnNames: string[];
  /**
   * The rows handed over, not the rows looked at: Node does not count those. A
   * case about what a read costs is only proved on the simulation
   * (`on-cloudflare.ts`).
   */
  rowsRead = 0;
  readonly rowsWritten: number;
  readonly #rows: Iterator<SqlRow>;

  constructor(answer: Answer) {
    this.columnNames = [...answer.columns];
    this.rowsWritten = answer.changes;
    this.#rows = answer.rows;
  }

  #nextRow(): SqlStorageValue[] | undefined {
    const next = this.#rows.next();
    if (next.done) return undefined;
    this.rowsRead += 1;
    return asAccountAnswer(next.value);
  }

  next(): { done?: false; value: Row } | { done: true; value?: never } {
    const row = this.#nextRow();
    if (!row) return { done: true, value: undefined as never };
    return { done: false, value: Object.fromEntries(this.columnNames.map((name, at) => [name, row[at]!])) };
  }

  toArray(): Row[] {
    const all: Row[] = [];
    for (let next = this.next(); !next.done; next = this.next()) all.push(next.value);
    return all;
  }

  one(): Row {
    const first = this.next();
    if (first.done || !this.next().done) {
      throw new Error(`Expected exactly one result from SQL query, but got ${first.done ? 'no' : 'multiple'} results.`);
    }
    return first.value;
  }

  *raw<U extends SqlStorageValue[]>(): Generator<U> {
    for (let row = this.#nextRow(); row; row = this.#nextRow()) yield row as U;
  }

  *[Symbol.iterator](): Generator<Row> {
    for (let next = this.next(); !next.done; next = this.next()) yield next.value;
  }
}
