import type { SqlStorage } from '@cloudflare/workers-types';
import type { Step, TableRebuild } from './up-to-date.js';

/**
 * Building a table of an account's store again to a new definition, keeping
 * every row of it and every row pointing at it ("Whiteboard Panels: Panel kinds
 * are a database rule…", issue 1916).
 *
 * **Why rows pointing at it are copied out.** A Durable Object's SQLite refuses
 * to drop a table that rows elsewhere still name under RESTRICT, ignores
 * `PRAGMA foreign_keys = OFF`, and resets itself when foreign keys are deferred
 * across a drop. So every reference to the table is taken out first and put
 * back once it exists again:
 *
 * | A table pointing at it | Copied out as |
 * |---|---|
 * | through a column that may be empty, and nothing else | the column's values, by row; the column is emptied in place |
 * | through any column that may not be empty | its whole rows; the table is emptied |
 *
 * A table copied whole must have nothing pointing at it in turn, a table may
 * not point at itself, and a reference must be one column: each is refused by
 * name rather than handled, since no table rebuilt so far needs it.
 *
 * **It refuses rather than leave a reference pointing at nothing**: a row naming
 * one the rebuilt table no longer holds is named in the error, and the
 * foreign-key check over every table touched must come back clean. The caller
 * runs it inside the change's one transaction, so a refusal leaves the store as
 * it was.
 */
export function rebuildTable(sql: SqlStorage, rebuild: TableRebuild): void {
  const { table } = rebuild;
  const target = ident(table);
  const references = referencesTo(sql, table);
  const wholeTables = [...new Set(references.filter((one) => !one.nullable).map((one) => one.table))];
  const columnRefs = references.filter((one) => !wholeTables.includes(one.table));

  for (const whole of wholeTables) {
    const behind = referencesTo(sql, whole);
    if (behind.length > 0) {
      throw new RebuildRefusedError(
        `rebuilding ${table} would copy out ${whole}, which ${behind[0]!.table} points at in turn`,
      );
    }
  }

  // Out: whole rows, then single columns emptied in place.
  const scratchRows = new Map<string, string>();
  wholeTables.forEach((whole, n) => {
    const scratch = `_rebuild_rows_${n}`;
    scratchRows.set(whole, scratch);
    // Its rowids too, which a read may order by.
    run(sql, `CREATE TABLE ${ident(scratch)} AS SELECT rowid AS "_rebuild_rowid", * FROM ${ident(whole)}`);
    run(sql, `DELETE FROM ${ident(whole)}`);
  });
  const scratchRefs = columnRefs.map((ref, n) => {
    const scratch = `_rebuild_ref_${n}`;
    run(sql, `CREATE TABLE ${ident(scratch)} (row_id INTEGER PRIMARY KEY, value)`);
    run(
      sql,
      `INSERT INTO ${ident(scratch)} (row_id, value)
       SELECT rowid, ${ident(ref.from)} FROM ${ident(ref.table)} WHERE ${ident(ref.from)} IS NOT NULL`,
    );
    run(sql, `UPDATE ${ident(ref.table)} SET ${ident(ref.from)} = NULL WHERE ${ident(ref.from)} IS NOT NULL`);
    return { ...ref, scratch };
  });

  // The table itself, under a scratch name, then renamed into place with its indexes.
  const indexes = sql
    .exec<{ sql: string }>(
      `SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL ORDER BY name`,
      table,
    )
    .toArray()
    .map((row) => row.sql);
  const rebuilt = `_rebuild_${table}`;
  run(sql, `CREATE TABLE ${ident(rebuilt)} (${rebuild.definition}) STRICT`);
  const before = columnsOf(sql, table);
  const after = columnsOf(sql, rebuilt);
  // A column is dropped only by name, never by being left out of the definition.
  const lost = before.find((column) => !after.includes(column) && !(rebuild.drops ?? []).includes(column));
  if (lost) {
    throw new RebuildRefusedError(`rebuilding ${table} would drop its column ${lost}, which the rebuild does not name as dropped`);
  }
  // An index naming a dropped column would fail when put back, after the copy: refused first, by name.
  for (const dropped of rebuild.drops ?? []) {
    const index = sql
      .exec<{ name: string }>(
        `SELECT m.name FROM sqlite_master m WHERE m.type = 'index' AND m.tbl_name = ? AND m.sql IS NOT NULL
           AND EXISTS (SELECT 1 FROM pragma_index_info(m.name) WHERE name = ?)`,
        table,
        dropped,
      )
      .toArray()[0];
    if (index) {
      throw new RebuildRefusedError(`rebuilding ${table} would drop its column ${dropped}, which its index ${index.name} names`);
    }
  }
  const kept = after.filter((column) => before.includes(column));
  const list = kept.map(ident).join(', ');
  // Rowids kept, since a read may order by them (Panels in the order made).
  run(
    sql,
    `INSERT INTO ${ident(rebuilt)} (rowid, ${list}) SELECT rowid, ${list} FROM ${target}${rebuild.keep ? ` WHERE ${rebuild.keep}` : ''}`,
  );
  run(sql, `DROP TABLE ${target}`);
  run(sql, `ALTER TABLE ${ident(rebuilt)} RENAME TO ${target}`);
  for (const index of indexes) run(sql, index);

  // Back: refused, by name, where a row would name what the rebuilt table no longer holds.
  for (const ref of references) {
    const scratch = scratchRows.get(ref.table);
    const broken = scratch
      ? sql
          .exec<{ value: SqlStorageValue }>(
            `SELECT ${ident(ref.from)} AS value FROM ${ident(scratch)}
             WHERE ${ident(ref.from)} IS NOT NULL AND ${ident(ref.from)} NOT IN (SELECT ${ident(ref.to)} FROM ${target})
             LIMIT 1`,
          )
          .toArray()[0]
      : sql
          .exec<{ value: SqlStorageValue }>(
            `SELECT value FROM ${ident(scratchRefs.find((one) => one.table === ref.table && one.from === ref.from)!.scratch)}
             WHERE value NOT IN (SELECT ${ident(ref.to)} FROM ${target})
             LIMIT 1`,
          )
          .toArray()[0];
    if (broken) {
      throw new RebuildRefusedError(
        `rebuilding ${table} would leave a row of ${ref.table} naming ${ref.from} ${JSON.stringify(broken.value)}, which ${table} no longer holds`,
      );
    }
  }
  for (const [whole, scratch] of scratchRows) {
    const columns = columnsOf(sql, whole).map(ident).join(', ');
    run(sql, `INSERT INTO ${ident(whole)} (rowid, ${columns}) SELECT "_rebuild_rowid", ${columns} FROM ${ident(scratch)}`);
    run(sql, `DROP TABLE ${ident(scratch)}`);
  }
  for (const ref of scratchRefs) {
    run(
      sql,
      `UPDATE ${ident(ref.table)} SET ${ident(ref.from)} = scratch.value
       FROM ${ident(ref.scratch)} AS scratch WHERE ${ident(ref.table)}.rowid = scratch.row_id`,
    );
    run(sql, `DROP TABLE ${ident(ref.scratch)}`);
  }

  for (const checked of [table, ...new Set(references.map((one) => one.table))]) {
    const found = sql
      .exec<{ table: string; rowid: number | null; parent: string }>(`PRAGMA foreign_key_check(${ident(checked)})`)
      .toArray()[0];
    if (found) {
      throw new RebuildRefusedError(
        `rebuilding ${table} left row ${found.rowid} of ${found.table} pointing at nothing in ${found.parent}`,
      );
    }
  }
}

