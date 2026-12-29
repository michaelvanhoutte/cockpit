import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import {
  AGENT_COLORS,
  AGENT_ENGINES,
  AGENT_RUN_STATUSES,
  associationKindSchema,
  CLAUDE_DESTINATIONS,
  GRID_COLUMNS,
  GUIDE_HOWS,
  ITEM_FORM_PRESENTATIONS,
  MAX_ROW_HEIGHT,
  MIN_ROW_HEIGHT,
  NAME_MAX_LENGTH,
  prioritySchema,
  WORKSPACE_THEMES,
} from '@cockpit/shared';
import type {
  AgentEngine,
  AgentRunStatus,
  ClaudeDestination,
  FiledHow,
  FilingSuggestion,
  AssociationKind,
  GuideHow,
  ItemFormPresentation,
  ItemReading,
  PanelFit,
  Priority,
  RepeatFrequency,
  Source,
  StoredPanelKind,
} from '@cockpit/shared';
import type { AssistantFailure, AssistantReplyStatus } from '@cockpit/shared/assistant';
import type { Swatch } from '@cockpit/shared/board';
import type { SaidBy } from '../domain/assistant.js';
import type { CheckReason } from '../domain/connection-history.js';

/**
 * The palette `item_types.color` is checked against. Kept here, not in the wire
 * contract, because only the table needs it.
 */
const ITEM_TYPE_COLORS: readonly string[] = WORKSPACE_THEMES.map((theme) => theme.tint);

/**
 * The values the three dead columns on `items` are allowed to hold.
 *
 * They are here rather than in the wire contract because the product no longer
 * has a status, a snooze or a focus horizon ("An item is either yours to deal
 * with or finished with", issue 154) - so the rule that a CHECK is built from
 * the same enum the contract uses (architecture, "The database is the second
 * lock") has nothing left to hold these in step with. The columns stay because
 * SQLite refuses `DROP COLUMN` for a column named in a CHECK, so dropping
 * them is a rebuild of `items` (`rebuildTable`, rebuild.ts) nothing has needed
 * yet.
 */
const DEAD_STATUSES = [
  'to_process',
  'task',
  'waiting',
  'snoozed',
  'delegated',
  'reference',
  'done',
  'dismissed',
] as const;
const DEAD_FOCUS_HORIZONS = ['today', 'week', 'month', 'quarter'] as const;

/**
 * The five values `items.source` was created with, and the only five it may
 * hold - kept here rather than in the contract because nothing but this
 * column's CHECK uses them, the way the dead values above are.
 *
 * **Every Item written now holds `internal`**, its source named in
 * `source_connector` beside it (`asStored`, domain/items.ts), because widening
 * the CHECK means rebuilding `items`, which filings, associations, attachments
 * and an Item's proposed Panel all point at under RESTRICT. The other four
 * stay for what older releases wrote: an old Gmail Item kept `mail` until
 * `0068-connector-items-stored-internal` rewrote it, and one naming another
 * connector, or none, still does.
 */
const STORED_SOURCES = ['internal', 'mail', 'slack', 'notion', 'whatsapp'] as const;
type StoredSource = (typeof STORED_SOURCES)[number];

/**
 * What every new item's dead `status` column is written with. It is NOT NULL
 * with a CHECK, so something has to satisfy both; nothing ever reads it.
 */
export const DEAD_STATUS_VALUE = 'to_process';

/**
 * What the store still holds and nothing uses, with why: a column name to its
 * reason, or a whole table's reason. The architecture page draws each struck
 * through, beside anything no code outside these schema files names (the
 * "Databases" section, tools/architecture); this list is for what code still
 * names, such as `status`, written on every insert, and for a column no code
 * names that the store keeps one release so the release before can still be
 * rolled back to. A name here the store no longer has fails
 * apps/api/tests/integration/db/schema-file.test.ts, so a contract change
 * dropping one takes it off.
 */
export const NO_LONGER_USED: Readonly<Record<string, string | Readonly<Record<string, string>>>> = {
  items: {
    status: 'Written on every insert to satisfy NOT NULL and its CHECK, and read nowhere: whether an Item is finished is completed_at now.',
    focus_horizon: 'Never written or read since an Item stopped having a status, a snooze or a focus horizon.',
    snoozed_until: 'Never written or read since an Item stopped having a status, a snooze or a focus horizon.',
  },
  panels: {
    body: 'Held the words of a Panel of text: every one was deleted with its text kept in the tombstoned row, and any an older release made since is hidden from every read.',
    format: 'Said whether a Panel of text was drawn formatted, and no live Panel of text is read.',
    read_only: 'Said whether a Panel of text was written in, and no live Panel of text is read.',
  },
  account_agent_settings: 'Created and never read: the built-in Agent it switched on and off no longer exists.',
  account_text_rules: 'Nothing reads or writes it since the two learning settings screens were removed.',
  pinned_text_examples: 'Nothing reads or writes it since the two learning settings screens were removed.',
};

/**
 * The tables inside one account's store (architecture, "One store per account,
 * and `tenant_id` stays"): its workspaces, dashboards, panels, layouts, items,
 * associations and change log.
 * They live in the account's own Durable Object, never in D1, which holds only
 * the register of which accounts exist (src/db/schema.ts).
 *
 * These definitions are what queries are written against. What actually creates
 * the tables is `changes.ts`, statement for statement, because a Durable Object
 * brings itself up to date at runtime and there is no `wrangler d1 migrations
 * apply` to run against it. The two are kept in step by
 * apps/api/tests/integration/accounts/constraints.test.ts, which asserts the
 * conventions below against the schema an account actually ends up with.
 *
 * Schema conventions (architecture, "Schema conventions"), binding from the
 * first change:
 * - tenant_id on every row, non-null - redundant now that a store *is* an
 *   account, and exactly what makes a mis-routed request match no row instead
 *   of somebody else's;
 * - client-generated IDs (UUIDv7) as text primary keys;
 * - tombstones, not deletes (deleted_at / source_resolved_at);
 * - source-owned, app-owned and write-once columns are separate groups on
 *   items: re-syncs overwrite source-owned columns unconditionally, never
 *   app-owned, and never reach `captured_message`, which is written when the
 *   item is made and not again.
 * Timestamps are ISO-8601 text; dates are YYYY-MM-DD text.
 *
 * The database enforces those conventions rather than trusting its callers to,
 * per "The database is the second lock" in the architecture's schema
 * conventions:
 *
 * - **STRICT tables.** SQLite's default is dynamic typing with affinity: a
 *   TEXT column will happily store an integer. STRICT (SQLite 3.37+, which a
 *   Durable Object's SQLite runs) makes declared types enforced. Drizzle
 *   cannot express it, so every statement in `changes.ts` carries it by hand.
 * - **CHECK constraints for what is true by definition, never for what the
 *   product tunes**: a timestamp, a flag, an order index. A set the product
 *   will extend - the kinds a panel can be, the statuses an item moves
 *   through, the heights a row may take - is guarded by its Zod enum alone,
 *   because a CHECK is as expensive to change as to add and every extension
 *   would cost a rebuild. The enum and range CHECKs still below predate the
 *   rule and are removed by "Let the database lock what is true by
 *   definition, and Zod lock what the product tunes" (issue 257).
 * - **Foreign keys**, ON DELETE RESTRICT throughout, so that removing anything
 *   has to decide what happens to what points at it rather than inheriting a
 *   silent cascade: deleting a workspace ("Rename and delete a workspace",
 *   issue 77) tombstones it and leaves its items where they are, and deleting a
 *   layout ("Panels on a dashboard, with per-screen-size layouts", issue 33)
 *   says out loud that its placements go first.
 *
 * `tenant_id` carries no foreign key here, and cannot: the register it would
 * point at is in D1, and SQLite has no way to reference a table in another
 * database. That is the trade the account storage decision records — the store
 * *is* the account, so `tenant_id` stops being a lookup and becomes the check
 * behind the routing: a request that reaches the wrong store matches no row
 * rather than returning somebody else's items.
 *
 * A CHECK passes when it evaluates to NULL, so the constraints below hold for
 * nullable columns without repeating `IS NULL OR` on every one.
 */

