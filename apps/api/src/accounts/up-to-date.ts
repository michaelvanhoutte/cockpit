/**
 * Bringing one account's store up to date: a list of changes, a record of
 * which have already run, and an executor that applies one of them.
 *
 * The executor is injected, which is what makes the deciding part pure - it
 * has no storage, no clock and no Durable Object in it, so every branch below
 * is provable at L1 (apps/api/tests/unit/accounts/up-to-date.test.ts).
 *
 * **Why this is not `drizzle-orm/durable-sqlite/migrator`.** That migrator
 * wraps the whole run in one transaction and, when a statement fails, calls
 * `tx.rollback()` - which throws `TransactionRollbackError: Rollback` and
 * *replaces* the real error. The account storage decision measured exactly
 * that (see [account-storage-options.md](../../../../docs/account-storage-options.md),
 * "A migration that cannot apply"): the SQL error reaches neither the response
 * nor the logs, so the first schema change that goes wrong in production says
 * only "Rollback" while every account fails one at a time as it wakes. Saying
 * which change failed and why is the whole reason this file exists.
 */

/** One SQL statement of a change, with any values it binds. */
export interface Statement {
  readonly sql: string;
  readonly params?: readonly unknown[];
  /**
   * That a restore replaying this change over a backup's older shape skips the
   * statement where it fails (`runStep`'s `replaying`), because a column or
   * table it names may not exist yet at that shape. Only the guest demo seed
   * sets it, on what it writes into tables and columns added after it was
   * first written: a replay's rows are emptied straight after, so nothing is
   * lost, and every other way a change is applied still fails loudly.
   */
  readonly replayTolerant?: true;
}

/**
 * A table built again to a new definition, with every row pointing at it kept:
 * `rebuildTable` (rebuild.ts) is what runs it, and says how.
 */
export interface TableRebuild {
  /** The table rebuilt, under the same name. */
  readonly table: string;
  /**
   * Everything between the parentheses of its `CREATE TABLE`: columns, keys
   * and rules. Always STRICT. Its indexes are carried over as they are.
   */
  readonly definition: string;
  /**
   * Which of its rows are carried, as a condition on the table as it was;
   * every row where absent. A row left out that another table still names
   * makes the rebuild refuse.
   */
  readonly keep?: string;
  /**
   * Columns of the table as it was that the new definition leaves out on
   * purpose, and whose values go with them. Any other column missing from the
   * definition makes the rebuild refuse, so a column is never lost by
   * omission.
   */
  readonly drops?: readonly string[];
}

/**
 * A column dropped where the table still has it, and nothing done where it is
 * already gone, which plain SQL cannot say: SQLite has no `DROP COLUMN IF
 * EXISTS`. `runStep` (rebuild.ts) runs it.
 */
export interface ColumnDrop {
  readonly table: string;
  readonly column: string;
}

/** One step of a change: a statement, a table rebuilt, or a column dropped if it is there. */
export type Step = Statement | { readonly rebuild: TableRebuild } | { readonly dropColumn: ColumnDrop };

/** One change to an account's store: a name it is recorded under, and its steps in order. */
export interface Change {
  readonly name: string;
  readonly statements: readonly Step[];
  /**
   * Rows the change keeps out of its rule on purpose though they break it -
   * left as they are, or stopped where its header says so: `count` answers how
   * many as `n`, read before the statements run, and any found are logged as
   * `because` rather than overwritten or failing the account's bring-up ("Store
   * Gmail Items under their connector id", issue 926).
   */
  readonly leavesAlone?: { readonly count: Statement; readonly because: string };
  /**
   * How many rows the change rewrites or removes, for an operator to read after
   * a deploy: each statement answers as `n`, read before the statements run,
   * and the counts are logged as `message` once they have, where any is above 0
   * ("One flow per Item: existing children hold stages…", issue 1996).
   */
  readonly reports?: { readonly message: string; readonly counts: Readonly<Record<string, Statement>> };
}

/**
 * A change that could not be applied, named, with the underlying cause kept
 * rather than swallowed. The message is what a caller is shown and what is
 * logged, so it carries both halves.
 */
export class ChangeFailedError extends Error {
  constructor(
    readonly accountName: string,
    readonly changeName: string,
    cause: unknown,
  ) {
    super(
      `account ${accountName} could not be brought up to date: change ${changeName} failed: ${describe(cause)}`,
      { cause },
    );
    this.name = 'ChangeFailedError';
  }
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return String(cause);
}

/**
 * Applies every change the account has not applied yet, in order.
 *
 * `applyOne` has to be atomic per change - the statements and the record that
 * they ran, together - so that a change which fails partway leaves nothing of
 * itself behind and is retried whole the next time the account is opened.
 *
 * @returns the names applied by this call, oldest first
 * @throws ChangeFailedError naming the first change that could not be applied
 */
export function bringUpToDate(
  accountName: string,
  changes: readonly Change[],
  alreadyApplied: Iterable<string>,
  applyOne: (change: Change) => void,
): string[] {
  const applied = new Set(alreadyApplied);
  const justApplied: string[] = [];

  for (const change of changes) {
    if (applied.has(change.name)) continue;
    try {
      applyOne(change);
    } catch (cause) {
      throw new ChangeFailedError(accountName, change.name, cause);
    }
    justApplied.push(change.name);
  }

  return justApplied;
}