/**
 * Runs one step of a change against a store: a statement as it is, a rebuild
 * through `rebuildTable`, a column drop only where the table still has the
 * column.
 */
export function runStep(sql: SqlStorage, step: Step, { replaying = false }: { replaying?: boolean } = {}): void {
  if ('rebuild' in step) {
    rebuildTable(sql, step.rebuild);
    return;
  }
  if ('dropColumn' in step) {
    const { table, column } = step.dropColumn;
    if (columnsOf(sql, table).includes(column)) sql.exec(`ALTER TABLE ${ident(table)} DROP COLUMN ${ident(column)}`);
    return;
  }
  try {
    sql.exec(step.sql, ...(step.params ?? []));
  } catch (error) {
    // Only a restore's replay over an older shape, and only a statement that says it may fail there.
    if (!(replaying && step.replayTolerant)) throw error;
  }
}

/** A rebuild that would have lost or broken a row, named; thrown inside the change's transaction, so nothing of it stays. */
export class RebuildRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RebuildRefusedError';
  }
}

/** One column of another table pointing at the rebuilt one. */
interface Reference {
  readonly table: string;
  readonly from: string;
  readonly to: string;
  /** Whether the column may be empty, which decides how it is copied out. */
  readonly nullable: boolean;
}

/** Every column of the store's own tables pointing at `table`, read from the schema as it stands. */
function referencesTo(sql: SqlStorage, table: string): Reference[] {
  const tables = sql
    .exec<{ name: string }>(
      // Not SQLite's own tables, nor the Durable Object's (`_cf_…`), which may not be read.
      `SELECT name FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_%' ESCAPE '\\'
        ORDER BY name`,
    )
    .toArray()
    .map((row) => row.name);
  const found: Reference[] = [];
  for (const child of tables) {
    const keys = sql
      .exec<{ id: number; seq: number; table: string; from: string; to: string | null }>(
        `SELECT id, seq, "table", "from", "to" FROM pragma_foreign_key_list(?)`,
        child,
      )
      .toArray()
      .filter((key) => key.table === table);
    if (keys.length === 0) continue;
    if (child === table) throw new RebuildRefusedError(`${table} points at itself, which a rebuild does not carry`);
    if (keys.some((key) => key.seq > 0)) {
      throw new RebuildRefusedError(`${child} points at ${table} through several columns at once, which a rebuild does not carry`);
    }
    const notNull = new Set(
      sql
        .exec<{ name: string; notnull: number }>('SELECT name, "notnull" FROM pragma_table_info(?)', child)
        .toArray()
        .filter((column) => column.notnull === 1)
        .map((column) => column.name),
    );
    for (const key of keys) {
      found.push({ table: child, from: key.from, to: key.to ?? primaryKeyOf(sql, table), nullable: !notNull.has(key.from) });
    }
  }
  return found;
}

function primaryKeyOf(sql: SqlStorage, table: string): string {
  const keys = sql
    .exec<{ name: string }>('SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk', table)
    .toArray();
  if (keys.length !== 1) throw new RebuildRefusedError(`${table} has no single-column key for a reference to name`);
  return keys[0]!.name;
}

function columnsOf(sql: SqlStorage, table: string): string[] {
  return sql
    .exec<{ name: string }>('SELECT name FROM pragma_table_info(?) ORDER BY cid', table)
    .toArray()
    .map((row) => row.name);
}

/** One statement of a rebuild, its failure saying which statement it was. */
function run(sql: SqlStorage, statement: string): void {
  try {
    sql.exec(statement);
  } catch (error) {
    const said = statement.replace(/\s+/g, ' ').trim().slice(0, 120);
    throw new Error(`${error instanceof Error ? error.message : String(error)} (rebuilding: ${said})`, { cause: error });
  }
}

/** An identifier, quoted: names come from the store's own schema or the change list, never from a request. */
function ident(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}