/** `col IN ('a','b')`, built from the Zod enum so the two cannot drift apart. */
function oneOf(column: string, values: readonly string[]) {
  return sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(', ')})`);
}

/**
 * An ISO-8601 instant: 2026-08-31T09:26:28.000Z, matching z.iso.datetime().
 *
 * `datetime()` rather than a GLOB of the shape: a GLOB spelling out fourteen
 * `[0-9]` classes exceeds SQLite's pattern-complexity limit and fails at
 * runtime with "LIKE or GLOB pattern too complex".
 *
 * `datetime()` alone is not enough, though, and it fails in a way worth
 * spelling out. It returns NULL for a month or an hour that could not exist,
 * but the day of month is only range-checked as 1..31 and then *normalised*:
 * `datetime('2026-02-31T10:00:00.000Z')` is `2026-03-03 10:00:00`, not NULL.
 * So the date part is round-tripped the same way isDate does it below - a
 * valid day is the only one that comes back unchanged.
 *
 * That round-trip is why the trailing `Z` is asserted rather than assumed.
 * `date()` converts an offset like `+02:00` to UTC before taking the date,
 * while `substr` takes the characters as written, so on an offset timestamp
 * the two disagree whenever the local time falls on the other side of the UTC
 * day boundary - rejecting a perfectly valid instant, and only sometimes.
 * Requiring `Z` (which is what z.iso.datetime() accepts) removes the
 * conversion entirely, and incidentally closes the other end: without it a
 * string carrying no zone at all passed on length alone.
 *
 * The `IS NULL` branch is load-bearing on nullable columns and written on
 * every one for uniformity: a CHECK passes when it evaluates to NULL, but
 * `datetime(NULL) IS NOT NULL` is FALSE rather than NULL, so without it the
 * constraint would reject the NULLs it is supposed to allow.
 */
function isTimestamp(column: string) {
  return sql.raw(
    `${column} IS NULL OR (datetime(${column}) IS NOT NULL` +
      ` AND substr(${column}, 11, 1) = 'T' AND substr(${column}, -1) = 'Z'` +
      ` AND length(${column}) >= 20` +
      ` AND date(${column}) = substr(${column}, 1, 10))`,
  );
}

/**
 * A calendar date: 2026-09-01, matching z.iso.date(). Round-tripping through
 * `date()` is what rejects an impossible day: SQLite normalises 2026-02-31 to
 * 2026-03-03, so a valid date is the only input that comes back unchanged.
 *
 * The `IS NOT NULL` is not redundant with the round-trip. `date()` returns
 * NULL for input it cannot parse at all, and `NULL = '31-08-2026'` is NULL,
 * which a CHECK treats as passing - so the round-trip alone catches a date
 * that was normalised but waves through one that is not a date at all.
 */
function isDate(column: string) {
  return sql.raw(
    `${column} IS NULL OR (date(${column}) IS NOT NULL AND date(${column}) = ${column})`,
  );
}

export const workspaces = sqliteTable(
  'workspaces',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    name: text('name').notNull(),
    /**
     * The name with its case folded away, written beside the name itself. The
     * unique index below is its only reader: the handler that asks whether a
     * name is taken folds the *names* it already has in hand instead, because a
     * row can hold a stale folded copy or none at all.
     *
     * It exists because SQLite's `lower()` folds `A`-`Z` and nothing else, so
     * `Réunions` and `réunions` were two different workspaces you could not
     * tell apart in the tabs ("Workspace names are only case-insensitive in
     * ASCII", issue 91). Folding happens in the application, where the whole of
     * Unicode is available; `foldName` in src/domain/names.ts is the one
     * function that does it, for this table, for dashboards and for panels
     * alike.
     *
     * `NOT NULL DEFAULT ''` matches the D1 copy, where the default was
     * load-bearing across the deploy that added it. A store creates the column
     * with the table, so nothing here ever wrote a row without it - the default
     * is kept so the two schemas do not differ in a way nobody meant.
     */
    foldedName: text('folded_name').notNull().default(''),
    /**
     * The workspace's accent, picked from the palette in `@cockpit/shared`'s
     * domain/workspace-themes.ts: `color` is the saturated tint on the tab dot
     * and the selected tab. The palette entry it names gives the other three
     * colors on the wire: `header` the bar across the top, `bar` the strip the
     * dashboard tabs sit on, and `ground` the page behind the panels.
     *
     * Only `color` is stored: a workspace is painted from the theme it names,
     * so a palette change rewrites no row, and a tint not in the palette wears
     * the first theme's other three. The columns that once held them went in
     * `0090-drop-workspace-colours` (changes.ts).
     *
     * **No format CHECK.** A CHECK cannot be added to an existing table in
     * SQLite, so adding one means rebuilding the table.
     */
    color: text('color').notNull(),
    /**
     * Where this workspace sits in the tabs, left to right ("Reorder
     * workspaces", issue 31). Lower is further left; `created_at` breaks a tie,
     * so the order every read produces is total whatever is in the column.
     *
     * **A number rather than a chain of "after this one".** The whole order is
     * rewritten by every move (`reorder_workspaces` in packages/shared's
     * commands.ts), so the numbers are dense and start at zero after one; there
     * is nothing to keep consistent between rows, and a row that somehow gets a
     * duplicate is one pair of tabs in an arbitrary but stable order rather
     * than a list that cannot be sorted at all.
     *
     * **Tombstoned workspaces keep theirs**, unread, because every read filters
     * them out anyway and dropping the value would be work for nothing.
     * A new workspace takes one past the highest there is, deleted rows
     * included, so nothing has to reason about a number coming back.
     *
     * `NOT NULL DEFAULT 0` because the column was added to a table that already
     * had rows in it (change `0004-workspace-order` in changes.ts), which SQLite
     * allows only with a default; the same change then gives every existing row
     * its real position. The default is what a workspace written by an older
     * version during a deploy would get - first in the tabs, which is wrong but
     * is one workspace in an unexpected place rather than a row that cannot be
     * written.
     */
    position: integer('position').notNull().default(0),
    createdAt: text('created_at').notNull(),
    /**
     * Tombstone, written by "Rename and delete a workspace" (issue 77) and
     * unread until then.
     *
     * It carries its `is_timestamp` CHECK like every other timestamp column
     * here, which the D1 copy of this table does not - see the note on
     * `deletedAt` in the D1 migration that added it. That gap was a measured
     * limitation of *altering* a live table: SQLite cannot ALTER a CHECK in,
     * and D1 will not drop a table with children under ON DELETE RESTRICT, so
     * attaching one meant a whole-schema rebuild for a single constraint. A
     * store creates this table whole on its first change, so the limitation
     * does not apply and the convention holds.
     */
    deletedAt: text('deleted_at'),
  },
  (t) => [
    /**
     * Uniqueness is on the *name*, because the name is what a person types and
     * reads.
     *
     * Partial and folded, which is two decisions:
     * - on `folded_name`, so `Personal` and `personal` are the same name - and
     *   so are `ÉTÉ` and `été`, which `lower(name)` in SQL could not manage
     *   (see the column). Names arrive already trimmed, from the wire schema.
     * - `WHERE deleted_at IS NULL`, so deleting a workspace gives its name
     *   back. A tombstoned workspace keeps its name for the record without
     *   holding it hostage.
     *
     * This index is the lock behind the check, not the answer itself: nothing
     * reads `folded_name` to decide whether a name is taken. Both writers of a
     * name - creating and renaming - fold through the same `foldName`, and this
     * index is what keeps a race between them from producing two rows with the
     * same folded name.
     */
    uniqueIndex('workspaces_tenant_live_folded_name')
      .on(t.tenantId, t.foldedName)
      .where(sql`${t.deletedAt} IS NULL`),
    check('workspaces_created_at_is_timestamp', isTimestamp('created_at')),
    check('workspaces_deleted_at_is_timestamp', isTimestamp('deleted_at')),
  ],
);

/**
 * A dashboard: a named view inside a workspace, switched between like tabs
 * (functional definition, "Container hierarchy"). It holds panels, arranged by
 * at most one layout ("Convert every Dashboard to its widest Layout and retire
 * Screen sizes", issue 713); both hang off this table rather than off the workspace,
 * because a panel belongs to the view it was put on.
 *
 * The Inbox is not here and never will be. It is a fixture of the screen - a
 * column beside the dashboards where there is room, a view of its own where
 * there is not - rather than a row of this table, so nothing can rename,
 * delete or move it. That is a fact of the schema rather than a rule somebody
 * has to remember, which is why where it is drawn can change without anything
 * here changing.
 */
export const dashboards = sqliteTable(
  'dashboards',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    /**
     * The name with its case folded away, exactly as a workspace carries one
     * and for exactly the same reason: SQL's `lower()` folds `A`-`Z` and
     * nothing else, so `Été` and `été` would be two dashboards nobody could
     * tell apart in the bar. `foldName` in src/domain/names.ts is the one
     * function that folds, for both tables ("Add and switch dashboards", issue
     * 32, which says in as many words not to copy `lower(name)` into a second
     * table).
     */
    foldedName: text('folded_name').notNull(),
    /**
     * Where it sits in its workspace's bar ("Reorder a workspace's dashboards
     * by dragging their tabs", issue 503). Scoped to the workspace, not the
     * account, the way the name's uniqueness is.
     *
     * `NOT NULL DEFAULT 0` because the column was added to a table that already
     * had rows in it (change `0039-dashboard-order` in changes.ts), which SQLite
     * allows only with a default. **Nothing backfills it**, unlike
     * `workspaces.position`: every dashboard that already existed reads 0 and
     * `created_at` breaks the tie, so the bar comes back in exactly the order it
     * was in and the change writes to no row. The default is also what a
     * dashboard added by an older version during a deploy gets - first in the
     * bar, which is one tab in an unexpected place rather than a row that cannot
     * be written.
     */
    position: integer('position').notNull().default(0),
    createdAt: text('created_at').notNull(),
    /**
     * Tombstone, written by "Rename and delete a dashboard from a dashboard
     * settings page" (issue 90) and unread until then. It is here from the
     * first change rather than added later because a column costs nothing in a
     * table being created, and adding one to a live table is what `workspaces`
     * had to spend two migrations on.
     */
    deletedAt: text('deleted_at'),
  },
  (t) => [
    /**
     * Unique within the *workspace*, not the account: two workspaces may each
     * have a Research, and neither knows about the other's. That is the one
     * thing this differs from the workspaces index in, and it is why the
     * workspace id is part of the key.
     *
     * Partial on the tombstone like that one, so a deleted dashboard gives its
     * name back to the workspace it was in.
     */
    uniqueIndex('dashboards_workspace_live_folded_name')
      .on(t.tenantId, t.workspaceId, t.foldedName)
      .where(sql`${t.deletedAt} IS NULL`),
    index('dashboards_tenant_workspace').on(t.tenantId, t.workspaceId),
    check('dashboards_created_at_is_timestamp', isTimestamp('created_at')),
    check('dashboards_deleted_at_is_timestamp', isTimestamp('deleted_at')),
  ],
);

/**
 * A panel: a movable, resizable, titled box on one dashboard (functional
 * definition, "Container hierarchy"). What it *shows* is configuration it grows
 * later; today a panel is its title and its place on the grid ("Panels on a
 * dashboard, with per-screen-size layouts", issue 33).
 *
 * Tombstoned rather than deleted, like a workspace and a dashboard, and for the
 * same reason: the title is something a person wrote, and the partial index
 * below is what gives it back to the dashboard once the panel has gone.
 */
export const panels = sqliteTable(
  'panels',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    dashboardId: text('dashboard_id')
      .notNull()
      .references(() => dashboards.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    /**
     * The title with its case folded away, exactly as a workspace and a
     * dashboard carry one and for exactly the same reason: SQL's `lower()`
     * folds `A`-`Z` and nothing else. `foldName` in src/domain/names.ts is the
     * one function that folds, for all three tables.
     */
    foldedName: text('folded_name').notNull(),
    /**
     * What the panel is made of: the items filed into it, or the items a
     * Filter gathers (`filter`). Written when the panel is made and never
     * again, which is what `panelKindSchema` in the contract says and why no
     * command updates it. `text` is on tombstoned rows
     * (`0124-text-panels-deleted`), and on any an older release made since,
     * which no read treats as live (`panelIsLive`, repo.ts).
     *
     * **No CHECK** ("Whiteboard Panels: Panel kinds are a database rule…",
     * issue 1916): which kinds exist is the product's, so the contract is the
     * lock and a new kind changes no table. A kind this release cannot draw is
     * read as it is and drawn as an empty Panel (`StoredPanelKind`).
     */
    kind: text('kind').notNull().default('items').$type<StoredPanelKind>(),
    /** Unused: see `NO_LONGER_USED`. Its default fills it on every insert. */
    format: text('format').notNull().default('plain'),
    /** Unused: see `NO_LONGER_USED`. Its default fills it on every insert. */
    body: text('body').notNull().default(''),
    /** Unused: see `NO_LONGER_USED`. Its default fills it on every insert. */
    readOnly: integer('read_only', { mode: 'boolean' }).notNull().default(false),
    /**
     * Whether a Panel of items is kept out of routing proposals ("Keep a Panel
     * out of proposals with Never propose", issue 848): never a candidate, and
     * decisions filed onto it are left out of the history the model is shown.
     * Read at proposal time, so clearing it restores both.
     */
    neverPropose: integer('never_propose', { mode: 'boolean' }).notNull().default(false),
    /**
     * What a Filter gathers, as the JSON `panelFilterAsStored` writes, and NULL
     * on every Panel that is not one ("Add a Filter panel that shows every filed
     * item due in a window", issue 463). Its conditions only: `kind` says a
     * Panel is a Filter.
     *
     * **Text rather than `mode: 'json'`, and read defensively** — a stored shape
     * this release cannot parse has to read as a Filter with nothing chosen
     * (`panelFilterFrom`), where drizzle's own JSON mode would throw and take
     * the whole Workspace read with it.
     *
     * **No CHECK, and not because one could not be added.** `0016-text-panels`
     * gave this same table three columns each carrying its own, which is what
     * `ADD COLUMN` allows where a rebuild would be needed to change a
     * constraint already on it. It carries none because what a condition may
     * say is the product's to extend (architecture.md, "A CHECK for what is
     * true by definition, never for what the product tunes"), and because the
     * read has to survive a shape it cannot parse rather than refuse it.
     */
    filterConditions: text('filter_conditions'),
    /**
     * How a Panel of items draws its rows, as the JSON `panelSortAsStored`
     * writes, and NULL for Manual — the order its filings carry ("Sort a panel
     * of items by the fields you choose", issue 526). Text read defensively and
     * no CHECK, for the reasons `filter_conditions` gives: a shape this release
     * cannot parse reads as Manual (`panelSortFrom`), and which fields a sort
     * may name is the product's to extend.
     */
    sortCriteria: text('sort_criteria'),
    /**
     * The narrowest a column of a Panel's rows may be, as the name the form
     * gives it (`narrow`, `medium` or `wide`), and NULL for one list ("Split a
     * wide Panel's rows into columns, at a minimum width set in its settings",
     * issue 1207). **No CHECK**: what widths the product offers is its to tune
     * (architecture.md, "A CHECK for what is true by definition, never for what
     * the product tunes"), so the contract's `panelColumnsSchema` is the lock
     * and a name this release cannot read is drawn as one list.
     */
    columns: text('columns'),
    /**
     * The Panel's colour ("Brainstorming: Panels can't be told apart at a
     * glance", issue 1832): one of the eight swatches by name, and NULL for
     * *None*. Drawn on its header and border in the lists and nowhere else; an
     * Item has no colour. **No CHECK**: which colours exist is the product's,
     * and `set_panel_colour`'s schema is the one writer.
     */
    colour: text('colour'),
    /**
     * The Workspace's stage list the Panel's board draws between To do and
     * Done, and NULL for none ("Board view: a Panel has no stages of its own",
     * issue 1894). Panels set *Same as* each other hold the same id; deleting a
     * Panel leaves its list to them. Read with the Panel row and never filtered
     * on, so no index. **No REFERENCES**: added by `ADD COLUMN`, which cannot
     * carry one, and `set_panel_stages` is the one writer, naming only a list
     * of the Panel's own Workspace.
     */
    stageListId: text('stage_list_id'),
    /**
     * How a Panel of items or a Filter is drawn, `board` for a column per
     * stage, `due` for a column per due date ("Panels: tasks can't be seen or
     * planned by when they are due…", issue 2220), and NULL for the list it
     * always was ("Board view: a Panel can only be a list", issue 1896). **No CHECK**, for the reason `columns` has none:
     * which views exist is the product's, `set_panel_settings`' schema is
     * the one writer, and a value this release cannot read is drawn as a list.
     * Read with the Panel row and never filtered on, so no index.
     */
    view: text('view'),
    /**
     * Where *New section* puts its heading in the description of an Item whose
     * first Panel this is, `top`, and NULL for the bottom ("Description
     * notebook: today's notes need a heading typed by hand", issue 1959).
     * **No CHECK**, for the reason `view` has none: `set_panel_settings`' schema
     * is the one writer, and a value this release cannot read is the bottom.
     * Read with the Panel row and never filtered on, so no index.
     */
    newSectionsAt: text('new_sections_at'),
    /**
     * Whether a Panel of items draws its rows under a heading per category
     * ("Item categories: showing them is a Sort criterion you have to edit the
     * sort for…", issue 2017): 1 on, 0 off, and NULL for *take it from the
     * stored sort*, where Category first means on (`panelCategoriesAndSortFrom`).
     * Kept while the Panel is Manual. **No CHECK**, for the reason `view` has
     * none: `set_panel_settings`' schema is the one writer, and it writes 0 or 1
     * only. Read with the Panel row and never filtered on, so no index.
     */
    showCategories: integer('show_categories'),
    /**
     * How a Panel of items puts its rows under headings ("Reading digest: a Panel can't show which day its Items came in…", issue 2444):
     * `none`, `category` or `date`, and NULL for a Panel nobody has grouped since the column came, which reads
     * `show_categories` (`panelGroupingAndSortFrom`). A word this release cannot read is `none`. **No CHECK**, for the reason `view`
     * has none: `set_panel_settings`' schema is the one writer. `show_categories` is still written beside it, on for `category` and off
     * otherwise, for a tab on the older release, and is dropped in a later release. Read with the Panel row and never filtered
     * on, so no index.
     */
    groupedBy: text('grouped_by'),
    /**
     * How wide every card on a whiteboard is drawn ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302):
     * `wide`, and NULL for *Standard*, which every board was. **No CHECK**, for the reason `view` has none: `set_panel_settings`'
     * schema is the one writer, and a value this release cannot read is Standard. Read with the Panel row, and by its primary key
     * where a card is placed with no point, and never filtered or sorted on, so no index.
     */
    cardSize: text('card_size'),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
    /**
     * Where a deleted Panel sat in its Dashboard's Layout, as the JSON `{"row", "position", "span", "beside"}` of its placement there and the Panels that shared its row
     * ("MCP structure tools: a Panel or Dashboard deleted over MCP can't be put back…", issue 2317), and NULL for a live
     * Panel, one on no Layout and one deleted before deletes kept it. Written by `delete_panel` and cleared by
     * `restore_panel`, which puts the Panel back in that row (`restoredRows`), or at the foot where it is NULL. Read by the
     * Panel's primary key, so no index; **no CHECK**, since `delete_panel` is the one writer and a shape a release cannot
     * read is restored at the foot.
     */
    deletedPlace: text('deleted_place'),
  },
  (t) => [
    /**
     * Unique within the *dashboard*, which is one level further down than the
     * dashboards index: two dashboards of one workspace may each have a Reading
     * list, and neither knows about the other's. Partial on the tombstone like
     * the other two, so a deleted panel gives its title back.
     */
    uniqueIndex('panels_dashboard_live_folded_name')
      .on(t.tenantId, t.dashboardId, t.foldedName)
      .where(sql`${t.deletedAt} IS NULL`),
    index('panels_tenant_dashboard').on(t.tenantId, t.dashboardId),
    check('panels_created_at_is_timestamp', isTimestamp('created_at')),
    check('panels_deleted_at_is_timestamp', isTimestamp('deleted_at')),
    // A STRICT integer column takes any integer, and this one is a flag.
    check('panels_read_only_is_a_flag', sql`read_only IN (0, 1)`),
    check('panels_never_propose_is_a_flag', sql`never_propose IN (0, 1)`),
  ],
);

/**
 * A layout: a dashboard's one arrangement of its panels ("Convert every
 * Dashboard to its widest Layout and retire Screen sizes", issue 713).
 *
 * **At most one per dashboard**, which the unique index below holds: a
 * dashboard nobody has arranged has none and is drawn fitted to the screen,
 * and its first arrangement makes the one it keeps.
 *
 * **Deleted for real, not tombstoned**, which is the one place this store
 * departs from "tombstones, not deletes" and is deliberate. A tombstone exists
 * to keep a record of something that happened; a layout records nothing that
 * happened, only how a screen was once arranged. Keeping it would mean
 * filtering it out of every read, and would leave its id able to bring it back
 * - `save_layout` is an upsert, and an upsert onto a tombstone is a resurrection
 * nobody asked for. Its placements go first, which is what the RESTRICT below
 * makes explicit rather than silent.
 */
export const layouts = sqliteTable(
  'layouts',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    dashboardId: text('dashboard_id')
      .notNull()
      .references(() => dashboards.id, { onDelete: 'restrict' }),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('layouts_one_per_dashboard').on(t.tenantId, t.dashboardId),
    check('layouts_created_at_is_timestamp', isTimestamp('created_at')),
  ],
);

/**
 * Where one panel sits in one layout.
 *
 * **`position` is the whole of the arrangement, and there are no coordinates.**
 * Panels flow left to right and wrap, so what a layout stores is an order and a
 * size each - which is exactly what the issue describes: dragging one panel
 * past another reorders them, and the automatic rearrangement "keeps the
 * existing panel order and fills them left to right". A grid of free
 * coordinates would also permit holes, and a hole is a thing no gesture in the
 * issue can make.
 *
 * **A composite primary key**, where every other table here has a
 * client-generated id. The convention is about entities somebody creates and
 * can name; this row is the relationship between two of those, it has no
 * identity of its own, and `(layout_id, panel_id)` is the thing that must be
 * unique anyway - a panel appears once in a layout. Giving it a second,
 * generated key would mean guarding that with an index as well.
 *
 * **Deleted for real, like the layouts they belong to**, and like an
 * association, which is the other row here that is a link rather than a record.
 */
export const panelPlacements = sqliteTable(
  'panel_placements',
  {
    tenantId: text('tenant_id').notNull(),
    layoutId: text('layout_id')
      .notNull()
      .references(() => layouts.id, { onDelete: 'restrict' }),
    panelId: text('panel_id')
      .notNull()
      .references(() => panels.id, { onDelete: 'restrict' }),
    /**
     * Which row of the layout this Panel is in, and where along it.
     *
     * `position` was the whole arrangement while Panels flowed and wrapped;
     * with rows it orders the cells *within* one ("Rows of panels, not a grid
     * that wraps"), and `row_index` orders the rows. Two numbers because there
     * are two orders, and a single flat position could not say which Panels
     * share a line - which is the thing the rows are for.
     */
    rowIndex: integer('row_index').notNull(),
    position: integer('position').notNull(),
    /**
     * How much of its row this Panel takes, as a share rather than a width: the
     * cells of a row divide it in proportion to their spans, so 6 and 6 is half
     * each and so is 1 and 1. Bounded by the grid all the same, because a share
     * larger than a whole row is a number that means nothing.
     *
     * `span`, not `columns`: it is no longer a count of grid columns, and a
     * name that says otherwise would be read as one. (`rows` was never
     * available - `ROWS` is a keyword in SQLite's window-function grammar, and
     * every statement in changes.ts is hand-written.)
     */
    span: integer('span').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.layoutId, t.panelId] }),
    index('panel_placements_tenant_layout').on(t.tenantId, t.layoutId),
    // The same bound the wire contract puts on a cell, from the same constant,
    // so the two cannot drift into disagreeing about how wide a row is.
    check('panel_placements_span_fits_the_grid', sql.raw(`span BETWEEN 1 AND ${GRID_COLUMNS}`)),
    check('panel_placements_position_is_an_order', sql.raw('position >= 0')),
    check('panel_placements_row_index_is_an_order', sql.raw('row_index >= 0')),
  ],
);

/**
 * One row of one layout, and how tall it is.
 *
 * **A row is a row because its Panels share a height**, and that is why this is
 * a table rather than a column on the placement: one number belongs to the row,
 * and a copy of it on every Panel in the row is a set of numbers that can
 * disagree. The gesture that sets it is a drag on the line under the row, which
 * is a thing you do to the row.
 *
 * `height` is null for "as tall as what is in it", which is what a row is until
 * somebody drags that line. In pixels, because the gesture is a pointer against
 * a screen and there is no unit in between.
 *
 * **Deleted for real, like the layouts they belong to**: a row records nothing
 * that happened, only how a layout was once divided.
 */
export const layoutRows = sqliteTable(
  'layout_rows',
  {
    tenantId: text('tenant_id').notNull(),
    layoutId: text('layout_id')
      .notNull()
      .references(() => layouts.id, { onDelete: 'restrict' }),
    rowIndex: integer('row_index').notNull(),
    height: integer('height'),
    /**
     * A Section's title, and null on a row of Panels ("Add, rename and delete
     * a titled Section on a Dashboard", issue 896). A titled row holds no
     * placements; it is kept on reading back where an untitled one with none
     * is dropped (`rowsOf`, repo.ts).
     */
    title: text('title'),
  },
  (t) => [
    primaryKey({ columns: [t.layoutId, t.rowIndex] }),
    index('layout_rows_tenant_layout').on(t.tenantId, t.layoutId),
    check('layout_rows_row_index_is_an_order', sql.raw('row_index >= 0')),
    check(
      'layout_rows_height_is_a_height',
      sql.raw(`height IS NULL OR height BETWEEN ${MIN_ROW_HEIGHT} AND ${MAX_ROW_HEIGHT}`),
    ),
    check(
      'layout_rows_title_is_a_title',
      sql.raw(`title IS NULL OR length(title) BETWEEN 1 AND ${NAME_MAX_LENGTH}`),
    ),
  ],
);

/**
 * What kind of thing an Item is ("Capture a thought or an action, and see which
 * it is", issue 155). Account-wide rather than per workspace: *Note* means the
 * same in Work and in Personal, and a type name reveals nothing the workspace
 * boundary protects.
 *
 * **Created whole, with every column it will ever need**, including two nothing
 * writes yet. Once `items.type_id` points here this table has children under
 * RESTRICT, and from that moment a CHECK is altered in only by rebuilding the
 * table with every row pointing at it copied out and back (architecture, "The
 * database is the second lock") - so `position` and
 * `deleted_at`, which "Manage the types, and put them in the order you want"
 * (issue 156) needs, arrive now with their constraints rather than later
 * without them. That is the opposite of the rule `itemColumns` in repo.ts
 * carries about *reads*, and for the same underlying reason: what a store can
 * still be told is decided the moment the first child row exists.
 */
export const itemTypes = sqliteTable(
  'item_types',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    name: text('name').notNull(),
    /** The name with its case folded away, exactly as `workspaces` carries one. */
    foldedName: text('folded_name').notNull().default(''),
    /** One of the palette's tints, which is the dot at the head of a row. */
    color: text('color').notNull(),
    /**
     * Where it sits in the list you put it in. Written by "Manage the types,
     * and put them in the order you want" (issue 156).
     */
    position: integer('position').notNull().default(0),
    createdAt: text('created_at').notNull(),
    /**
     * Tombstone, written by "Manage the types, and put them in the order you
     * want" (issue 156) and unread until then.
     */
    deletedAt: text('deleted_at'),
  },
  (t) => [
    /**
     * Uniqueness on the folded name among live types, the same shape and for
     * the same two reasons `workspaces` has one: `Note` and `note` are the
     * same name, and deleting a type gives its name back.
     *
     * It is the lock behind the check rather than the answer: creating a type
     * by using its name folds through `foldName` like every other writer, and
     * this is what keeps two tabs racing from making two of it.
     */
    uniqueIndex('item_types_tenant_live_folded_name')
      .on(t.tenantId, t.foldedName)
      .where(sql`${t.deletedAt} IS NULL`),
    /**
     * A closed set, so the database holds it too (architecture, "The database
     * is the second lock") - built from the same list the wire contract uses,
     * so the two cannot drift. `workspaces.color` has no equivalent for a
     * reason that does not apply here: that table was already live and was
     * not rebuilt to attach one, and this one is created whole precisely so
     * every constraint it will ever need arrives up front.
     */
    check('item_types_color_is_known', oneOf('color', ITEM_TYPE_COLORS)),
    check('item_types_position_is_an_order', sql.raw('position >= 0')),
    check('item_types_created_at_is_timestamp', isTimestamp('created_at')),
    check('item_types_deleted_at_is_timestamp', isTimestamp('deleted_at')),
  ],
);

/**
 * A named instruction for Claude, once kept in the dock ("Keep your agents in a
 * dock, and choose which each dashboard shows", issue 570), and kept as a row
 * since the dock was retired (issue 1165) because the Runs it started name it. Account-wide, the
 * same scope `itemTypes` above has and for the same reason: which Agents you
 * have is not a fact about any one Workspace.
 *
 * **Tombstoned, not deleted**, exactly as `itemTypes` is: `hiddenDashboardAgents`
 * below points at one under RESTRICT, and a row that stays is what keeps that
 * key satisfied without either table having to clean up after the other.
 */
export const agents = sqliteTable(
  'agents',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    name: text('name').notNull(),
    foldedName: text('folded_name').notNull(),
    color: text('color').notNull(),
    engine: text('engine').notNull().$type<AgentEngine>(),
    message: text('message').notNull(),
    asksForPrompt: integer('asks_for_prompt', { mode: 'boolean' }).notNull(),
    startsInProgress: integer('starts_in_progress', { mode: 'boolean' }).notNull(),
    position: integer('position').notNull().default(0),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
    /**
     * When the Agent was retired ("Retire the agents' dock and routines,
     * keeping what each agent knew", issue 1165) - turned into a remembered
     * sentence, or passed over and logged. Null until then, which is what the
     * retirement looks for, so it converts each Agent once.
     */
    retiredAt: text('retired_at'),
    /**
     * What it became: `sentence`, or why it became none (`deleted`, `empty`,
     * `unknown-placeholder`, `too-long`, `points-somewhere`, `full`). Read by
     * nothing; kept so a person can ask where an Agent went.
     */
    retiredAs: text('retired_as'),
  },
  (t) => [
    uniqueIndex('agents_tenant_live_folded_name')
      .on(t.tenantId, t.foldedName)
      .where(sql`${t.deletedAt} IS NULL`),
    check('agents_color_is_known', oneOf('color', AGENT_COLORS)),
    check('agents_engine_is_known', oneOf('engine', AGENT_ENGINES)),
    check('agents_position_is_an_order', sql.raw('position >= 0')),
    check('agents_created_at_is_timestamp', isTimestamp('created_at')),
    check('agents_deleted_at_is_timestamp', isTimestamp('deleted_at')),
    check('agents_retired_at_is_timestamp', isTimestamp('retired_at')),
  ],
);

/**
 * Which Agents are hidden on which Dashboard ("Hiding and showing are per
 * dashboard", issue 570) - one row per hide, removed by the matching show.
 *
 * **No cleanup on either side's delete.** Both `dashboards` and `agents` are
 * tombstoned rather than erased, so a row here never outlives the id it
 * names - it simply stops mattering, because a tombstoned Dashboard is read
 * by nothing and a tombstoned Agent is filtered out of the live list the dock
 * draws its "hidden here" count from (`listHiddenAgents`, repo.ts). RESTRICT
 * is therefore never asked to refuse anything a real delete would have hit.
 */
export const hiddenDashboardAgents = sqliteTable(
  'hidden_dashboard_agents',
  {
    tenantId: text('tenant_id').notNull(),
    dashboardId: text('dashboard_id')
      .notNull()
      .references(() => dashboards.id, { onDelete: 'restrict' }),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'restrict' }),
    hiddenAt: text('hidden_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.dashboardId, t.agentId] }),
    index('hidden_dashboard_agents_tenant_dashboard').on(t.tenantId, t.dashboardId),
    check('hidden_dashboard_agents_hidden_at_is_timestamp', isTimestamp('hidden_at')),
  ],
);

/**
 * **Created and never read.** The account-wide switch of an Agent that was
 * built in rather than made, which no longer exists; dropping the table is its
 * own, contract, change.
 */
export const accountAgentSettings = sqliteTable('account_agent_settings', {
  tenantId: text('tenant_id').primaryKey(),
  askClaudeEnabled: integer('ask_claude_enabled', { mode: 'boolean' }).notNull(),
});

export const items = sqliteTable(
  'items',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    /**
     * Whether anybody has said which Workspace this Item belongs to ("Capture
     * something before you know which workspace it belongs to", issue 165).
     * False means it belongs to none and shows in every Workspace's Inbox;
     * `workspace_id` then holds the Workspace it was captured from.
     *
     * **The default is `1`, and that direction is the point.** `ADD COLUMN`
     * gives every row that already existed the default, and every one of them
     * was captured into a Workspace deliberately - so the default is what
     * makes this change a single statement with no backfill to half-apply.
     * It is also the safe direction for a write that forgets the column: the
     * Item stays in its own Workspace rather than appearing in all of them.
     *
     * Carries no CHECK holding it to a flag, unlike `unseen` beside it: a
     * column added to a live table cannot get one, because SQLite attaches
     * CHECKs only when a table is created and `items` is rebuilt only when its
     * structure changes. Same
     * trade `completed_at` records below.
     */
    workspaceDecided: integer('workspace_decided', { mode: 'boolean' })
      .notNull()
      .default(true),

    // -- write-once column --
    capturedMessage: text('captured_message'),
    /**
     * The device's time zone when the person captured this ("Read a due date
     * you say when you capture, on your own calendar", issue 1077) - read with
     * `created_at` for the calendar day a stated due date counts from. Nullable
     * and carries no CHECK, the same shape `priority_set_at` is; NULL on every
     * Item from before it, and on every Item another front door made.
     */
    capturedTimeZone: text('captured_time_zone'),

    // -- source-owned columns --
    source: text('source').$type<StoredSource>().notNull(),
    /**
     * Which connector or front door carried this Item in, for any Item not
     * captured inside Cockpit ("Save a Teams message to Cockpit", issue 486).
     *
     * **`source` keeps `internal` for such an Item and this says what it
     * really is**, because `items_source_is_known` was created with five
     * values and widening a CHECK means rebuilding a table that four others
     * point at under RESTRICT (`STORED_SOURCES` above, and
     * `0038-item-source-connector`). The read coalesces the two, so nothing
     * above this file sees the split.
     *
     * Nullable and carries no CHECK, for the reason `texts_settled_at` gives.
     */
    sourceConnector: text('source_connector').$type<Source>(),
    sourceId: text('source_id'),
    sourceLink: text('source_link'),
    sender: text('sender'),
    sourceTimestamp: text('source_timestamp'),
    sourceResolvedAt: text('source_resolved_at'),

    // -- app-owned columns --
    title: text('title').notNull(),
    description: text('description'),
    /**
     * When a person took the two texts above over from Cockpit, and null while
     * they are still Cockpit's to replace ("Clean up a captured note into a
     * clear title and a fuller message", issue 296).
     *
     * Nullable, which is what makes the change that added it a single statement
     * with no backfill: every row that already existed gets NULL, and NULL is
     * the safe direction only because nothing enqueues those rows for
     * enrichment - a title written by hand before this shipped is unreachable
     * by construction rather than by this column's value.
     *
     * Carries no CHECK holding it to a timestamp, unlike the columns created
     * with the table: SQLite attaches CHECKs only when a table is created and
     * `items` is rebuilt only when its structure changes. Same trade `completed_at` and `workspace_decided` record above.
     */
    textsSettledAt: text('texts_settled_at'),
    /**
     * When Cockpit proposed the two texts above, and null while nothing has
     * been - either enrichment has not run yet, or never will ("Learn how you
     * write from the titles you correct", issue 394; `docs/text-learning.md`,
     * "What is stored"). Tells a real proposal apart from the mechanical write
     * `capture_item` makes to `title` and `description`, which is what lets a
     * later correction be told apart from a title written by hand from the
     * start.
     *
     * **Written once, by `applyProposedTexts` alone, and never cleared.**
     * `capture_item` never touches it - the same asymmetry `proposed_panel_id`
     * has with `applyProposedPanel` below - and `applyProposedTexts` itself
     * already refuses once `texts_settled_at` is set, so this can only ever be
     * written before that happens.
     *
     * Nullable and carries no CHECK, for the reason `texts_settled_at` above
     * does: `items` is rebuilt only when its structure changes.
     */
    textsProposedAt: text('texts_proposed_at'),
    /**
     * The other ways this note could genuinely be read, where Cockpit found
     * any ("Offer the other readings when a captured note says two things",
     * issue 297). Written together with `title` and `description`
     * (`applyProposedTexts`), so it obeys the same rule `texts_settled_at`
     * does: once a person has taken the texts over there is nothing left for
     * an alternate reading to be an alternative to.
     *
     * **JSON in a text column, the first of its kind in this schema.** A
     * reading is small, bounded to two or three, and read back whole with the
     * Item that holds it - nothing ever queries into one, which is the case a
     * table earns itself and this does not have. `mode: 'json'` is what makes
     * the column round-trip as `ItemReading[] | null` rather than as a string
     * this file would have to (de)serialize by hand.
     *
     * Nullable for the reason `texts_settled_at` is: SQLite accepts a new
     * column on a live table only with a default of NULL or a constant, and
     * `items` is rebuilt only when its structure changes. Carries no CHECK for the same reason that column carries none -
     * SQLite attaches CHECKs only when a table is created.
     */
    readings: text('readings', { mode: 'json' }).$type<ItemReading[]>(),
    /**
     * The Panel Cockpit proposes this Item belongs on, and why - offered
     * rather than filed ("Propose where a captured note belongs, without
     * filing it there", issue 298). Null where nothing was proposed, which is
     * a real answer.
     *
     * **No settled flag beside it, unlike `texts_settled_at` above.** A
     * routing settles by being filed, which is a row in `panel_items` and not
     * a state on the Item, so there is nothing here for a person taking the
     * proposal over to write - the Item simply leaves the Inbox, which is the
     * only place a proposal is drawn.
     *
     * Nullable and carries no CHECK, for the reason `type_id` and
     * `texts_settled_at` do: `items` is rebuilt only when its structure
     * changes, and SQLite accepts a new
     * column with a REFERENCES clause only when its default is NULL.
     */
    proposedPanelId: text('proposed_panel_id').references(() => panels.id, { onDelete: 'restrict' }),
    proposedPanelReason: text('proposed_panel_reason'),
    /**
     * How sure the proposal above is, `clear` or `closest` ("Propose the
     * closest Panel at capture, and draw a less certain one dashed", issue
     * 1107). NULL where nothing said - every proposal from before it, and a
     * re-proposal not asked - which reads as `clear`. No CHECK, for the reason
     * `proposed_panel_id` has none.
     */
    proposedPanelFit: text('proposed_panel_fit').$type<PanelFit>(),
    /**
     * **Unused since the window opens on the Item restated** ("Send to Claude: the
     * prompt adds instructions nobody asked for…", issue 2143): nothing reads or
     * writes it, and a later contract step drops it. It held what Cockpit proposed
     * doing with this Item - Cowork, Claude Code, or nothing - as JSON ("Propose
     * what to do with each item before you look", issue 1161). No CHECK, for the
     * reason `proposed_panel_id` has none.
     */
    claudeProposals: text('claude_proposals', { mode: 'json' }).$type<unknown[]>(),
    /**
     * The ranked ways this waiting note could be filed, as one JSON list
     * replaced whole ("Inbox filing suggestions: a waiting note only ever gets
     * one Panel proposed", issue 2037): up to nine, each a Panel, a parent or a
     * merge target with a reason and how sure; the suggestion job writes three
     * at most, a Panel first (issue 2128). Written by
     * `propose_filing_suggestions` alone, which checks every entry as it lands,
     * and read back with the Item; never filtered or sorted on, so **no index**.
     * NULL until worked out. No CHECK, for the reason `claude_proposals` has none.
     */
    filingSuggestions: text('filing_suggestions', { mode: 'json' }).$type<FilingSuggestion[]>(),
    /**
     * The addresses of everyone on the conversation this Item follows but you, as
     * one JSON list of at most `ITEM_ADDRESSES_MOST` lower-case addresses, the
     * first reported first ("Inbox filing suggestions: a Gmail email's addresses
     * are dropped when it is brought in…", issue 2168). NULL where none is known:
     * every Item from before, a note you typed, another source. Written by
     * `follow_conversation`, `record_conversation_turn` and `follow_email`, which only add to it;
     * read by Item id for the filing suggestion and by the refresh after a filing, which picks the waiting Items sharing an address (issue 2170), never filtered or sorted on, so
     * **no index**, and **never sent to the browser**: `itemColumns` (repo.ts)
     * leaves it out. No CHECK, for the reason `claude_proposals` has none.
     */
    addresses: text('addresses', { mode: 'json' }).$type<string[]>(),
    /**
     * What kind of thing it is ("Capture a thought or an action, and see which
     * it is", issue 155). Nullable, which is what let it be added at all:
     * SQLite accepts a new column with a REFERENCES clause only when its
     * default is NULL, and `items` is rebuilt only when its structure changes.
     */
    typeId: text('type_id').references(() => itemTypes.id, { onDelete: 'restrict' }),
    nextAction: text('next_action'),
    /**
     * Finished with, and when ("An item is either yours to deal with or
     * finished with", issue 154). Carries no CHECK: a nullable column only the
     * command handlers write is not worth rebuilding three tables for, which is
     * the trade `workspaces.deleted_at` already records.
     */
    completedAt: text('completed_at'),
    /**
     * When work on this started ("Mark an item In progress, and see since
     * when", issue 568) - `itemStatus` (`@cockpit/shared`) reads To do,
     * In progress and Done off this and `completed_at` together. Nullable and
     * carries no CHECK, the same trade `completed_at` above already records.
     */
    startedAt: text('started_at'),
    /**
     * When this first started waiting for a reply ("Set an Item Waiting for
     * reply, and wait again after chasing", issue 1463) - the third time
     * `itemStatus` reads, after `completed_at` and before `started_at`. NULL on
     * every Item from before it, which is not waiting. Nullable and carries no
     * CHECK, the same trade `started_at` records.
     */
    waitingSince: text('waiting_since'),
    /**
     * The stage it is at inside In progress, an id from one of its Workspace's
     * `stage_lists`, and NULL for none ("Board view: an Item's step in a
     * process can't be recorded", issue 1895). Cleared by Done, To do and plain
     * In progress, so a closed Item holds none; a row closed before Done cleared
     * it may still store one, which nothing reads ("Item status: a closed Item
     * keeps the stage it left from…", issue 2136). Read with the Item and grouped
     * on the device, never filtered on, so no index; **no REFERENCES**, since a
     * stage is an entry in a list's JSON, and `set_started` and a reopen
     * (`set_done` with done false) are the writers, naming or landing only a
     * live stage of the Item's Workspace.
     */
    stageId: text('stage_id'),
    /**
     * How it ended, an id from the `endings` of one of its Workspace's
     * `stage_lists`, and NULL for none ("Endings: closing an Item records
     * nothing about how it ended", issue 1956). Written by `set_done` alone,
     * only while the Item is done, and cleared by reopening it. Grouped and
     * filtered on within one Panel's filings, never on its own, so no index;
     * **no REFERENCES**, since an ending is an entry in a list's JSON, and
     * `set_done` names only a live ending of a Panel the Item is filed on.
     */
    endingId: text('ending_id'),
    /**
     * The word or short phrase the Item is filed under, as typed and trimmed,
     * and NULL for none ("Item categories: an Item can't be given a category",
     * issue 1997). Written by `set_item_category` alone. **No index**, since no
     * store query filters or sorts by it: grouping, sorting and suggestions run
     * on the device. **No CHECK** on its length, which is the product's to tune,
     * so the command's contract (`itemCategorySchema`) is the lock.
     */
    category: text('category'),
    /**
     * One of the eight swatch names the Item is marked with, and NULL for none
     * ("Item colour: an Item can't carry a mark of your own", issue 2152).
     * Written by `set_item_colour` alone. **No index**, since no store query
     * filters or sorts by it. **No CHECK**, since the swatch list is the
     * product's to tune: the command's contract (`swatchSchema`) is the lock,
     * and a read treats a name it does not know as none.
     */
    colour: text('colour').$type<Swatch>(),
    /**
     * The one image attachment of this Item that stands for it ("Item form:
     * there is no way to mark which image stands for an Item", issue 1863),
     * and null while none does. Carries no index, no foreign key and no CHECK:
     * no filter or sort reads it, `attachments` rows are hard-deleted and
     * nothing restricts that, and a Merge may leave it naming a file that has
     * moved to another Item, so a reader checks the file is the Item's own.
     * Written by `set_thumbnail`, cleared by `remove_attachment` naming it.
     */
    thumbnailAttachmentId: text('thumbnail_attachment_id'),
    priority: text('priority').$type<Priority>(),
    /**
     * When the person first set or cleared `priority` ("Read a priority you
     * say when you capture", issue 1076) - the marker the note's reading is
     * refused by. Nullable and carries no CHECK, the same shape
     * `texts_settled_at` is; NULL on every Item from before it, whose
     * priority, if any, the empty-field rule protects instead.
     */
    prioritySetAt: text('priority_set_at'),
    dueDate: text('due_date'),
    /**
     * When `dueDate` was last set ("Colour an action's own deadline as it
     * approaches, and mark it red once passed", issue 473). Nullable and
     * carries no CHECK, the same shape `readings` and `texts_settled_at` are.
     */
    dueDateSetAt: text('due_date_set_at'),
    /**
     * When the person first set or cleared `due_date` ("Read a due date you say
     * when you capture, on your own calendar", issue 1077) - the marker the
     * note's reading is refused by, as `priority_set_at` is for the priority.
     * Not `due_date_set_at`, which a clear empties: a deliberate clear has to
     * count as set. Nullable and carries no CHECK, as that column is.
     */
    dueDateChosenAt: text('due_date_chosen_at'),
    /**
     * How often this Item repeats ("Recurring items: there is no way to make an
     * Item repeat from the Item itself", issue 2234): one of daily, weekly,
     * monthly, quarterly or yearly, and NULL for an Item that does not repeat -
     * every Item from before it. Written by `set_repeat`, and by the finish or
     * dismissal that makes the next Item, which carries it on. **No index**: no
     * store query filters or sorts by it, and the Workspace read carries it with
     * the Item. **No CHECK**: the command's contract (`repeatFrequencySchema`) is
     * the lock, so a value outside the five is never written by this release.
     */
    repeatFrequency: text('repeat_frequency').$type<RepeatFrequency>(),
    /**
     * The day the schedule counts from, a `YYYY-MM-DD` date: the Item's due date
     * where it has one, moved with it, and the day it was made to repeat where it
     * has none. Counting every later day from this one is what lets a monthly
     * 31st fall on a shorter month's last day and return to the 31st. NULL with
     * `repeat_frequency`. **No index, no CHECK**, for the reason it has none.
     */
    repeatAnchorOn: text('repeat_anchor_on'),
    /**
     * The time zone "never before today" is judged in, as the device sent it
     * when the schedule was set, and NULL with `repeat_frequency`. **No index, no
     * CHECK**: `set_repeat`'s contract (`captureTimeZoneSchema`) is the lock.
     */
    repeatTimeZone: text('repeat_time_zone'),
    /**
     * How many Items this one holds, and how many of those are done ("2 of 3
     * done"; issue 1824): its live `item_children` rows whose Item is not
     * dismissed, counted again in the transaction of every change that files,
     * unfiles, finishes, reopens, dismisses or restores one of them
     * (`item-children.ts`), so a read never counts history. 0 on an Item that
     * holds nothing. No CHECK, for the reason `completed_at` has none.
     */
    childrenCount: integer('children_count').notNull().default(0),
    childrenDone: integer('children_done').notNull().default(0),
    /**
     * The Item this one was merged into ("Brainstorming: related loose notes
     * can't be brought together", issue 1826): set on each original of a Merge
     * in the transaction that dismisses it, so the dismissal reads as *Merged
     * into …*, and cleared by `unmerge_items`. Null on every Item that never
     * was. No REFERENCES, for the reason `proposed_panel_id` has none, and no CHECK.
     */
    mergedIntoId: text('merged_into_id'),
    /**
     * **Unused since the parent story was removed** ("Parent story: Claude rewrites a parent's description from its
     * children…", issue 2084): nothing reads or writes it, and a later contract step drops it. It held whether Claude
     * kept this Item's description up to date as Items joined or left it.
     */
    keepsStory: integer('keeps_story', { mode: 'boolean' }).notNull().default(false),
    /**
     * **Unused since the parent story was removed**, as `keepsStory` is: what Claude rewrote this Item's description to,
     * kept for a Review, and when it was written. Rows still hold what they held.
     */
    storyProposal: text('story_proposal'),
    storyProposedAt: text('story_proposed_at'),
    unseen: integer('unseen', { mode: 'boolean' }).notNull().default(false),
    deletedAt: text('deleted_at'),
    /**
     * The stage a Panel's or Dashboard's delete cleared from this Item, and the id of that Panel or Dashboard
     * ("MCP structure tools: a Panel or Dashboard deleted over MCP can't be put back…", issue 2317); NULL on an Item no
     * delete cleared, or one cleared before deletes kept it. Written by `delete_panel` and `delete_dashboard` wherever the
     * one-flow rule clears a stage, so the latest delete wins, and read and cleared by `restore_panel` and
     * `restore_dashboard`, which put the stage back where the Item is still open, started and without one. **No
     * REFERENCES**: added by `ADD COLUMN`, and `stage_cleared_by` names a Panel or a Dashboard. Read through
     * `items_tenant_stage_cleared_by` alone.
     */
    stageBeforeDelete: text('stage_before_delete'),
    stageClearedBy: text('stage_cleared_by'),

    /**
     * Dead columns, kept because they cannot go. `status` is written
     * `DEAD_STATUS_VALUE` on every insert to satisfy NOT NULL and its CHECK,
     * and read nowhere; `focus_horizon` and `snoozed_until` are never written
     * at all. Focus horizons come back with "Goals: mark actions, panels and
     * dashboards as goals per horizon" (issue 38) as a decision rather than as
     * a menu entry, and may well not reuse these.
     */
    status: text('status').notNull(),
    focusHorizon: text('focus_horizon'),
    snoozedUntil: text('snoozed_until'),

    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    index('items_tenant_workspace_status').on(t.tenantId, t.workspaceId, t.status),
    // Ordered for `itemsToRead`'s cursor walk (repo.ts) - `tenant_id` alone
    // picks out nothing within one account, so the index has to carry `id`
    // too for the `id > ?` range and the walk's own order to use it.
    index('items_tenant_id').on(t.tenantId, t.id),
    // A restore's read of the Items its delete cleared a stage from, bounded by them however many the account holds;
    // partial, since only a delete writes the column.
    index('items_tenant_stage_cleared_by').on(t.tenantId, t.stageClearedBy).where(sql`${t.stageClearedBy} IS NOT NULL`),
    // `STORED_SOURCES`, not `sourceSchema`: the five this column was created
    // with are the five it may hold, and any other lives in `source_connector`
    // beside it.
    check('items_source_is_known', oneOf('source', STORED_SOURCES)),
    check('items_status_is_known', oneOf('status', DEAD_STATUSES)),
    check('items_focus_horizon_is_known', oneOf('focus_horizon', DEAD_FOCUS_HORIZONS)),
    check('items_priority_is_known', oneOf('priority', prioritySchema.options)),
    // STRICT gets this column to INTEGER; this gets it to a flag.
    check('items_unseen_is_flag', sql.raw('unseen IN (0, 1)')),
    check('items_due_date_is_date', isDate('due_date')),
    check('items_source_timestamp_is_timestamp', isTimestamp('source_timestamp')),
    check('items_source_resolved_at_is_timestamp', isTimestamp('source_resolved_at')),
    check('items_snoozed_until_is_timestamp', isTimestamp('snoozed_until')),
    check('items_deleted_at_is_timestamp', isTimestamp('deleted_at')),
    check('items_created_at_is_timestamp', isTimestamp('created_at')),
    check('items_updated_at_is_timestamp', isTimestamp('updated_at')),
  ],
);

/**
 * Which items are filed on which panels, and where each sits in its panel's
 * order ("Panels hold the items filed into them, and the Inbox holds the rest",
 * issue 36). The Inbox is the absence of a row here: every open item filed on
 * no live panel.
 *
 * **Many-to-many from the first change, and that is the whole point of the
 * shape.** The command that lands with it moves an item to one panel, so the
 * table it *needs* is one panel per item - and building it to that need
 * (`items.panel_id`, or a unique index on `item_id`) would make adding an item
 * to a second panel a rebuild of a table that by then has children, copying
 * every row pointing at it out and back (`rebuildTable`, rebuild.ts). So
 * nothing constrains `item_id`: an item has a row per panel it is filed on, as
 * many as there are panels.
 *
 * **`(panel_id, item_id)` is the key**, for the reason `panel_placements` has a
 * two-column one: an item is filed on a panel once, and that pair is what has
 * to be unique anyway, so a generated id would only add an index to guard.
 *
 * **Deleted for real, not tombstoned.** A filing is a link, and links here are
 * deleted - an association carries no `deleted_at` and neither does a
 * placement; tombstones are for items and for the boxes they live in. A
 * tombstoned link would also collide with its own dead row on the primary key
 * the moment an item was moved off a panel and back onto it. The append-only
 * history of where things were filed, which the filing suggestion's replay
 * rebuilds placement from (`placementAsOf`), is the command log - which carries no foreign keys precisely so it outlives
 * what it refers to.
 */
export const panelItems = sqliteTable(
  'panel_items',
  {
    tenantId: text('tenant_id').notNull(),
    panelId: text('panel_id')
      .notNull()
      .references(() => panels.id, { onDelete: 'restrict' }),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    position: integer('position').notNull(),
    /** When this row was last rewritten, which every rewrite of the Panel's order resets for all its rows. */
    createdAt: text('created_at').notNull(),
    /**
     * When a person's filing landed the Item on this Panel ("Capture: offer
     * today's and this week's most-used Panels…", issue 1743), the command's own
     * time like `created_at`, and carried unchanged through every later rewrite
     * of the Panel's order. Null for a filing a source or a recurring item made
     * on its own, and for every row filed before the column existed: never
     * counted as used.
     */
    filedAt: text('filed_at'),
  },
  (t) => [
    primaryKey({ columns: [t.panelId, t.itemId] }),
    // Read per panel to draw one, and per item to decide whether it is in the
    // Inbox. Two indexes because the primary key only serves the first: a
    // lookup by item alone cannot use a key that leads with the panel.
    index('panel_items_tenant_panel').on(t.tenantId, t.panelId),
    index('panel_items_tenant_item').on(t.tenantId, t.itemId),
    // The most-used read's "filed in the last 7 days", a range on the stamp.
    index('panel_items_tenant_filed').on(t.tenantId, t.filedAt),
    check('panel_items_position_is_an_order', sql.raw('position >= 0')),
    check('panel_items_created_at_is_timestamp', isTimestamp('created_at')),
    check('panel_items_filed_at_is_timestamp', isTimestamp('filed_at')),
  ],
);

/**
 * Every Item inside another Item, and where it sits in that Item's order
 * ("Brainstorming: an Item can't hold other Items", issue 1825). **Every
 * parent is an Item**: what is filed on a Panel is `panel_items` ("Brainstorming:
 * a Panel is an Item nobody can open", issue 1846), and the rows once written
 * under the Items older Panels were given went with those Items
 * (`0118-panels-items-deleted`).
 *
 * - **Tombstoned, unlike `panel_items`**: taking an Item out sets `deleted_at`,
 *   and putting it back clears it, so the key below is never met twice.
 * - **`x`, `y`, `w`, `h` and `collapsed`** are a card's place on a whiteboard,
 *   null and 0 for everything else; nothing writes them yet.
 */
export const itemChildren = sqliteTable(
  'item_children',
  {
    tenantId: text('tenant_id').notNull(),
    parentId: text('parent_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    childId: text('child_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    position: integer('position').notNull().default(0),
    x: real('x'),
    y: real('y'),
    w: real('w'),
    h: real('h'),
    collapsed: integer('collapsed', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
    /**
     * The Item this link came from by a Merge into the parent ("Merge: an Item
     * merged into another…", issue 2090): a child of the merged Item put inside
     * the Item merged into. Undo of that Merge takes out exactly the links
     * carrying the merged Item's id, read by parent through
     * `item_children_tenant_parent` and filtered here among one parent's
     * children, so **no index**. Null on every other link, and on every link
     * from before it, which no Merge made. No REFERENCES and no CHECK, for the
     * reason `items.merged_into_id` has none.
     */
    mergedFromId: text('merged_from_id'),
  },
  (t) => [
    primaryKey({ columns: [t.parentId, t.childId] }),
    // Where an Item is held, for the counts its holders keep and, from the
    // switch, the Inbox; and what one Item holds, in order.
    index('item_children_tenant_child')
      .on(t.tenantId, t.childId)
      .where(sql`${t.deletedAt} IS NULL`),
    index('item_children_tenant_parent')
      .on(t.tenantId, t.parentId)
      .where(sql`${t.deletedAt} IS NULL`),
    check('item_children_position_is_an_order', sql.raw('position >= 0')),
    check('item_children_collapsed_is_a_flag', sql.raw('collapsed IN (0, 1)')),
    check('item_children_created_at_is_timestamp', isTimestamp('created_at')),
    check('item_children_deleted_at_is_timestamp', isTimestamp('deleted_at')),
  ],
);

/**
 * A box drawn on a whiteboard Panel ("Brainstorming: give every Dashboard a
 * whiteboard of its own", issue 1829; "Whiteboard Panels: the whiteboard is a
 * pane every Dashboard carries…", issue 1917): a name, one of the swatches or
 * none, a frame and a collapsed flag, on open space or inside another box to
 * any depth. Never an Item. `x` and `y` are relative to the box it sits in,
 * else to the board.
 *
 * - **Belongs to its Panel** (`panel_id`), so moving the Panel to another
 *   Dashboard rewrites none of its rows, and deleting it hides them.
 * - **Tombstoned**: *Delete box…* stamps it, the boxes inside it and their
 *   cards with one `deleted_at`, which is how its Undo finds them again.
 * - **`parent_box_id` points at no table**: a box moved into one drawn after it
 *   would otherwise be a row a restore, writing rows in the order they were
 *   made, cannot insert before its parent. The commands keep it on one board
 *   and out of a circle.
 * - **`colour`** has no CHECK: the swatch list grows with the command's schema
 *   (`SWATCHES`).
 */
export const boardBoxes = sqliteTable(
  'board_boxes',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    panelId: text('panel_id')
      .notNull()
      .references(() => panels.id, { onDelete: 'restrict' }),
    parentBoxId: text('parent_box_id'),
    label: text('label').notNull(),
    colour: text('colour'),
    x: real('x').notNull(),
    y: real('y').notNull(),
    w: real('w').notNull(),
    h: real('h').notNull(),
    collapsed: integer('collapsed', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (t) => [
    // A board's boxes, for the Workspace's read.
    index('board_boxes_tenant_panel')
      .on(t.tenantId, t.panelId)
      .where(sql`${t.deletedAt} IS NULL`),
    check('board_boxes_size_is_positive', sql.raw('w > 0 AND h > 0')),
    check('board_boxes_collapsed_is_a_flag', sql.raw('collapsed IN (0, 1)')),
    check('board_boxes_created_at_is_timestamp', isTimestamp('created_at')),
    check('board_boxes_deleted_at_is_timestamp', isTimestamp('deleted_at')),
  ],
);

/**
 * One Item placed on one whiteboard Panel (issues 1829 and 1917): at most one
 * live card per Item per whiteboard Panel, on open space or in one box of that
 * board. A live card files its Item (issue 2281), so one with a card is out of
 * the Inbox, and the changes that would take it off the board - dismissing it,
 * moving it to the Inbox, taking it off the Panel - take its cards off in the
 * same transaction (`board.ts`). `x` and `y` are relative
 * to its box, else to the board.
 *
 * Tombstoned: taking a card off, dismissing its Item or deleting its box stamps
 * `deleted_at`, and each Undo clears it again where the Item may still be placed.
 */
export const boardCards = sqliteTable(
  'board_cards',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    panelId: text('panel_id')
      .notNull()
      .references(() => panels.id, { onDelete: 'restrict' }),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    boxId: text('box_id').references(() => boardBoxes.id, { onDelete: 'restrict' }),
    x: real('x').notNull(),
    y: real('y').notNull(),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (t) => [
    uniqueIndex('board_cards_panel_live_item')
      .on(t.panelId, t.itemId)
      .where(sql`${t.deletedAt} IS NULL`),
    // A board's cards, for the Workspace's read; an Item's cards, for the changes that take them off.
    index('board_cards_tenant_panel')
      .on(t.tenantId, t.panelId)
      .where(sql`${t.deletedAt} IS NULL`),
    index('board_cards_tenant_item')
      .on(t.tenantId, t.itemId)
      .where(sql`${t.deletedAt} IS NULL`),
    check('board_cards_created_at_is_timestamp', isTimestamp('created_at')),
    check('board_cards_deleted_at_is_timestamp', isTimestamp('deleted_at')),
  ],
);

/**
 * A Workspace's line kinds ("Brainstorming: the whiteboard can't show how Items
 * connect", issue 1831): a name, a style, one of the swatches and an
 * arrowhead or none, for the links between its Items. *Leads to* and *Related*
 * carry a `role` and an id made from the Workspace's (`fixedLineKindId`); they
 * are written the first time the Workspace links or adds a kind, the read
 * supplying them until then, and are never renamed or deleted. `position` keeps
 * the added ones in the order they were made.
 *
 * - **Tombstoned**: deleting a kind stamps `deleted_at` and leaves its links
 *   naming it; the read draws them *Related*, and its Undo clears the stamp.
 * - **`style`, `colour` and `role`** have no CHECK, for the reason
 *   `board_boxes.colour` has none: the command's schema is the one writer.
 */
export const lineKinds = sqliteTable(
  'line_kinds',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    foldedName: text('folded_name').notNull(),
    style: text('style').notNull(),
    colour: text('colour').notNull(),
    arrow: integer('arrow', { mode: 'boolean' }).notNull(),
    role: text('role'),
    position: integer('position').notNull(),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (t) => [
    // No two live kinds of a Workspace share a name, whatever its capitals.
    uniqueIndex('line_kinds_workspace_live_folded_name')
      .on(t.tenantId, t.workspaceId, t.foldedName)
      .where(sql`${t.deletedAt} IS NULL`),
    // A Workspace's kinds, for its read and the picker.
    index('line_kinds_tenant_workspace')
      .on(t.tenantId, t.workspaceId)
      .where(sql`${t.deletedAt} IS NULL`),
    check('line_kinds_arrow_is_a_flag', sql.raw('arrow IN (0, 1)')),
    check('line_kinds_created_at_is_timestamp', isTimestamp('created_at')),
    check('line_kinds_deleted_at_is_timestamp', isTimestamp('deleted_at')),
  ],
);

/**
 * A Workspace's stage lists ("Board view: a Panel has no stages of its own",
 * issue 1894): one row per list, holding its stages in board order as the JSON
 * `stagesAsStored` writes, each with a permanent id, its name and whether it is
 * deleted. Panels point at a list (`panels.stage_list_id`); linked Panels point
 * at the same one.
 *
 * - **Never deleted**: a deleted stage stays in its list marked deleted, so an
 *   Item in it can still be named, and a list no live Panel points at is left
 *   in place.
 * - **`stages` is text read defensively, with no CHECK**, for the reasons
 *   `panels.filter_conditions` gives: a shape this release cannot parse reads
 *   as a list with no stages, and `set_panel_stages`' schema is the one writer.
 * - **`endings` is the list's kinds of Done** ("Endings: a Panel's stages have
 *   no endings to choose from", issue 1955): the same JSON as `stages`, read
 *   the same way, `'[]'` for a list that never had any. A save that sends no
 *   endings leaves the column alone, so an older tab saving steps cannot mark
 *   them deleted.
 */
export const stageLists = sqliteTable(
  'stage_lists',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    stages: text('stages').notNull(),
    endings: text('endings').notNull().default('[]'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    // A Workspace's lists, for its read.
    index('stage_lists_tenant_workspace').on(t.tenantId, t.workspaceId),
    check('stage_lists_created_at_is_timestamp', isTimestamp('created_at')),
    check('stage_lists_updated_at_is_timestamp', isTimestamp('updated_at')),
  ],
);

/**
 * A link from one Item to another of the same Workspace, of one of its line
 * kinds, with an optional label of its own ("Brainstorming: the whiteboard
 * can't show how Items connect", issue 1831). It belongs to the two
 * Items, not to a board: every board holding a card for each draws it. A link
 * touching a dismissed Item is in no read until that Item is back.
 *
 * Tombstoned: *Remove link* stamps `deleted_at`, and its Undo clears it.
 */
export const itemLinks = sqliteTable(
  'item_links',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    fromItemId: text('from_item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    toItemId: text('to_item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    kindId: text('kind_id')
      .notNull()
      .references(() => lineKinds.id, { onDelete: 'restrict' }),
    label: text('label'),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  (t) => [
    // The links touching the Items the Workspace's read carries, from each end, and an Item's for Relations.
    index('item_links_tenant_from')
      .on(t.tenantId, t.fromItemId)
      .where(sql`${t.deletedAt} IS NULL`),
    index('item_links_tenant_to')
      .on(t.tenantId, t.toItemId)
      .where(sql`${t.deletedAt} IS NULL`),
    check('item_links_not_to_itself', sql.raw('from_item_id <> to_item_id')),
    check('item_links_created_at_is_timestamp', isTimestamp('created_at')),
    check('item_links_deleted_at_is_timestamp', isTimestamp('deleted_at')),
  ],
);

/**
 * A free line on one whiteboard Panel (*Draw line*, "Brainstorming: the
 * whiteboard can't show how Items connect", issue 1831): two points on the
 * board itself and an optional label, empty for none. It belongs to that
 * Panel's board alone (`panel_id`, issue 1917). Tombstoned:
 * *Remove line* stamps `deleted_at`, and its Undo clears it.
 *
 * Each end may be held to a dot ("Whiteboard lines: a free line drawn to a
 * card's dot is left behind when the card moves…", issue 2066): `start_on` and
 * `end_on` name a card or a box of the same board, so they point at no table,
 * as `board_boxes.parent_box_id` does; `*_inside` the Item inside that card's
 * unfolded card whose dot it is, or null; `*_side` the side. All null is a loose
 * end. The points stay the last place each end was drawn, where it is drawn
 * while what it is held to is off the board.
 */
export const boardLines = sqliteTable(
  'board_lines',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    panelId: text('panel_id')
      .notNull()
      .references(() => panels.id, { onDelete: 'restrict' }),
    x1: real('x1').notNull(),
    y1: real('y1').notNull(),
    x2: real('x2').notNull(),
    y2: real('y2').notNull(),
    label: text('label').notNull(),
    createdAt: text('created_at').notNull(),
    deletedAt: text('deleted_at'),
    startOn: text('start_on'),
    startInside: text('start_inside'),
    startSide: text('start_side'),
    endOn: text('end_on'),
    endInside: text('end_inside'),
    endSide: text('end_side'),
  },
  (t) => [
    // A board's free lines, for the Workspace's read.
    index('board_lines_tenant_panel')
      .on(t.tenantId, t.panelId)
      .where(sql`${t.deletedAt} IS NULL`),
    check('board_lines_created_at_is_timestamp', isTimestamp('created_at')),
    check('board_lines_deleted_at_is_timestamp', isTimestamp('deleted_at')),
    // Written by `ALTER TABLE … ADD COLUMN`, so each is the column's own CHECK in the store.
    check('board_lines_start_side_is_a_side', sql.raw(`start_side IN ('top', 'right', 'bottom', 'left')`)),
    check('board_lines_end_side_is_a_side', sql.raw(`end_side IN ('top', 'right', 'bottom', 'left')`)),
  ],
);

/**
 * The sides one link is held to on one whiteboard Panel ("Whiteboard lines: a
 * link ignores the dots it was drawn between…", issue 2067): `from_side` the
 * side of the `from` Item's dot, `to_side` the `to` Item's, each null where none
 * was chosen, so that end is drawn facing the other. A link belongs to its Items
 * and is drawn on every board holding both, so its sides are per board: one row
 * per link per board, written only once a side is chosen there.
 *
 * - **Never deleted**: removing a link, or taking a card off, leaves the row, so
 *   an Undo brings the link back on the sides it had; the read sends only the
 *   rows of links it carries on live whiteboard Panels.
 * - **A restore inserts it after `item_links` and `panels`**, which its foreign
 *   keys tell the restore (`tablesParentsFirst`).
 */
export const boardLinkEnds = sqliteTable(
  'board_link_ends',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    panelId: text('panel_id')
      .notNull()
      .references(() => panels.id, { onDelete: 'restrict' }),
    linkId: text('link_id')
      .notNull()
      .references(() => itemLinks.id, { onDelete: 'restrict' }),
    fromSide: text('from_side'),
    toSide: text('to_side'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    // One row per link per board; a board's held links, for the Workspace's read, by its first two columns.
    uniqueIndex('board_link_ends_tenant_panel_link').on(t.tenantId, t.panelId, t.linkId),
    check('board_link_ends_from_side_is_a_side', sql.raw(`from_side IN ('top', 'right', 'bottom', 'left')`)),
    check('board_link_ends_to_side_is_a_side', sql.raw(`to_side IN ('top', 'right', 'bottom', 'left')`)),
    check('board_link_ends_created_at_is_timestamp', isTimestamp('created_at')),
  ],
);

export const associations = sqliteTable(
  'associations',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    kind: text('kind').$type<AssociationKind>().notNull(),
    label: text('label').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    index('associations_tenant_item').on(t.tenantId, t.itemId),
    check('associations_kind_is_known', oneOf('kind', associationKindSchema.options)),
    check('associations_created_at_is_timestamp', isTimestamp('created_at')),
  ],
);

/**
 * One entry per Item, written the first time it ever lands on a real Panel -
 * the append-only decision history ("Learn where notes belong from where you
 * actually file them", issue 299), no longer written and read only by the
 * routing context and the scoring command. The table keeps every row -
 * only `decisionHistoryForWorkspace`'s (`repo.ts`) own read is capped.
 *
 * **Written by whichever of `move_item_to_panel` or `add_item_to_panel` gets
 * there first, and never again for that Item.** Both settle a routing
 * equally ("putting an item on a panel is putting it on a panel whichever of
 * the two commands says so", `command-service.ts`'s own comment on the
 * second); what decides whether either writes a row is `isItemFiled` read
 * *before* the write, not which command was sent. A move to the Inbox
 * (`panel_id: null`) is not a filing at all, and a reorganizing move or add
 * of an Item already filed somewhere is not a *first* filing - neither
 * writes a row, which is what keeps a stale, long-since-acted-on proposal
 * from being misattributed to a decision it was never shown for.
 *
 * **`id` is the settling command's own `command_id`.** The command that writes
 * it is already idempotent on that id (`command-service.ts`), so reusing it
 * costs nothing and keeps every entry traceable to the exact command that made
 * it.
 *
 * **`proposed_panel_id` is nullable and `chosen_panel_id` is not**: naming no
 * Panel is a real proposal outcome (issue 298, "Proposing nothing is a real
 * answer"), while a row only exists because something was actually filed.
 * Both reference `panels`, exactly as `items.proposed_panel_id` already does,
 * because a Panel is tombstoned rather than deleted (architecture, "Schema
 * conventions") - so an entry naming a since-deleted Panel still resolves.
 *
 * **Nothing here is ever updated or deleted, by this table's own rule.** An
 * undone filing writes no second row and removes no first one - undoing a
 * first-ever filing returns an Item to the Inbox, logging nothing either
 * way, and undoing a later reorganizing move is itself just another
 * reorganizing move of an already-filed Item, which the "first filing only"
 * rule above already keeps out - so the original entry always stands.
 * Weighting a reorganizing filing's own, separately-recorded rows
 * differently from a first settling is not decided here - this table simply never
 * creates those separate rows in the first place while every reorganizing
 * move keeps the Item filed throughout.
 *
 * **`isItemFiled` (repo.ts) reads current state, not history, so an Item can
 * genuinely return to the Inbox and later write a *second* entry** - its only
 * Panel deleted (`delete_panel` tombstones the Panel, not the filing row) or
 * removed outright (`remove_item_from_panel`), then filed again. That second
 * entry is a real, distinct filing decision and is meant to be recorded - the
 * failure mode this guarded against was never the second row, it was the
 * first row's proposal being reattached to it. `command-service.ts` clears
 * `items.proposed_panel_id`/`proposed_panel_reason` in the same transaction
 * that reads either into an entry, so a proposal is readable here at most
 * once, by whichever filing consumes it first - a later entry for the same
 * Item always reads `proposed_panel_id` as null, honestly reporting that
 * nothing was live to propose by then.
 */
export const decisionHistory = sqliteTable(
  'decision_history',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    proposedPanelId: text('proposed_panel_id').references(() => panels.id, { onDelete: 'restrict' }),
    proposedPanelReason: text('proposed_panel_reason'),
    /**
     * How sure the proposal this filing accepted or overrode was, copied from
     * the Item's `proposed_panel_fit` with the two columns above - so the hit
     * rate of `clear` proposals can be read on its own (issue 1107). NULL on
     * every entry from before it, and wherever the Item's own was.
     */
    proposedPanelFit: text('proposed_panel_fit').$type<PanelFit>(),
    chosenPanelId: text('chosen_panel_id')
      .notNull()
      .references(() => panels.id, { onDelete: 'restrict' }),
    decidedAt: text('decided_at').notNull(),
  },
  (t) => [
    // Read per workspace, most recent first and capped (routing-learning.md,
    // "What the model reads") - the one access pattern this table has.
    index('decision_history_tenant_workspace_decided').on(t.tenantId, t.workspaceId, t.decidedAt),
    check('decision_history_decided_at_is_timestamp', isTimestamp('decided_at')),
  ],
);

/**
 * One row per first filing out of the Inbox, of any of the three kinds ("Inbox
 * filing suggestions: Cockpit learns only from Panel filings", issue 2038):
 * a task put on a Panel (`panel`), a note put inside an Item (`parent`), or a
 * note merged into one (`merge`). What the refresh after a filing weighs the
 * waiting notes against, and what the scoring command replays; the
 * suggestion itself learns from where notes sit now (issue 2128). It replaces
 * `decision_history`, which is no longer written.
 *
 * **Append-only.** Nothing is updated or deleted: an Undo of a filing removes
 * no row, as an Undo never removed one from `decision_history`.
 *
 * **`id` is the choosing command's own id**, so a command sent twice writes one
 * row; where one command files several notes, each row's id is that id and the
 * note's. The row is written in the transaction of the filing, only for the
 * first filing of a note that is in the Inbox, so two tabs filing one note write
 * the first's alone.
 *
 * **Exactly one of `chosen_panel_id` and `chosen_item_id`**, and which one is
 * the `kind`, checked by the table. For `merge`, `chosen_item_id` is the Item
 * the note went into, and `item_id` the note; the Item the merge made is on
 * neither. Both reference their tables, which tombstone rather than delete, so
 * a choice naming an Item since merged away still resolves.
 *
 * **`top_suggestion`** is the first of the note's ranked list at that moment, as
 * JSON, or NULL where it had none (a note the clean-up filed where it said, a
 * filing before any suggestion was made).
 *
 * **`how`** is how the filing was made ("Inbox filing suggestions: a match can't
 * tell a taken suggestion from your own choice", issue 2108): `suggestion`,
 * `chosen`, or `named` at capture, as the issuing client said, written once with
 * the row. NULL is unknown: a client that did not say, MCP, and every filing
 * before the column.
 */
export const filingDecisions = sqliteTable(
  'filing_decisions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    kind: text('kind').$type<'panel' | 'parent' | 'merge'>().notNull(),
    chosenPanelId: text('chosen_panel_id').references(() => panels.id, { onDelete: 'restrict' }),
    chosenItemId: text('chosen_item_id').references(() => items.id, { onDelete: 'restrict' }),
    topSuggestion: text('top_suggestion', { mode: 'json' }).$type<FilingSuggestion>(),
    decidedAt: text('decided_at').notNull(),
    how: text('how').$type<FiledHow>(),
  },
  (t) => [
    // The prompt's last fifty per Workspace, newest first, and the refresh's choices since its last run: one access pattern, as `decision_history` has.
    index('filing_decisions_tenant_workspace_decided').on(t.tenantId, t.workspaceId, t.decidedAt),
    check('filing_decisions_kind_is_known', sql.raw(`kind IN ('panel', 'parent', 'merge')`)),
    check(
      'filing_decisions_names_what_its_kind_chose',
      sql.raw(
        `(kind = 'panel' AND chosen_panel_id IS NOT NULL AND chosen_item_id IS NULL) OR (kind IN ('parent', 'merge') AND chosen_item_id IS NOT NULL AND chosen_panel_id IS NULL)`,
      ),
    ),
    check('filing_decisions_decided_at_is_timestamp', isTimestamp('decided_at')),
    check('filing_decisions_how_is_known', sql.raw(`how IS NULL OR how IN ('suggestion', 'chosen', 'named')`)),
  ],
);

/**
 * What one Item means, as a vector ("Flag a captured note that says what
 * another one already said", issue 407).
 *
 * **A table of its own rather than a column on `items`.** A reading is a
 * thousand numbers and every read of an Item would carry it - into the
 * snapshot, into a backup, into the copy a browser keeps - for something the
 * screen only ever needs as a mark and a link. Here, nothing but the job that
 * writes it and the query that pairs it ever touches one.
 *
 * **One row per Item, replaced rather than added to.** An Item has one current
 * meaning, which is the meaning of the two texts it shows right now - so
 * editing its Title writes over this row rather than making a second
 * (`rememberWhatAnItemMeans`, store.ts). There is no history here to keep: an
 * old reading is a reading of words nobody can see any more.
 *
 * **`model` is what stops two spaces being compared.** Vectors from two
 * different models are not comparable at all, so the pairing query only ever
 * compares rows naming the same model - which is also what makes changing the
 * model a matter of re-reading rather than of a migration.
 *
 * `reading` is JSON in a text column, the same choice `items.readings` records:
 * it is read back whole with the row and nothing ever queries into one.
 */
export const itemMeanings = sqliteTable(
  'item_meanings',
  {
    itemId: text('item_id')
      .primaryKey()
      .references(() => items.id, { onDelete: 'restrict' }),
    tenantId: text('tenant_id').notNull(),
    model: text('model').notNull(),
    reading: text('reading', { mode: 'json' }).$type<number[]>().notNull(),
    readAt: text('read_at').notNull(),
  },
  (t) => [
    // Read per account and per item - scoped to the tenant so a routing bug
    // returns nothing rather than another account's reading (architecture,
    // "`tenant_id` stays on every row").
    index('item_meanings_tenant_item').on(t.tenantId, t.itemId),
    // What the change stream's poll asks: any reading newer than my cursor.
    index('item_meanings_tenant_read_at').on(t.tenantId, t.readAt),
    check('item_meanings_read_at_is_timestamp', isTimestamp('read_at')),
  ],
);

/**
 * Two Items that say the same thing ("Flag a captured note that says what
 * another one already said", issue 407).
 *
 * **One row per pair, never two.** `item_id` is always the smaller of the two
 * ids and the CHECK below is what holds it - so the pair is the same row
 * whichever of the two was read last, opening either Item finds it, and reading
 * the same note twice adds nothing. The alternative, a row per direction, makes
 * "is this one flagged" two queries and lets the two halves disagree.
 *
 * **Whether a pair is *drawn* is not decided here.** A pair is written between
 * any two Items whose readings are close enough; a filed Item is nothing's
 * duplicate yet, and that is a rule about what the Inbox shows rather than
 * about what is true (`possibleDuplicatesOf`, apps/web/src/duplicates.ts) -
 * which is what lets filing and unfiling an Item change the marks without
 * touching a row here.
 *
 * `how_alike` is kept though nothing reads it back today: it is the one number
 * that would say whether the cut-off is placed right, and it costs a column.
 */
export const itemDuplicates = sqliteTable(
  'item_duplicates',
  {
    tenantId: text('tenant_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    otherItemId: text('other_item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    howAlike: real('how_alike').notNull(),
    foundAt: text('found_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.otherItemId] }),
    // Two indexes, for the reason `panel_items` has two: a pair is looked up
    // from either of its Items, and a key that leads with the first cannot
    // serve a lookup by the second.
    index('item_duplicates_tenant_item').on(t.tenantId, t.itemId),
    index('item_duplicates_tenant_other').on(t.tenantId, t.otherItemId),
    // True by definition rather than a rule the product tunes, which is what a
    // CHECK is for (architecture, "The database is the second lock"): a pair of
    // one Item with itself is not a pair, and the same two Items the other way
    // round is the same pair.
    check('item_duplicates_is_one_unordered_pair', sql.raw('item_id < other_item_id')),
    check('item_duplicates_found_at_is_timestamp', isTimestamp('found_at')),
  ],
);

/**
 * A pair somebody has said is not a duplicate ("Say a flagged pair is not a
 * duplicate", issue 408) - checked wherever `item_duplicates` is drawn, never
 * where it is written.
 *
 * **Its own table rather than a column on `item_duplicates`.** A re-read
 * deletes and rewrites every row `item_duplicates` holds for the Item it is
 * about (`replaceDuplicatesOf`, repo.ts) - a column here would be lost the
 * moment either half of the pair was next edited, which is exactly the
 * failure `docs/routing-learning.md`'s rule ("Cockpit may replace what it
 * proposed and never what you settled") exists to rule out. A table nothing
 * in the recompute path touches is what makes the settling outlast it.
 *
 * **The same unordered-pair shape as `item_duplicates`, and for the same
 * reason**: one row settles the pair whichever of the two Items it is asked
 * from, and the CHECK below is what a writer never has to get right by
 * convention alone.
 */
export const duplicateSettlements = sqliteTable(
  'duplicate_settlements',
  {
    tenantId: text('tenant_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    otherItemId: text('other_item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    settledAt: text('settled_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.otherItemId] }),
    index('duplicate_settlements_tenant_item').on(t.tenantId, t.itemId),
    index('duplicate_settlements_tenant_other').on(t.tenantId, t.otherItemId),
    check('duplicate_settlements_is_one_unordered_pair', sql.raw('item_id < other_item_id')),
    check('duplicate_settlements_settled_at_is_timestamp', isTimestamp('settled_at')),
  ],
);

/**
 * One row per Item, recording the correction the moment you make it - the
 * evidence a title or description proposal reads back ("Learn how you write
 * from the titles you correct", issue 394; `docs/text-learning.md`, "What is
 * stored").
 *
 * **Upserted on `item_id`, unlike `decision_history` above.** A filing is one
 * act and its entry is never touched again; editing a text is not - a second
 * edit refines the same correction rather than making a new one, so this
 * table updates the settled half of an existing row instead of appending a
 * second (`docs/text-learning.md`, "The proposal is frozen at your first
 * edit; your side stays live").
 *
 * **The note and the proposal are copied onto the row, not joined from the
 * Item.** A row has to outlive the Item it was about - a dismissed Item is
 * tombstoned rather than erased, but a joined read would still lose its note
 * from view the moment a query excludes it, the same way `decisionHistoryFor-
 * Workspace` already does.
 *
 * **Holds only the "Edited" kind, not "Rejected".** `item_id` is `NOT NULL`
 * and restricted to an Item that still exists.
 *
 * **Written only for a text Cockpit actually proposed.** `command-service.ts`
 * writes a row only where `items.texts_proposed_at` is set - an Item hand-
 * written from the start teaches nothing about a correction, because nothing
 * was proposed to correct.
 */
export const textCorrections = sqliteTable(
  'text_corrections',
  {
    itemId: text('item_id')
      .primaryKey()
      .references(() => items.id, { onDelete: 'restrict' }),
    tenantId: text('tenant_id').notNull(),
    capturedMessage: text('captured_message').notNull(),
    proposedTitle: text('proposed_title').notNull(),
    proposedDescription: text('proposed_description'),
    settledTitle: text('settled_title').notNull(),
    settledDescription: text('settled_description'),
    recordedAt: text('recorded_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    // Read whole, per account, oldest first ("no retrieval step" -
    // `docs/text-learning.md`, quoting `docs/routing-learning.md`) - the one
    // access pattern this table has.
    index('text_corrections_tenant_recorded').on(t.tenantId, t.recordedAt),
    check('text_corrections_recorded_at_is_timestamp', isTimestamp('recorded_at')),
    check('text_corrections_updated_at_is_timestamp', isTimestamp('updated_at')),
  ],
);

/**
 * One row per account: the rules an account wrote for how Cockpit writes a
 * title and a message ("Show what Cockpit is told, and say how you want it
 * changed", issue 398). Nothing reads or writes it any more ("Remove the two
 * learning settings screens, and the commands that write to them", issue
 * 452); dropping it is "Drop the `account_text_rules` table" (issue 453).
 *
 * **`tenant_id` is the primary key, not a separate `id`.** There is exactly
 * one rules box per account, ever, and inside one account's own store every
 * row's `tenant_id` already reads the same value.
 *
 * **The row does not exist until something is written.** Nobody has written
 * rules for a freshly made account, so there is no row to create it with -
 * reads treat a missing row exactly as they would an existing one with every
 * column null.
 */
export const accountTextRules = sqliteTable(
  'account_text_rules',
  {
    tenantId: text('tenant_id').primaryKey(),
    /** Null until the account writes one, and null again once it is cleared. */
    rules: text('rules'),
    rulesSetAt: text('rules_set_at'),
  },
  (t) => [check('account_text_rules_rules_set_at_is_timestamp', isTimestamp('rules_set_at'))],
);

/**
 * One row per account: whether the Item's form is drawn centered or docked to
 * the side ("Let the item's form dock to the side of the screen instead of
 * opening as a dialog", issue 481).
 *
 * **The same shape `accountTextRules` above takes**, for the same reasons:
 * `tenant_id` is the primary key because there is exactly one choice per
 * account, and the row does not exist until something is written - a freshly
 * made account, and every account before this issue, reads as `null`, which
 * `getItemFormPresentation` (`repo.ts`) resolves to `'centered'`, the only
 * presentation there was before this issue.
 */
export const accountItemFormPresentation = sqliteTable(
  'account_item_form_presentation',
  {
    tenantId: text('tenant_id').primaryKey(),
    presentation: text('presentation').$type<ItemFormPresentation>(),
  },
  // Bare, the same as `items_priority_is_known` above is for its own nullable
  // enum column: SQLite's three-valued logic already answers a NULL
  // `presentation` as satisfying `IN (...)`, so nothing has to spell out "or
  // null" beside it.
  (t) => [check('account_item_form_presentation_is_known', oneOf('presentation', ITEM_FORM_PRESENTATIONS))],
);

/**
 * One row per account: how many days *Wait for reply…* starts on, chosen in
 * Settings › Follow-ups ("Choose in Settings how many days to wait for a
 * reply", issue 1465). **The shape `accountItemFormPresentation` above takes**:
 * no row until the account chooses, which `getFollowUpDays` (`repo.ts`) reads
 * as `FOLLOW_UP_DAYS`, 3. A whole number from 1 to 365, the range
 * `followUpDaysSchema` refuses outside.
 */
export const accountFollowUps = sqliteTable(
  'account_follow_ups',
  {
    tenantId: text('tenant_id').primaryKey(),
    days: integer('days').notNull(),
    /**
     * How many days after today *Stop waiting* and their reply in a followed
     * conversation make an Item due ("Waiting for reply: ending a wait… leaves
     * the wrong due date", issue 1952), 0 to 365; null until chosen, which
     * `getReplyDays` (`repo.ts`) reads as `REPLY_DAYS`, 1. A row made by setting
     * only this is written with `days` at 3, what it would read as anyway.
     */
    replyDays: integer('reply_days'),
  },
  (t) => [
    check('account_follow_ups_days_is_in_range', sql.raw('days BETWEEN 1 AND 365')),
    check('account_follow_ups_reply_days_is_in_range', sql.raw('reply_days IS NULL OR reply_days BETWEEN 0 AND 365')),
  ],
);

/**
 * The guides an account has settled ("Getting started: nothing remembers which
 * tours an account has finished…", issue 2190): one row per guide, `core` for
 * the core tour or a hint's own name, never changed once written, so the first
 * settle stands. No row is an unsettled guide. Read whole by account through
 * the primary key with every Workspace snapshot, and bounded by the fixed list
 * of guides (`GUIDE_NAMES`, the only names *settle a guide* takes). `how` is `existing` only where the one-time change
 * `0145-guides-settled-for-existing` found an account somebody had used.
 */
export const accountGuides = sqliteTable(
  'account_guides',
  {
    tenantId: text('tenant_id').notNull(),
    name: text('name').notNull(),
    settledAt: text('settled_at').notNull(),
    how: text('how').notNull().$type<GuideHow>(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.name] }),
    check('account_guides_how_is_known', oneOf('how', GUIDE_HOWS)),
    check('account_guides_settled_at_is_timestamp', isTimestamp('settled_at')),
  ],
);

/**
 * A worked example of a note and the title and message chosen for it, added
 * by hand rather than corrected after the fact ("Pin an example of how you
 * want a note written", issue 397). Nothing reads or writes it any more
 * ("Remove the two learning settings screens, and the commands that write to
 * them", issue 452); dropping it is "Drop the `pinned_text_examples` table"
 * (issue 454).
 *
 * **Its own table, not a `kind` column on `textCorrections` above.** That
 * table's primary key is the Item it corrected, `NOT NULL` and restricted
 * to one that still exists - a pinned example has no Item behind it, most
 * concretely the 29 examples this issue exists to let in. Reworking that
 * table's key shape to make room for a row with no Item is a larger,
 * riskier change than this issue's own failure modes ask for.
 *
 * **`id` is a separate primary key, not `tenant_id`**, unlike
 * `accountTextRules` above: an account has many pinned examples, not one.
 *
 * **Hard-deleted, never tombstoned** - unlike `itemTypes`, `workspaces` and
 * their siblings, nothing else references a pinned example's id under a
 * restricting foreign key, so there is no key to keep satisfied by keeping
 * the row. The same choice "See what it got right, and what you corrected"
 * (issue 412) makes for deleting a correction, the sibling kind of evidence
 * row: gone is gone.
 */
export const pinnedTextExamples = sqliteTable(
  'pinned_text_examples',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    note: text('note').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    // Read whole, per account, oldest first - the same access pattern
    // `textCorrections` above has, and for the same reason: no retrieval
    // step (`docs/text-learning.md`, quoting `docs/routing-learning.md`).
    index('pinned_text_examples_tenant_created').on(t.tenantId, t.createdAt),
    check('pinned_text_examples_created_at_is_timestamp', isTimestamp('created_at')),
    check('pinned_text_examples_updated_at_is_timestamp', isTimestamp('updated_at')),
  ],
);

/**
 * A file attached to an Item - metadata only ("Attach a file to an item",
 * issue 441). The bytes live in R2 under `r2Key`
 * (`apps/api/src/domain/attachments.ts`); nothing here ever holds them, and
 * the account's own store is not a second copy.
 *
 * **Hard-deleted, never tombstoned** - the same choice `pinnedTextExamples`
 * above makes and for the same reason: nothing else references an
 * attachment's id under a restricting foreign key. Removing an attachment
 * removes this row and nothing else; the R2 object it named is left in
 * place - the tombstone-not-delete stance this build was scoped to have no
 * state it can destroy (issue 441, "Out of scope").
 *
 * **No CHECK on `content_type`.** The allowlist (`attachmentContentTypeSchema`,
 * `@cockpit/shared`) is a set the product may extend, the same category this
 * file's own header puts panel kinds and item statuses in - guarded by Zod
 * alone, because a CHECK here would cost rebuilding this table (and
 * everything under RESTRICT beneath it) the day that allowlist grows by one
 * entry.
 *
 * **`size > 0` is the one CHECK this table gets**, because a stored file
 * having positive size is true by definition; the 25MB cap itself is a
 * product number enforced by `addAttachmentSchema` on the way in, the same
 * split `MIN_ROW_HEIGHT`/`MAX_ROW_HEIGHT` take for a Layout row.
 */
export const attachments = sqliteTable(
  'attachments',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    r2Key: text('r2_key').notNull(),
    filename: text('filename').notNull(),
    size: integer('size').notNull(),
    contentType: text('content_type').notNull(),
    /**
     * The Item this file was on before a Merge moved it ("Brainstorming:
     * related loose notes can't be brought together", issue 1826), which
     * `unmerge_items` moves it back to; null for a file that never moved.
     */
    movedFromItemId: text('moved_from_item_id'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    // What `listAttachmentsInWorkspace` reads by (repo.ts) - every
    // attachment of one item, joined the same way `listAssociationsForWorkspace`
    // joins its own.
    index('attachments_tenant_item').on(t.tenantId, t.itemId),
    check('attachments_size_is_positive', sql.raw('size > 0')),
    check('attachments_created_at_is_timestamp', isTimestamp('created_at')),
  ],
);

/**
 * A note added to an Item after it was captured ("Capture append: add to the
 * Item you just captured with an Add to this button", issue 1640), one row per
 * addition, beside the captured message rather than in it: `items.captured_message`
 * stays as first written, and each addition keeps its own text and time.
 *
 * - **`created_at` is when Capture was pressed** (the command's `issuedAt`), so
 *   an addition kept offline sits in the order it was written, and two tabs
 *   adding at once are listed in that order.
 * - **Never rewritten.** Undo removes the row whole (a later unit's); nothing
 *   edits one.
 * - **No CHECK on `message`'s length**: the cap is a product number, held by
 *   `appendToItemSchema` on the way in, as a capture's message is.
 */
export const itemAdditions = sqliteTable(
  'item_additions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    message: text('message').notNull(),
    /**
     * The original this Addition was made from when a Merge stitched Items
     * together ("Brainstorming: related loose notes can't be brought together",
     * issue 1826), which `unmerge_items` takes the Addition away by; null for
     * one a person wrote.
     */
    fromItemId: text('from_item_id'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    // What `listAdditionsInWorkspace` reads by (repo.ts), as `attachments_tenant_item` is for files.
    index('item_additions_tenant_item').on(t.tenantId, t.itemId),
    check('item_additions_created_at_is_timestamp', isTimestamp('created_at')),
  ],
);

/**
 * A conversation an Item follows at its source ("A Gmail starred conversation
 * is one Item whose status follows who wrote last", issue 1705): one row per
 * Item, connection and conversation, so a second conversation on one Item fits
 * later without a redesign. What the row's line is drawn from; the status a
 * turn sets is the Item's own.
 *
 * - **Keyed by Item first**, which is how the Workspace read joins it; the
 *   index by conversation is how a check finds the Item a turn belongs to.
 * - **`last_by` is `you` or `them`** as the source sees it (Gmail's Sent label),
 *   and `last_*` are the latest message's, replaced only by a newer one.
 * - **`message_count`** counts the messages the source reported, one per turn.
 * - **`draft_id` and `status_before_draft`** are *Email…*'s ("Email… makes a
 *   Gmail draft the Item then follows", issue 1708): the source's id of the
 *   draft waited on, null until it is recorded, and the Item's status before
 *   the click as `StatusBeforeDraft` JSON (domain/conversations.ts), whose
 *   `opened` says the draft started the conversation. Both null once a turn
 *   arrives or the draft is dropped. A conversation still starting is keyed
 *   `draft:<click id>` until the draft names it.
 * - **No CHECK on the texts' lengths**: the caps are product numbers, held by
 *   the commands' schemas on the way in.
 */
export const itemConversations = sqliteTable(
  'item_conversations',
  {
    tenantId: text('tenant_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    connectorId: text('connector_id').notNull(),
    externalAccountKey: text('external_account_key').notNull(),
    conversationId: text('conversation_id').notNull(),
    link: text('link').notNull(),
    lastBy: text('last_by', { enum: ['you', 'them'] }).notNull(),
    lastFrom: text('last_from'),
    lastAt: text('last_at').notNull(),
    lastExcerpt: text('last_excerpt').notNull(),
    messageCount: integer('message_count').notNull(),
    startedAt: text('started_at').notNull(),
    withWhom: text('with_whom'),
    draftId: text('draft_id'),
    statusBeforeDraft: text('status_before_draft'),
    /**
     * Where the draft waited on opens, set with `draft_id` and cleared with it
     * ("Conversation follow-up: Open, previews, drafts and Check now misbehave
     * on real Gmail and Outlook mailboxes", issue 1720): what Open goes to
     * while the draft is unsent. Null on a row recorded before it, which links
     * the conversation.
     */
    draftLink: text('draft_link'),
    /**
     * The fingerprint of the text Claude wrote into the draft waited on ("Mail
     * follow-up: a Claude draft looks like any other and cannot be redone…",
     * issue 1732): SHA-256, in hex, of that text with its spacing normalised.
     * Set while the draft is Claude's and unchanged as far as Cockpit knows,
     * replaced when Claude writes it again, and cleared with `draft_id`, or once
     * the draft is found edited. Null is a draft of yours, and every row from
     * before it.
     */
    claudeDraftDigest: text('claude_draft_digest'),
    /**
     * When the Item stopped following it, or null while it follows: reopened in
     * Cockpit while no message in the conversation carried the mark, which the
     * source was not asked to put back. Also set while a replacing draft pauses it (named by the draft row's `replaces`, hidden from the Workspace read), then restored. Cleared by the conversation followed again.
     */
    stoppedAt: text('stopped_at'),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.connectorId, t.externalAccountKey, t.conversationId] }),
    // What a check finds the Item a turn belongs to by (`recordPulledTurn`, pulled.ts).
    index('item_conversations_by_conversation').on(t.connectorId, t.externalAccountKey, t.conversationId),
    check('item_conversations_last_by_is_known', sql.raw("last_by IN ('you', 'them')")),
    check('item_conversations_message_count_is_positive', sql.raw('message_count > 0')),
    check('item_conversations_last_at_is_timestamp', isTimestamp('last_at')),
    check('item_conversations_started_at_is_timestamp', isTimestamp('started_at')),
    check('item_conversations_stopped_at_is_timestamp', isTimestamp('stopped_at')),
  ],
);

/**
 * One attempt Cockpit made to rewrite a captured item's title and description,
 * from the moment it was queued through to its outcome ("See the history of
 * what Cockpit proposed for the Inbox's items", issue 444).
 *
 * **Written from `jobs/enrichment.ts`'s own outcome points, not from
 * `command-service.ts`** - unlike `decisionHistory` above, an attempt here is
 * queued and settled outside any user command, so `id` is a fresh id minted
 * at the moment it is queued rather than a reused `commandId`.
 *
 * **One row per attempt, updated rather than replaced as it settles** - a
 * queue retry of the same attempt carries the same `id` and updates this row
 * in place; a later, separate re-proposal is queued with an id of its own,
 * so it is a second row rather than a second write to this one.
 *
 * **`title_before`/`description_before` are frozen at the moment this is
 * queued.** They are what the row is showing a change *from*, and an Item
 * edited again while the attempt is in flight must not rewrite what this row
 * says it started with.
 */
export const rewriteHistory = sqliteTable(
  'rewrite_history',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    titleBefore: text('title_before').notNull(),
    titleAfter: text('title_after'),
    descriptionBefore: text('description_before'),
    descriptionAfter: text('description_after'),
    proposedPanelId: text('proposed_panel_id').references(() => panels.id, { onDelete: 'restrict' }),
    proposedPanelReason: text('proposed_panel_reason'),
    /** 'pending' | 'rewritten' | 'left-as-is' | 'failed' (RewriteAttemptStatus, packages/shared). */
    status: text('status').notNull(),
    message: text('message'),
    attemptedAt: text('attempted_at').notNull(),
    /**
     * Which fields the attempt looks at - 'texts-and-panel' | 'texts' |
     * 'panel' (RefinementScope, packages/shared) - frozen when it is queued
     * ("Rename Rewrite history to Smart refinements, and show each field's
     * change", issue 614). No CHECK, for the reason `status` has none: a set
     * the product may extend. NULL on every row from before that issue,
     * which is how a row says it never recorded this.
     */
    looksAt: text('looks_at'),
    /**
     * The item's suggested Panel when the attempt was queued, frozen like
     * `title_before`; `proposed_panel_id` is then the one it carried once the
     * attempt settled. NULL where it had none, and on every row from before
     * issue 614 - told apart by `looks_at`.
     */
    panelBeforeId: text('panel_before_id').references(() => panels.id, { onDelete: 'restrict' }),
    /**
     * The priority the attempt set from what the note said, NULL where it set
     * none ("Read a priority you say when you capture", issue 1076). Only
     * ever set onto an item that had none, so there is no "before" to keep.
     * No CHECK, for the reason `looks_at` has none.
     */
    prioritySet: text('priority_set').$type<Priority>(),
    /**
     * The due date the attempt set from what the note said, NULL where it set
     * none ("Read a due date you say when you capture, on your own calendar",
     * issue 1077) - only ever onto an item that had none, as `priority_set` is.
     */
    dueDateSet: text('due_date_set'),
    /**
     * The name of the Workspace the attempt settled the item in from what the
     * note said, NULL where it settled none ("Settle an Any workspace capture
     * in the workspace you name", issue 1078) - the name as it was then, not a
     * reference, so a rename or a delete never rewrites what happened.
     */
    workspaceSet: text('workspace_set'),
    /**
     * The names of the Panels the attempt filed the note on from what it said,
     * as a JSON array, NULL where it filed none ("List the panels a capture was
     * filed on in What Cockpit changed", issue 1117) - the names as they were
     * then, so a rename or a delete never rewrites what happened.
     */
    panelsFiledOn: text('panels_filed_on'),
  },
  (t) => [
    // Per workspace, most recent first. No read uses it; it stays until a contract step drops it.
    index('rewrite_history_tenant_workspace_attempted').on(t.tenantId, t.workspaceId, t.attemptedAt),
    // Read per item, most recent first - the table opened from an item's own
    // menu.
    index('rewrite_history_tenant_item_attempted').on(t.tenantId, t.itemId, t.attemptedAt),
    check('rewrite_history_attempted_at_is_timestamp', isTimestamp('attempted_at')),
  ],
);

/**
 * A source account one Workspace has connected ("Connect a Microsoft Teams
 * source account", issue 485) - who it is at the source, and the credential
 * it was connected with, sealed.
 *
 * **The one table in this store that is really deleted, cascade and all.**
 * Everything else is tombstoned or left where it is, because the history of
 * what was filed where is the product; a credential is the opposite - what
 * makes disconnecting mean anything is that it stops existing, so the row
 * goes when it is disconnected and goes again with the Workspace that made
 * it (`delete_workspace`, command-service.ts). The foreign key is still
 * RESTRICT like every other, and unreached: a deleted Workspace is
 * tombstoned rather than removed, so the cascade is the handler's own and
 * visible where it is written rather than inherited from the schema.
 *
 * **`encrypted_credential` and `credential_nonce` are the only two columns
 * nothing outside `connectors/` ever reads.** They are never in a snapshot,
 * never on the wire, and the command that wrote them is logged without them
 * (`forTheLog`, command-service.ts) - a command log holding the credential
 * would make disconnecting a lie.
 *
 * **No CHECK on `connector_id`.** Which connectors exist is a set the
 * product will extend, the same category this file's header puts panel kinds
 * in - guarded by the contract alone, because a CHECK here would cost
 * rebuilding this table the day a second connector lands.
 */
export const connectorAccounts = sqliteTable(
  'connector_accounts',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    /** Which source this is an account at - `teams` today (`@cockpit/shared`). */
    connectorId: text('connector_id').notNull(),
    /**
     * Which account at that source, in the source's own terms - tenant and
     * object id for Microsoft (`packages/connectors/teams/src/sign-in.ts`). What the unique
     * index below is on, and so what makes connecting the same account again
     * a refresh rather than a second row.
     */
    externalAccountKey: text('external_account_key').notNull(),
    displayName: text('display_name').notNull(),
    encryptedCredential: text('encrypted_credential').notNull(),
    credentialNonce: text('credential_nonce').notNull(),
    connectedAt: text('connected_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    /**
     * The last time this connection was proven to still work: set alongside
     * `connected_at`/`updated_at` on every connect or reconnect, and moved
     * again by nothing but a passing Test again ("Connect a workspace to
     * Claude Code", issue 569). Nullable and carries no CHECK, the same shape
     * `due_date_set_at` and `texts_settled_at` are - a column added later that
     * every existing row simply takes as NULL.
     */
    lastTestedAt: text('last_tested_at'),
    /**
     * The one choice the connection made when it was connected, for a
     * connector that declares one ("Ask a connection's one choice on
     * connecting, and change it later", issue 942): the connector's own value,
     * opaque here and checked against its options before it is written. Null
     * for a connector that declares none and for a connection made before
     * this existed - a Gmail connection made in the core among them, which is
     * what marks it as needing a reconnect (`0066-gmail-connections-reconnect`,
     * changes.ts). No CHECK, for the reason `connector_id` has none: which
     * values exist is the connector's to say.
     */
    choice: text('choice'),
    /**
     * Whether the connection files what it brings in on the Panel named after
     * its label or category ("File Outlook mail on the Panel named after its
     * category", issue 1146). Off for every connection made before it
     * (`0078-files-by-name`, changes.ts) and until a person ticks the box; read
     * by the check, never by the connector.
     */
    filesByName: integer('files_by_name', { mode: 'boolean' }).notNull().default(false),
    /**
     * How many calendar days after the day it arrives each Item the connection
     * brings in is due ("Give each email a Gmail or Outlook connection brings
     * in a due date a set number of days out", issue 1409), or null for none.
     * Null for every connection made before it (`0091-due-in-days`,
     * changes.ts) and until a person ticks the box; read by the check, never by
     * the connector, and counted from when it is saved.
     */
    dueInDays: integer('due_in_days'),
    /**
     * What the source granted this connection, as a JSON array of the codes its
     * connector's sign-in names for each permission ("Read pasted Teams links:
     * connecting Teams asks for no read permission", issue 1754): the highest
     * tier the person's organisation let through. An empty array is a
     * connection granting nothing beyond who the person is; null is a
     * connection made before this existed (`0106-connector-accounts-granted`,
     * changes.ts) or one whose connector asks in no tiers, and reads as
     * granting nothing. No CHECK, for the reason `connector_id` has none:
     * which codes exist is the connector's to say. Read with the account's
     * connections by the Connections card.
     */
    granted: text('granted'),
    /**
     * Your Cockpit alias on the mailbox, as typed ("Outlook capture: a mail you
     * Cc to your Cockpit alias arrives To do…", issue 1760), or null for none:
     * every connection made before it (`0107-connector-accounts-own-alias`,
     * changes.ts) and every one whose connector asks for none. Written by
     * Connect and `set_connection_own_alias`; read by the check for its own row
     * and handed to the connector beside the choice. No index: never filtered or
     * sorted on.
     */
    ownAlias: text('own_alias'),
  },
  (t) => [
    // What the window reads: one Workspace's accounts, oldest first.
    index('connector_accounts_tenant_workspace').on(t.tenantId, t.workspaceId, t.connectedAt),
    // One row per account per connector per Workspace, which is the rule
    // rather than a tidiness: the same person's Teams account connected twice
    // is one connection refreshed. Scoped to the Workspace, because a
    // connection belongs to the Workspace that made it and two Workspaces may
    // each connect the same account.
    uniqueIndex('connector_accounts_one_per_account').on(
      t.tenantId,
      t.workspaceId,
      t.connectorId,
      t.externalAccountKey,
    ),
    check('connector_accounts_connected_at_is_timestamp', isTimestamp('connected_at')),
    check('connector_accounts_updated_at_is_timestamp', isTimestamp('updated_at')),
    check('connector_accounts_files_by_name_is_a_flag', sql`files_by_name IN (0, 1)`),
    check('connector_accounts_due_in_days_is_in_range', sql.raw('due_in_days IS NULL OR due_in_days BETWEEN 1 AND 365')),
  ],
);

/**
 * Why Claude last refused a Claude Code connection, until a start through it
 * works again ("Drop an agent on an item to start a Claude Code session on
 * it", issue 571) - one row per failing connection, removed by the next start
 * or Test again that Claude accepts, and by reconnecting.
 *
 * **A table of its own rather than a column on `connectorAccounts`**, so
 * nothing already stored is rewritten (issue 571, "What is in each
 * environment"). **No foreign key**: a disconnect deletes its connection for
 * real, and a row here naming one that has gone is simply never read, since
 * every read joins to the live connection.
 */
export const connectionFailures = sqliteTable(
  'connection_failures',
  {
    sourceAccountId: text('source_account_id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    reason: text('reason').notNull(),
    failedAt: text('failed_at').notNull(),
  },
  (t) => [check('connection_failures_failed_at_is_timestamp', isTimestamp('failed_at'))],
);

/**
 * A run: one Agent started on one Item through its Workspace's Claude Code
 * connection (issue 571). What its statuses mean is `AGENT_RUN_STATUSES`
 * (`@cockpit/shared`).
 *
 * **At most one open run per Item, held by the index as well as by the
 * command** - two tabs dropping at once are two requests the object runs one
 * after the other, so the command's own check already decides between them,
 * and the index is what makes a write that skipped it fail rather than land.
 *
 * **A run made by *Send to Claude…* (issue 1159)** names no Agent: its
 * `agent_id` is the empty string (the column is NOT NULL and a SQLite column's
 * constraints cannot be widened), its status is `working`, and `destination`,
 * `folder`, `stage` and `result_url` say the rest. `stage` has no CHECK: the
 * product keeps extending what Claude can report, and a CHECK could only be
 * widened by rebuilding this table.
 *
 * **`agent_id` has no foreign key**: an Agent is tombstoned rather than erased, so the name a run shows is
 * read from `agents` where it is still live and is "a deleted agent" where it
 * is not.
 */
export const agentRuns = sqliteTable(
  'agent_runs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    agentId: text('agent_id').notNull(),
    status: text('status').notNull().$type<AgentRunStatus>(),
    sessionUrl: text('session_url'),
    reason: text('reason'),
    startedAt: text('started_at').notNull(),
    settledAt: text('settled_at'),
    endedAt: text('ended_at'),
    destination: text('destination').$type<ClaudeDestination>(),
    folder: text('folder'),
    stage: text('stage'),
    resultUrl: text('result_url'),
    note: text('note'),
    /**
     * Claude's own id for the conversation (`CLAUDE_CODE_SESSION_ID`), written
     * by the first report, *On it*, and what every later report finds its Run
     * by ("Send to Claude: a finished or dropped task never reaches the Item",
     * issue 2142). Not unique: a conversation that reports again for another
     * Item finds its newest open Run.
     */
    conversationId: text('conversation_id'),
    /** When Claude last reported on this Run; *No word from Claude since* counts from it, or from `started_at` before the first. */
    lastReportAt: text('last_report_at'),
    /**
     * The saved start this send used (`claude_starts.id`), or NULL for a send with none on
     * ("Send to Claude: a way of starting used on every send has to be typed every time…", issue 2144).
     * No foreign key: a start is tombstoned, never erased, and a run outlives any change to it.
     */
    startId: text('start_id'),
    /** The line the person typed above the Item's words where no start was on: what the offer to keep a start is made from. */
    typedLine: text('typed_line'),
    /** What that line asked, in one word (*Scope*, *Fix*), named after the link opened and reusing a label already used where the ask is the same. */
    askLabel: text('ask_label'),
    /** The answer to the offer made over this send: `yes` or `no`, NULL until answered, so the pair is never offered twice. */
    offerAnswer: text('offer_answer').$type<'yes' | 'no'>(),
  },
  (t) => [
    uniqueIndex('agent_runs_one_open_per_item').on(t.itemId).where(sql`${t.endedAt} IS NULL`),
    index('agent_runs_tenant_workspace_open').on(t.tenantId, t.workspaceId, t.endedAt),
    index('agent_runs_tenant_conversation').on(t.tenantId, t.conversationId).where(sql`${t.conversationId} IS NOT NULL`),
    // The Item's latest send, which start sticks to it: one row read from this index (issue 2144).
    index('agent_runs_tenant_item_started').on(t.tenantId, t.itemId, t.startedAt),
    // A start's latest sends, whose Items are its examples for Cockpit's pick, and how many sends used it ("Send to Claude: a saved start has to be switched on by hand on every Item…", issue 2145).
    index('agent_runs_tenant_start_started').on(t.tenantId, t.startId, t.startedAt).where(sql`${t.startId} IS NOT NULL`),
    // An earlier send of the same ask that nobody has answered an offer over (issue 2144).
    index('agent_runs_tenant_label_unanswered')
      .on(t.tenantId, t.askLabel, t.startedAt)
      .where(sql`${t.askLabel} IS NOT NULL AND ${t.startId} IS NULL AND ${t.offerAnswer} IS NULL`),
    check('agent_runs_offer_answer_is_known', oneOf('offer_answer', ['yes', 'no'])),
    check('agent_runs_last_report_at_is_timestamp', isTimestamp('last_report_at')),
    check('agent_runs_status_is_known', oneOf('status', AGENT_RUN_STATUSES)),
    check('agent_runs_destination_is_known', oneOf('destination', CLAUDE_DESTINATIONS)),
    check('agent_runs_started_at_is_timestamp', isTimestamp('started_at')),
    check('agent_runs_settled_at_is_timestamp', isTimestamp('settled_at')),
    check('agent_runs_ended_at_is_timestamp', isTimestamp('ended_at')),
  ],
);

/**
 * The starts an account saved ("Send to Claude: a way of starting used on every
 * send has to be typed every time…", issue 2144, a child of issue 2109): a first
 * line in the person's own words with the destination it opens in, which the send
 * window puts at the top of the prompt. **A start is only ever made by the person's
 * Yes** to the offer after two sends that asked the same (`save_claude_start`), so
 * nothing here was written by Cockpit or by a model. Its line changes only by the
 * person's *Change it* in the send window (issue 2145), and Cockpit's pick of a start
 * for an Item never writes one.
 *
 * - **`label` is its name**, the ask's one word (*Scope*), and what the window's
 *   toggle and send button say. Not unique: two starts may share a name, one per
 *   destination.
 * - **`line` never begins with `/`** (a CHECK), since Claude's app turns a leading
 *   `/` into `／` in a prompt sent by link.
 * - **`folder` is the repository the start opens in**, NULL until a session
 *   reports where it works ("Send to Claude: every send asks for a folder path: open a start in the repository its last session reported", issue 2146):
 *   the *On it* report of a send that used the start writes it, cut back from a Claude Code worktree, in the same write as the Run.
 * - **No index beyond the key**: an account's starts are read whole, tens of rows.
 *   `deleted_at` is a tombstone, unread until a start can be removed.
 */
export const claudeStarts = sqliteTable(
  'claude_starts',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    label: text('label').notNull(),
    line: text('line').notNull(),
    destination: text('destination').notNull().$type<ClaudeDestination>(),
    folder: text('folder'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    deletedAt: text('deleted_at'),
  },
  () => [
    check('claude_starts_destination_is_known', oneOf('destination', CLAUDE_DESTINATIONS)),
    check('claude_starts_line_is_not_a_command', sql.raw("substr(line, 1, 1) <> '/'")),
    check('claude_starts_created_at_is_timestamp', isTimestamp('created_at')),
    check('claude_starts_updated_at_is_timestamp', isTimestamp('updated_at')),
    check('claude_starts_deleted_at_is_timestamp', isTimestamp('deleted_at')),
  ],
);

/**
 * Whether a run's session last said it is waiting on you ("See on the item
 * when Claude is waiting on you", issue 572) - one row per run a hook has
 * ever moved, rewritten by each hook that moves it.
 *
 * **A table of its own rather than a status on `agentRuns`**, whose status
 * list is a CHECK that SQLite cannot widen without rebuilding a table holding
 * real rows. **No foreign key**, for the reason `connectionFailures` gives: a
 * row is only ever read joined to its run.
 */
export const agentRunActivity = sqliteTable(
  'agent_run_activity',
  {
    runId: text('run_id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    waiting: integer('waiting', { mode: 'boolean' }).notNull(),
    reportedAt: text('reported_at').notNull(),
  },
  (t) => [
    check('agent_run_activity_waiting_is_flag', sql.raw('waiting IN (0, 1)')),
    check('agent_run_activity_reported_at_is_timestamp', isTimestamp('reported_at')),
  ],
);

/**
 * **Unused since the window opens on the Item restated** ("Send to Claude: the
 * prompt adds instructions nobody asked for…", issue 2143): nothing reads or writes
 * it, and a later contract step drops it. It kept what was sent to Claude, as an
 * example for the next proposals ("Learn from what you sent to Claude", issue
 * 1162): one row per send, `id` being the Run's own, so the same send twice was
 * one row.
 *
 * - **Append-only, and never shown as a list.** Nothing updated or deleted a
 *   row; the only reader was the proposal for another Item, which took the few
 *   closest to it.
 * - **The Item as it read when sent** (`item_title`, `item_description`, the
 *   latter kept short), since the Item's words move on and an example has to
 *   say what it was about. Its meaning is *not* copied: the closeness of two
 *   Items is read from `item_meanings`, the vectors already kept for
 *   duplicates, by `item_id`.
 * - **`proposed_*` and `sent_*`** are a destination, a folder and the prompt
 *   without the parts Cockpit wrote itself. The prompt may have been taken from
 *   untrusted mail, so a proposal read it as data.
 * - **No foreign key to `agent_runs`**: a Run is ended, never erased, but this
 *   row would outlive any change to that table.
 */
export const claudeSends = sqliteTable(
  'claude_sends',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    itemTitle: text('item_title').notNull(),
    itemDescription: text('item_description'),
    proposedDestination: text('proposed_destination').notNull().$type<ClaudeDestination>(),
    proposedFolder: text('proposed_folder').notNull(),
    proposedPrompt: text('proposed_prompt').notNull(),
    sentDestination: text('sent_destination').notNull().$type<ClaudeDestination>(),
    sentFolder: text('sent_folder').notNull(),
    sentPrompt: text('sent_prompt').notNull(),
    sentAt: text('sent_at').notNull(),
  },
  (t) => [
    // What the proposal reads: the account's newest sends.
    index('claude_sends_tenant_sent_at').on(t.tenantId, t.sentAt),
    check('claude_sends_proposed_destination_is_known', oneOf('proposed_destination', CLAUDE_DESTINATIONS)),
    check('claude_sends_sent_destination_is_known', oneOf('sent_destination', CLAUDE_DESTINATIONS)),
    check('claude_sends_sent_at_is_timestamp', isTimestamp('sent_at')),
  ],
);

/**
 * **Unused since the window opens on the Item restated** ("Send to Claude: the
 * prompt adds instructions nobody asked for…", issue 2143): nothing reads or writes
 * it, and a later contract step drops it. It held a sentence the person chose to
 * remember after editing a proposal ("Remember an edit as a sentence you confirm",
 * issue 1163): one row per sentence, `id` being the one the window made, so the
 * same Remember twice was one row.
 *
 * - **Nothing is here the person did not press Remember on**, and `sentence` is
 *   as they left it. It was shown to later proposals as data and never as an
 *   instruction, since the edit it was summarised from may have carried text
 *   from someone else's mail.
 * - **`workspace_id` is null for a sentence that applies to every Workspace**,
 *   the default, and a Workspace's id for one that names it. No foreign key: a
 *   deleted Workspace's sentences simply never fit anything.
 * - **`source_kind` is where the Item the edit was on came from** (its `source`),
 *   which is how a sentence is matched to "a kind of action": a Gmail Item's
 *   sentence is shown for Gmail Items, not for a LinkedIn post. `action` is the
 *   model's few words naming it, for the person to read.
 * - **`use_count` and `last_used_at`** are how often a written proposal was made
 *   with it, and when last.
 */
export const rememberedSentences = sqliteTable(
  'remembered_sentences',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id'),
    sourceKind: text('source_kind').notNull(),
    action: text('action').notNull(),
    sentence: text('sentence').notNull(),
    useCount: integer('use_count').notNull().default(0),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull(),
    /**
     * The Agent this sentence was turned from when Agents were retired (issue
     * 1165), or null for one remembered from an edit. At most one sentence per
     * Agent, which is what makes converting one twice impossible however the
     * retirement was interrupted.
     */
    agentId: text('agent_id'),
  },
  (t) => [
    // What a proposal reads: the account's sentences for one kind of source.
    index('remembered_sentences_tenant_source').on(t.tenantId, t.sourceKind),
    uniqueIndex('remembered_sentences_one_per_agent')
      .on(t.agentId)
      .where(sql`${t.agentId} IS NOT NULL`),
    check('remembered_sentences_use_count_is_not_negative', sql`use_count >= 0`),
    check('remembered_sentences_created_at_is_timestamp', isTimestamp('created_at')),
    check('remembered_sentences_last_used_at_is_timestamp', isTimestamp('last_used_at')),
  ],
);

/**
 * When a hook last reached Cockpit for a Claude Code connection (issue 572),
 * whatever it said and whether it moved a run - what the connection's form
 * shows, so a repository whose hooks arrive but name no run can be told from
 * one whose hooks never arrive. No foreign key, for the reason
 * `connectionFailures` gives.
 */
export const claudeCodeHookArrivals = sqliteTable(
  'claude_code_hook_arrivals',
  {
    sourceAccountId: text('source_account_id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    arrivedAt: text('arrived_at').notNull(),
  },
  (t) => [check('claude_code_hook_arrivals_arrived_at_is_timestamp', isTimestamp('arrived_at'))],
);

/**
 * What the generic host keeps for one connection of a source Cockpit pulls
 * from ("Check a pulled connector on its cadence through the generic host",
 * issue 891): the connector's own private state, when it is next checked, and
 * the lease of the run checking it now.
 *
 * - `state` is the connector's opaque state as JSON, null until it saves any.
 * - `due_at` is when the account's alarm next queues a check: five minutes
 *   after a run ends, or when a queued or running check's lease would run out,
 *   so a message or a run that is lost is queued again then.
 * - `queued_at` is set when a check is queued and cleared when a run takes
 *   it, which is what makes a message delivered twice one run.
 * - `run_id` and `lease_until` name the run under way; every call the run
 *   makes is refused once its connection is gone or another run has taken
 *   it, which a delivery may do once `lease_until` has passed.
 * - `check_reason` is why the check made due next - and then queued and run -
 *   runs, carried into its line of the history (issue 1140): `follow-up`
 *   where the check before it worked and said there was more to do, null for
 *   the connection's own cadence.
 *
 * **No foreign key**, for the reason `connectionFailures` gives: a disconnect
 * deletes its connection for real, and a row here naming one that has gone is
 * never read, since every read joins to the live connection.
 */
export const pulledConnections = sqliteTable(
  'pulled_connections',
  {
    sourceAccountId: text('source_account_id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    state: text('state'),
    dueAt: text('due_at').notNull(),
    queuedAt: text('queued_at'),
    runId: text('run_id'),
    leaseUntil: text('lease_until'),
    checkReason: text('check_reason').$type<CheckReason>(),
  },
  (t) => [
    check('pulled_connections_state_is_json', sql.raw('state IS NULL OR json_valid(state)')),
    check('pulled_connections_due_at_is_timestamp', isTimestamp('due_at')),
    check('pulled_connections_queued_at_is_timestamp', isTimestamp('queued_at')),
    check('pulled_connections_lease_until_is_timestamp', isTimestamp('lease_until')),
  ],
);

/**
 * What each check of a connection did ("See when a pulled connection was
 * checked, and why it failed, from its row's History…", issue 1140): a line
 * per check, written in the same transaction that ends it - except that a
 * check alike the line before it extends that line instead (`whatACheckWrites`,
 * domain/connection-history.ts), so `count` checks ran between `first_at` and
 * `last_at`.
 *
 * - `outcome` is `worked` or `failed`; `message` is a failure's, kept to 2 KB
 *   and `message_cut` where it was longer, null where the source said nothing.
 * - `reason` is why the line's first check ran (`CheckReason`). **No CHECK on
 *   its values**, since SQLite cannot widen one without rebuilding the table,
 *   and *Check now* added one ("Check a pulled connection now, from its row or
 *   its history", issue 1143).
 *
 * **No foreign key**, for the reason `connectionFailures` gives: a disconnect
 * deletes its connection for real, and its lines are never read again, since
 * the read asks for a live connection first.
 */
export const connectionHistory = sqliteTable(
  'connection_history',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    sourceAccountId: text('source_account_id').notNull(),
    outcome: text('outcome').notNull().$type<'worked' | 'failed'>(),
    reason: text('reason').notNull().$type<CheckReason>(),
    message: text('message'),
    messageCut: integer('message_cut', { mode: 'boolean' }).notNull(),
    count: integer('count').notNull(),
    firstAt: text('first_at').notNull(),
    lastAt: text('last_at').notNull(),
    /**
     * What the check did (issue 1141) as JSON - `{ broughtIn, closed, sentBack,
     * refused }`, each `{ count, ids }` with the first Items' ids (`keptDid`,
     * domain/connection-history.ts) - or NULL where it did nothing: every line
     * from before it, and every quiet one. A line that did anything is never
     * folded. Items are named by their title on read, never stored by title.
     */
    did: text('did'),
    /** The HTTP status the source answered a failed check with (issue 1142); NULL where it gave none, and on every line that worked or predates it. */
    status: integer('status'),
    /** How many messages the check's complete listing returned (issue 1196); NULL where it listed nothing completely - a failed or stopped check - and on every line from before it. */
    listed: integer('listed'),
    /** When the check's run took its hold (issue 1725): the hold's end less its fixed length, read as the run ends. NULL for a delivery, where no check ran, and on every line from before it. A line folded across checks keeps its first check's. */
    startedAt: text('started_at'),
  },
  (t) => [
    index('connection_history_newest').on(t.tenantId, t.sourceAccountId, t.lastAt),
    // What the live-updates poll asks every few seconds: the lines a check
    // has written since its cursor, across the account's connections (issue 1143).
    index('connection_history_written').on(t.tenantId, t.lastAt),
    check('connection_history_outcome_is_known', oneOf('outcome', ['worked', 'failed'])),
    check('connection_history_message_cut_is_flag', sql.raw('message_cut IN (0, 1)')),
    check('connection_history_count_is_positive', sql.raw('count >= 1')),
    check('connection_history_first_at_is_timestamp', isTimestamp('first_at')),
    check('connection_history_last_at_is_timestamp', isTimestamp('last_at')),
  ],
);

/**
 * Which Item each source id of a pulled connection became (issue 891) - what a
 * source-state change is applied through, and so one Item ever per source id.
 *
 * **Keyed on the account at the source and the Workspace, not on the
 * connection's row**, so
 * disconnecting and connecting the same account again finds what it filed
 * already known rather than filing it twice, and the same account connected
 * to two Workspaces gives each its own Item. **Never deleted**: a disconnect
 * leaves the Items, and the links with them.
 */
export const pulledLinks = sqliteTable(
  'pulled_links',
  {
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    connectorId: text('connector_id').notNull(),
    externalAccountKey: text('external_account_key').notNull(),
    sourceId: text('source_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    linkedAt: text('linked_at').notNull(),
    /**
     * What Cockpit wants the source to show of the Item's open state until the
     * connector confirms it ("Mirror an Item's open state back to a pulled
     * source through the generic host", issue 893): open (1) or closed (0),
     * written with the Item's own change, and null once the source holds it -
     * or while Cockpit wants nothing of the source. One state per link, so
     * only the latest of a quick close and reopen is ever handed over.
     */
    openWanted: integer('open_wanted', { mode: 'boolean' }),
    /**
     * The choice the connection followed when the connector filed this link's
     * Item ("Close a pulled connector's Items its complete listing no longer
     * sees", issue 938): the only links a complete listing under that same
     * choice may close. Set when the link is made and never changed; null on
     * a link made before this existed or without one, which no listing closes.
     */
    choice: text('choice'),
    /**
     * The names the source last reported for the Item, as a JSON array of
     * strings ("File Outlook mail on the Panel named after its category",
     * issue 1146): only a name not among them files the Item. Null where none
     * was ever reported - every link made before this existed - which the
     * next report sets without filing anything. Recorded whether or not the
     * connection files by name.
     */
    names: text('names'),
    /**
     * The due date the connection gave the Item ("Give each email a Gmail or
     * Outlook connection brings in a due date a set number of days out", issue
     * 1409): the day it arrived counted forward by the connection's days, set
     * in the transaction that makes the Item and moved on by a reopen. The
     * Item's date is "still the connection's" while the person has neither set
     * nor cleared it and it equals this; a reading that replaced it, or a
     * person, leaves the two apart. Null where the connection gave none -
     * every link made before this existed.
     */
    givenDueDate: text('given_due_date'),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.connectorId, t.externalAccountKey, t.sourceId] }),
    uniqueIndex('pulled_links_one_per_item').on(t.itemId),
    check('pulled_links_given_due_date_is_date', isDate('given_due_date')),
    check('pulled_links_linked_at_is_timestamp', isTimestamp('linked_at')),
    check('pulled_links_open_wanted_is_flag', sql.raw('open_wanted IS NULL OR open_wanted IN (0, 1)')),
    check('pulled_links_names_is_json', sql.raw('names IS NULL OR json_valid(names)')),
  ],
);

/**
 * One message you sent the assistant and how its answer stands ("Assistant: Claude's own app can't see where you are in
 * Cockpit: ask from a chat beside the Dashboard and get an answer about your Items", issue 2406). Deleted for good with
 * the rest of the conversation by *New conversation*, so there is no tombstone.
 */
export const assistantReplies = sqliteTable(
  'assistant_replies',
  {
    /** Made by the tab that sent the message, so the same message sent again is not a second reply. */
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    /** Its place in the conversation, counted from 1. */
    position: integer('position').notNull(),
    /** No CHECK on the six there are: a reply saved by a newer release has to stay readable after a rollback. */
    status: text('status').notNull().$type<AssistantReplyStatus>(),
    /** Why it failed, or null. */
    reason: text('reason').$type<AssistantFailure>(),
    startedAt: text('started_at').notNull(),
    settledAt: text('settled_at'),
  },
  (t) => [
    uniqueIndex('assistant_replies_tenant_position').on(t.tenantId, t.position),
    check('assistant_replies_started_at_is_timestamp', isTimestamp('started_at')),
    check('assistant_replies_settled_at_is_timestamp', isTimestamp('settled_at')),
  ],
);

/** What was said inside a reply: your message, Claude's answers, and what each lookup told it. */
export const assistantMessages = sqliteTable(
  'assistant_messages',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    replyId: text('reply_id')
      .notNull()
      .references(() => assistantReplies.id, { onDelete: 'restrict' }),
    /** The reply's own position times `MESSAGES_PER_REPLY`, plus the message's place in it, so a run of replies is one range of this index. */
    position: integer('position').notNull(),
    role: text('role').notNull().$type<SaidBy>(),
    /** A JSON list of `SaidPart` (`domain/assistant.ts`). */
    content: text('content').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('assistant_messages_tenant_position').on(t.tenantId, t.position),
    check('assistant_messages_content_is_json', sql.raw('json_valid(content)')),
    check('assistant_messages_created_at_is_timestamp', isTimestamp('created_at')),
  ],
);

/**
 * A change the assistant made or asks to make ("Assistant: it can talk about your Items but not change them: let it add,
 * change and delete them, asking first before a delete or more than five", issue 2409), saved before it is made and
 * again with how it went. Its id is its reply's and its tool call's together (`accounts/assistant.ts`).
 */
export const assistantChanges = sqliteTable(
  'assistant_changes',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    replyId: text('reply_id')
      .notNull()
      .references(() => assistantReplies.id, { onDelete: 'restrict' }),
    /** The tool asked for, and what with, as JSON. */
    tool: text('tool').notNull(),
    arguments: text('arguments').notNull(),
    /** What the chat says of it, as JSON, so an old message still reads once the Item is gone. */
    shown: text('shown').notNull(),
    /** waiting, started, done, refused or declined. */
    status: text('status').notNull(),
    createdAt: text('created_at').notNull(),
    settledAt: text('settled_at'),
  },
  (t) => [
    index('assistant_changes_tenant_reply').on(t.tenantId, t.replyId),
    check('assistant_changes_arguments_is_json', sql.raw('json_valid(arguments)')),
    check('assistant_changes_shown_is_json', sql.raw('json_valid(shown)')),
    check('assistant_changes_created_at_is_timestamp', isTimestamp('created_at')),
    check('assistant_changes_settled_at_is_timestamp', isTimestamp('settled_at')),
  ],
);

/**
 * A Workspace's reading digest ("Reading digest: there is nowhere to say what to read…", issue 2445): what the person wants
 * to read, how many stories a day, where they go, and whether it is on. One per Workspace, made the first time it is turned
 * on. A Workspace deleted turns its digest off and keeps the row (`delete_workspace`), so nothing here is ever deleted.
 */
export const digests = sqliteTable(
  'digests',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    /** The Panel the stories go on. No foreign key: a Panel deleted leaves the digest paused, with the id it had. */
    panelId: text('panel_id'),
    /** What the person wants to read, in their own words. */
    wants: text('wants').notNull(),
    /** At most this many stories a day. */
    most: integer('most').notNull(),
    /** Of which up to this many a little outside what `wants` says. Never above `most`. */
    outside: integer('outside').notNull(),
    /** A JSON list of the headings the stories are filed under. */
    categories: text('categories').notNull(),
    /** The device's time zone the morning is counted in. */
    timeZone: text('time_zone').notNull(),
    /** When it was turned on; null is off. */
    turnedOnAt: text('turned_on_at'),
    /** When the next digest is made. Written by the timer ("Reading digest: nothing reads the newsletters you added…", issue 2446), never by the page. */
    nextAt: text('next_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('digests_tenant_workspace').on(t.tenantId, t.workspaceId),
    check('digests_categories_is_json', sql.raw('json_valid(categories)')),
    check('digests_turned_on_at_is_timestamp', isTimestamp('turned_on_at')),
    check('digests_next_at_is_timestamp', isTimestamp('next_at')),
    check('digests_created_at_is_timestamp', isTimestamp('created_at')),
    check('digests_updated_at_is_timestamp', isTimestamp('updated_at')),
  ],
);

/**
 * Where a look through one mailbox of a Workspace has got to. `cursor` is the look under way, a JSON object, or null; the
 * period last looked through is `looked_from` to `looked_until`, finished at `looked_at`; `failure` is why the last look
 * stopped, in words for a person, or null.
 */
export const digestMailboxes = sqliteTable(
  'digest_mailboxes',
  {
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    connectorId: text('connector_id').notNull(),
    externalAccountKey: text('external_account_key').notNull(),
    lookedFrom: text('looked_from'),
    lookedUntil: text('looked_until'),
    lookedAt: text('looked_at'),
    cursor: text('cursor'),
    failure: text('failure'),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.connectorId, t.externalAccountKey] }),
    check('digest_mailboxes_cursor_is_json', sql.raw('cursor IS NULL OR json_valid(cursor)')),
    check('digest_mailboxes_looked_from_is_timestamp', isTimestamp('looked_from')),
    check('digest_mailboxes_looked_until_is_timestamp', isTimestamp('looked_until')),
    check('digest_mailboxes_looked_at_is_timestamp', isTimestamp('looked_at')),
  ],
);

/**
 * A newsletter found in a mailbox: one per address and name, so one address under two names is two. `added_at` is when the
 * person added it to what is read, null while it is not. Mail without an unsubscribe header is never a source.
 */
export const digestSources = sqliteTable(
  'digest_sources',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    /**
     * What kind of source: `newsletter`, or `place` ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue 2452).
     * A place holds its feed's address in `address`, its name in `name` and an empty `connector_id` and `external_account_key`; its latest post is
     * `latest_subject` and `latest_at`. It is on the list while `added_at` is set.
     */
    kind: text('kind').notNull(),
    connectorId: text('connector_id').notNull(),
    externalAccountKey: text('external_account_key').notNull(),
    /** The sender's address, trimmed and in lower case. */
    address: text('address').notNull(),
    /** The sender's name as it was sent; empty where none was. */
    name: text('name').notNull(),
    addedAt: text('added_at'),
    latestSubject: text('latest_subject'),
    latestAt: text('latest_at'),
    /** A place: when it was last read, and why that failed, in words for a log (null when it went well). Null for a newsletter. */
    readAt: text('read_at'),
    readFailure: text('read_failure'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('digest_sources_one_place_per_address')
      .on(t.tenantId, t.workspaceId, t.address)
      .where(sql`kind = 'place'`),
    uniqueIndex('digest_sources_one_per_name').on(t.workspaceId, t.connectorId, t.externalAccountKey, t.address, t.name),
    check('digest_sources_added_at_is_timestamp', isTimestamp('added_at')),
    check('digest_sources_latest_at_is_timestamp', isTimestamp('latest_at')),
    check('digest_sources_created_at_is_timestamp', isTimestamp('created_at')),
  ],
);

/**
 * One email of a newsletter that was found, kept until it is split into stories ("Reading digest: nothing reads the newsletters you added…", issue 2446) or is older than 30 days.
 * Its id is derived from the mailbox and the email, so finding it twice is one row.
 */
export const digestEditions = sqliteTable(
  'digest_editions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    sourceId: text('source_id')
      .notNull()
      .references(() => digestSources.id, { onDelete: 'restrict' }),
    /** The email's id at the source. */
    sourceRef: text('source_ref').notNull(),
    subject: text('subject').notNull(),
    receivedAt: text('received_at').notNull(),
    link: text('link').notNull(),
    runId: text('run_id'),
    splitAt: text('split_at'),
    tries: integer('tries').notNull().default(0),
    /** null, `due`, `done` or `refused`: whether it is to be marked read in the mailbox ("Reading digest: nothing reads the newsletters you added…", issue 2446). */
    readState: text('read_state'),
    /** The votes a post of a place that counts them (Hacker News) had when the digest took it; null elsewhere. */
    votes: integer('votes'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    index('digest_editions_workspace_received').on(t.tenantId, t.workspaceId, t.receivedAt),
    index('digest_editions_run').on(t.tenantId, t.runId).where(sql`run_id IS NOT NULL`),
    index('digest_editions_due').on(t.tenantId, t.workspaceId).where(sql`read_state = 'due'`),
    check('digest_editions_received_at_is_timestamp', isTimestamp('received_at')),
    check('digest_editions_split_at_is_timestamp', isTimestamp('split_at')),
    check('digest_editions_created_at_is_timestamp', isTimestamp('created_at')),
  ],
);

/**
 * One story of one email ("Reading digest: nothing reads the newsletters you added…", issue 2446), stored whether or not it was
 * picked. **An email's text is never stored**, only what Claude made of it: a title, a summary and the address of the article, which
 * is one of the email's own links. `pick` is null until the choice has been made; a story picked has an Item, which is `item_id`.
 * Its id comes from its email and its place in it, so splitting an email twice writes the same rows. `same_as_id` is the first
 * story it repeats. `placed_panel_id` and `left_at` say where the digest put the Item and when it last touched it ("the 5 days");
 * `rating` and `rated_at` are the thumb ("Reading digest: a story does not show its article or newsletters…", issue 2447); `left_at`
 * is set with the Item and moved only with what a thumb does to the Item and its Undo, the 5 days (`dismissOldStories`) reading it.
 * **A story made before the thumbs has a null `left_at`, meaning unknown**: nothing backfills it, and a reader treats null as "not known to be untouched": the 5 days never dismiss such a story.
 */
export const digestStories = sqliteTable(
  'digest_stories',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    editionId: text('edition_id')
      .notNull()
      .references(() => digestEditions.id, { onDelete: 'restrict' }),
    /** Its place in its email, from 0. */
    position: integer('position').notNull(),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    /** The address of the article, one of the email's own links, or null where it has none (the Item then links to the email). */
    link: text('link'),
    advertisement: integer('advertisement', { mode: 'boolean' }).notNull().default(false),
    /** `fits`, `outside` or `no`, or null before the choice. */
    pick: text('pick'),
    category: text('category'),
    chosenAt: text('chosen_at'),
    /** The first story it repeats; a repeat has no Item of its own. */
    sameAsId: text('same_as_id').references((): AnySQLiteColumn => digestStories.id, { onDelete: 'restrict' }),
    /** The Item made of it. No foreign key: an Item that goes leaves the story as it was. */
    itemId: text('item_id'),
    placedPanelId: text('placed_panel_id'),
    leftAt: text('left_at'),
    rating: text('rating'),
    ratedAt: text('rated_at'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('digest_stories_item').on(t.itemId).where(sql`item_id IS NOT NULL`),
    index('digest_stories_same_as').on(t.tenantId, t.sameAsId).where(sql`same_as_id IS NOT NULL`),
    index('digest_stories_workspace_created').on(t.tenantId, t.workspaceId, t.createdAt),
    index('digest_stories_waiting').on(t.tenantId, t.workspaceId).where(sql`chosen_at IS NULL`),
    index('digest_stories_rated').on(t.tenantId, t.workspaceId, t.ratedAt).where(sql`rated_at IS NOT NULL`),
    check('digest_stories_pick_is_known', sql.raw("pick IS NULL OR pick IN ('fits', 'outside', 'no')")),
    check('digest_stories_rating_is_known', sql.raw("rating IS NULL OR rating IN ('up', 'down')")),
    check('digest_stories_chosen_at_is_timestamp', isTimestamp('chosen_at')),
    check('digest_stories_left_at_is_timestamp', isTimestamp('left_at')),
    check('digest_stories_rated_at_is_timestamp', isTimestamp('rated_at')),
    check('digest_stories_created_at_is_timestamp', isTimestamp('created_at')),
  ],
);

/**
 * One make of a digest ("Reading digest: nothing reads the newsletters you added…", issue 2446). `step` is where it is: `look`,
 * `split` or `choose`. `lease_until` is when the account's timer takes it for lost and queues its step again. It ends at
 * `ended_at`, with `picked` stories from `newsletters` newsletters, or with `failure`, in words for a person. A run still open may hold the `failure` it will end with, kept by `afterTheSplits` where the places are read after the mail. A digest turned off
 * while it is made ends with the failure `stopped`, which no page says. Only one is open for a Workspace at a time.
 */
export const digestRuns = sqliteTable(
  'digest_runs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    /** What started it: `morning` (the timer, which also starts the first digest after turning on) or `by-hand` (the local address). */
    reason: text('reason').notNull(),
    step: text('step').notNull(),
    startedAt: text('started_at').notNull(),
    leaseUntil: text('lease_until').notNull(),
    endedAt: text('ended_at'),
    /** When the run's places were read; null while they are, and for a run begun before places existed. */
    placesReadAt: text('places_read_at'),
    failure: text('failure'),
    picked: integer('picked').notNull().default(0),
    newsletters: integer('newsletters').notNull().default(0),
  },
  (t) => [
    uniqueIndex('digest_runs_one_open').on(t.workspaceId).where(sql`ended_at IS NULL`),
    index('digest_runs_workspace_started').on(t.tenantId, t.workspaceId, t.startedAt),
    check('digest_runs_step_is_known', sql.raw("step IN ('look', 'split', 'choose')")),
    check('digest_runs_started_at_is_timestamp', isTimestamp('started_at')),
    check('digest_runs_lease_until_is_timestamp', isTimestamp('lease_until')),
    check('digest_runs_ended_at_is_timestamp', isTimestamp('ended_at')),
  ],
);

/**
 * The command log (architecture, "Mutations are commands, not object PUTs"):
 * idempotency check for retries and the audit trail. command_id is the
 * client-generated ID; a replayed command is a no-op.
 *
 * No foreign key on workspace_id: an audit trail has to outlive whatever it
 * refers to, which is the one place RESTRICT would be wrong.
 */
export const commands = sqliteTable(
  'commands',
  {
    commandId: text('command_id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
    name: text('name').notNull(),
    payload: text('payload').notNull(),
    issuedAt: text('issued_at').notNull(),
    receivedAt: text('received_at').notNull(),
  },
  (t) => [
    index('commands_tenant_received').on(t.tenantId, t.receivedAt),
    check('commands_payload_is_json', sql.raw('json_valid(payload)')),
    check('commands_issued_at_is_timestamp', isTimestamp('issued_at')),
    check('commands_received_at_is_timestamp', isTimestamp('received_at')),
  ],
);
