import { beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { abortAllDurableObjects, applyD1Migrations, env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import type { SqlStorage } from '@cloudflare/workers-types';
import { GMAIL_RECONNECT_REASON, accountChanges, filterRowsStatements } from '../../../src/accounts/changes.js';
import { runStep } from '../../../src/accounts/rebuild.js';
import { filingsThatFile, itemStatus, itemsInTheInbox, themeOf } from '@cockpit/shared';
import { inStoreAsItIs, storeNamed } from '../seed.js';

/**
 * The gate that replaced the one D1 used to give for free.
 *
 * While an account's data was in D1, a schema change that could not be applied
 * failed at deploy time: one command, before anything went live, and the deploy
 * stopped. Now each account applies its outstanding updates when somebody next
 * opens it, so a bad one fails inside a request instead - and the proof behind
 * docs/account-storage-options.md measured what that looks like: every account
 * falls over, one at a time as they wake, and the first person to know is a
 * user rather than whoever deployed.
 *
 * This is that gate, and it is a test rather than a script on purpose:
 * CI's full run on `main` runs it, and no deploy takes a commit whose run is red
 * (scripts/lib/deployable.mjs), so there is no second mechanism to keep in step
 * with this one.
 *
 * **What it adds over the tests that already exist.** Opening an account at all
 * applies every update, so apps/api/tests/integration/accounts/store.test.ts
 * incidentally proves they apply to a *new* store, and the branching in
 * deciding which to apply is proved at apps/api/tests/unit/accounts/up-to-date.test.ts.
 * Neither touches the case that actually breaks: an update that is fine against
 * an empty table and fails against a full one. So every update is applied here
 * to a store that already carries the ones before it and rows in every table
 * they created - which also means an account left untouched across several
 * releases is exercised, since the run starts from every point in the list.
 *
 * **Adding an update means adding to `rowsFor` below** if it creates a table,
 * so that the next update meets a full one rather than an empty one. That is
 * the same discipline as writing the update itself, and it is what keeps this
 * gate from quietly becoming the empty-store test again. An update that creates
 * an *index* asks the other half of the same question: a row written to stand
 * for something arranged before it has to stay writable after it, which is what
 * `once` below is for.
 *
 * **What it did not add, until "Prove a change keeps the rows it did not mean
 * to drop" (issue 281).** Reaching the right shape says nothing about what
 * survived getting there - "Draw a dashboard against the screen sizes it has
 * defined" (pull request 272) and the first commit of "Take the width and
 * the name off a layout, now that its size carries them" (pull request 273)
 * each reached the right shape while deleting rows nobody meant to lose, and
 * both were caught only by review. "every update keeps the rows it does not
 * mean to drop" below is that gate: every update runs alone
 * against a store aged and filled exactly as above, and a table that holds
 * fewer rows afterwards fails - unless `DECLARED_LOSSES` names the same
 * change and count, which is how an update that means to drop something
 * says so.
 */

const AT = '2026-08-12T10:00:00.000Z';
/** A second and two seconds later, so the workspaces below have an order to keep. */
const LATER = '2026-08-12T10:00:01.000Z';
/** A person's filing, recorded before the Panel's order was last rewritten. */
const FILED = '2026-08-01T09:00:00.000Z';
const LATEST = '2026-08-12T10:00:02.000Z';
/** When the item that was already finished with was last touched, which is when it was finished. */
const FINISHED_AT = '2026-08-12T16:00:00.000Z';

/** A store no account owns, one per case, so a broken arrangement cannot leak into the next. */
function fixtureName(index: number): string {
  return `aged-store-fixture-${index}`;
}

/**
 * An Item's row without the columns changes after the one a case is about add,
 * which an open brings in holding NULL - those changes hold their own rows.
 */
function withoutLaterColumns(row: Record<string, SqlStorageValue>): Record<string, SqlStorageValue> {
  const {
    priority_set_at: _prioritySetAt,
    captured_time_zone: _capturedTimeZone,
    due_date_chosen_at: _dueDateChosenAt,
    proposed_panel_fit: _proposedPanelFit,
    claude_proposals: _claudeProposals,
    series_id: _seriesId,
    waiting_since: _waitingSince,
    children_count: _childrenCount,
    children_done: _childrenDone,
    merged_into_id: _mergedIntoId,
    keeps_story: _keepsStory,
    story_proposal: _storyProposal,
    story_proposed_at: _storyProposedAt,
    thumbnail_attachment_id: _thumbnailAttachmentId,
    stage_id: _stageId,
    ending_id: _endingId,
    category: _category,
    filing_suggestions: _filingSuggestions,
    colour: _colour,
    addresses: _addresses,
    repeat_frequency: _repeatFrequency,
    repeat_anchor_on: _repeatAnchorOn,
    repeat_time_zone: _repeatTimeZone,
    stage_before_delete: _stageBeforeDelete,
    stage_cleared_by: _stageClearedBy,
    ...rest
  } = row;
  return rest;
}

/**
 * An Item's row without the link to its old recurring item, which
 * `0150-old-recurring-items-dropped` drops on the same open ("Recurring items:
 * the old recurring tables and the Item's link to them are stored but no longer
 * read…", issue 2237).
 */
const withoutTheLink = ({ series_id: _seriesId, ...row }: Record<string, SqlStorageValue>) => row;

/**
 * An account without the tables the changes after a case's own add on the same open, all empty: the three `0153-assistant-conversation`
 * adds, the four `0155-reading-digest` adds and the two `0156-reading-digest-stories` adds.
 */
const withoutTheLaterTables = <T extends Record<string, unknown>>(kept: T): T => {
  const {
    assistant_replies: _replies,
    assistant_messages: _messages,
    assistant_changes: _changes,
    digests: _digests,
    digest_mailboxes: _mailboxes,
    digest_sources: _sources,
    digest_editions: _editions,
    digest_stories: _stories,
    digest_runs: _runs,
    ...rest
  } = kept;
  return rest as T;
};

/** An Item's row without the columns `0152-deletes-keep-what-they-cleared` adds, NULL on every row an account already had. */
const withoutTheDeleteRecord = ({ stage_before_delete: _stage, stage_cleared_by: _by, ...row }: Record<string, SqlStorageValue>) => row;

/**
 * Puts a store in the state an account is in when it has applied everything up
 * to `applied` and nothing since - recorded as applied, exactly as the store
 * itself records it, so that opening it afterwards has real outstanding work.
 */
async function agedTo(name: string, applied: number): Promise<void> {
  const changes = accountChanges(name);
  await inStoreAsItIs(name, (sql) => {
    sql.exec(
      `CREATE TABLE IF NOT EXISTS account_changes (
         name text PRIMARY KEY NOT NULL,
         applied_at text NOT NULL
       ) STRICT`,
    );
    for (const change of changes.slice(0, applied)) {
      for (const statement of change.statements) {
        runStep(sql, statement);
      }
      sql.exec('INSERT INTO account_changes (name, applied_at) VALUES (?, ?)', change.name, AT);
    }
  });
}

/**
 * A row for every table that exists at this point, in the order the foreign
 * keys require. Keyed by table so that a store part-way through the list gets
 * rows in what it has and nothing else.
 */
const rowsFor: {
  table: string;
  sql: string;
  params: (name: string) => string[];
  /**
   * Used in place of `sql` once the table has this column - for a row that was
   * writable when it stood for something arranged before an update, and that
   * the index the update goes on to create would refuse afterwards. Without it
   * these rows only work at the points before that update, which is the half of
   * the run they are least needed in.
   */
  once?: { column: string; sql: string; params: (name: string) => string[] };
  /**
   * The other direction of `once`: used in place of `sql` once the table has
   * *stopped* having every one of these columns, for an update that drops one
   * rather than adding one. Checked before `once`, since a store that has
   * reached this point has necessarily passed through `once`'s already; the
   * first that matches is used, so the latest shape goes first.
   */
  final?: { missingColumns: string[]; sql: string; params: (name: string) => string[] }[];
}[] = [
  // In foreign-key order, which is why this is a list and not a lookup.
  {
    table: 'workspaces',
    // Every column named out loud, defaults included: this row is here to be
    // what the *next* update meets, so it should be a whole workspace rather
    // than the subset that happens to have no default today.
    // Three of them, a second apart, because the case below is about the order
    // they were made in and one row has no order to keep. They are this
    // fixture's own: an account that has been in use is exactly the account the
    // workspace an untouched one is given (`0015-first-workspace`) is guarded
    // against, so nothing arrives here but what this file puts here.
    sql: `INSERT INTO workspaces (id, tenant_id, name, folded_name, color, ground, header, created_at)
          VALUES ('ws-before', ?, 'Before', 'before', '#6f62b5', '#e3e1f2', '#d2cdea', ?),
                 ('ws-during', ?, 'During', 'during', '#3a72c8', '#d8e5f7', '#bed6f2', ?),
                 ('ws-after', ?, 'After', 'after', '#c06a45', '#f2e5d4', '#ead2b3', ?)`,
    params: (name) => [name, AT, name, LATER, name, LATEST],
    // The same three once `0090-drop-workspace-colours` has taken the stored
    // band, top bar and page grey away.
    final: [
      {
        missingColumns: ['bar', 'ground', 'header'],
        sql: `INSERT INTO workspaces (id, tenant_id, name, folded_name, color, created_at)
              VALUES ('ws-before', ?, 'Before', 'before', '#6f62b5', ?),
                     ('ws-during', ?, 'During', 'during', '#3a72c8', ?),
                     ('ws-after', ?, 'After', 'after', '#c06a45', ?)`,
        params: (name) => [name, AT, name, LATER, name, LATEST],
      },
    ],
  },
  {
    table: 'dashboards',
    // Named out loud like the workspace above, and for the same reason: what
    // the next update meets should be a whole dashboard.
    //
    // Reached as of the update that adds panels, which is what this row was
    // put here for: a panel points at a dashboard, so the dashboard has to be
    // there for the panels update to meet a full table rather than an empty
    // one.
    sql: `INSERT INTO dashboards (id, tenant_id, workspace_id, name, folded_name, created_at)
          VALUES ('db-before', ?, 'ws-before', 'Before', 'before', ?)`,
    params: (name) => [name, AT],
  },
  {
    table: 'panels',
    // Named out loud like the rows above, for the same reason: what the next
    // update meets should be a whole panel.
    // Two, because the arrangement below needs two to have wrapped: one panel
    // cannot show whether `0013-panel-rows` put the second on a line of its own
    // or beside the first.
    sql: `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, created_at)
          VALUES ('pn-before', ?, 'db-before', 'Before', 'before', ?),
                 ('pn-wrapped', ?, 'db-before', 'Wrapped', 'wrapped', ?)`,
    params: (name) => [name, AT, name, AT],
  },
  {
    // Screen sizes exist from `0019-screen-sizes` until
    // `0053-one-layout-per-dashboard` drops them, so these rows are here for
    // the reason the file exists rather than for the reason the feature did:
    // whatever update comes after should meet a table with something in it -
    // and, from `0020-drop-layout-name-and-width` on, the layouts below have
    // to point somewhere real. Two widths, so the conversion that keeps each
    // Dashboard's widest Layout has a narrower one to discard.
    table: 'screen_sizes',
    sql: `INSERT INTO screen_sizes (id, tenant_id, name, folded_name, width, created_at)
          VALUES ('sz-before', ?, 'Before', 'before', 1280, ?),
                 ('sz-wide', ?, 'Wide', 'wide', 2560, ?)`,
    params: (name) => [name, AT, name, AT],
  },
  {
    table: 'layouts',
    sql: `INSERT INTO layouts (id, tenant_id, dashboard_id, screen_width, created_at)
          VALUES ('ly-before', ?, 'db-before', 1280, ?)`,
    params: (name) => [name, AT],
    final: [
      // `0053-one-layout-per-dashboard` leaves a Layout no size at all, and
      // one per Dashboard: this one is that one from there on.
      {
        missingColumns: ['screen_width', 'screen_size_id'],
        sql: `INSERT INTO layouts (id, tenant_id, dashboard_id, created_at)
              VALUES ('ly-before', ?, 'db-before', ?)`,
        params: (name) => [name, AT],
      },
      // `0020-drop-layout-name-and-width` rebuilds the table without
      // `screen_width` and with `screen_size_id` required - a layout from
      // there on points at the screen size above rather than recording a
      // width of its own.
      {
        missingColumns: ['screen_width'],
        sql: `INSERT INTO layouts (id, tenant_id, dashboard_id, screen_size_id, created_at)
              VALUES ('ly-before', ?, 'db-before', 'sz-before', ?)`,
        params: (name) => [name, AT],
      },
    ],
  },
  {
    // A second one of the same dashboard at the same width, which nothing ever
    // stopped: two devices of one size could each record their own. It is here
    // because `0011-layout-names` names every layout after the width it was
    // made at and then guards those names with a unique index - so these two
    // are the rows that would collide, and the change has to number them apart
    // or take the account's first request down with it.
    table: 'layouts',
    sql: `INSERT INTO layouts (id, tenant_id, dashboard_id, screen_width, created_at)
          VALUES ('ly-twin', ?, 'db-before', 1280, ?)`,
    params: (name) => [name, AT],
    // Once that change has run, its index refuses a second layout of this
    // dashboard with the empty name, so from there on the twin carries the
    // name the change would have given it. It is still the second layout of
    // one width, which is what every later update meets.
    once: {
      column: 'folded_name',
      sql: `INSERT INTO layouts (id, tenant_id, dashboard_id, screen_width, created_at, name, folded_name)
            VALUES ('ly-twin', ?, 'db-before', 1280, ?, '1280 px (2)', '1280 px (2)')`,
      params: (name) => [name, AT],
    },
    final: [
      // Past `0053-one-layout-per-dashboard` a Dashboard holds one Layout, and
      // `ly-before` is it, so there is no twin to write.
      { missingColumns: ['screen_width', 'screen_size_id'], sql: 'SELECT 1', params: () => [] },
      // Past `0020-drop-layout-name-and-width`, `folded_name` is gone along
      // with `screen_width` - nothing about the account-wide name collision
      // this row exists to prove survives past that release, so it becomes an
      // ordinary second layout at the same screen size, which the index that
      // guarded names no longer restricts.
      {
        missingColumns: ['screen_width'],
        sql: `INSERT INTO layouts (id, tenant_id, dashboard_id, screen_size_id, created_at)
              VALUES ('ly-twin', ?, 'db-before', 'sz-before', ?)`,
        params: (name) => [name, AT],
      },
    ],
  },
  {
    // The same Dashboard arranged again for the wider screen, with rows and
    // placements of its own - what `0053-one-layout-per-dashboard` keeps over
    // the two above. Only once Layouts name a screen size; before that there
    // is nothing for it to stand for.
    table: 'layouts',
    sql: 'SELECT 1',
    params: () => [],
    once: {
      column: 'screen_size_id',
      // Named apart from the two above, whose `folded_name` the index on it
      // still guards at this point.
      sql: `INSERT INTO layouts (id, tenant_id, dashboard_id, screen_width, created_at, name, folded_name, screen_size_id)
            VALUES ('ly-wide', ?, 'db-before', 2560, ?, '2560 px', '2560 px', 'sz-wide')`,
      params: (name) => [name, AT],
    },
    final: [
      { missingColumns: ['screen_width', 'screen_size_id'], sql: 'SELECT 1', params: () => [] },
      {
        missingColumns: ['screen_width'],
        sql: `INSERT INTO layouts (id, tenant_id, dashboard_id, screen_size_id, created_at)
              VALUES ('ly-wide', ?, 'db-before', 'sz-wide', ?)`,
        params: (name) => [name, AT],
      },
    ],
  },
  {
    // Filters of each kind an account holds once Panels can gather
    // (`0035-panel-filters`), stored flat as every one was before
    // `0071-filter-rows`: All, Any, one saved with a field twice, and one that
    // cannot be read - so every update from there on meets real Filters.
    table: 'panels',
    sql: 'SELECT 1',
    params: () => [],
    once: {
      column: 'filter_conditions',
      sql: `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, filter_conditions, created_at)
            VALUES ('pn-filter-all', ?, 'db-before', 'All', 'all', '{"conditions":[{"field":"dueDate","window":"week","orOverdue":true},{"field":"priority","values":["high"]}],"match":"all","groupBy":"none"}', ?),
                   ('pn-filter-any', ?, 'db-before', 'Any', 'any', '{"conditions":[{"field":"dueDate","window":"today","orOverdue":true},{"field":"priority","values":["high"]}],"match":"any","groupBy":"none"}', ?),
                   ('pn-filter-twice', ?, 'db-before', 'Twice', 'twice', '{"conditions":[{"field":"priority","values":["high"]},{"field":"priority","values":["low"]}],"match":"all","groupBy":"none"}', ?),
                   ('pn-filter-unreadable', ?, 'db-before', 'Unreadable', 'unreadable', '{not json', ?)`,
      params: (name) => [name, AT, name, AT, name, AT, name, AT],
    },
  },
  {
    table: 'panel_placements',
    // After both of the above, which is the whole reason this is a list: the
    // placement points at the layout and the panel written just now.
    //
    // Two of them, wide enough that they cannot share a line: eight columns and
    // then five is thirteen, past the grid, so the second wrapped. That is the
    // arrangement `0013-panel-rows` has to convert into two rows rather than
    // one, and a single placement could not tell a right conversion from a
    // wrong one.
    sql: `INSERT INTO panel_placements (tenant_id, layout_id, panel_id, position, column_span, row_span)
          VALUES (?, 'ly-before', 'pn-before', 0, 8, 3), (?, 'ly-before', 'pn-wrapped', 1, 5, 2)`,
    params: (name) => [name, name],
    // The columns the wrap was stored in are the ones that change takes away,
    // so past it the same pair goes in as the rows they converted to - and a
    // change added after it still meets a full table rather than an empty one.
    once: {
      column: 'span',
      sql: `INSERT INTO panel_placements (tenant_id, layout_id, panel_id, row_index, position, span)
            VALUES (?, 'ly-before', 'pn-before', 0, 0, 8), (?, 'ly-before', 'pn-wrapped', 1, 0, 5)`,
      params: (name) => [name, name],
    },
  },
  {
    table: 'layout_rows',
    sql: `INSERT INTO layout_rows (tenant_id, layout_id, row_index, height)
          VALUES (?, 'ly-before', 0, 248), (?, 'ly-before', 1, 164)`,
    params: (name) => [name, name],
  },
  {
    // `ly-wide`'s own arrangement - both Panels on one row - wherever that
    // Layout was written above. Rows and spans exist before Layouts name a
    // screen size, so the guard on the Layout is all this needs.
    table: 'panel_placements',
    sql: 'SELECT 1',
    params: () => [],
    once: {
      column: 'span',
      sql: `INSERT INTO panel_placements (tenant_id, layout_id, panel_id, row_index, position, span)
            SELECT ?, 'ly-wide', 'pn-before', 0, 0, 7 WHERE EXISTS (SELECT 1 FROM layouts WHERE id = 'ly-wide')
            UNION ALL
            SELECT ?, 'ly-wide', 'pn-wrapped', 0, 1, 5 WHERE EXISTS (SELECT 1 FROM layouts WHERE id = 'ly-wide')`,
      params: (name) => [name, name],
    },
  },
  {
    table: 'layout_rows',
    sql: `INSERT INTO layout_rows (tenant_id, layout_id, row_index, height)
          SELECT ?, 'ly-wide', 0, 300 WHERE EXISTS (SELECT 1 FROM layouts WHERE id = 'ly-wide')`,
    params: (name) => [name],
  },
  {
    // From Gmail, the way every Gmail Item was stored before
    // `0062-gmail-items-under-their-connector`: the conversation below is
    // linked to it, and every update after meets a Gmail Item as it is.
    table: 'items',
    sql: `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at)
          VALUES ('it-before', ?, 'ws-before', 'mail', 'Captured before the update', 'task', 0, ?, ?)`,
    params: (name) => [name, AT, AT],
  },
  {
    // A second item, finished with under the old eight statuses, so the update
    // that turns being done into a time meets a row it has to carry across
    // rather than an empty column ("An item is either yours to deal with or
    // finished with", issue 154).
    table: 'items',
    sql: `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at)
          VALUES ('it-done-before', ?, 'ws-before', 'internal', 'Finished before the update', 'done', 0, ?, ?)`,
    params: (name) => [name, AT, FINISHED_AT],
  },
  {
    // The table the types update creates, filled so that whatever comes next
    // meets a full one - the discipline this file's header states. A name of
    // its own, so it cannot collide with the Action and Thought that update
    // inserts for every account.
    table: 'item_types',
    sql: `INSERT INTO item_types (id, tenant_id, name, folded_name, color, position, created_at)
          VALUES ('ty-before', ?, 'Before', 'before', '#c06a45', 7, ?)`,
    params: (name) => [name, AT],
  },
  {
    table: 'associations',
    sql: `INSERT INTO associations (id, tenant_id, item_id, kind, label, created_at)
          VALUES ('as-before', ?, 'it-before', 'person', 'Anna', ?)`,
    params: (name) => [name, AT],
  },
  {
    table: 'commands',
    sql: `INSERT INTO commands (command_id, tenant_id, workspace_id, name, payload, issued_at, received_at)
          VALUES ('cmd-before', ?, 'ws-before', 'capture_item', '{}', ?, ?)`,
    params: (name) => [name, AT, AT],
  },
  {
    // The table `0024-decision-history` creates, filled so that whatever
    // comes next meets a full one rather than an empty one - the same
    // discipline `screen_sizes` above follows.
    table: 'decision_history',
    sql: `INSERT INTO decision_history (id, tenant_id, workspace_id, item_id, chosen_panel_id, decided_at)
          VALUES ('dh-before', ?, 'ws-before', 'it-before', 'pn-before', ?)`,
    params: (name) => [name, AT],
  },
  {
    // The table `0025-workspace-routing-summary` creates, filled for the reason
    // `decision_history` above is - and so that
    // `0050-drop-workspace-routing-summary` meets a sentence somebody wrote
    // rather than an empty table.
    table: 'workspace_routing_summary',
    sql: `INSERT INTO workspace_routing_summary (workspace_id, tenant_id, correction, correction_set_at)
          VALUES ('ws-before', ?, 'Invoices go on Finance', ?)`,
    params: (name) => [name, AT],
  },
  {
    // The two tables `0028-item-meanings` creates, filled for the reason
    // `decision_history` above is: whatever comes next has to meet a full one.
    // Two readings rather than one, because the pair below needs two items to
    // hang off.
    table: 'item_meanings',
    sql: `INSERT INTO item_meanings (item_id, tenant_id, model, reading, read_at)
          VALUES ('it-before', ?, 'a-model', '[1,0]', ?),
                 ('it-done-before', ?, 'a-model', '[1,0]', ?)`,
    params: (name) => [name, AT, name, AT],
  },
  {
    // Smaller id first, which is what `item_duplicates_is_one_unordered_pair`
    // refuses to let a row break - so this row is also what would fail were
    // that CHECK ever written the other way round.
    table: 'item_duplicates',
    sql: `INSERT INTO item_duplicates (tenant_id, item_id, other_item_id, how_alike, found_at)
          VALUES (?, 'it-before', 'it-done-before', 0.99, ?)`,
    params: (name) => [name, AT],
  },
  {
    // The table `0029-duplicate-settlements` creates, filled for the reason
    // every table above is. The same pair `item_duplicates` above names,
    // which is the ordinary case: a settling is about a pair that was drawn.
    table: 'duplicate_settlements',
    sql: `INSERT INTO duplicate_settlements (tenant_id, item_id, other_item_id, settled_at)
          VALUES (?, 'it-before', 'it-done-before', ?)`,
    params: (name) => [name, AT],
  },
  {
    // The table `0037-connector-accounts` creates, filled for the reason every
    // table above is ("Connect a Microsoft Teams source account", issue 485).
    // Sealed bytes nothing here ever opens: what the next update has to meet
    // is a workspace that already has a connection on it, not a credential
    // that means anything.
    table: 'connector_accounts',
    sql: `INSERT INTO connector_accounts
            (id, tenant_id, workspace_id, connector_id, external_account_key,
             display_name, encrypted_credential, credential_nonce, connected_at, updated_at)
          VALUES ('cn-before', ?, 'ws-before', 'teams', 'a-tenant:somebody',
                  'Somebody at the source', 'c2VhbGVk', 'bm9uY2UtMTItYnl0', ?, ?)`,
    params: (name) => [name, AT, AT],
  },
  {
    // The table `0044-agents` creates ("Keep your agents in a dock, and choose
    // which each dashboard shows", issue 570): the one Agent production holds,
    // so every update after it meets an Agent, and the retirement that follows
    // the last ("Retire the agents' dock and routines, keeping what each agent
    // knew", issue 1165) meets one at every point the run starts from.
    table: 'agents',
    sql: `INSERT INTO agents (id, tenant_id, name, folded_name, color, engine, message, asks_for_prompt, starts_in_progress, position, created_at)
          VALUES ('ag-before', ?, 'Scope in Cockpit', 'scope in cockpit', '#6f62b5', 'claude-code', '/scoping {title}: {description}', 0, 0, 0, ?)`,
    params: (name) => [name, AT],
  },
  {
    // The table `0034-rewrite-history` creates, filled for the reason every
    // table above is - and so that `0051-rewrite-history-looks-at` and
    // `0052-rewrite-history-panel-before` meet a refinement recorded before
    // either column existed.
    table: 'rewrite_history',
    sql: `INSERT INTO rewrite_history
            (id, tenant_id, workspace_id, item_id, title_before, title_after, description_before,
             description_after, proposed_panel_id, proposed_panel_reason, status, message, attempted_at)
          VALUES ('rh-before', ?, 'ws-before', 'it-before', 'captured before', 'Captured before the update',
                  NULL, 'What it said.', 'pn-before', 'because', 'rewritten', 'proposed in English', ?)`,
    params: (name) => [name, AT],
  },
  {
    // A Gmail connection beside the Teams one, so `0056-gmail-followed-mark`
    // meets one that followed the label before there was anything else to
    // follow ("Connect Gmail by star, and bring in conversations starred
    // from then on", issue 822).
    table: 'connector_accounts',
    sql: `INSERT INTO connector_accounts
            (id, tenant_id, workspace_id, connector_id, external_account_key,
             display_name, encrypted_credential, credential_nonce, connected_at, updated_at)
          VALUES ('cn-gmail-before', ?, 'ws-before', 'gmail', 'google-somebody',
                  'somebody@example.com', 'c2VhbGVk', 'bm9uY2UtMTItYnl0', ?, ?)`,
    params: (name) => [name, AT, AT],
  },
  {
    // The table `0054-gmail-conversations` creates: the conversation the
    // connection above brought in, for the same change to meet.
    table: 'gmail_conversations',
    sql: `INSERT INTO gmail_conversations (tenant_id, workspace_id, mailbox_key, thread_id, item_id, label_wanted, linked_at)
          VALUES (?, 'ws-before', 'google-somebody', 'thread-before', 'it-before', 0, ?)`,
    params: (name) => [name, AT],
  },
  {
    // Where the Gmail connection's check had got to, and the Teams one failing,
    // so `0066-gmail-connections-reconnect` meets a checkpoint it must leave
    // alone and a failure it must not replace.
    table: 'gmail_checks',
    sql: `INSERT INTO gmail_checks (source_account_id, tenant_id, history_id, page_token, started_at, listed_at)
          VALUES ('cn-gmail-before', ?, '4815', NULL, ?, ?)`,
    params: (name) => [name, AT, AT],
  },
  {
    table: 'connection_failures',
    sql: `INSERT INTO connection_failures (source_account_id, tenant_id, reason, failed_at)
          VALUES ('cn-before', ?, 'Microsoft no longer accepts the sign-in', ?)`,
    params: (name) => [name, AT],
  },
  {
    // The tables `0059-pulled-connections` creates ("Check a pulled connector
    // on its cadence through the generic host", issue 891): a pulled
    // connection's check part-way through a run, and an Item it filed, for
    // the next update to meet.
    table: 'pulled_connections',
    sql: `INSERT INTO pulled_connections (source_account_id, tenant_id, state, due_at, queued_at, run_id, lease_until)
          VALUES ('cn-before', ?, '{"cursor":"7"}', ?, NULL, 'run-before', ?)`,
    params: (name) => [name, AT, LATER],
  },
  {
    // The table `0078-connection-history` creates (issue 1140): a failure
    // folded from two checks, for the next update to meet.
    table: 'connection_history',
    sql: `INSERT INTO connection_history (id, tenant_id, source_account_id, outcome, reason, message, message_cut, count, first_at, last_at)
          VALUES ('ch-before', ?, 'cn-before', 'failed', 'scheduled', 'the source stopped answering', 0, 2, ?, ?)`,
    params: (name) => [name, AT, LATER],
  },
  {
    // The table `0085-claude-sends` creates (issue 1162): a send kept as an
    // example, for the next update to meet.
    table: 'claude_sends',
    sql: `INSERT INTO claude_sends (id, tenant_id, workspace_id, item_id, item_title, item_description, proposed_destination,
                                 proposed_folder, proposed_prompt, sent_destination, sent_folder, sent_prompt, sent_at)
          VALUES ('cs-before', ?, 'ws-before', 'it-before', 'Chase it', NULL, 'cowork', '', 'Chase it.', 'code', '/app', 'Chase it in the app.', ?)`,
    params: (name) => [name, AT],
  },
  {
    // The table `0086-remembered-sentences` creates (issue 1163): a sentence
    // somebody chose to keep, for the next update to meet.
    table: 'remembered_sentences',
    sql: `INSERT INTO remembered_sentences (id, tenant_id, workspace_id, source_kind, action, sentence, use_count, last_used_at, created_at)
          VALUES ('rs-before', ?, 'ws-before', 'gmail', 'reply to a mail', 'Replies: Dutch, short.', 1, ?, ?)`,
    params: (name) => [name, AT, AT],
  },
  {
    // The table `0092-series` creates (issue 1406): a rule an Item repeats by, for the next update to meet.
    table: 'series',
    sql: `INSERT INTO series (id, tenant_id, frequency, next_on, due_after_days, time_zone, stopped_at, created_at, updated_at)
          VALUES ('se-before', ?, 'weekly', '2026-09-07', 5, 'Europe/Brussels', NULL, ?, ?)`,
    params: (name) => [name, AT, AT],
  },
  {
    // The table `0094-series-masters` creates (issue 1448): a Panel a recurring item files on, for the next update to meet.
    table: 'series_panels',
    sql: `INSERT INTO series_panels (tenant_id, series_id, panel_id, position, created_at)
          VALUES (?, 'se-before', 'pn-before', 0, ?)`,
    params: (name) => [name, AT],
  },
  {
    table: 'pulled_links',
    sql: `INSERT INTO pulled_links (tenant_id, workspace_id, connector_id, external_account_key, source_id, item_id, linked_at)
          VALUES (?, 'ws-before', 'teams', 'a-tenant:somebody', 'source-before', 'it-done-before', ?)`,
    params: (name) => [name, AT],
  },
  {
    // The table `0097-account-follow-ups` creates ("Choose in Settings how many days to wait for a reply", issue 1465): an account's chosen wait, for the next update to meet.
    table: 'account_follow_ups',
    sql: 'INSERT INTO account_follow_ups (tenant_id, days) VALUES (?, 5)',
    params: (name) => [name],
  },
  {
    // The table `0098-account-email-address` creates ("Get an Email to Cockpit address, and receive mail at it", issue 1466): an account's address, for the updates after it to meet and `0149-drop-account-email-address` to drop.
    table: 'account_email_address',
    sql: "INSERT INTO account_email_address (tenant_id, local_part, held_at) VALUES (?, 'k7f3q9xwk7f3q9xwk7f3', ?)",
    params: (name) => [name, AT],
  },
  {
    // The table `0099-item-additions` creates ("Capture append", issue 1640): a note added to an Item, for the next update to meet.
    table: 'item_additions',
    sql: "INSERT INTO item_additions (id, tenant_id, item_id, message, created_at) VALUES ('ad-before', ?, 'it-before', 'and the boiler', ?)",
    params: (name) => [name, AT],
  },
  {
    // The table `0100-item-conversations` creates ("A Gmail starred conversation is one Item whose status follows who wrote last", issue 1705): a conversation an Item follows, for the next update to meet.
    table: 'item_conversations',
    sql: `INSERT INTO item_conversations (tenant_id, item_id, connector_id, external_account_key, conversation_id, link, last_by, last_from, last_at, last_excerpt, message_count, started_at, with_whom)
          VALUES (?, 'it-before', 'gmail', 'google-somebody', 'thread-before', 'https://mail.google.com/mail/#all/thread-before', 'them', 'Steven', ?, 'Friday?', 2, ?, 'Steven')`,
    params: (name) => [name, AT, AT],
  },
  {
    // An Item held by another (`0108-item-children`), so the backfill after it
    // meets a table already holding a row it did not write.
    table: 'item_children',
    sql: `INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at)
          VALUES (?, 'it-done-before', 'it-before', 0, ?)`,
    params: (name) => [name, AT],
  },
  {
    // A box on a Dashboard's whiteboard (`0114-whiteboards`), for the next update to meet.
    table: 'board_boxes',
    sql: `INSERT INTO board_boxes (id, tenant_id, dashboard_id, parent_box_id, label, colour, x, y, w, h, created_at)
          VALUES ('bx-before', ?, 'db-before', NULL, 'People', 'rose', 0, 0, 400, 300, ?)`,
    params: (name) => [name, AT],
    // On a Panel once the board belongs to one (`0123-whiteboards-belong-to-panels`); which kind it is, the commands check.
    once: {
      column: 'panel_id',
      sql: `INSERT INTO board_boxes (id, tenant_id, panel_id, parent_box_id, label, colour, x, y, w, h, created_at)
            VALUES ('bx-before', ?, 'pn-before', NULL, 'People', 'rose', 0, 0, 400, 300, ?)`,
      params: (name) => [name, AT],
    },
  },
  {
    // A card in it (`0114-whiteboards`).
    table: 'board_cards',
    sql: `INSERT INTO board_cards (id, tenant_id, dashboard_id, item_id, box_id, x, y, created_at)
          VALUES ('cd-before', ?, 'db-before', 'it-before', 'bx-before', 10, 20, ?)`,
    params: (name) => [name, AT],
    once: {
      column: 'panel_id',
      sql: `INSERT INTO board_cards (id, tenant_id, panel_id, item_id, box_id, x, y, created_at)
            VALUES ('cd-before', ?, 'pn-before', 'it-before', 'bx-before', 10, 20, ?)`,
      params: (name) => [name, AT],
    },
  },
  {
    // A Workspace's own line kind (`0115-item-links`), for the next update to meet.
    table: 'line_kinds',
    sql: `INSERT INTO line_kinds (id, tenant_id, workspace_id, name, folded_name, style, colour, arrow, role, position, created_at)
          VALUES ('lk-before', ?, 'ws-before', 'Blocks', 'blocks', 'dashed', 'rose', 1, NULL, 2, ?)`,
    params: (name) => [name, AT],
  },
  {
    // A link of that kind between two Items (`0115-item-links`).
    table: 'item_links',
    sql: `INSERT INTO item_links (id, tenant_id, workspace_id, from_item_id, to_item_id, kind_id, label, created_at)
          VALUES ('ln-before', ?, 'ws-before', 'it-before', 'it-done-before', 'lk-before', NULL, ?)`,
    params: (name) => [name, AT],
  },
  {
    // A free line on the Dashboard's whiteboard (`0115-item-links`).
    table: 'board_lines',
    sql: `INSERT INTO board_lines (id, tenant_id, dashboard_id, x1, y1, x2, y2, label, created_at)
          VALUES ('bl-before', ?, 'db-before', 0, 0, 300, 120, 'Act two', ?)`,
    params: (name) => [name, AT],
    once: {
      column: 'panel_id',
      sql: `INSERT INTO board_lines (id, tenant_id, panel_id, x1, y1, x2, y2, label, created_at)
            VALUES ('bl-before', ?, 'pn-before', 0, 0, 300, 120, 'Act two', ?)`,
      params: (name) => [name, AT],
    },
  },
  {
    // That link's sides on the Panel (`0136-board-link-ends`), for the next update to meet.
    table: 'board_link_ends',
    sql: `INSERT INTO board_link_ends (id, tenant_id, panel_id, link_id, from_side, to_side, created_at)
          VALUES ('pn-before:ln-before', ?, 'pn-before', 'ln-before', 'bottom', NULL, ?)`,
    params: (name) => [name, AT],
  },
  {
    // A Workspace's stage list (`0119-stage-lists`), for the next update to meet.
    table: 'stage_lists',
    sql: `INSERT INTO stage_lists (id, tenant_id, workspace_id, stages, created_at, updated_at)
          VALUES ('sl-before', ?, 'ws-before', '[{"id":"st-before","name":"Applied"}]', ?, ?)`,
    params: (name) => [name, AT, AT],
  },
  {
    // A choice of the record `0133-filing-decisions` creates, for the next update to meet.
    table: 'filing_decisions',
    sql: `INSERT INTO filing_decisions (id, tenant_id, workspace_id, item_id, kind, chosen_panel_id, decided_at)
          VALUES ('fd-before', ?, 'ws-before', 'it-before', 'panel', 'pn-before', ?)`,
    params: (name) => [name, AT],
  },
  {
    // A guide the account settled (`0144-account-guides`), for the next update to meet.
    table: 'account_guides',
    sql: "INSERT INTO account_guides (tenant_id, name, settled_at, how) VALUES (?, 'whiteboard', ?, 'seen')",
    params: (name) => [name, AT],
  },
  {
    // A conversation with the assistant (`0153-assistant-conversation`), for the next update to meet: a reply, then what it holds.
    table: 'assistant_replies',
    sql: "INSERT INTO assistant_replies (id, tenant_id, position, status, started_at, settled_at) VALUES ('ar-before', ?, 1, 'done', ?, ?)",
    params: (name) => [name, AT, AT],
  },
  {
    table: 'assistant_messages',
    sql: `INSERT INTO assistant_messages (id, tenant_id, reply_id, position, role, content, created_at)
          VALUES ('am-before', ?, 'ar-before', 1000, 'person', '[{"type":"text","text":"What is overdue?"}]', ?)`,
    params: (name) => [name, AT],
  },
  {
    table: 'assistant_changes',
    sql: `INSERT INTO assistant_changes (id, tenant_id, reply_id, tool, arguments, shown, status, created_at, settled_at)
          VALUES ('ac-before', ?, 'ar-before', 'update_item', '{}', '{}', 'done', ?, ?)`,
    params: (name) => [name, AT, AT],
  },
];

/**
 * The rows a change means to drop, named the way its own issue names them -
 * table and count.
 *
 * - `0020-drop-layout-name-and-width`: a Layout written before "Take the
 *   width and the name off a layout, now that its size carries them" (issue
 *   264) ever ran carries no `screen_size_id`, and the new NOT NULL rule
 *   rejects it. `ly-before` and `ly-twin`, from `rowsFor`, are exactly the two
 *   such Layouts this file ever seeds, and everything they carry - a row and a
 *   placement each - goes with them.
 * - `0050-drop-workspace-routing-summary`: the whole table ("Drop the
 *   workspace_routing_summary table", issue 401), which `rowsFor` gives one row.
 * - `0053-one-layout-per-dashboard`: every Layout of `db-before` but the
 *   widest ("Convert every Dashboard to its widest Layout and retire Screen
 *   sizes", issue 713) - `ly-before` and `ly-twin` at 1280 px, with
 *   `ly-before`'s two rows and two placements, `ly-wide` surviving - and both
 *   Screen sizes with their table.
 * - `0118-panels-items-deleted`: the Items the first Workspace's Panel and the
 *   guide's Panel were given by `0109-panels-become-items`, and the guide's
 *   Tasks' rows under the second, tombstoned by `0117-panels-items-dismissed`
 *   ("Brainstorming: Panels still carry a hidden Item each", issue 1833). The
 *   fixture's own Panels arrive after `0109` and have none.
 * - `0149-drop-account-email-address`: the whole table ("Email to Cockpit
 *   removal: two address tables stay in the register and every account store
 *   after the feature is gone", issue 2266), which `rowsFor` gives one row.
 * - `0150-old-recurring-items-dropped`: both tables of the old recurring items
 *   ("Recurring items: the old recurring tables and the Item's link to them are
 *   stored but no longer read…", issue 2237), which `rowsFor` gives one row
 *   each.
 */
const DECLARED_LOSSES: Record<string, Record<string, number>> = {
  '0020-drop-layout-name-and-width': {
    layouts: 2,
    panel_placements: 2,
    layout_rows: 2,
  },
  '0050-drop-workspace-routing-summary': {
    workspace_routing_summary: 1,
  },
  '0053-one-layout-per-dashboard': {
    layouts: 2,
    panel_placements: 2,
    layout_rows: 2,
    screen_sizes: 2,
  },
  '0067-drop-gmail-tables': {
    gmail_conversations: 1,
    gmail_checks: 1,
  },
  '0118-panels-items-deleted': {
    items: 2,
    item_children: 9,
  },
  '0149-drop-account-email-address': {
    account_email_address: 1,
  },
  '0150-old-recurring-items-dropped': {
    series: 1,
    series_panels: 1,
  },
};

/** What a table's columns are called, in the order the store holds them. */
function columnsOf(sql: SqlStorage, table: string): string[] {
  return sql
    .exec<{ name: string }>(`PRAGMA table_info(${table})`)
    .toArray()
    .map((column) => column.name);
}

/** How many rows each table the store holds has, keyed by table name. */
function rowCountsOf(sql: SqlStorage): Record<string, number> {
  const tables = sql
    .exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .toArray()
    .map((row) => row.name);
  const counts: Record<string, number> = {};
  for (const table of tables) {
    counts[table] = sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM \`${table}\``).toArray()[0]!.n;
  }
  return counts;
}

/** Fills every table the store has, so the outstanding updates meet data rather than emptiness. */
async function fillWithWhatIsAlreadyThere(name: string): Promise<void> {
  await inStoreAsItIs(name, (sql) => {
    const tables = new Set(
      sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray()
        .map((row) => row.name),
    );
    for (const row of rowsFor) {
      if (!tables.has(row.table)) continue;
      const columns = columnsOf(sql, row.table);
      const final = row.final?.find((shape) =>
        shape.missingColumns.every((column) => !columns.includes(column)),
      );
      const write = final ?? (row.once && columns.includes(row.once.column) ? row.once : row);
      sql.exec(write.sql, ...write.params(name));
    }
  });
}

/**
 * Every point an account can be sitting at with real work still outstanding.
 * Point 0 is left out deliberately: a store with nothing applied is a new one,
 * and store.test.ts already opens one of those.
 */
const updates = accountChanges('any-account-would-do');

/**
 * How far to age a store so that one named change is the next thing it applies.
 *
 * By name rather than by counting back from the end, because the end moves: a
 * case pinned to `updates.length - 1` silently starts testing a different
 * change the day one is added after it, and the fixtures it set up for the one
 * it meant are then the wrong fixtures.
 */
function justBefore(change: string): number {
  const at = updates.findIndex((update) => update.name === change);
  expect(at, `no change called ${change}`).toBeGreaterThan(-1);
  return at;
}

/**
 * Applies one named change directly, the way `agedTo` applies everything
 * before a point - for a case that needs to inspect the store right after
 * that one change, without opening it, which would carry it all the way to
 * the newest change in the list instead. Only meaningful straight after
 * `agedTo(name, justBefore(change))`.
 *
 * **By `accountChanges(name)`, not the module-level `updates`.** Three
 * changes derive ids and `tenant_id`s from the account they are handed
 * (`itemTypes`, `standardTypes`, `firstWorkspace`) - `agedTo` already looks
 * these up per store for exactly that reason, and a change applied here
 * under `updates`' fixed `'any-account-would-do'` would run against ids and
 * a tenant this store never wrote, silently doing nothing to it.
 */
async function applyChange(name: string, change: string): Promise<void> {
  const found = accountChanges(name).find((update) => update.name === change);
  expect(found, `no change called ${change}`).toBeDefined();
  await inStoreAsItIs(name, (sql) => {
    for (const statement of found!.statements) {
      runStep(sql, statement);
    }
    sql.exec('INSERT INTO account_changes (name, applied_at) VALUES (?, ?)', found!.name, AT);
  });
}

const points = updates
  .map((_, applied) => ({ applied, position: applied + 1, total: updates.length }))
  .filter(({ applied }) => applied > 0);

/**
 * **This file empties nothing, unlike every other suite here.** Every case
 * works in a store of its own, named after the point it is aged to, and none
 * of them reads the register or signs anybody in - so `startFromEmpty` would
 * only clear ten stores nothing here touches.
 *
 * Aborting is still needed: an object that stays in memory believing itself up
 * to date would serve the next case over the tables it aged.
 */
beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await abortAllDurableObjects();
});

describe('Accounts', () => {
  describe('every update applies to an account that already has data, not only to a new one', () => {
    it.each(points)(
      'applies update $position of $total, and what was already captured is still there',
      async ({ applied }) => {
        const name = fixtureName(applied);
        await agedTo(name, applied);
        await fillWithWhatIsAlreadyThere(name);

        // Opening the store is what brings it up to date, exactly as the first
        // request of the day does for a real account.
        const answer = await storeNamed(name).workspaces(name);

        expect(answer).toMatchObject({ status: 'ok' });
        // The store is brought fully up to date by the read above whatever
        // point it started from, so the texts added along the way are asked for
        // at every point: an item written before they existed still reads, and
        // holds nothing in them rather than being refused or rewritten.
        expect(
          await inStoreAsItIs(name, (sql) =>
            sql
              .exec("SELECT title, captured_message, description FROM items WHERE id = 'it-before'")
              .toArray(),
          ),
        ).toEqual([
          {
            title: 'Captured before the update',
            captured_message: null,
            description: null,
          },
        ]);
      },
    );
  });

  describe('every update keeps the rows it does not mean to drop', () => {
    /**
     * Unlike the loop above, each update here runs alone: `agedTo(name, index)`
     * ages the store to exactly the point before it, `fillWithWhatIsAlreadyThere`
     * gives every table it meets a row, and only that one change is applied
     * (`applyChange`) rather than catching the store all the way up - so a
     * count lost here is that update's own doing, not a later one's.
     *
     * Index 0 is aged to an empty store, which has no table yet to lose a row
     * from - the same reason `points` above leaves it out. Named by position
     * rather than the change itself, the same reason `points` above is: what
     * the runner prints is the statement list, and a migration's own name is
     * the mechanism, not a sentence about the product.
     *
     * **Bounded by what one shared fixture can show.** This compares counts,
     * not row identities, so a change that lost N rows of a table while
     * inserting N different ones in the same breath would net to zero here -
     * no update does that today. Which rows a dropping change keeps is asked
     * by its own cases below.
     */
    const everyUpdate = updates
      .map((update, index) => ({ changeName: update.name, index, position: index + 1, total: updates.length }))
      .filter(({ index }) => index > 0);

    it.each(everyUpdate)('update $position of $total keeps the rows it does not mean to drop', async ({ changeName, index }) => {
      const name = `row-survival-${changeName}`;
      await agedTo(name, index);
      await fillWithWhatIsAlreadyThere(name);

      const before = await inStoreAsItIs(name, rowCountsOf);
      await applyChange(name, changeName);
      const after = await inStoreAsItIs(name, rowCountsOf);

      // A table not present afterwards counts as every row it had lost, which
      // is what catches a change that drops a table outright rather than
      // rebuilding it under the same name.
      const lost: Record<string, number> = {};
      for (const [table, count] of Object.entries(before)) {
        const missing = count - (after[table] ?? 0);
        if (missing > 0) lost[table] = missing;
      }

      expect(lost).toEqual(DECLARED_LOSSES[changeName] ?? {});
    });
  });

  describe('an item carries the three texts it has and nothing left over from before', () => {
    /**
     * The text an Item used to show beside its title lived in `preview` until
     * its title, the message it was captured from and its description became
     * three of their own ("Edit an item's title and description on a form of
     * its own", issue 159). Nothing has read or written it since, and
     * `0014-drop-item-preview` is the release that takes it away.
     *
     * Integration rather than lower down because whether a column exists is a
     * fact about a real schema, and against a store that already holds items
     * rather than a new one: it is the only destructive change in the list, and
     * a drop meeting an empty table would prove nothing about the rows.
     */
    it('a store brought fully up to date holds the three and not the fourth, and every item still reads', async () => {
      const name = 'aged-store-item-texts-only';
      await agedTo(name, justBefore('0014-drop-item-preview'));
      await fillWithWhatIsAlreadyThere(name);

      // Opening the store is what applies it, as the first request of the day
      // does for a real account.
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      // The three are asked for as well as the fourth, so that a `table_info`
      // answering about nothing at all - a renamed or rebuilt table - fails
      // here rather than reading as a column that has gone.
      const columns = await inStoreAsItIs(name, (sql) => columnsOf(sql, 'items'));
      expect(columns).toEqual(expect.arrayContaining(['title', 'captured_message', 'description']));
      expect(columns).not.toContain('preview');

      // Read the way a workspace is read rather than out of the table, because
      // what the drop could break is `itemColumns` naming a column that is gone
      // - which only a read through the real query can show.
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot).toMatchObject({ status: 'ok' });
      expect(
        snapshot.status === 'ok'
          ? snapshot.value.items
              .map((item) => ({
                id: item.id,
                title: item.title,
                capturedMessage: item.capturedMessage,
                description: item.description,
              }))
              // Sorted here because both fixture items were captured at the
              // same moment and the read orders by that, so SQLite is free to
              // answer either way round.
              .sort((one, other) => one.id.localeCompare(other.id))
          : [],
      ).toEqual([
        {
          id: 'it-before',
          title: 'Captured before the update',
          capturedMessage: null,
          description: null,
        },
        {
          id: 'it-done-before',
          title: 'Finished before the update',
          capturedMessage: null,
          description: null,
        },
      ]);
    });
  });

  describe('no account keeps a sentence about where a workspace’s notes belong, however far behind it was', () => {
    /**
     * "Drop the workspace_routing_summary table" (issue 401). Integration
     * because whether a table exists is a fact about a real schema, against a
     * store that still holds a row of it rather than a new one.
     *
     * The second situation is the one `IF EXISTS` is for: a store whose table
     * is gone while the change is unrecorded would otherwise fail every
     * request that opens the account.
     */
    const schemaOf = (sql: SqlStorage) =>
      sql
        .exec<{ type: string; name: string; tbl_name: string; sql: string | null }>(
          `SELECT type, name, tbl_name, sql FROM sqlite_master
            WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
              AND name NOT LIKE '\\_%' ESCAPE '\\'
              AND tbl_name <> 'account_changes'
            ORDER BY type, name`,
        )
        .toArray();

    it.each([
      { situation: 'an account that still held one', alreadyGone: false },
      { situation: 'an account where it had already gone', alreadyGone: true },
    ])('$situation opens, holds none, and is built exactly as a new account is', async ({ situation, alreadyGone }) => {
      const name = `aged-store-routing-summary-${alreadyGone ? 'gone' : 'held'}`;
      await agedTo(name, justBefore('0050-drop-workspace-routing-summary'));
      await fillWithWhatIsAlreadyThere(name);
      if (alreadyGone) {
        await inStoreAsItIs(name, (sql) => sql.exec('DROP TABLE `workspace_routing_summary`'));
      }

      // Opening the store is what applies it, as the first request of the day
      // does for a real account.
      expect(await storeNamed(name).workspaces(name), situation).toMatchObject({ status: 'ok' });

      const schema = await inStoreAsItIs(name, schemaOf);
      // The table and its index both, by the table they belong to.
      expect(schema.filter((entry) => entry.tbl_name === 'workspace_routing_summary')).toEqual([]);

      const fresh = `${name}-new`;
      expect(await storeNamed(fresh).workspaces(fresh)).toMatchObject({ status: 'ok' });
      expect(schema).toEqual(await inStoreAsItIs(fresh, schemaOf));
    });
  });
});

describe('Capture', () => {
  describe('an item captured before capture wrote a title is named by what was captured', () => {
    /**
     * Capture used to leave the title empty and let the row fall through to the
     * captured message, which is the duplicate this release removed. Nothing
     * reads the captured message as a label any more, so without
     * `0018-title-from-captured-message` every item captured before it would
     * read *Untitled*.
     *
     * Integration rather than lower down because this is a rewrite of rows that
     * already exist, against a store that already holds them: the rule itself
     * is decided in packages/shared/tests/unit/domain/item.test.ts, and what a
     * statement does to a full table is not a thing a pure test can ask.
     */
    const LONG = `Ask Novy ${'x'.repeat(250)}`;
    /**
     * The run-lengths a single break cannot tell apart: `\r\n` is two break
     * characters together and a blank line is two more. A title is one space at
     * each, not one space per character - which is what replacing them one at a
     * time gives, and is a title no fresh capture of the same note would have.
     */
    const RUN = 'Ask Novy\r\nabout\n\npart 11';

    it('gives each of them the title it should have had, and rewrites nothing that has one', async () => {
      const name = 'aged-store-title-from-captured';
      await agedTo(name, justBefore('0018-title-from-captured-message'));
      await fillWithWhatIsAlreadyThere(name);
      await inStoreAsItIs(name, (sql) => {
        // Four items as capture left them, and one a person has since written
        // about: what was captured, whether it fits a title, and whether there
        // is already a description are the three things this decides on.
        sql.exec(
          `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen,
                              captured_message, description, created_at, updated_at)
             VALUES ('it-fits', ?, 'ws-before', 'internal', '', 'task', 0, ?, NULL, ?, ?),
                    ('it-long', ?, 'ws-before', 'internal', '', 'task', 0, ?, NULL, ?, ?),
                    ('it-lines', ?, 'ws-before', 'internal', '  ', 'task', 0, ?, NULL, ?, ?),
                    ('it-run', ?, 'ws-before', 'internal', '', 'task', 0, ?, NULL, ?, ?),
                    ('it-written-about', ?, 'ws-before', 'internal', '', 'task', 0, ?, ?, ?, ?)`,
          name,
          'Ask Novy about part 11',
          AT,
          AT,
          name,
          LONG,
          AT,
          AT,
          name,
          'Ask Novy\nabout part 11',
          AT,
          AT,
          name,
          RUN,
          AT,
          AT,
          name,
          LONG,
          'Tolerances, and the sign-off date',
          AT,
          AT,
        );
      });

      // Opening the store is what applies it, as the first request of the day
      // does for a real account.
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      // Read through the real query rather than out of the table, because what
      // a person ends up seeing is the snapshot the app reads.
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot).toMatchObject({ status: 'ok' });
      const texts = (id: string) => {
        const item = snapshot.status === 'ok' ? snapshot.value.items.find((it) => it.id === id) : undefined;
        return item && { title: item.title, description: item.description };
      };

      expect(texts('it-fits')).toEqual({
        title: 'Ask Novy about part 11',
        description: null,
      });
      // Cut for the title, kept whole in the description, so the 201st
      // character onwards is not left only in a text nobody can edit.
      expect(texts('it-long')).toEqual({ title: LONG.slice(0, 200), description: LONG });
      // A title is one line, so the break closes up rather than being stored.
      expect(texts('it-lines')).toEqual({
        title: 'Ask Novy about part 11',
        description: 'Ask Novy\nabout part 11',
      });
      // A run of breaks closes up to one space too, so a note backfilled here
      // is named exactly as the same note captured fresh would be.
      expect(texts('it-run')).toEqual({ title: 'Ask Novy about part 11', description: RUN });
      // What somebody wrote is never overwritten by what was captured.
      expect(texts('it-written-about')).toEqual({
        title: LONG.slice(0, 200),
        description: 'Tolerances, and the sign-off date',
      });
      // And an item that already had a title keeps it, untouched.
      expect(texts('it-before')).toEqual({
        title: 'Captured before the update',
        description: null,
      });

      // `updated_at` is what every change measures staleness by, so moving it
      // would refuse an edit made on a device between its last read and this -
      // and nothing a person did happened here.
      expect(
        await inStoreAsItIs(name, (sql) =>
          sql.exec("SELECT updated_at FROM items WHERE id = 'it-fits'").toArray(),
        ),
      ).toEqual([{ updated_at: AT }]);
    });
  });
});

describe('Workspace management', () => {
  describe('an account that was already in use keeps its workspaces in the order they were made', () => {
    /**
     * Here rather than with the other ordering rules because it is the only one
     * that needs an account from *before* workspaces could be ordered, and
     * arranging one is what this file already knows how to do.
     *
     * The order itself would survive without this - `created_at` breaks a tie,
     * so workspaces all sharing a place still come out oldest first. What would
     * not survive is the next thing that happens to them: a place of one's own
     * is what the tiebreak is a tiebreak *for*, and an account whose workspaces
     * all sit at zero is one where the column says nothing and every read is
     * leaning on the fallback.
     */
    const BEFORE_THE_ORDER = updates.findIndex((update) => update.name === '0004-workspace-order');

    it('gives each of them a place of its own, in the order they were made', async () => {
      const name = 'aged-store-before-the-order';
      await agedTo(name, BEFORE_THE_ORDER);
      await fillWithWhatIsAlreadyThere(name);

      // Opening it is what brings it up to date, exactly as the first request
      // of the day does for a real account.
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(
        await inStoreAsItIs(name, (sql) =>
          sql
            .exec<{ id: string; position: number }>(
              'SELECT id, position FROM workspaces ORDER BY position',
            )
            .toArray(),
        ),
      ).toEqual([
        // The three this file adds to every table before the outstanding
        // updates run, made one second apart, in that order.
        { id: 'ws-before', position: 0 },
        { id: 'ws-during', position: 1 },
        { id: 'ws-after', position: 2 },
      ]);
    });
  });
});

describe('Triage', () => {
  describe('an item finished with before the app kept the time still says it is finished with', () => {
    /**
     * The one row the update has to carry rather than leave alone: being done
     * used to live in `status` and nothing else, so an account brought up to
     * date without this would show every item it had ever finished with back in
     * the Inbox ("An item is either yours to deal with or finished with", issue
     * 154).
     */
    const BEFORE_THE_TIME = updates.findIndex((update) => update.name === '0007-item-completed-at');

    it.each([
      { situation: 'was finished with', id: 'it-done-before', completed: FINISHED_AT },
      { situation: 'was still to deal with', id: 'it-before', completed: null },
    ])('an item that $situation', async ({ id, completed }) => {
      const name = `aged-store-before-the-time-${id}`;
      await agedTo(name, BEFORE_THE_TIME);
      await fillWithWhatIsAlreadyThere(name);

      // Opening it is what brings it up to date, exactly as the first request
      // of the day does for a real account.
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(
        await inStoreAsItIs(name, (sql) =>
          sql
            .exec<{ completed_at: string | null }>(
              'SELECT completed_at FROM items WHERE id = ?',
              id,
            )
            .toArray(),
        ),
      ).toEqual([{ completed_at: completed }]);
    });
  });
});

describe('Capture', () => {
  describe('an item captured before a workspace could be left undecided still belongs to its own', () => {
    /**
     * The direction that matters, and the reason the column defaults to
     * *decided* ("Capture something before you know which workspace it belongs
     * to", issue 165): every item that existed before this was captured into a
     * workspace deliberately, and one read back as undecided would appear in
     * every workspace's Inbox at once - a privacy boundary crossed by a
     * migration rather than by anybody's decision.
     *
     * It is also what lets the update be a single statement: the default does
     * the work a backfill would, so there is no second statement to half-apply.
     */
    const BEFORE_IT = updates.findIndex((update) => update.name === '0009-item-workspace-decided');

    it('reads as belonging to the workspace it was captured into', async () => {
      const name = 'aged-store-before-the-workspace-question';
      await agedTo(name, BEFORE_IT);
      await fillWithWhatIsAlreadyThere(name);

      // Opening it is what brings it up to date, exactly as the first request
      // of the day does for a real account.
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(
        await inStoreAsItIs(name, (sql) =>
          sql
            .exec<{ workspace_id: string; workspace_decided: number }>(
              'SELECT workspace_id, workspace_decided FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id',
            )
            .toArray(),
        ),
      ).toEqual([
        { workspace_id: 'ws-before', workspace_decided: 1 },
        { workspace_id: 'ws-before', workspace_decided: 1 },
      ]);
    });
  });

  describe('the two types an account started with are called Task and Note', () => {
    /**
     * The rename is data rather than code - no read anywhere names either word
     * ("Call the two standard types Task and Note", issue 194) - so the only
     * thing that can go wrong is which rows it lands on and what the live-name
     * index does about it. Every case here is a store that was already in use
     * when it arrived, which is the only kind that has an *Action* to rename.
     */
    const BEFORE_THE_WORDS = updates.findIndex((update) => update.name === '0012-standard-types');

    /** Every type the store holds, deleted ones included, in the order they are listed in. */
    const typesOf = (name: string) =>
      inStoreAsItIs(name, (sql) =>
        sql
          .exec(
            `SELECT id, name, folded_name, color, position, deleted_at
               FROM item_types ORDER BY position`,
          )
          .toArray(),
      );

    it('renames them and changes nothing else about them', async () => {
      const name = 'aged-store-standard-types';
      await agedTo(name, BEFORE_THE_WORDS);
      await fillWithWhatIsAlreadyThere(name);

      // Opening it is what brings it up to date, exactly as the first request
      // of the day does for a real account.
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(await typesOf(name)).toEqual([
        // The same two rows: the ids `0008-item-types` derived from the
        // account's, the colours it gave them and the places it put them in.
        // The ids are the load-bearing half - they are what every Item already
        // captured as one of these points at, so keeping them is what makes
        // this a rename rather than a new pair with the old ones orphaned.
        {
          id: `${name}-type-action`,
          name: 'Task',
          folded_name: 'task',
          color: '#6f62b5',
          position: 0,
          deleted_at: null,
        },
        {
          id: `${name}-type-thought`,
          name: 'Note',
          folded_name: 'note',
          color: '#3a72c8',
          position: 1,
          deleted_at: null,
        },
        // The type this file writes into every table before the outstanding
        // changes run, untouched: the rename names two rows and no others.
        {
          id: 'ty-before',
          name: 'Before',
          folded_name: 'before',
          color: '#c06a45',
          position: 7,
          deleted_at: null,
        },
      ]);
    });

    it.each([
      {
        situation: 'one somebody had already renamed themselves',
        store: 'aged-store-standard-types-renamed',
        arrange: (name: string) => ({
          sql: `UPDATE item_types SET name = 'Doing', folded_name = 'doing' WHERE id = ?`,
          params: [`${name}-type-action`],
        }),
        expected: [{ name: 'Task', deleted_at: null }, { name: 'Note', deleted_at: null }],
      },
      {
        situation: 'one somebody had deleted, whose name is shown nowhere either way',
        store: 'aged-store-standard-types-deleted',
        arrange: (name: string) => ({
          sql: `UPDATE item_types SET deleted_at = ? WHERE id = ?`,
          params: [AT, `${name}-type-action`],
        }),
        expected: [{ name: 'Task', deleted_at: AT }, { name: 'Note', deleted_at: null }],
      },
    ])('renames $situation', async ({ store: name, arrange, expected }) => {
      await agedTo(name, BEFORE_THE_WORDS);
      const { sql, params } = arrange(name);
      await inStoreAsItIs(name, (store) => store.exec(sql, ...params));

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(await typesOf(name)).toMatchObject(expected);
    });

    it('refuses to run at all where the account has already named a type Task', async () => {
      const name = 'aged-store-standard-types-taken';
      await agedTo(name, BEFORE_THE_WORDS);
      // A type this account named itself while *Task* was still free, in the
      // lower case that proves what collides is the fold rather than the word
      // as it is written. The index is what refuses the rename, and failing
      // loudly is the chosen outcome: the alternative leaves store and code
      // quietly disagreeing about what the standard types are called. It is
      // recovered by rolling the release back - which never runs this change -
      // renaming this one, and rolling forward.
      await inStoreAsItIs(name, (sql) =>
        sql.exec(
          `INSERT INTO item_types (id, tenant_id, name, folded_name, color, position, created_at)
           VALUES ('ty-task', ?, 'task', 'task', '#c06a45', 5, ?)`,
          name,
          AT,
        ),
      );

      expect(await storeNamed(name).workspaces(name)).toMatchObject({
        status: 'not-up-to-date',
        failure: expect.stringContaining('0012-standard-types'),
      });

      // Nothing of it is left behind, so it is retried whole the moment the
      // colliding name is given up.
      expect((await typesOf(name)).map((type) => type.name)).toEqual([
        'Action',
        'Thought',
        'task',
      ]);
    });
  });
});

describe('Layouts', () => {
  describe('the layouts an account already had are named for the width they were made at', () => {
    /**
     * The change is applied to a store that has two layouts of one dashboard at
     * the same width, which nothing ever stopped and which is exactly what the
     * unique index it then creates would refuse.
     */

    it('numbers two of one width apart rather than failing the account', async () => {
      const name = 'aged-store-layout-names';
      await agedTo(name, justBefore('0011-layout-names'));
      await fillWithWhatIsAlreadyThere(name);

      // Applied on its own rather than through a full open, which would carry
      // the store all the way to `0020-drop-layout-name-and-width` - these
      // rows carry no `screen_size_id`, so that change drops them along with
      // their rows and placements. What is under test is this one change's
      // own conversion, not what survives past a later one that discards it.
      await applyChange(name, '0011-layout-names');

      expect(
        await inStoreAsItIs(name, (sql) =>
          sql
            .exec('SELECT id, name, folded_name FROM layouts ORDER BY created_at, id')
            .toArray(),
        ),
      ).toEqual([
        { id: 'ly-before', name: '1280 px', folded_name: '1280 px' },
        { id: 'ly-twin', name: '1280 px (2)', folded_name: '1280 px (2)' },
      ]);
    });
  });

  describe('the lines a person arranged their panels onto survive becoming rows', () => {
    /**
     * The conversion's whole job. Which panels shared a line was decided by the
     * widths and the order, and drawn by CSS wrapping at twelve columns - so it
     * is real, and it exists nowhere but as a consequence. One row per panel
     * would be simple and would flatten every dashboard anyone has.
     */
    it('puts a panel that wrapped onto the next line in a row of its own', async () => {
      const name = 'aged-store-panel-rows';
      await agedTo(name, justBefore('0013-panel-rows'));
      // Eight columns and then five: thirteen is past the grid, so the second
      // panel wrapped.
      await fillWithWhatIsAlreadyThere(name);

      // Applied on its own rather than through a full open, which would carry
      // the store all the way to `0020-drop-layout-name-and-width` - this
      // Layout carries no `screen_size_id`, so that change takes it and its
      // placements with it. What is under test is this one change's own
      // conversion, not what survives past a later one that discards it.
      await applyChange(name, '0013-panel-rows');

      expect(
        await inStoreAsItIs(name, (sql) =>
          sql
            .exec('SELECT panel_id, row_index, position, span FROM panel_placements ORDER BY row_index, position')
            .toArray(),
        ),
      ).toEqual([
        { panel_id: 'pn-before', row_index: 0, position: 0, span: 8 },
        { panel_id: 'pn-wrapped', row_index: 1, position: 0, span: 5 },
      ]);
    });

    it('gives each row the height of the tallest panel that was on it', async () => {
      // So nothing on screen changes size on the day this lands: three grid
      // rows is 3 * 84 - 4, and two is 2 * 84 - 4.
      const name = 'aged-store-panel-row-heights';
      await agedTo(name, justBefore('0013-panel-rows'));
      await fillWithWhatIsAlreadyThere(name);

      // Applied on its own rather than through a full open - see the case
      // above.
      await applyChange(name, '0013-panel-rows');

      expect(
        await inStoreAsItIs(name, (sql) =>
          sql.exec('SELECT row_index, height FROM layout_rows ORDER BY row_index').toArray(),
        ),
      ).toEqual([
        { row_index: 0, height: 248 },
        { row_index: 1, height: 164 },
      ]);
    });
  });

  describe('the columns and rule a layout no longer needs are gone, and everything else survives it', () => {
    // Both applied on their own rather than through a full open, which would
    // carry the store on to `0053-one-layout-per-dashboard` - that change
    // takes `screen_size_id` away again and keeps one Layout per Dashboard.
    // What is under test is this one change's own conversion.
    it('reaches the shape the code expects: no name, no folded name, no width, and a screen size required', async () => {
      const name = 'aged-store-drop-layout-name-and-width-shape';
      await agedTo(name, justBefore('0020-drop-layout-name-and-width'));
      await fillWithWhatIsAlreadyThere(name);

      await applyChange(name, '0020-drop-layout-name-and-width');

      const columns = await inStoreAsItIs(name, (sql) =>
        sql.exec<{ name: string; notnull: number }>('PRAGMA table_info(layouts)').toArray(),
      );
      const names = columns.map((c) => c.name);
      expect(names).toEqual(
        expect.arrayContaining(['id', 'tenant_id', 'dashboard_id', 'screen_size_id', 'created_at']),
      );
      expect(names).not.toContain('name');
      expect(names).not.toContain('folded_name');
      expect(names).not.toContain('screen_width');
      expect(columns.find((c) => c.name === 'screen_size_id')?.notnull).toBe(1);
    });

    it('keeps a Layout that already names a real screen size, with its rows and placements, and drops only the ones that predate them', async () => {
      const name = 'aged-store-drop-layout-name-and-width-survivors';
      await agedTo(name, justBefore('0020-drop-layout-name-and-width'));
      // `ly-wide`, from `rowsFor`, already names a real screen size - what
      // every Layout "Draw a dashboard against the screen sizes its account
      // has" (issue 263) writes - with a row and placements of its own.
      // `ly-before` and `ly-twin` are the rows the new rule rejects: they
      // carry no `screen_size_id` at this point.
      await fillWithWhatIsAlreadyThere(name);
      // A filing, so there is one to prove survives - nothing in `rowsFor`
      // makes one, since no update before this file existed needed to meet a
      // full `panel_items` table.
      await inStoreAsItIs(name, (sql) => {
        sql.exec(
          `INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at)
           VALUES (?, 'pn-before', 'it-before', 0, ?)`,
          name,
          AT,
        );
      });

      await applyChange(name, '0020-drop-layout-name-and-width');

      expect(
        await inStoreAsItIs(name, (sql) =>
          sql.exec<{ id: string }>('SELECT id FROM layouts ORDER BY id').toArray(),
        ),
      ).toEqual([{ id: 'ly-wide' }]);
      expect(
        await inStoreAsItIs(name, (sql) =>
          sql.exec('SELECT layout_id, row_index, height FROM layout_rows').toArray(),
        ),
      ).toEqual([{ layout_id: 'ly-wide', row_index: 0, height: 300 }]);
      expect(
        await inStoreAsItIs(name, (sql) =>
          sql.exec('SELECT layout_id, panel_id, span FROM panel_placements ORDER BY position').toArray(),
        ),
      ).toEqual([
        { layout_id: 'ly-wide', panel_id: 'pn-before', span: 7 },
        { layout_id: 'ly-wide', panel_id: 'pn-wrapped', span: 5 },
      ]);
      // Everything else this fixture wrote is untouched.
      expect(
        await inStoreAsItIs(name, (sql) => sql.exec('SELECT id FROM panels ORDER BY id').toArray()),
      ).toEqual([{ id: 'pn-before' }, { id: 'pn-wrapped' }]);
      expect(
        await inStoreAsItIs(name, (sql) => sql.exec('SELECT id FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray()),
      ).toEqual([{ id: 'it-before' }, { id: 'it-done-before' }]);
      expect(
        await inStoreAsItIs(name, (sql) =>
          sql.exec('SELECT panel_id, item_id FROM panel_items').toArray(),
        ),
      ).toEqual([{ panel_id: 'pn-before', item_id: 'it-before' }]);
    });
  });

  describe('every dashboard keeps the one layout made for its widest screen, exactly as it was, and no screen size is left', () => {
    /**
     * The situations "Draw a Dashboard on its one Layout, with nothing to
     * choose it by" (issue 712) proved the board drew, at L1, with the
     * ordering this change replaced: widest screen size, ties to the size
     * made earliest, then the lowest size id, then the lowest Layout id. Asked
     * again here of the SQL that keeps one, so what a Dashboard showed before
     * the conversion is what it shows after.
     *
     * Each Layout is given a row and placements of its own, so the one kept
     * is seen to keep exactly what it had and every other is seen to go.
     */
    const situations: {
      situation: string;
      sizes: [id: string, width: number, madeAt: string][];
      layouts: [id: string, sizeId: string][];
      kept: string | null;
    }[] = [
      {
        situation: 'the 2560 px one over the 1646 px one, the wider made last',
        sizes: [['sz-laptop', 1646, AT], ['sz-wide', 2560, AT]],
        layouts: [['ly-laptop', 'sz-laptop'], ['ly-wide', 'sz-wide']],
        kept: 'ly-wide',
      },
      {
        situation: 'the 2560 px one over the 1646 px one, the wider made first',
        sizes: [['sz-wide', 2560, AT], ['sz-laptop', 1646, AT]],
        layouts: [['ly-wide', 'sz-wide'], ['ly-laptop', 'sz-laptop']],
        kept: 'ly-wide',
      },
      {
        situation: 'the widest of three',
        sizes: [['sz-laptop', 1280, AT], ['sz-wide', 2560, AT], ['sz-desk', 1920, AT]],
        layouts: [['ly-laptop', 'sz-laptop'], ['ly-wide', 'sz-wide'], ['ly-desk', 'sz-desk']],
        kept: 'ly-wide',
      },
      {
        situation: 'the one whose screen size was made earlier, at one width',
        sizes: [['sz-b', 1280, AT], ['sz-a', 1280, LATER]],
        layouts: [['ly-on-a', 'sz-a'], ['ly-on-b', 'sz-b']],
        kept: 'ly-on-b',
      },
      {
        situation: 'the one whose screen size has the lower id, at one width made at one moment',
        sizes: [['sz-b', 1280, AT], ['sz-a', 1280, AT]],
        layouts: [['ly-on-b', 'sz-b'], ['ly-on-a', 'sz-a']],
        kept: 'ly-on-a',
      },
      {
        situation: 'the one with the lower id, at one screen size',
        sizes: [['sz-one', 1280, AT]],
        layouts: [['ly-b', 'sz-one'], ['ly-a', 'sz-one']],
        kept: 'ly-a',
      },
      {
        situation: 'its only one, made below 480 px',
        sizes: [['sz-small', 320, AT]],
        layouts: [['ly-only', 'sz-small']],
        kept: 'ly-only',
      },
      {
        situation: 'none, where it had none',
        sizes: [['sz-wide', 2560, AT]],
        layouts: [],
        kept: null,
      },
    ];

    it.each(situations.map((one, index) => ({ ...one, index })))(
      'keeps $situation',
      async ({ index, sizes, layouts, kept }) => {
        const name = `aged-store-widest-${index}`;
        await agedTo(name, justBefore('0053-one-layout-per-dashboard'));
        await inStoreAsItIs(name, (sql) => {
          // On the Workspace every account nobody has used starts with.
          sql.exec(
            `INSERT INTO dashboards (id, tenant_id, workspace_id, name, folded_name, created_at)
             VALUES ('db-arranged', ?, 'ws-1', 'Arranged', 'arranged', ?)`,
            name,
            AT,
          );
          sql.exec(
            `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, created_at)
             VALUES ('pn-a', ?, 'db-arranged', 'A', 'a', ?), ('pn-b', ?, 'db-arranged', 'B', 'b', ?)`,
            name,
            AT,
            name,
            AT,
          );
          for (const [id, width, madeAt] of sizes) {
            sql.exec(
              `INSERT INTO screen_sizes (id, tenant_id, name, folded_name, width, created_at)
               VALUES (?, ?, ?, ?, ?, ?)`,
              id,
              name,
              id,
              id,
              width,
              madeAt,
            );
          }
          layouts.forEach(([id, sizeId], at) => {
            sql.exec(
              `INSERT INTO layouts (id, tenant_id, dashboard_id, screen_size_id, created_at)
               VALUES (?, ?, 'db-arranged', ?, ?)`,
              id,
              name,
              sizeId,
              AT,
            );
            sql.exec(
              'INSERT INTO layout_rows (tenant_id, layout_id, row_index, height) VALUES (?, ?, 0, ?)',
              name,
              id,
              200 + at * 10,
            );
            sql.exec(
              `INSERT INTO panel_placements (tenant_id, layout_id, panel_id, row_index, position, span)
               VALUES (?, ?, 'pn-a', 0, 0, ?), (?, ?, 'pn-b', 0, 1, ?)`,
              name,
              id,
              at + 1,
              name,
              id,
              12 - at,
            );
          });
        });
        const arrangementOf = (sql: SqlStorage, layoutId: string | null) => ({
          rows: sql
            .exec('SELECT row_index, height FROM layout_rows WHERE layout_id = ?', layoutId)
            .toArray(),
          cells: sql
            .exec(
              'SELECT panel_id, row_index, position, span FROM panel_placements WHERE layout_id = ? ORDER BY position',
              layoutId,
            )
            .toArray(),
        });
        const before = await inStoreAsItIs(name, (sql) => arrangementOf(sql, kept));

        // Opened the way the first request after a deploy opens it.
        expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

        const after = await inStoreAsItIs(name, (sql) => ({
          layouts: sql.exec<{ id: string }>('SELECT id FROM layouts').toArray().map((row) => row.id),
          kept: arrangementOf(sql, kept),
          rowsLeft: sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM layout_rows').toArray()[0]!.n,
          cellsLeft: sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM panel_placements').toArray()[0]!.n,
          tables: sql
            .exec<{ name: string }>(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND (name = 'screen_sizes' OR name LIKE '%scratch' OR name = 'layouts_new')",
            )
            .toArray(),
          columns: columnsOf(sql, 'layouts'),
        }));
        expect(after.layouts).toEqual(kept ? [kept] : []);
        expect(after.kept).toEqual(before);
        // Nothing of the others is left behind, and nothing of the rebuild.
        expect(after.rowsLeft).toBe(kept ? 1 : 0);
        expect(after.cellsLeft).toBe(kept ? 2 : 0);
        expect(after.tables).toEqual([]);
        expect(after.columns).toEqual(['id', 'tenant_id', 'dashboard_id', 'created_at']);
      },
    );

    it('keeps the widest of each dashboard, not the widest of the account', async () => {
      const name = 'aged-store-widest-per-dashboard';
      await agedTo(name, justBefore('0053-one-layout-per-dashboard'));
      await inStoreAsItIs(name, (sql) => {
        sql.exec(
          `INSERT INTO dashboards (id, tenant_id, workspace_id, name, folded_name, created_at)
           VALUES ('db-one', ?, 'ws-1', 'One', 'one', ?), ('db-two', ?, 'ws-1', 'Two', 'two', ?)`,
          name,
          AT,
          name,
          AT,
        );
        sql.exec(
          `INSERT INTO screen_sizes (id, tenant_id, name, folded_name, width, created_at)
           VALUES ('sz-laptop', ?, 'Laptop', 'laptop', 1280, ?), ('sz-wide', ?, 'Wide', 'wide', 2560, ?)`,
          name,
          AT,
          name,
          AT,
        );
        // `db-two` was never arranged for the wide screen, so its laptop
        // Layout is its widest even though `db-one` has a wider one.
        sql.exec(
          `INSERT INTO layouts (id, tenant_id, dashboard_id, screen_size_id, created_at)
           VALUES ('ly-one-laptop', ?, 'db-one', 'sz-laptop', ?),
                  ('ly-one-wide', ?, 'db-one', 'sz-wide', ?),
                  ('ly-two-laptop', ?, 'db-two', 'sz-laptop', ?)`,
          name,
          AT,
          name,
          AT,
          name,
          AT,
        );
      });

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const kept = await inStoreAsItIs(name, (sql) =>
        sql.exec('SELECT id, dashboard_id FROM layouts ORDER BY id').toArray(),
      );
      expect(kept).toEqual([
        { id: 'ly-one-wide', dashboard_id: 'db-one' },
        { id: 'ly-two-laptop', dashboard_id: 'db-two' },
      ]);
    });
  });

  describe('keeping one layout per dashboard touches nothing else an account holds', () => {
    /** Every row of the tables a person's own work is in, read whole. */
    const everythingElse = (sql: SqlStorage) =>
      Object.fromEntries(
        ['workspaces', 'dashboards', 'panels', 'panel_items', 'items', 'associations', 'item_types'].map(
          (table) => [table, sql.exec(`SELECT * FROM ${table} ORDER BY rowid`).toArray()],
        ),
      );

    it('leaves Dashboards, Panels, filings and Items exactly as they were', async () => {
      const name = 'aged-store-one-layout-leaves-the-rest';
      await agedTo(name, justBefore('0053-one-layout-per-dashboard'));
      await fillWithWhatIsAlreadyThere(name);
      await inStoreAsItIs(name, (sql) => {
        sql.exec(
          `INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at)
           VALUES (?, 'pn-before', 'it-before', 0, ?), (?, 'pn-wrapped', 'it-done-before', 0, ?)`,
          name,
          AT,
          name,
          AT,
        );
      });
      const before = await inStoreAsItIs(name, everythingElse);

      // Applied alone rather than by opening the store, which would carry it on
      // through every later change - one of which adds a column to `panels`.
      await applyChange(name, '0053-one-layout-per-dashboard');

      expect(await inStoreAsItIs(name, everythingElse)).toEqual(before);
    });

    it('leaves the account as it was when it fails partway, and converts it on the next open', async () => {
      // Failed at the rebuild itself - after the arrangements were copied out
      // and emptied - by a table already holding the name it builds under,
      // which is the one way to stop it partway from outside.
      const name = 'aged-store-one-layout-fails-partway';
      await agedTo(name, justBefore('0053-one-layout-per-dashboard'));
      await fillWithWhatIsAlreadyThere(name);
      await inStoreAsItIs(name, (sql) => {
        sql.exec('CREATE TABLE layouts_new (in_the_way text)');
      });
      const before = await inStoreAsItIs(name, rowCountsOf);

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain('0053-one-layout-per-dashboard');
      expect(await inStoreAsItIs(name, rowCountsOf)).toEqual(before);

      await inStoreAsItIs(name, (sql) => {
        sql.exec('DROP TABLE layouts_new');
      });

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(
        await inStoreAsItIs(name, (sql) => sql.exec('SELECT id FROM layouts').toArray()),
      ).toEqual([{ id: 'ly-wide' }]);
    });
  });

  describe('every layout an account already had reads exactly as before once Sections can be titled', () => {
    /**
     * `0060-layout-row-titles`'s direction that matters: every row already
     * stored takes no title, so it is the row of Panels it was and no Section
     * appears on any Dashboard the day it lands ("Add, rename and delete a
     * titled Section on a Dashboard", issue 896).
     */
    it('reads every row with its panels and height, and none of them titled', async () => {
      const name = 'aged-store-before-layout-row-titles';
      await agedTo(name, justBefore('0060-layout-row-titles'));
      await fillWithWhatIsAlreadyThere(name);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot).toMatchObject({ status: 'ok' });
      expect(
        snapshot.status === 'ok'
          ? snapshot.value.layouts.map((layout) => ({ id: layout.id, rows: layout.rows }))
          : [],
      ).toEqual([
        {
          id: 'ly-before',
          rows: [
            { height: 248, cells: [{ panelId: 'pn-before', span: 8 }] },
            { height: 164, cells: [{ panelId: 'pn-wrapped', span: 5 }] },
          ],
        },
      ]);
    });
  });
});

describe('Panels', () => {
  describe('every panel an account already had is still made of what it was made of', () => {
    /**
     * The direction that matters about `0035-panel-filters`: what makes a panel
     * a filter is the column being set, so every panel that already existed
     * takes NULL and is not one. A default of anything else would turn every
     * panel in every account into a filter gathering nothing, which is a panel
     * drawing none of the items filed onto it.
     */
    it('reads the panels of items back as they were, and none as a filter', async () => {
      const name = 'aged-store-before-filters';
      await agedTo(name, justBefore('0035-panel-filters'));
      await fillWithWhatIsAlreadyThere(name);

      // Opening it is what applies the change, as the first request of the day
      // does for a real account.
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      // Read through the real query rather than out of the table, because what
      // the change could break is what a person ends up looking at.
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot).toMatchObject({ status: 'ok' });
      expect(
        snapshot.status === 'ok'
          ? snapshot.value.panels
              .map((panel) => ({ id: panel.id, kind: panel.kind, filter: panel.filter }))
              .sort((one, other) => one.id.localeCompare(other.id))
          : [],
      ).toEqual([
        { id: 'pn-before', kind: 'items', filter: null },
        { id: 'pn-wrapped', kind: 'items', filter: null },
      ]);
    });
  });

  describe('every panel an account already had is drawn in the order its items were filed in', () => {
    /**
     * `0040-panel-sort`'s direction that matters: every panel that already
     * existed takes NULL, which is Manual, so none of them starts drawing its
     * rows in an order nobody chose.
     */
    it('reads every panel back as Manual', async () => {
      const name = 'aged-store-before-sort';
      await agedTo(name, justBefore('0040-panel-sort'));
      await fillWithWhatIsAlreadyThere(name);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot).toMatchObject({ status: 'ok' });
      const panels = snapshot.status === 'ok' ? snapshot.value.panels : [];
      expect(panels.length).toBeGreaterThan(0);
      expect(panels.map((panel) => panel.sort)).toEqual(panels.map(() => null));
    });
  });

  describe('every panel an account already had is drawn as one list', () => {
    /**
     * `0089-panel-columns`' direction that matters: every panel that already
     * existed takes NULL, so none of them starts splitting into columns.
     */
    it('reads every panel back with no columns', async () => {
      const name = 'aged-store-before-columns';
      await agedTo(name, justBefore('0089-panel-columns'));
      await fillWithWhatIsAlreadyThere(name);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot).toMatchObject({ status: 'ok' });
      const panels = snapshot.status === 'ok' ? snapshot.value.panels : [];
      expect(panels.length).toBeGreaterThan(0);
      expect(panels.map((panel) => panel.columns)).toEqual(panels.map(() => null));
    });
  });

  describe('every panel an account already had is still proposed', () => {
    /**
     * `0057-panel-never-propose`'s direction that matters: every panel that
     * already existed takes the default, unflagged, so none of them drops out
     * of proposals the day it lands.
     */
    it('reads every panel back as unflagged, and offers every panel of items', async () => {
      const name = 'aged-store-before-never-propose';
      await agedTo(name, justBefore('0057-panel-never-propose'));
      await fillWithWhatIsAlreadyThere(name);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot).toMatchObject({ status: 'ok' });
      const panels = snapshot.status === 'ok' ? snapshot.value.panels : [];
      expect(panels.length).toBeGreaterThan(0);
      expect(panels.map((panel) => panel.neverPropose)).toEqual(panels.map(() => false));

      const offered = await storeNamed(name).panelsThatTakeItems(name, 'ws-before');
      // The Filters `rowsFor` writes gather rather than take items, so they are
      // never offered whatever their flag.
      expect(offered.status === 'ok' ? offered.value.map((panel) => panel.id).sort() : []).toEqual(
        panels
          .filter((panel) => panel.kind === 'items')
          .map((panel) => panel.id)
          .sort(),
      );
    });
  });
});

describe('Suggestions', () => {
  describe('a refinement recorded before this shipped is still read back, saying what it lacks', () => {
    /**
     * `0051-rewrite-history-looks-at` and `0052-rewrite-history-panel-before`
     * ("Rename Rewrite history to Smart refinements, and show each field's
     * change", issue 614) meet a row neither column existed for: it comes back
     * with both read as never recorded, and everything it did record intact.
     */
    it('returns it, with neither what it looked at nor the suggested panel it started from', async () => {
      const name = 'aged-store-before-smart-refinements';
      await agedTo(name, justBefore('0051-rewrite-history-looks-at'));
      await fillWithWhatIsAlreadyThere(name);

      const read = await storeNamed(name).rewriteHistoryForItem(name, 'it-before');

      expect(read).toMatchObject({ status: 'ok' });
      expect(read.status === 'ok' ? read.value : []).toEqual([
        expect.objectContaining({
          id: 'rh-before',
          titleAfter: 'Captured before the update',
          descriptionAfter: 'What it said.',
          looksAt: null,
          suggestedPanelBefore: null,
          suggestedPanelAfter: { id: 'pn-before', name: 'Before', dashboardName: 'Before' },
        }),
      ]);
    });

    it('reads a scope it does not know as never recorded', async () => {
      const name = 'aged-store-unknown-scope';
      await agedTo(name, justBefore('0051-rewrite-history-looks-at'));
      await fillWithWhatIsAlreadyThere(name);
      await storeNamed(name).rewriteHistoryForItem(name, 'it-before');
      await inStoreAsItIs(name, (sql) => {
        sql.exec("UPDATE rewrite_history SET looks_at = 'from-a-later-version'");
      });

      const read = await storeNamed(name).rewriteHistoryForItem(name, 'it-before');

      expect(read.status === 'ok' ? read.value : []).toEqual([expect.objectContaining({ looksAt: null })]);
    });
  });

  /**
   * `0077-rewrite-history-panels-filed-on` ("List the panels a capture was
   * filed on in What Cockpit changed", issue 1117) meets a row from before the
   * column: it adds the column, rewrites no row, and the row reads as filed on
   * nothing.
   */
  describe('a refinement recorded before it could file a note reads as filed on nothing', () => {
    const PANELS_FILED_ON = '0077-rewrite-history-panels-filed-on';

    it('adds the column, leaves the row as it was, and reads it with no panels', async () => {
      const name = 'aged-store-before-panels-filed-on';
      await agedTo(name, justBefore(PANELS_FILED_ON));
      await fillWithWhatIsAlreadyThere(name);
      const rowsIn = () => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM rewrite_history ORDER BY id').toArray());
      const before = await rowsIn();

      const read = await storeNamed(name).rewriteHistoryForItem(name, 'it-before');

      expect(read).toMatchObject({ status: 'ok' });
      expect(read.status === 'ok' ? read.value : []).toEqual([
        expect.objectContaining({ id: 'rh-before', titleAfter: 'Captured before the update', panelsFiledOn: [] }),
      ]);
      expect(await rowsIn()).toEqual(before.map((row) => ({ ...row, panels_filed_on: null })));
    });

    it('reads a value that is not a list of names as none', async () => {
      const name = 'aged-store-unreadable-panels-filed-on';
      await agedTo(name, justBefore(PANELS_FILED_ON));
      await fillWithWhatIsAlreadyThere(name);
      await storeNamed(name).rewriteHistoryForItem(name, 'it-before');
      await inStoreAsItIs(name, (sql) => {
        sql.exec("UPDATE rewrite_history SET panels_filed_on = 'Admin & money'");
      });

      const read = await storeNamed(name).rewriteHistoryForItem(name, 'it-before');

      expect(read.status === 'ok' ? read.value : []).toEqual([expect.objectContaining({ panelsFiledOn: [] })]);
    });
  });
});

describe('Connector management', () => {
  /**
   * `0078-connection-history` ("See when a pulled connection was checked, and
   * why it failed, from its row's History…", issue 1140) meets connections
   * and a check part-way through a run from before it: it adds an empty
   * history and a column, and rewrites no row.
   */
  describe('a store from the release before, brought up to date, keeps its connections and gains an empty history', () => {
    it('keeps every connection and check as it was, and reads each connection’s history as empty', async () => {
      const name = 'aged-store-before-connection-history';
      await agedTo(name, justBefore('0078-connection-history'));
      await fillWithWhatIsAlreadyThere(name);
      const rowsIn = () =>
        inStoreAsItIs(name, (sql) => ({
          connections: sql.exec('SELECT * FROM connector_accounts ORDER BY id').toArray(),
          checks: sql.exec('SELECT * FROM pulled_connections ORDER BY source_account_id').toArray(),
        }));
      const before = await rowsIn();

      const read = await storeNamed(name).connectionHistory(name, 'ws-before', 'cn-before');

      expect(read).toEqual({ status: 'ok', value: { lines: [], olderRemain: false } });
      expect(await rowsIn()).toEqual({
        // With `files_by_name` off, which `0078-files-by-name` adds on the same open, `due_in_days` none, which `0091-due-in-days` does, `granted` none, which `0106-connector-accounts-granted` does, and `own_alias` none, which `0107-connector-accounts-own-alias` does.
        connections: before.connections.map((row) => ({ ...row, files_by_name: 0, due_in_days: null, granted: null, own_alias: null })),
        checks: before.checks.map((row) => ({ ...row, check_reason: null })),
      });
    });
  });

  /**
   * `0079-connection-history-did` ("Say what each check of a connection
   * brought in, closed and sent back", issue 1141) meets a connection's
   * history from before it: it adds a nullable column and rewrites no line.
   */
  describe('a history stored before checks counted what they did reads each line as having done nothing', () => {
    it('keeps every line as it was, and reads it back with nothing brought in, closed or sent back', async () => {
      const name = 'aged-store-before-connection-history-did';
      await agedTo(name, justBefore('0079-connection-history-did'));
      await fillWithWhatIsAlreadyThere(name);
      const linesIn = () =>
        inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM connection_history ORDER BY id').toArray());
      const before = await linesIn();
      expect(before).toHaveLength(1);

      const read = await storeNamed(name).connectionHistory(name, 'ws-before', 'cn-before');

      // With `status`, `listed` and `started_at` NULL, which `0082-connection-history-status`, `0088-connection-history-listed` and `0103-connection-history-started-at` add on the same open.
      expect(await linesIn()).toEqual(before.map((row) => ({ ...row, did: null, status: null, listed: null, started_at: null })));
      const nothing = { count: 0, items: [] };
      expect(read.status === 'ok' ? read.value.lines : []).toEqual([
        expect.objectContaining({
          count: 2,
          did: {
            broughtIn: nothing,
            closed: nothing,
            sentBack: nothing,
            refused: nothing,
            named: { count: 0, messages: [] },
          },
        }),
      ]);
    });
  });

  /**
   * `0082-connection-history-status` ("Show the source's HTTP status on a
   * connection's failed check", issue 1142) meets a connection's history from
   * before it: it adds a nullable column and rewrites no line.
   */
  describe('a history stored before failures kept a status reads each line as having none', () => {
    it('keeps every line as it was, and reads it back with no status', async () => {
      const name = 'aged-store-before-connection-history-status';
      await agedTo(name, justBefore('0082-connection-history-status'));
      await fillWithWhatIsAlreadyThere(name);
      const linesIn = () =>
        inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM connection_history ORDER BY id').toArray());
      const before = await linesIn();
      expect(before).toHaveLength(1);

      const read = await storeNamed(name).connectionHistory(name, 'ws-before', 'cn-before');

      expect(await linesIn()).toEqual(before.map((row) => ({ ...row, status: null, listed: null, started_at: null })));
      expect(read.status === 'ok' ? read.value.lines : []).toEqual([expect.objectContaining({ count: 2, status: null })]);
    });
  });

  /**
   * `0084-connection-history-written` ("Check a pulled connection now, from its
   * row or its history", issue 1143) meets a history from before it: it adds an
   * index and rewrites no line.
   */
  describe('a history stored before the live-updates index keeps every line whole', () => {
    it('leaves the lines as they were and reads them back', async () => {
      const name = 'aged-store-before-connection-history-written';
      await agedTo(name, justBefore('0084-connection-history-written'));
      await fillWithWhatIsAlreadyThere(name);
      const linesIn = () =>
        inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM connection_history ORDER BY id').toArray());
      const before = await linesIn();
      expect(before).toHaveLength(1);

      const read = await storeNamed(name).connectionHistory(name, 'ws-before', 'cn-before');

      expect(await linesIn()).toEqual(before.map((row) => ({ ...row, listed: null, started_at: null })));
      expect(read.status === 'ok' ? read.value.lines : []).toEqual([expect.objectContaining({ count: 2 })]);
    });
  });

  /**
   * `0088-connection-history-listed` ("Say how many messages each pulled check
   * listed, on its history line", issue 1196) meets a history from before it:
   * it adds a nullable column and rewrites no line.
   */
  describe('a history stored before checks counted what they listed reads each line as having no count', () => {
    it('keeps every line as it was, and reads it back with no count', async () => {
      const name = 'aged-store-before-connection-history-listed';
      await agedTo(name, justBefore('0088-connection-history-listed'));
      await fillWithWhatIsAlreadyThere(name);
      const linesIn = () =>
        inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM connection_history ORDER BY id').toArray());
      const before = await linesIn();
      expect(before).toHaveLength(1);

      const read = await storeNamed(name).connectionHistory(name, 'ws-before', 'cn-before');

      expect(await linesIn()).toEqual(before.map((row) => ({ ...row, listed: null, started_at: null })));
      expect(read.status === 'ok' ? read.value.lines : []).toEqual([expect.objectContaining({ count: 2, listed: null })]);
    });
  });

  /**
   * `0056-gmail-followed-mark` ("Connect Gmail by star, and bring in
   * conversations starred from then on", issue 822) meets a Gmail connection
   * and a conversation it brought in from before the star existed.
   */
  describe('every Gmail connection and conversation stored before the star follows the label', () => {
    it('reads the label for each, and changes nothing else either holds', async () => {
      const name = 'aged-store-before-the-star';
      await agedTo(name, justBefore('0056-gmail-followed-mark'));
      await fillWithWhatIsAlreadyThere(name);
      const held = () =>
        inStoreAsItIs(name, (sql) => ({
          connections: sql.exec('SELECT * FROM connector_accounts ORDER BY id').toArray(),
          links: sql.exec('SELECT * FROM gmail_conversations').toArray(),
        }));
      const before = await held();

      // That change alone: opening the store would carry it on to
      // `0067-drop-gmail-tables`, which takes both columns away again.
      await applyChange(name, '0056-gmail-followed-mark');

      const after = await held();
      expect(before.connections.map((row) => row.connector_id)).toEqual(['teams', 'gmail']);
      expect(before.links).toHaveLength(1);
      expect(after.connections).toEqual(before.connections.map((row) => ({ ...row, follows: 'label' })));
      expect(after.links).toEqual(before.links.map((row) => ({ ...row, mark: 'label' })));
    });
  });
});

describe('Connector management', () => {
  /**
   * `0065-connection-choice` ("Ask a connection's one choice on connecting, and
   * change it later", issue 942) meets connections stored before a connector
   * could ask anything of one.
   */
  describe('every connection stored before a connector could ask a choice holds none', () => {
    it('reads no choice for each, and changes nothing else either holds', async () => {
      const name = 'aged-store-before-the-choice';
      await agedTo(name, justBefore('0065-connection-choice'));
      await fillWithWhatIsAlreadyThere(name);
      const held = () =>
        inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM connector_accounts ORDER BY id').toArray());
      const before = await held();

      // That change alone, for the reason the star's case above gives.
      await applyChange(name, '0065-connection-choice');

      expect(before.map((row) => row.connector_id)).toEqual(['teams', 'gmail']);
      expect(await held()).toEqual(before.map((row) => ({ ...row, choice: null })));
    });
  });
});

/**
 * `0066-gmail-connections-reconnect` ("Switch Gmail onto the generic host, and
 * take it out of the core", issue 944) meets the Gmail connection the core
 * made - with its checkpoint, its conversation and the Item it became - beside
 * a failing Teams connection. Integration because it is one statement over
 * rows that already exist; that the row's menu offers Reconnect for it is
 * ManageConnections' own (F1).
 */
const GMAIL_RECONNECT = '0066-gmail-connections-reconnect';

/**
 * Every row the change could reach or must not: the connections, their
 * failures, and the Items. Without `follows`, which `0067-drop-gmail-tables`
 * takes away on the same open.
 */
const connectorRowsIn = (name: string) =>
  inStoreAsItIs(name, (sql) => ({
    // Without `files_by_name`, `due_in_days`, `granted` and `own_alias`, which `0078-files-by-name`, `0091-due-in-days`, `0106-connector-accounts-granted` and `0107-connector-accounts-own-alias` add on the same open.
    connections: sql
      .exec('SELECT * FROM connector_accounts ORDER BY id')
      .toArray()
      .map(({ follows: _follows, files_by_name: _filesByName, due_in_days: _dueInDays, granted: _granted, own_alias: _ownAlias, ...row }) => row),
    failures: sql.exec('SELECT * FROM connection_failures ORDER BY source_account_id').toArray(),
    // Without the columns `0069-item-priority-set-at` and the changes after it add on the same open.
    items: sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray().map(withoutLaterColumns),
  }));

describe('Connector management', () => {
  describe('a Gmail connection made before Gmail moved onto the generic host reads as needing a reconnect, and nothing else about the account changes', () => {
    it.each([
      { situation: 'connected the old way: marked as needing a reconnect', choice: null, marked: true },
      { situation: 'already reconnected the new way: left working', choice: 'label', marked: false },
    ])('$situation', async ({ situation, choice, marked }) => {
      const name = `aged-store-gmail-reconnect-${choice ?? 'old'}`;
      await agedTo(name, justBefore(GMAIL_RECONNECT));
      await fillWithWhatIsAlreadyThere(name);
      if (choice) {
        await inStoreAsItIs(name, (sql) => sql.exec("UPDATE connector_accounts SET choice = ? WHERE id = 'cn-gmail-before'", choice));
      }
      const before = await connectorRowsIn(name);

      expect(await storeNamed(name).workspaces(name), situation).toMatchObject({ status: 'ok' });

      const after = await connectorRowsIn(name);
      // The Teams connection keeps the failure it had; the Gmail one gains one or does not.
      expect(after.failures).toEqual([
        ...before.failures,
        ...(marked
          ? [
              {
                source_account_id: 'cn-gmail-before',
                tenant_id: name,
                reason: GMAIL_RECONNECT_REASON,
                failed_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
              },
            ]
          : []),
      ]);
      // Compared whole: the connections and every Item, as they were.
      expect({ ...after, failures: [] }).toEqual({ ...before, failures: [] });

      const shown = await storeNamed(name).sourceAccounts(name, 'ws-before');
      const gmail = shown.status === 'ok' ? shown.value.find((one) => one.connectorId === 'gmail') : undefined;
      expect(gmail?.failingBecause ?? null).toBe(marked ? GMAIL_RECONNECT_REASON : null);
    });

    it('marks it once: brought up again, or the change somehow run a second time, nothing more changes', async () => {
      const name = 'aged-store-gmail-reconnect-twice';
      await agedTo(name, justBefore(GMAIL_RECONNECT));
      await fillWithWhatIsAlreadyThere(name);
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      const once = await connectorRowsIn(name);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      // Its statement again, as a retry over a store somehow already marked would run it.
      await inStoreAsItIs(name, (sql) => {
        for (const statement of accountChanges(name).find((one) => one.name === GMAIL_RECONNECT)!.statements) {
          runStep(sql, statement);
        }
      });

      expect(await connectorRowsIn(name)).toEqual(once);
    });
  });
});

/**
 * `0067-drop-gmail-tables` ("Drop Gmail's old core tables and the follows
 * column", issue 967) meets a store holding rows in all three, beside the
 * generic host's own links and checkpoints. Integration because whether a
 * table or column exists is a fact about a real schema.
 */
const DROP_GMAIL = '0067-drop-gmail-tables';

/** Everything but the account's own record, as `sqlite_master` holds it. */
const schemaIn = (name: string) =>
  inStoreAsItIs(name, (sql) =>
    sql
      .exec<{ type: string; name: string; tbl_name: string; sql: string | null }>(
        `SELECT type, name, tbl_name, sql FROM sqlite_master
          WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
            AND name NOT LIKE '\\_%' ESCAPE '\\'
            AND tbl_name <> 'account_changes'
          ORDER BY type, name`,
      )
      .toArray(),
  );

/** The rows the drop must leave alone: connections, Items and the generic host's own. */
const keptBesideGmail = (name: string) =>
  inStoreAsItIs(name, (sql) => ({
    // Without `files_by_name`, `due_in_days`, `granted` and `own_alias`, which `0078-files-by-name`, `0091-due-in-days`, `0106-connector-accounts-granted` and `0107-connector-accounts-own-alias` add on the same open.
    connections: sql
      .exec('SELECT * FROM connector_accounts ORDER BY id')
      .toArray()
      .map(({ follows: _follows, files_by_name: _filesByName, due_in_days: _dueInDays, granted: _granted, own_alias: _ownAlias, ...row }) => row),
    // Without the columns `0069-item-priority-set-at` and the changes after it add on the same open.
    items: sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray().map(withoutLaterColumns),
    // Without `names` and `given_due_date`, which `0078-files-by-name` and `0091-due-in-days` add on the same open.
    links: sql
      .exec('SELECT * FROM pulled_links ORDER BY source_id')
      .toArray()
      .map(({ names: _names, given_due_date: _givenDueDate, ...row }) => row),
    // Without the column `0078-connection-history` adds on the same open.
    checkpoints: sql
      .exec('SELECT * FROM pulled_connections ORDER BY source_account_id')
      .toArray()
      .map(({ check_reason: _checkReason, ...row }) => row),
  }));

describe('Connector management', () => {
  describe('an account brought up to date holds none of Gmail’s old storage, and everything else in it is as it was', () => {
    it.each([
      { situation: 'a store holding rows in all three', alreadyGone: false },
      { situation: 'a store where a table had already gone', alreadyGone: true },
    ])('$situation opens, holds none, and is built exactly as a new account is', async ({ situation, alreadyGone }) => {
      const name = `aged-store-drop-gmail-${alreadyGone ? 'gone' : 'held'}`;
      await agedTo(name, justBefore(DROP_GMAIL));
      await fillWithWhatIsAlreadyThere(name);
      const counts = await inStoreAsItIs(name, rowCountsOf);
      expect(counts).toMatchObject({ gmail_conversations: 1, gmail_checks: 1, pulled_links: expect.any(Number) });
      if (alreadyGone) await inStoreAsItIs(name, (sql) => sql.exec('DROP TABLE `gmail_checks`'));
      const before = await keptBesideGmail(name);
      expect(before.links.length + before.checkpoints.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name), situation).toMatchObject({ status: 'ok' });

      expect(await keptBesideGmail(name)).toEqual(before);
      const schema = await schemaIn(name);
      expect(schema.filter((entry) => entry.tbl_name.startsWith('gmail_'))).toEqual([]);
      expect(await inStoreAsItIs(name, (sql) => columnsOf(sql, 'connector_accounts'))).not.toContain('follows');
      const fresh = `${name}-new`;
      expect(await storeNamed(fresh).workspaces(fresh)).toMatchObject({ status: 'ok' });
      expect(schema).toEqual(await schemaIn(fresh));
    });

    it('changes nothing further when opened again', async () => {
      const name = 'aged-store-drop-gmail-twice';
      await agedTo(name, justBefore(DROP_GMAIL));
      await fillWithWhatIsAlreadyThere(name);
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      const once = { kept: await keptBesideGmail(name), schema: await schemaIn(name) };

      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect({ kept: await keptBesideGmail(name), schema: await schemaIn(name) }).toEqual(once);
    });

    it('leaves the account as it was when it fails partway, and applies whole on the next open', async () => {
      // An index naming `follows` is the one way to make SQLite refuse its
      // drop from outside, after both tables have already gone in the same run.
      const name = 'aged-store-drop-gmail-fails-partway';
      await agedTo(name, justBefore(DROP_GMAIL));
      await fillWithWhatIsAlreadyThere(name);
      await inStoreAsItIs(name, (sql) => sql.exec('CREATE INDEX in_the_way ON connector_accounts (follows)'));
      const before = await inStoreAsItIs(name, rowCountsOf);

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain(DROP_GMAIL);
      expect(await inStoreAsItIs(name, rowCountsOf)).toEqual(before);

      await inStoreAsItIs(name, (sql) => sql.exec('DROP INDEX in_the_way'));

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      const after = await inStoreAsItIs(name, rowCountsOf);
      expect(after).not.toHaveProperty('gmail_conversations');
      expect(after).not.toHaveProperty('gmail_checks');
      expect(await inStoreAsItIs(name, (sql) => columnsOf(sql, 'connector_accounts'))).not.toContain('follows');
    });
  });
});

describe('Workspace management', () => {
  /**
   * The other half of "an account nobody has opened starts with one workspace"
   * (src/accounts/changes.ts, `0015-first-workspace`): an account that *has*
   * been opened is left exactly as it is. This file's account is the case -
   * it has been in use since before most of the change list existed - so the
   * claim is that bringing it up to date gives it nothing it did not have.
   */
  describe('an account that was already in use is given no workspace of its own', () => {
    it('keeps the workspaces it had, and gains none', async () => {
      const name = 'aged-store-already-in-use';
      // Aged to before the workspaces even had an order, so what is brought up
      // to date afterwards is the whole of the list this change sits at the end
      // of.
      await agedTo(
        name,
        updates.findIndex((update) => update.name === '0004-workspace-order'),
      );
      await fillWithWhatIsAlreadyThere(name);

      // Opening it is what brings it up to date, exactly as the first request
      // of the day does for a real account - and what it must not do on the way
      // is hand this account a Workspace 1 it never asked for.
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(
        await inStoreAsItIs(name, (sql) =>
          sql.exec<{ id: string }>('SELECT id FROM workspaces ORDER BY position').toArray(),
        ),
      ).toEqual([{ id: 'ws-before' }, { id: 'ws-during' }, { id: 'ws-after' }]);
    });
  });
});

/**
 * `0090-drop-workspace-colours` ("Drop a Workspace's band, top bar and page
 * grey columns from every account's store", issue 1214) meets Workspaces of
 * several themes still holding stored colours that are not their palette's.
 * Integration because whether a column exists is a fact about a real schema.
 */
const DROP_WORKSPACE_COLOURS = '0090-drop-workspace-colours';
const STORED_COLOURS = ['bar', 'ground', 'header'];

/** A store just before the drop, each of its Workspaces holding a stale stored set. */
async function storeWithStaleColours(name: string): Promise<void> {
  await agedTo(name, justBefore(DROP_WORKSPACE_COLOURS));
  await fillWithWhatIsAlreadyThere(name);
  await inStoreAsItIs(name, (sql) => {
    // An older palette's band and page grey under a palette accent.
    sql.exec("UPDATE workspaces SET bar = '#211d37', ground = '#edebf7', header = '#18152b' WHERE id = 'ws-before'");
    // The columns' defaults under another accent, as a later release left them.
    sql.exec("UPDATE workspaces SET bar = '#dbd7ee', ground = '#e3e1f2', header = '#d2cdea' WHERE id = 'ws-during'");
    // An accent not in the palette, with colours of its own.
    sql.exec(
      "UPDATE workspaces SET color = '#123456', bar = '#010203', ground = '#040506', header = '#070809' WHERE id = 'ws-after'",
    );
  });
}

/** Which of the three stored colours `workspaces` still has, alphabetically. */
async function storedColoursIn(name: string): Promise<string[]> {
  const columns = await inStoreAsItIs(name, (sql) => columnsOf(sql, 'workspaces'));
  return columns.filter((column) => STORED_COLOURS.includes(column)).sort();
}

/** Each Workspace as the account reads it out. */
async function workspacesReadFrom(name: string) {
  const answer = await storeNamed(name).workspaces(name);
  expect(answer).toMatchObject({ status: 'ok' });
  return answer.status === 'ok'
    ? answer.value.map(({ id, color, bar, ground, header }) => ({ id, color, bar, ground, header }))
    : [];
}

/** The four colours a Workspace wearing this accent reads in. */
function wearing(id: string, color: string) {
  const theme = themeOf(color);
  return { id, color, bar: theme.bar, ground: theme.ground, header: theme.header };
}

describe('Workspace management', () => {
  describe('a store brought fully up to date holds no band, top bar or page grey, and every Workspace still reads in its accent’s colours', () => {
    it('drops all three from a store whose Workspaces held stale ones', async () => {
      const name = 'aged-store-workspace-colours';
      await storeWithStaleColours(name);

      expect(await workspacesReadFrom(name)).toEqual(
        expect.arrayContaining([
          // The first Workspace the account was given, holding the set its
          // change wrote from the palette of the day.
          wearing('ws-1', '#6f62b5'),
          wearing('ws-before', '#6f62b5'),
          wearing('ws-during', '#3a72c8'),
          wearing('ws-after', '#123456'),
        ]),
      );
      expect(await workspacesReadFrom(name)).toHaveLength(4);

      // The accent is asked for as well, so that a `table_info` answering about
      // nothing at all fails here rather than reading as columns that have gone.
      expect(await inStoreAsItIs(name, (sql) => columnsOf(sql, 'workspaces'))).toContain('color');
      expect(await storedColoursIn(name)).toEqual([]);
    });
  });

  describe('the drop applies whole or not at all, and only once', () => {
    it('leaves all three and no record when it fails partway, and applies whole on the next open', async () => {
      // An index naming `header` is the one way to make SQLite refuse its drop
      // from outside, after `bar` and `ground` have already gone in the same run.
      const name = 'aged-store-workspace-colours-fails-partway';
      await storeWithStaleColours(name);
      await inStoreAsItIs(name, (sql) => sql.exec('CREATE INDEX in_the_way ON workspaces (header)'));

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain(DROP_WORKSPACE_COLOURS);
      expect(await storedColoursIn(name)).toEqual(STORED_COLOURS);
      expect(
        await inStoreAsItIs(name, (sql) =>
          sql.exec('SELECT name FROM account_changes WHERE name = ?', DROP_WORKSPACE_COLOURS).toArray(),
        ),
      ).toEqual([]);

      await inStoreAsItIs(name, (sql) => sql.exec('DROP INDEX in_the_way'));

      expect(await workspacesReadFrom(name)).toHaveLength(4);
      expect(await storedColoursIn(name)).toEqual([]);
    });

    it('changes nothing further when opened again', async () => {
      const name = 'aged-store-workspace-colours-twice';
      await storeWithStaleColours(name);
      const once = { read: await workspacesReadFrom(name), schema: await schemaIn(name) };

      await abortAllDurableObjects();

      expect({ read: await workspacesReadFrom(name), schema: await schemaIn(name) }).toEqual(once);
    });
  });
});

describe('Agents', () => {
  /**
   * `0058-end-runs-on-closed-items` ("End the agent runs left open on Items
   * already done or dismissed", issue 834). Integration because it is the
   * store's own change, run against rows written before it existed - which no
   * request can arrange now that an Item's Status ends its run.
   */
  const RUN_STARTED = '2026-09-01T10:00:00.000Z';
  const CLOSED = '2026-09-01T11:00:00.000Z';
  const LATER_STILL = '2026-09-01T12:00:00.000Z';
  const ENDED_BEFORE = '2026-09-01T10:30:00.000Z';
  const BEFORE_THE_RUN = '2026-09-01T09:00:00.000Z';

  const situations = [
    {
      situation: 'a run on a Done Item ends at its completion',
      done: CLOSED,
      dismissed: null,
      ended: null,
      expected: CLOSED,
    },
    {
      situation: 'a run on a dismissed Item ends at the dismissal',
      done: null,
      dismissed: CLOSED,
      ended: null,
      expected: CLOSED,
    },
    {
      situation: 'a run on an Item dismissed and later done ends at the dismissal',
      done: LATER_STILL,
      dismissed: CLOSED,
      ended: null,
      expected: CLOSED,
    },
    {
      // Two precisions, so the later of the two sorts first as text; the
      // earlier moment still wins.
      situation: 'a run on an Item done and a moment later dismissed ends at the completion',
      done: '2026-09-01T11:00:05Z',
      dismissed: '2026-09-01T11:00:05.500Z',
      ended: null,
      expected: '2026-09-01T11:00:05Z',
    },
    {
      situation: 'a run on an Item closed before the run started ends at its start',
      done: BEFORE_THE_RUN,
      dismissed: null,
      ended: null,
      expected: RUN_STARTED,
    },
    {
      situation: 'a run on an open Item stays open',
      done: null,
      dismissed: null,
      ended: null,
      expected: null,
    },
    {
      situation: 'a run already ended on a Done Item keeps its end',
      done: CLOSED,
      dismissed: null,
      ended: ENDED_BEFORE,
      expected: ENDED_BEFORE,
    },
  ];

  /** Every run the store holds, by its Item, with when it ended. */
  const runsIn = (name: string) =>
    inStoreAsItIs(name, (sql) =>
      sql
        .exec<{ item_id: string; ended_at: string | null }>(
          'SELECT item_id, ended_at FROM agent_runs ORDER BY item_id',
        )
        .toArray(),
    );

  /** A store from just before the change, holding one Item and one run per situation. */
  async function storeWithRunsLeftOpen(name: string): Promise<void> {
    await agedTo(name, justBefore('0058-end-runs-on-closed-items'));
    await fillWithWhatIsAlreadyThere(name);
    await inStoreAsItIs(name, (sql) => {
      situations.forEach((s, nth) => {
        sql.exec(
          `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen,
                              completed_at, deleted_at, created_at, updated_at)
             VALUES (?, ?, 'ws-before', 'internal', ?, 'task', 0, ?, ?, ?, ?)`,
          `it-run-${nth}`,
          name,
          s.situation,
          s.done,
          s.dismissed,
          AT,
          AT,
        );
        sql.exec(
          `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at, ended_at)
             VALUES (?, ?, 'ws-before', ?, 'ag-before', 'working', ?, ?)`,
          `run-${nth}`,
          name,
          `it-run-${nth}`,
          RUN_STARTED,
          s.ended,
        );
      });
    });
  }

  describe('every run left open on a closed Item ends, stamped when its Item was closed', () => {
    it('ends each as its situation says, and leaves the rest alone', async () => {
      const name = 'aged-store-runs-left-open';
      await storeWithRunsLeftOpen(name);

      // Opening the store is what applies it, as the first request of the day
      // does for a real account.
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const ended = new Map((await runsIn(name)).map((run) => [run.item_id, run.ended_at]));
      // Compared whole, so every situation that is wrong shows at once.
      expect(situations.map((s, nth) => ({ situation: s.situation, ended: ended.get(`it-run-${nth}`) }))).toEqual(
        situations.map((s) => ({ situation: s.situation, ended: s.expected })),
      );
    });
  });

  describe('ending the runs left open a second time changes nothing', () => {
    it('leaves every run as the first time left it', async () => {
      const name = 'aged-store-runs-left-open-twice';
      await storeWithRunsLeftOpen(name);
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      const once = await runsIn(name);

      // Run again over the store it has already been applied to, which the
      // store itself never does - so this asks the statement, not the record.
      const change = accountChanges(name).find((update) => update.name === '0058-end-runs-on-closed-items');
      await inStoreAsItIs(name, (sql) => {
        for (const statement of change!.statements) runStep(sql, statement);
      });

      expect(await runsIn(name)).toEqual(once);
    });
  });
});

describe('Agents', () => {
  /**
   * The retirement after `0087-agents-remembered` ("Retire the agents' dock
   * and routines, keeping what each agent knew", issue 1165), through the
   * store's own upgrade: opening an account aged to just before it, holding
   * `ag-before` ("Scope in Cockpit") from `rowsFor` and a Claude Code routine
   * connection beside its Teams and Gmail ones. Integration because what it
   * marks and forgets are rows written before it existed, which no request
   * can arrange now. **It no longer turns an Agent into a remembered sentence**
   * ("Send to Claude: the prompt adds instructions nobody asked for…", issue
   * 2143): the Agent is marked and the table of sentences is left alone.
   */
  const RETIRED = '0087-agents-remembered';
  const ROUTINE = 'cn-routine-before';

  /** A store from just before Agents were retired, with a routine connection and any Agents `extra` writes. */
  async function storeBeforeRetiring(name: string, extra: (sql: SqlStorage) => void = () => {}): Promise<void> {
    await agedTo(name, justBefore(RETIRED));
    await fillWithWhatIsAlreadyThere(name);
    await inStoreAsItIs(name, (sql) => {
      sql.exec(
        `INSERT INTO connector_accounts
           (id, tenant_id, workspace_id, connector_id, external_account_key,
            display_name, encrypted_credential, credential_nonce, connected_at, updated_at)
         VALUES (?, ?, 'ws-before', 'claude-code', 'connection', 'Claude Code', 'c2VhbGVk', 'bm9uY2UtMTItYnl0', ?, ?)`,
        ROUTINE,
        name,
        AT,
        AT,
      );
      extra(sql);
    });
  }

  /** One more Agent, as an account could hold it. */
  function anAgent(sql: SqlStorage, name: string, id: string, message: string, deletedAt: string | null = null): void {
    sql.exec(
      `INSERT INTO agents (id, tenant_id, name, folded_name, color, engine, message, asks_for_prompt, starts_in_progress, position, created_at, deleted_at)
       SELECT ?, tenant_id, ?, ?, '#3a72c8', 'claude-code', ?, 0, 0, 1, ?, ? FROM agents WHERE id = 'ag-before'`,
      id,
      name,
      name.toLowerCase(),
      message,
      AT,
      deletedAt,
    );
  }

  /** Every sentence an Agent became: the retirement writes none (the table holds the sentence the aged store was filled with). */
  const sentencesHeld = (name: string) =>
    inStoreAsItIs(name, (sql) => sql.exec<{ id: string }>('SELECT id FROM remembered_sentences WHERE agent_id IS NOT NULL').toArray());

  /** Every Agent, with how it was marked. */
  const agentsMarked = (name: string) =>
    inStoreAsItIs(name, (sql) =>
      sql.exec<{ id: string; retired_at: string | null; retired_as: string | null }>('SELECT id, retired_at, retired_as FROM agents ORDER BY id').toArray(),
    );

  /** The account's routine connection, credential and all, while it holds one. */
  const routineHeld = (name: string) =>
    inStoreAsItIs(name, (sql) =>
      sql.exec<{ encrypted_credential: string }>('SELECT encrypted_credential FROM connector_accounts WHERE id = ?', ROUTINE).toArray(),
    );

  const open = async (name: string) => expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

  describe('each live Agent is marked retired, once, and becomes no remembered sentence', () => {
    it.each([
      { situation: 'one Agent', slug: 'one', more: () => {}, agents: ['ag-before'] },
      {
        situation: 'two Agents',
        slug: 'two',
        more: (sql: SqlStorage) => anAgent(sql, 'Draft a reply', 'ag-reply', 'Draft a short reply to this.\n\n{title}\n\n{description}'),
        agents: ['ag-before', 'ag-reply'],
      },
      {
        situation: 'an Agent with an empty template, and a deleted one',
        slug: 'empty',
        more: (sql: SqlStorage) => {
          anAgent(sql, 'Nothing to say', 'ag-empty', '{title}\n\n{description}');
          anAgent(sql, 'Fix it', 'ag-deleted', 'Fix this.', AT);
        },
        agents: ['ag-before', 'ag-deleted', 'ag-empty'],
      },
    ])('$situation', async ({ slug, more, agents }) => {
      const name = `aged-store-retire-${slug}`;
      await storeBeforeRetiring(name, more);

      await open(name);

      expect(await sentencesHeld(name)).toEqual([]);
      // Every Agent is kept, marked, so a later pass reads none of them again.
      const kept = await agentsMarked(name);
      expect(kept.map((agent) => agent.id)).toEqual(agents);
      expect(kept.every((agent) => agent.retired_at !== null && agent.retired_as === 'not-kept')).toBe(true);
    });

    it('marks nothing again when the account is opened a second time', async () => {
      const name = 'aged-store-retire-twice';
      await storeBeforeRetiring(name);
      await open(name);
      const once = await agentsMarked(name);

      await abortAllDurableObjects();
      await open(name);

      expect(once).toHaveLength(1);
      expect(await agentsMarked(name)).toEqual(once);
    });
  });

  describe('a routine connection is forgotten only after its account’s Agents are retired', () => {
    it('disconnects it, credential and all, once every Agent is retired', async () => {
      const name = 'aged-store-retire-disconnects';
      await storeBeforeRetiring(name);
      expect(await routineHeld(name)).toHaveLength(1);

      await open(name);

      expect((await agentsMarked(name)).every((agent) => agent.retired_at !== null)).toBe(true);
      expect(await routineHeld(name)).toEqual([]);
      // The way Disconnect does it, so every tab is told the connection went.
      const disconnects = await inStoreAsItIs(name, (sql) =>
        sql.exec<{ n: number }>("SELECT count(*) AS n FROM commands WHERE name = 'disconnect_source_account'").one().n,
      );
      expect(disconnects).toBe(1);
      // The other connections are not the retirement's.
      const others = await inStoreAsItIs(name, (sql) =>
        sql.exec<{ id: string }>('SELECT id FROM connector_accounts ORDER BY id').toArray().map((row) => row.id),
      );
      expect(others).toEqual(['cn-before', 'cn-gmail-before']);
    });

    it('keeps it connected while a marking fails, still opens the account, and tries both again next time', async () => {
      const name = 'aged-store-retire-fails';
      await storeBeforeRetiring(name, (sql) =>
        sql.exec(`CREATE TRIGGER refuse_a_marking BEFORE UPDATE ON agents BEGIN SELECT RAISE(ABORT, 'refused'); END`),
      );
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await open(name);
        expect(error.mock.calls.map(([line]) => String(line)).some((line) => line.includes('an Agent could not be retired'))).toBe(true);
      } finally {
        error.mockRestore();
      }

      expect((await agentsMarked(name)).every((agent) => agent.retired_at === null)).toBe(true);
      expect(await routineHeld(name)).toHaveLength(1);

      await inStoreAsItIs(name, (sql) => sql.exec('DROP TRIGGER refuse_a_marking'));
      await open(name);

      expect((await agentsMarked(name)).every((agent) => agent.retired_at !== null)).toBe(true);
      expect(await routineHeld(name)).toEqual([]);
    });
  });
});

/**
 * "Store Gmail Items under their connector id" (issue 926): every Gmail Item
 * an account already holds is rewritten to name `gmail` beside the `mail` its
 * source column keeps. Integration because it is a rewrite of rows that
 * already exist, against a store that holds them; what a person then sees of
 * a Gmail Item is held at apps/api/tests/integration/http/capture-source.test.ts.
 */
const GMAIL_ITEMS = '0062-gmail-items-under-their-connector';

/** What the change logs when it leaves Gmail Items naming another connector alone. */
const LEFT_ALONE = 'Gmail Items already naming another connector were left as they are';

interface Held {
  id: string;
  source: string;
  connector: string | null;
}

/** Every Item the store holds, by id, with the two columns its source is stored in. */
const sourcesIn = (name: string) =>
  inStoreAsItIs(name, (sql) =>
    sql
      .exec<{ id: string; source: string; source_connector: string | null }>(
        'SELECT id, source, source_connector FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id',
      )
      .toArray(),
  );

/**
 * A store from just before the change, filled as every other case here is -
 * `it-before` being a Gmail Item - and holding `held` besides. An entry naming
 * `it-before` restores it with the source given instead. `before` is the
 * change it stops short of.
 */
async function storeHolding(name: string, held: readonly Held[], before = GMAIL_ITEMS): Promise<void> {
  await agedTo(name, justBefore(before));
  await fillWithWhatIsAlreadyThere(name);
  await inStoreAsItIs(name, (sql) => {
    for (const one of held) {
      sql.exec(
        `INSERT INTO items (id, tenant_id, workspace_id, source, source_connector, title, status, unseen, created_at, updated_at)
           VALUES (?, ?, 'ws-before', ?, ?, ?, 'task', 0, ?, ?)
           ON CONFLICT(id) DO UPDATE SET source = excluded.source, source_connector = excluded.source_connector`,
        one.id,
        name,
        one.source,
        one.connector,
        `Held as ${one.source}`,
        AT,
        AT,
      );
    }
  });
}

/** The rows the change logged as left alone, by how many it counted. */
function leftAloneIn(lines: unknown[][], message = LEFT_ALONE): number[] {
  return lines
    .map(([line]) => String(line))
    .filter((line) => line.includes(message))
    .map((line) => (JSON.parse(line) as { level: string; data: { rows: number } }))
    .map((logged) => {
      expect(logged.level).toBe('warn');
      return logged.data.rows;
    });
}

describe('Capture', () => {
  describe('a Gmail Item is stored under its connector, gmail', () => {
    it('one stored before is rewritten to name it, and nothing else about it changes', async () => {
      const name = 'aged-store-gmail-item-whole';
      await agedTo(name, justBefore(GMAIL_ITEMS));
      await fillWithWhatIsAlreadyThere(name);
      // A Gmail Item as bringing in a conversation wrote it, every column it
      // fills filled - so a statement touching more than the one column shows.
      await inStoreAsItIs(name, (sql) =>
        sql.exec(
          `INSERT INTO items (id, tenant_id, workspace_id, source, source_id, source_link, sender, source_timestamp,
                              captured_message, title, description, status, unseen, priority, due_date,
                              completed_at, created_at, updated_at)
             VALUES ('it-gmail-whole', ?, 'ws-before', 'mail', 'thread-whole', 'https://mail.google.com/mail/#all/thread-whole',
                     'Pieter Claes', ?, 'Invoice 42', 'Invoice 42', 'Please pay by Friday', 'task', 1, 'high', '2026-08-20',
                     ?, ?, ?)`,
          name,
          AT,
          LATER,
          AT,
          LATEST,
        ),
      );
      const rowOf = () =>
        inStoreAsItIs(name, (sql) => withoutLaterColumns(sql.exec("SELECT * FROM items WHERE id = 'it-gmail-whole'").toArray()[0]!));
      const before = await rowOf();

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      // Carried on to the form `0068-connector-items-stored-internal` stores it in.
      expect(await rowOf()).toEqual({ ...before, source: 'internal', source_connector: 'gmail' });
    });
  });
});

describe('Accounts', () => {
  describe('every account comes up to date with its Gmail Items under their connector, and nothing else rewritten', () => {
    const own = { id: 'it-own', source: 'internal', connector: null };
    const fromTeams = { id: 'it-teams', source: 'internal', connector: 'teams' };
    const fromAnApp = { id: 'it-app', source: 'internal', connector: 'mcp' };

    it.each([
      {
        situation: 'Gmail Items beside Items of your own, from Teams and from an app: only the Gmail ones change',
        held: [own, fromTeams, fromAnApp, { id: 'it-gmail', source: 'mail', connector: null }],
        rewritten: ['it-before', 'it-gmail'],
        logged: [],
      },
      {
        situation: 'a Gmail Item already naming another connector: left as it is, and logged',
        held: [{ id: 'it-elsewhere', source: 'mail', connector: 'outlook' }],
        rewritten: ['it-before'],
        logged: [1],
      },
      {
        situation: 'no Gmail Items: nothing changes',
        held: [own, fromTeams, { id: 'it-before', source: 'internal', connector: null }],
        rewritten: [],
        logged: [],
      },
      {
        situation: '150 Gmail Items: every one rewritten',
        held: Array.from({ length: 150 }, (_, nth) => ({
          id: `it-gmail-${String(nth).padStart(3, '0')}`,
          source: 'mail',
          connector: null,
        })),
        rewritten: [
          'it-before',
          ...Array.from({ length: 150 }, (_, nth) => `it-gmail-${String(nth).padStart(3, '0')}`),
        ],
        logged: [],
      },
    ])('$situation', async ({ situation, held, rewritten, logged }) => {
      const name = `aged-store-gmail-${held.length}-${rewritten.length}`;
      await storeHolding(name, held);
      const before = await sourcesIn(name);

      const log = vi.spyOn(console, 'warn');
      try {
        // Opening the store is what applies it, as the first request of the
        // day does for a real account.
        expect(await storeNamed(name).workspaces(name), situation).toMatchObject({ status: 'ok' });
        expect(leftAloneIn(log.mock.calls)).toEqual(logged);
      } finally {
        log.mockRestore();
      }

      // Compared whole, so a row changed that should not have been shows.
      expect(await sourcesIn(name)).toEqual(
        before.map((row) => (rewritten.includes(row.id) ? { ...row, source: 'internal', source_connector: 'gmail' } : row)),
      );
    });
  });
});

/**
 * "Take source names out of the shared contract" (issue 927): before Gmail is
 * served under its own id, every Gmail Item is put in the one form `asStored`
 * writes, `mail` naming `gmail` - those a release before 0062 captured with no
 * connector while it rolled out, and those an older release edited into
 * `internal` naming `gmail`. `it-before` is the first kind, the fixture
 * writing it with no connector. Integration for 0062's reason; that the form
 * reads as Gmail is capture-source.test.ts's.
 */
const GMAIL_ITEMS_AGAIN = '0064-gmail-items-under-their-connector-again';

/** What it logs when it leaves Gmail Items naming another connector alone. */
const LEFT_ALONE_AGAIN = 'Items stored as mail but naming a connector other than gmail were left as they are';

describe('Accounts', () => {
  describe('every account comes up to date with every Gmail Item in the one form, and nothing else rewritten', () => {
    const own = { id: 'it-own', source: 'internal', connector: null };
    const fromTeams = { id: 'it-teams', source: 'internal', connector: 'teams' };
    const fromAnApp = { id: 'it-app', source: 'internal', connector: 'mcp' };
    // The one form `0068-connector-items-stored-internal` then carries it on to.
    const asOne = { source: 'internal', source_connector: 'gmail' };
    const many = (prefix: string, source: string, connector: string | null) =>
      Array.from({ length: 120 }, (_, nth) => ({ id: `${prefix}-${String(nth).padStart(3, '0')}`, source, connector }));

    it.each([
      {
        situation: 'a Gmail Item captured with no connector, and one edited into an Item naming Gmail: both in the one form',
        held: [
          own,
          fromTeams,
          fromAnApp,
          { id: 'it-gmail-bare', source: 'mail', connector: null },
          { id: 'it-gmail-edited', source: 'internal', connector: 'gmail' },
        ],
        rewritten: ['it-before', 'it-gmail-bare', 'it-gmail-edited'],
        logged: [],
      },
      {
        situation: 'a Gmail Item already naming another connector: left as it is, and logged',
        held: [{ id: 'it-elsewhere', source: 'mail', connector: 'outlook' }],
        rewritten: ['it-before'],
        logged: [1],
      },
      {
        situation: 'every Gmail Item already in the one form: nothing changes',
        held: [own, fromTeams, { id: 'it-before', source: 'internal', connector: 'gmail' }],
        rewritten: [],
        logged: [],
      },
      {
        situation: '120 Gmail Items of each kind: every one rewritten',
        held: [...many('it-bare', 'mail', null), ...many('it-edited', 'internal', 'gmail')],
        rewritten: ['it-before', ...[...many('it-bare', 'mail', null), ...many('it-edited', 'internal', 'gmail')].map((one) => one.id)],
        logged: [],
      },
    ])('$situation', async ({ situation, held, rewritten, logged }) => {
      const name = `aged-store-gmail-again-${held.length}-${rewritten.length}`;
      await storeHolding(name, held, GMAIL_ITEMS_AGAIN);
      const before = await sourcesIn(name);

      const log = vi.spyOn(console, 'warn');
      try {
        expect(await storeNamed(name).workspaces(name), situation).toMatchObject({ status: 'ok' });
        expect(leftAloneIn(log.mock.calls, LEFT_ALONE_AGAIN)).toEqual(logged);
      } finally {
        log.mockRestore();
      }

      // Compared whole, so a row changed that should not have been shows.
      expect(await sourcesIn(name)).toEqual(
        before.map((row) => (rewritten.includes(row.id) ? { ...row, ...asOne } : row)),
      );
    });
  });
});

/**
 * "Store every connector Item under its connector id, old Gmail Items
 * included" (issue 993): every old Gmail Item, `mail` naming `gmail`, is
 * rewritten to `internal` naming `gmail`, the way every connector's Item is
 * stored. Integration because it rewrites rows that already exist, inside the
 * store's own bring-up; that the rewritten form is served as `gmail` is asked
 * of the store's own read here too, since that read is what an older release
 * promoted over it also serves.
 */
const CONNECTOR_ITEMS = '0068-connector-items-stored-internal';

/** What it logs when it leaves `mail` rows naming another connector, or none, alone. */
const LEFT_ALONE_AS_MAIL = 'Items stored as mail naming a connector other than gmail, or none, were left as they are';

/**
 * What a person is served of each Item in the fixture's first Workspace, by id:
 * the Workspace's read and its finished Items' read together, since one finished
 * long ago is in the second alone ("Open a Workspace without its finished
 * Items", issue 1435).
 */
async function servedIn(name: string): Promise<Record<string, string>> {
  const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
  const finished = await storeNamed(name).finishedItems(name, 'ws-before');
  expect(snapshot).toMatchObject({ status: 'ok' });
  expect(finished).toMatchObject({ status: 'ok' });
  const items = [
    ...(finished.status === 'ok' ? finished.value.items : []),
    ...(snapshot.status === 'ok' ? snapshot.value.items : []),
  ];
  return Object.fromEntries(items.map((item) => [item.id, item.source]));
}

/** What the store's read would serve of every Item, by id, read before anything is brought up to date. */
const servedAsItIs = (name: string) =>
  inStoreAsItIs(name, (sql) =>
    Object.fromEntries(
      sql
        .exec<{ id: string; source: string }>('SELECT id, coalesce(source_connector, source) AS source FROM items WHERE id NOT IN (SELECT id FROM panels)')
        .toArray()
        .map((row) => [row.id, row.source]),
    ),
  );

describe('Accounts', () => {
  describe('an old Gmail Item reads exactly as before once its store is brought up to date', () => {
    const own = { id: 'it-own', source: 'internal', connector: null };
    const fromTeams = { id: 'it-teams', source: 'internal', connector: 'teams' };
    const fromAnApp = { id: 'it-app', source: 'internal', connector: 'mcp' };
    const oldGmail = (id: string) => ({ id, source: 'mail', connector: 'gmail' });
    const asEveryConnector = { source: 'internal', source_connector: 'gmail' };

    it('is stored internal naming gmail, served as gmail, and nothing else about it changes', async () => {
      const name = 'aged-store-connector-items-whole';
      await agedTo(name, justBefore(CONNECTOR_ITEMS));
      await fillWithWhatIsAlreadyThere(name);
      // An old Gmail Item as the host wrote it, every column it fills filled -
      // so a statement touching more than the one column shows.
      await inStoreAsItIs(name, (sql) =>
        sql.exec(
          `INSERT INTO items (id, tenant_id, workspace_id, source, source_connector, source_id, source_link, sender,
                              source_timestamp, captured_message, title, description, status, unseen, priority,
                              due_date, completed_at, created_at, updated_at)
             VALUES ('it-gmail-whole', ?, 'ws-before', 'mail', 'gmail', 'thread-whole',
                     'https://mail.google.com/mail/#all/thread-whole', 'Pieter Claes', ?, 'Invoice 42', 'Invoice 42',
                     'Please pay by Friday', 'task', 1, 'high', '2026-08-20', ?, ?, ?)`,
          name,
          AT,
          LATER,
          AT,
          LATEST,
        ),
      );
      const rowOf = () =>
        inStoreAsItIs(name, (sql) => withoutLaterColumns(sql.exec("SELECT * FROM items WHERE id = 'it-gmail-whole'").toArray()[0]!));
      const before = await rowOf();

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(await rowOf()).toEqual({ ...before, ...asEveryConnector });
      expect((await servedIn(name))['it-gmail-whole']).toBe('gmail');
    });

    it.each([
      {
        situation: 'old Gmail Items beside Items of your own, from Teams and from an app: only the Gmail ones change',
        held: [own, fromTeams, fromAnApp, oldGmail('it-before'), oldGmail('it-gmail')],
        rewritten: ['it-before', 'it-gmail'],
        logged: [],
      },
      {
        situation: 'mail naming another connector, and mail naming none: left as they are, and counted',
        held: [
          oldGmail('it-gmail'),
          { id: 'it-before', source: 'mail', connector: 'outlook' },
          { id: 'it-bare', source: 'mail', connector: null },
        ],
        rewritten: ['it-gmail'],
        logged: [2],
      },
      {
        situation: 'no old Gmail Items, as in a new account: nothing to rewrite',
        held: [own, fromTeams, { id: 'it-before', source: 'internal', connector: 'gmail' }],
        rewritten: [],
        logged: [],
      },
      {
        situation: '150 old Gmail Items: every one rewritten',
        held: [
          oldGmail('it-before'),
          ...Array.from({ length: 150 }, (_, nth) => oldGmail(`it-gmail-${String(nth).padStart(3, '0')}`)),
        ],
        rewritten: [
          'it-before',
          ...Array.from({ length: 150 }, (_, nth) => `it-gmail-${String(nth).padStart(3, '0')}`),
        ],
        logged: [],
      },
    ])('$situation', async ({ situation, held, rewritten, logged }) => {
      const name = `aged-store-connector-items-${held.length}-${rewritten.length}`;
      await storeHolding(name, held, CONNECTOR_ITEMS);
      const before = await sourcesIn(name);
      const servedBefore = await servedAsItIs(name);

      const log = vi.spyOn(console, 'warn');
      try {
        // Opening the store is what applies it, as the first request of the
        // day does for a real account.
        expect(await storeNamed(name).workspaces(name), situation).toMatchObject({ status: 'ok' });
        expect(leftAloneIn(log.mock.calls, LEFT_ALONE_AS_MAIL)).toEqual(logged);
      } finally {
        log.mockRestore();
      }

      // Compared whole, so a row changed that should not have been shows.
      expect(await sourcesIn(name)).toEqual(
        before.map((row) => (rewritten.includes(row.id) ? { ...row, ...asEveryConnector } : row)),
      );
      // And every Item the Workspace shows is served exactly as before.
      const served = await servedIn(name);
      expect(Object.keys(served).length).toBeGreaterThan(0);
      expect(served).toEqual(Object.fromEntries(Object.keys(served).map((id) => [id, servedBefore[id]])));
    });

    it('changes nothing further when opened again, and does not run twice', async () => {
      const name = 'aged-store-connector-items-twice';
      await storeHolding(name, [oldGmail('it-before'), { id: 'it-bare', source: 'mail', connector: null }], CONNECTOR_ITEMS);
      const log = vi.spyOn(console, 'warn');
      try {
        expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
        expect(leftAloneIn(log.mock.calls, LEFT_ALONE_AS_MAIL)).toEqual([1]);
        const once = await sourcesIn(name);
        log.mockClear();

        await abortAllDurableObjects();
        expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

        // The row it left alone would be counted again by a second run.
        expect(leftAloneIn(log.mock.calls, LEFT_ALONE_AS_MAIL)).toEqual([]);
        expect(await sourcesIn(name)).toEqual(once);
      } finally {
        log.mockRestore();
      }

      expect(
        await inStoreAsItIs(name, (sql) =>
          sql.exec<{ n: number }>('SELECT count(*) AS n FROM account_changes WHERE name = ?', CONNECTOR_ITEMS).one().n,
        ),
      ).toBe(1);
    });

    it('leaves the account as it was when it fails, and applies whole on the next open', async () => {
      // A trigger refusing any change to the column is the one way to make
      // SQLite refuse the rewrite from outside.
      const name = 'aged-store-connector-items-fails';
      await storeHolding(name, [oldGmail('it-before'), oldGmail('it-gmail')], CONNECTOR_ITEMS);
      await inStoreAsItIs(name, (sql) =>
        sql.exec("CREATE TRIGGER in_the_way BEFORE UPDATE OF source ON items BEGIN SELECT RAISE(ABORT, 'in the way'); END"),
      );
      const before = await sourcesIn(name);

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain(CONNECTOR_ITEMS);
      expect(await sourcesIn(name)).toEqual(before);

      await inStoreAsItIs(name, (sql) => sql.exec('DROP TRIGGER in_the_way'));

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await sourcesIn(name)).toEqual(
        before.map((row) => (['it-before', 'it-gmail'].includes(row.id) ? { ...row, ...asEveryConnector } : row)),
      );
    });
  });
});

/**
 * "Store every Filter as rows, and save the All / Any choice as rows" (issue
 * 1081): every Filter stored flat is rewritten into rows - *All* a row per
 * condition, *Any* one row of them all - so it goes on showing the same Items.
 * Integration because it rewrites stored text with SQL, inside the store's own
 * bring-up; that rows match the Items they did is the client's
 * (packages/shared/tests/unit/domain/filters.test.ts).
 */
const FILTER_ROWS = '0071-filter-rows';

/** What it logs when it leaves a Filter it cannot read alone. */
const LEFT_ALONE_FILTERS = 'Filters stored as neither conditions nor rows were left as they are';

const DUE_WEEK = { field: 'dueDate', window: 'week', orOverdue: true };
const PRIORITY_HIGH = { field: 'priority', values: ['high'] };
const PRIORITY_LOW = { field: 'priority', values: ['low'] };
const NOT_ON_PANELS = { field: 'panel', values: ['pn-before', 'pn-wrapped'], exclude: true };
const NOT_ON_DASHBOARD = { field: 'dashboard', values: ['db-before'], exclude: true };

/** Every Panel's stored Filter text, by id - NULL on a Panel that is not a Filter. */
const filtersIn = (name: string) =>
  inStoreAsItIs(name, (sql) =>
    Object.fromEntries(
      sql
        .exec<{ id: string; filter_conditions: string | null }>('SELECT id, filter_conditions FROM panels ORDER BY id')
        .toArray()
        .map((row) => [row.id, row.filter_conditions]),
    ),
  );

/** A store from just before the change, filled as every other case here is, and holding these Filters besides. */
async function storeWithFilters(name: string, stored: Record<string, string>): Promise<void> {
  await agedTo(name, justBefore(FILTER_ROWS));
  await fillWithWhatIsAlreadyThere(name);
  await inStoreAsItIs(name, (sql) => {
    for (const [id, text] of Object.entries(stored)) {
      sql.exec(
        `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, filter_conditions, created_at)
           VALUES (?, ?, 'db-before', ?, ?, ?, ?)`,
        id,
        name,
        id,
        id,
        text,
        AT,
      );
    }
  });
}

/** Opens the store, as the first request of the day does, and answers how many Filters it logged as left alone. */
async function openCountingLeftAlone(name: string): Promise<number[]> {
  const log = vi.spyOn(console, 'warn');
  try {
    expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
    return leftAloneIn(log.mock.calls, LEFT_ALONE_FILTERS);
  } finally {
    log.mockRestore();
  }
}

describe('Panels', () => {
  describe('an existing Filter shows the same Items after its account is brought up to date', () => {
    const flat = (conditions: unknown[], match?: unknown, groupBy: unknown = 'none') =>
      JSON.stringify({ conditions, ...(match === undefined ? {} : { match }), groupBy });

    it.each([
      { situation: 'All, Due and Priority: two rows, one condition each', stored: flat([DUE_WEEK, PRIORITY_HIGH], 'all'), rows: [[DUE_WEEK], [PRIORITY_HIGH]] },
      {
        situation: 'Any, Due, Priority and Panel is not: one row of three',
        stored: flat([DUE_WEEK, PRIORITY_HIGH, NOT_ON_PANELS], 'any'),
        rows: [[DUE_WEEK, PRIORITY_HIGH, NOT_ON_PANELS]],
      },
      { situation: 'one condition set to All: one row of one', stored: flat([DUE_WEEK], 'all'), rows: [[DUE_WEEK]] },
      { situation: 'one condition set to Any: one row of one', stored: flat([DUE_WEEK], 'any'), rows: [[DUE_WEEK]] },
      { situation: 'no conditions, set to All: no rows', stored: flat([], 'all'), rows: [] },
      { situation: 'no conditions, set to Any: no rows', stored: flat([], 'any'), rows: [] },
      {
        situation: 'All with Priority twice: a row per field, the first Priority kept',
        stored: flat([PRIORITY_HIGH, DUE_WEEK, PRIORITY_LOW], 'all'),
        rows: [[PRIORITY_HIGH], [DUE_WEEK]],
      },
      {
        situation: 'Any with Priority twice: one row, the first Priority kept',
        stored: flat([PRIORITY_HIGH, DUE_WEEK, PRIORITY_LOW], 'any'),
        rows: [[PRIORITY_HIGH, DUE_WEEK]],
      },
      { situation: 'a setting nobody wrote: rows as All', stored: flat([DUE_WEEK, PRIORITY_HIGH], 'either'), rows: [[DUE_WEEK], [PRIORITY_HIGH]] },
      { situation: 'stored before there was a setting: rows as All', stored: flat([DUE_WEEK, PRIORITY_HIGH]), rows: [[DUE_WEEK], [PRIORITY_HIGH]] },
      {
        situation: 'Dashboard and is not conditions, grouped by Panel: each condition and the grouping unchanged',
        stored: flat([NOT_ON_DASHBOARD, NOT_ON_PANELS], 'all', 'panel'),
        rows: [[NOT_ON_DASHBOARD], [NOT_ON_PANELS]],
        groupBy: 'panel',
      },
    ])('$situation', async ({ situation, stored, rows, groupBy = 'none' }) => {
      const name = `aged-store-filter-rows-${situation.replace(/\W+/g, '-').slice(0, 60)}`;
      await storeWithFilters(name, { 'pn-flat': stored });

      expect(await openCountingLeftAlone(name), situation).toEqual([1]);

      expect(JSON.parse((await filtersIn(name))['pn-flat']!)).toEqual({ rows, groupBy });
      // And read back through the real query, which is what a person is served.
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(
        snapshot.status === 'ok' ? snapshot.value.panels.find((panel) => panel.id === 'pn-flat')?.filter : 'unread',
      ).toEqual({ sets: rows.length === 0 ? [] : [rows], groupBy });
    });
  });

  describe('a Filter the change cannot read is left as it was, and the account still opens', () => {
    it('leaves text that is not JSON and JSON of no known shape unchanged and counted, and a Panel that is not a Filter untouched', async () => {
      const name = 'aged-store-filter-rows-unreadable';
      const unreadable = {
        'pn-not-json': '{not json',
        'pn-no-shape': '{"rules":[]}',
        'pn-a-list': '[1,2]',
        'pn-not-conditions': '{"conditions":["today"],"match":"all"}',
      };
      await storeWithFilters(name, unreadable);
      const before = await filtersIn(name);

      // `rowsFor`'s own unreadable Filter, and these four.
      expect(await openCountingLeftAlone(name)).toEqual([5]);

      const after = await filtersIn(name);
      for (const id of [...Object.keys(unreadable), 'pn-filter-unreadable', 'pn-before', 'pn-wrapped']) {
        expect(after[id], id).toBe(before[id]);
      }
      expect(after['pn-before']).toBeNull();
    });
  });

  describe('running the change’s statements again changes nothing already in rows', () => {
    it('leaves every migrated Filter byte for byte, and migrates one written flat after a rollback', async () => {
      const name = 'aged-store-filter-rows-again';
      await storeWithFilters(name, {});
      await openCountingLeftAlone(name);
      const migrated = await filtersIn(name);
      const again = () =>
        inStoreAsItIs(name, (sql) => {
          for (const statement of filterRowsStatements(name)) runStep(sql, statement);
        });

      await again();
      expect(await filtersIn(name)).toEqual(migrated);

      // What a release before rows writes on a save, after a rollback by promotion.
      await inStoreAsItIs(name, (sql) =>
        sql.exec(
          'UPDATE panels SET filter_conditions = ? WHERE id = ?',
          JSON.stringify({ conditions: [DUE_WEEK, PRIORITY_HIGH], match: 'any', groupBy: 'none' }),
          'pn-filter-all',
        ),
      );
      await again();

      expect(await filtersIn(name)).toEqual({
        ...migrated,
        'pn-filter-all': JSON.stringify({ groupBy: 'none', rows: [[DUE_WEEK, PRIORITY_HIGH]] }),
      });
    });
  });
});
const PROPOSED_PANEL_FIT = '0076-proposed-panel-fit';

/** Every row of the two tables the change adds to, read whole. */
const proposalsAndFilings = (name: string) =>
  inStoreAsItIs(name, (sql) => ({
    items: sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray(),
    filings: sql.exec('SELECT * FROM decision_history ORDER BY id').toArray(),
  }));

/** Whether each of the two tables holds the column. */
const fitColumnsIn = (name: string) =>
  inStoreAsItIs(name, (sql) => ({
    items: columnsOf(sql, 'items').includes('proposed_panel_fit'),
    filings: columnsOf(sql, 'decision_history').includes('proposed_panel_fit'),
  }));

/** A store from just before the change, holding an Item proposed a Panel before it could say how sure. */
async function storeWithAnOldProposal(name: string): Promise<void> {
  await agedTo(name, justBefore(PROPOSED_PANEL_FIT));
  await fillWithWhatIsAlreadyThere(name);
  await inStoreAsItIs(name, (sql) =>
    sql.exec("UPDATE items SET proposed_panel_id = 'pn-before', proposed_panel_reason = 'because' WHERE id = 'it-done-before'"),
  );
}

/**
 * "Propose the closest Panel at capture, and draw a less certain one dashed"
 * (issue 1107): an Item's proposal and a filing's history entry each gain how
 * sure the proposal was, and everything stored before reads as clear.
 */
describe('Triage', () => {
  describe('every proposal and filing an account already had reads as clear once a proposal can say how sure it is', () => {
    it('adds both, leaves every row as it was and saying nothing, and reads the old proposal as saying nothing', async () => {
      const name = 'aged-store-proposed-panel-fit';
      await storeWithAnOldProposal(name);
      const before = await proposalsAndFilings(name);
      expect(before.filings).toHaveLength(1);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(await fitColumnsIn(name)).toEqual({ items: true, filings: true });
      const after = await proposalsAndFilings(name);
      expect(after.items.map((row) => row.proposed_panel_fit)).toEqual(before.items.map(() => null));
      expect(after.filings.map((row) => row.proposed_panel_fit)).toEqual([null]);
      expect({ items: after.items.map(withoutLaterColumns), filings: after.filings.map(({ proposed_panel_fit: _fit, ...row }) => row) }).toEqual({
        items: before.items.map(withoutLaterColumns),
        filings: before.filings,
      });
      // And read the way the Inbox reads it, where nothing said draws as clear.
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(
        snapshot.status === 'ok'
          ? snapshot.value.items
              .filter((item) => item.id === 'it-done-before')
              .map(({ proposedPanelId, proposedPanelFit }) => ({ proposedPanelId, proposedPanelFit }))
          : 'unread',
      ).toEqual([{ proposedPanelId: 'pn-before', proposedPanelFit: null }]);
    });

    it('applies nothing again when opened a second time', async () => {
      const name = 'aged-store-proposed-panel-fit-twice';
      await storeWithAnOldProposal(name);
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      const once = { rows: await proposalsAndFilings(name), schema: await schemaIn(name) };

      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect({ rows: await proposalsAndFilings(name), schema: await schemaIn(name) }).toEqual(once);
      expect(
        await inStoreAsItIs(name, (sql) =>
          sql.exec('SELECT COUNT(*) AS n FROM account_changes WHERE name = ?', PROPOSED_PANEL_FIT).toArray(),
        ),
      ).toEqual([{ n: 1 }]);
    });

    it('adds neither when the second cannot be added, fails the request, and adds both on the next open', async () => {
      // A column of the same name already on the history entry is the one way
      // to make the second statement fail from outside, after the first ran.
      const name = 'aged-store-proposed-panel-fit-fails-partway';
      await storeWithAnOldProposal(name);
      await inStoreAsItIs(name, (sql) => sql.exec('ALTER TABLE `decision_history` ADD COLUMN `proposed_panel_fit` text'));

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain(PROPOSED_PANEL_FIT);
      expect((await fitColumnsIn(name)).items).toBe(false);

      await inStoreAsItIs(name, (sql) => sql.exec('ALTER TABLE `decision_history` DROP COLUMN `proposed_panel_fit`'));

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await fitColumnsIn(name)).toEqual({ items: true, filings: true });
    });
  });
});

/**
 * `0078-files-by-name` ("File Outlook mail on the Panel named after its
 * category", issue 1146) meets connections and a link from before it: every
 * connection reads as not filing by name and every link as having no names
 * recorded, so nothing already in is filed.
 */
describe('Connector management', () => {
  describe('the migration leaves every existing connection off and every existing link without a baseline', () => {
    const FILES_BY_NAME = '0078-files-by-name';
    const filingRowsIn = (name: string) =>
      inStoreAsItIs(name, (sql) => ({
        switches: sql.exec('SELECT id, files_by_name FROM connector_accounts ORDER BY id').toArray(),
        names: sql.exec('SELECT source_id, names FROM pulled_links ORDER BY source_id').toArray(),
      }));

    it('reads every existing connection as off, every existing link with no names, and changes nothing opened again', async () => {
      const name = 'aged-store-before-files-by-name';
      await agedTo(name, justBefore(FILES_BY_NAME));
      await fillWithWhatIsAlreadyThere(name);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      const read = await storeNamed(name).sourceAccounts(name, 'ws-before');
      const once = await filingRowsIn(name);

      expect(read.status === 'ok' ? read.value.length : 0).toBeGreaterThan(0);
      expect(read.status === 'ok' ? read.value.map((one) => one.filesByName) : []).toEqual(
        read.status === 'ok' ? read.value.map(() => false) : [],
      );
      expect(once.names.length).toBeGreaterThan(0);
      expect(once.names.map((link) => link.names)).toEqual(once.names.map(() => null));

      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await filingRowsIn(name)).toEqual(once);
    });
  });
});
/**
 * `0091-due-in-days` ("Give each email a Gmail or Outlook connection brings in
 * a due date a set number of days out", issue 1409) meets connections, links
 * and Items from before it: every connection reads as giving no date, every
 * link as having given none, and no Item's date is touched.
 */
describe('Connector management', () => {
  describe('the migration leaves every existing connection giving no due date and every existing Item’s date as it was', () => {
    const DUE_IN_DAYS = '0091-due-in-days';
    const itemDatesIn = (name: string) =>
      inStoreAsItIs(name, (sql) =>
        sql.exec('SELECT id, due_date, due_date_set_at, due_date_chosen_at FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray(),
      );
    const datesIn = (name: string) =>
      inStoreAsItIs(name, (sql) => ({
        days: sql.exec('SELECT id, due_in_days FROM connector_accounts ORDER BY id').toArray(),
        given: sql.exec('SELECT source_id, given_due_date FROM pulled_links ORDER BY source_id').toArray(),
      }));

    it('reads every existing connection as giving none and every link as having given none, leaves every Item’s date, and changes nothing opened again', async () => {
      const name = 'aged-store-before-due-in-days';
      await agedTo(name, justBefore(DUE_IN_DAYS));
      await fillWithWhatIsAlreadyThere(name);
      const itemsBefore = await itemDatesIn(name);
      expect(itemsBefore.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      const read = await storeNamed(name).sourceAccounts(name, 'ws-before');
      const once = await datesIn(name);

      expect(read.status === 'ok' ? read.value.length : 0).toBeGreaterThan(0);
      expect(read.status === 'ok' ? read.value.map((one) => one.dueInDays) : []).toEqual(
        read.status === 'ok' ? read.value.map(() => null) : [],
      );
      expect(once.given.length).toBeGreaterThan(0);
      expect(once.given.map((link) => link.given_due_date)).toEqual(once.given.map(() => null));
      expect(await itemDatesIn(name)).toEqual(itemsBefore);
      expect(once.days.map((connection) => connection.due_in_days)).toEqual(once.days.map(() => null));

      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await datesIn(name)).toEqual(once);
    });
  });
});

/**
 * "Set an Item to repeat from its form, and see the rule on its row" (issue
 * 1406): an account from before repeats gains an empty table of series and a
 * column on its Items, and every Item it already had repeats nothing.
 */
describe('Item editing', () => {
  describe('every Item an account already had repeats nothing once an Item can repeat', () => {
    const SERIES = '0092-series';
    const itemsIn = (name: string) =>
      inStoreAsItIs(name, (sql) => ({
        items: sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray(),
        series: sql.exec('SELECT * FROM series').toArray(),
      }));

    it('adds the table and the column, and leaves every Item as it was, linked to none', async () => {
      const name = 'aged-store-before-series';
      await agedTo(name, justBefore(SERIES));
      await fillWithWhatIsAlreadyThere(name);
      const before = await inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray());
      expect(before.length).toBeGreaterThan(0);

      // This change alone: `0150-old-recurring-items-dropped` drops the table and the column again.
      await applyChange(name, SERIES);

      const after = await itemsIn(name);
      expect(after.series).toEqual([]);
      expect(after.items.map((row) => row.series_id)).toEqual(before.map(() => null));
      expect(after.items.map(withoutLaterColumns)).toEqual(before.map(withoutLaterColumns));
    });
  });

  /**
   * "Bring a repeating Item back on its day, as a fresh copy" (issue 1407): a
   * series set before repeating Items came back keeps its rule, counted from its
   * own Next on and never yet come round.
   */
  describe('a repeat set before repeating Items came back keeps its rule', () => {
    const SERIES_DAYS = '0093-series-days';
    const seriesIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM series ORDER BY id').toArray());

    it('adds the two days, both empty, and leaves the rule as it was', async () => {
      const name = 'aged-store-before-series-days';
      await agedTo(name, justBefore(SERIES_DAYS));
      await fillWithWhatIsAlreadyThere(name);
      const before = await seriesIn(name);
      expect(before.length).toBeGreaterThan(0);

      // This change alone: a later one stops this fixture's series, which no Item names.
      await applyChange(name, SERIES_DAYS);

      expect(await seriesIn(name)).toEqual(before.map((row) => ({ ...row, anchor_on: null, last_on: null })));
    });
  });
});

/**
 * "Set an Item Waiting for reply, and wait again after chasing" (issue 1463): an
 * account from before it gains a column on its Items, and every Item it already
 * had reads as not waiting, its status what it was.
 */
describe('Triage', () => {
  describe('every Item an account already had is not waiting for a reply once an Item can wait', () => {
    const WAITING_SINCE = '0096-item-waiting-since';
    const itemsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray());

    it('adds the column, leaves every Item as it was, and reads each with the status it had', async () => {
      const name = 'aged-store-before-waiting-since';
      await agedTo(name, justBefore(WAITING_SINCE));
      await fillWithWhatIsAlreadyThere(name);
      const before = await itemsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await itemsIn(name);
      expect(after.map((row) => row.waiting_since)).toEqual(before.map(() => null));
      expect(after.map(withoutLaterColumns)).toEqual(before.map(withoutLaterColumns));
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.items : [];
      expect(read.length).toBeGreaterThan(0);
      expect(read.map((item) => item.waitingSince)).toEqual(read.map(() => null));
      expect(read.map(itemStatus)).not.toContain('waiting');

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await itemsIn(name)).toEqual(after);
    });
  });

  /**
   * "Board view: an Item's step in a process can't be recorded" (issue 1895):
   * an account from before it gains a column on its Items, and every Item it
   * already had reads as in no stage, its status what it was.
   */
  describe('every Item an account already had is in no stage once an Item can be in one', () => {
    const ITEM_STAGE = '0120-item-stage';
    const itemsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray());

    it('adds the column, leaves every Item as it was, and reads each in no stage with the status it had', async () => {
      const name = 'aged-store-before-item-stage';
      await agedTo(name, justBefore(ITEM_STAGE));
      await fillWithWhatIsAlreadyThere(name);
      const before = await itemsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await itemsIn(name);
      expect(after.map((row) => row.stage_id)).toEqual(before.map(() => null));
      expect(after.map(({ stage_id: _stage, ending_id: _ending, category: _category, filing_suggestions: _filingSuggestions, colour: _colour, addresses: _addresses, repeat_frequency: _repeatFrequency, repeat_anchor_on: _repeatAnchorOn, repeat_time_zone: _repeatTimeZone, stage_before_delete: _stageBeforeDelete, stage_cleared_by: _stageClearedBy, ...row }) => row)).toEqual(before.map(withoutTheLink));
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.items : [];
      expect(read.length).toBeGreaterThan(0);
      expect(read.map((item) => item.stageId)).toEqual(read.map(() => null));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await itemsIn(name)).toEqual(after);
    });
  });

  /**
   * "Endings: closing an Item records nothing about how it ended" (issue 1956):
   * an account from before it gains a column on its Items, and every Item it
   * already had reads as ended no particular way, finished or not as it was.
   */
  describe('every Item an account already had has no ending once an Item can have one', () => {
    const ITEM_ENDING = '0128-item-ending';
    const itemsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray());

    it('adds the column, leaves every Item as it was, and reads each with no ending', async () => {
      const name = 'aged-store-before-item-ending';
      await agedTo(name, justBefore(ITEM_ENDING));
      await fillWithWhatIsAlreadyThere(name);
      const before = await itemsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await itemsIn(name);
      expect(after.map((row) => row.ending_id)).toEqual(before.map(() => null));
      expect(after.map(({ ending_id: _ending, category: _category, filing_suggestions: _filingSuggestions, colour: _colour, addresses: _addresses, repeat_frequency: _repeatFrequency, repeat_anchor_on: _repeatAnchorOn, repeat_time_zone: _repeatTimeZone, stage_before_delete: _stageBeforeDelete, stage_cleared_by: _stageClearedBy, ...row }) => row)).toEqual(before.map(withoutTheLink));
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.items : [];
      expect(read.length).toBeGreaterThan(0);
      expect(read.map((item) => item.endingId)).toEqual(read.map(() => null));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await itemsIn(name)).toEqual(after);
    });
  });

  /**
   * "Item categories: an Item can't be given a category" (issue 1997): an
   * account from before it gains a column on its Items, and every Item it
   * already had reads with no category, every other field as it was.
   */
  describe('every Item an account already had has no category once an Item can have one', () => {
    const ITEM_CATEGORY = '0129-item-category';
    const itemsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray());

    it('adds the column, leaves every Item as it was, and reads each with no category', async () => {
      const name = 'aged-store-before-item-category';
      await agedTo(name, justBefore(ITEM_CATEGORY));
      await fillWithWhatIsAlreadyThere(name);
      const before = await itemsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await itemsIn(name);
      expect(after.map((row) => row.category)).toEqual(before.map(() => null));
      expect(after.map(({ category: _category, filing_suggestions: _filingSuggestions, colour: _colour, addresses: _addresses, repeat_frequency: _repeatFrequency, repeat_anchor_on: _repeatAnchorOn, repeat_time_zone: _repeatTimeZone, stage_before_delete: _stageBeforeDelete, stage_cleared_by: _stageClearedBy, ...row }) => row)).toEqual(before.map(withoutTheLink));
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.items : [];
      expect(read.length).toBeGreaterThan(0);
      expect(read.map((item) => item.category)).toEqual(read.map(() => null));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await itemsIn(name)).toEqual(after);
    });
  });

  /**
   * "Item colour: an Item can't carry a mark of your own" (issue 2152): an
   * account from before it gains a nullable column on its Items, and every Item
   * it already had reads with no colour, every other field as it was.
   */
  describe('every Item an account already had has no colour once an Item can have one', () => {
    const ITEM_COLOUR = '0139-item-colour';
    const itemsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray());

    it('adds the column, leaves every Item as it was, and reads each with no colour', async () => {
      const name = 'aged-store-before-item-colour';
      await agedTo(name, justBefore(ITEM_COLOUR));
      await fillWithWhatIsAlreadyThere(name);
      const before = await itemsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await itemsIn(name);
      expect(after.map((row) => row.colour)).toEqual(before.map(() => null));
      expect(after.map(({ colour: _colour, addresses: _addresses, repeat_frequency: _repeatFrequency, repeat_anchor_on: _repeatAnchorOn, repeat_time_zone: _repeatTimeZone, stage_before_delete: _stageBeforeDelete, stage_cleared_by: _stageClearedBy, ...row }) => row)).toEqual(before.map(withoutTheLink));
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.items : [];
      expect(read.length).toBeGreaterThan(0);
      expect(read.map((item) => item.colour)).toEqual(read.map(() => null));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await itemsIn(name)).toEqual(after);
    });
  });

  /**
   * "Recurring items: there is no way to make an Item repeat from the Item
   * itself: add a Repeats chip to its form, and make the next Item when this one
   * is finished or dismissed" (issue 2234): an account from before it gains
   * three nullable columns on its Items, and every Item it already had repeats
   * nothing, every other field as it was.
   */
  describe('every Item an account already had repeats nothing once an Item can repeat on its own', () => {
    const ITEM_REPEAT = '0147-item-repeat';
    const itemsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray());

    it('adds the columns, leaves every Item as it was, and reads each with no schedule', async () => {
      const name = 'aged-store-before-item-repeat';
      await agedTo(name, justBefore(ITEM_REPEAT));
      await fillWithWhatIsAlreadyThere(name);
      const before = await itemsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await itemsIn(name);
      expect(after.map((row) => [row.repeat_frequency, row.repeat_anchor_on, row.repeat_time_zone])).toEqual(before.map(() => [null, null, null]));
      expect(after.map(({ repeat_frequency: _repeatFrequency, repeat_anchor_on: _repeatAnchorOn, repeat_time_zone: _repeatTimeZone, stage_before_delete: _stageBeforeDelete, stage_cleared_by: _stageClearedBy, ...row }) => row)).toEqual(before.map(withoutTheLink));
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.items : [];
      expect(read.length).toBeGreaterThan(0);
      expect(read.map((item) => item.repeatFrequency ?? null)).toEqual(read.map(() => null));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await itemsIn(name)).toEqual(after);
    });
  });

  /**
   * "Inbox filing suggestions: a waiting note only ever gets one Panel proposed"
   * (issue 2037): an account from before it gains a nullable column on its
   * Items, every Item it already had reads with no suggestions, and the Panel
   * each was proposed stays exactly as it was.
   */
  describe('every Item an account already had has no filing suggestions once a waiting note can carry some', () => {
    const ITEM_FILING_SUGGESTIONS = '0132-item-filing-suggestions';
    const itemsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM items WHERE id NOT IN (SELECT id FROM panels) ORDER BY id').toArray());

    it('adds the column, leaves every Item as it was, and reads each with no suggestions', async () => {
      const name = 'aged-store-before-item-filing-suggestions';
      await agedTo(name, justBefore(ITEM_FILING_SUGGESTIONS));
      await fillWithWhatIsAlreadyThere(name);
      const before = await itemsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await itemsIn(name);
      expect(after.map((row) => row.filing_suggestions)).toEqual(before.map(() => null));
      expect(after.map(({ filing_suggestions: _filingSuggestions, colour: _colour, addresses: _addresses, repeat_frequency: _repeatFrequency, repeat_anchor_on: _repeatAnchorOn, repeat_time_zone: _repeatTimeZone, stage_before_delete: _stageBeforeDelete, stage_cleared_by: _stageClearedBy, ...row }) => row)).toEqual(before.map(withoutTheLink));
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.items : [];
      expect(read.length).toBeGreaterThan(0);
      expect(read.map((item) => item.filingSuggestions ?? null)).toEqual(read.map(() => null));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await itemsIn(name)).toEqual(after);
    });
  });

  /**
   * "Inbox filing suggestions: Cockpit learns only from Panel filings" (issue
   * 2038): an account from before it gains an empty record of filing choices,
   * and keeps every filing it already made in the old record.
   */
  describe('every filing an account already made is kept once choices of every kind are recorded', () => {
    const FILING_DECISIONS = '0133-filing-decisions';
    const oldFilingsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM decision_history ORDER BY id').toArray());
    const newChoicesIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM filing_decisions').toArray());

    it('adds the empty record and leaves the old one as it was', async () => {
      const name = 'aged-store-before-filing-decisions';
      await agedTo(name, justBefore(FILING_DECISIONS));
      await fillWithWhatIsAlreadyThere(name);
      const before = await oldFilingsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(await newChoicesIn(name)).toEqual([]);
      expect(await oldFilingsIn(name)).toEqual(before);

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await newChoicesIn(name)).toEqual([]);
      expect(await oldFilingsIn(name)).toEqual(before);
    });
  });

  /**
   * "Inbox filing suggestions: a match can't tell a taken suggestion from your
   * own choice" (issue 2108): an account from before it gains a column saying
   * how each filing was made, and every filing it already made reads as unknown.
   */
  describe('every filing an account already made reads as unknown how it was made', () => {
    const FILING_DECISIONS_HOW = '0138-filing-decisions-how';
    const choicesIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM filing_decisions ORDER BY id').toArray());

    it('adds the column, leaves every filing as it was, and holds nothing for how', async () => {
      const name = 'aged-store-before-filing-decisions-how';
      await agedTo(name, justBefore(FILING_DECISIONS_HOW));
      await fillWithWhatIsAlreadyThere(name);
      const before = await choicesIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await choicesIn(name);
      expect(after.map((row) => row.how)).toEqual(before.map(() => null));
      expect(after.map(({ how: _how, ...row }) => row)).toEqual(before);

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await choicesIn(name)).toEqual(after);
    });
  });

  /**
   * "Send to Claude: a finished or dropped task never reaches the Item" (issue
   * 2142): an account from before it gains the conversation id and last report
   * of its runs, and the index a report reads through. Every run it already had
   * reads as one that has not reported by conversation.
   */
  describe('every run an account already had reads as having reported nothing by conversation', () => {
    const AGENT_RUNS_CONVERSATION = '0141-agent-runs-conversation';
    const runsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM agent_runs ORDER BY id').toArray());

    it('adds the columns and the index, leaves every run as it was, and holds nothing in them', async () => {
      const name = 'aged-store-before-agent-runs-conversation';
      await agedTo(name, justBefore(AGENT_RUNS_CONVERSATION));
      await fillWithWhatIsAlreadyThere(name);
      await inStoreAsItIs(name, (sql) =>
        sql.exec(
          `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at, destination, stage)
           VALUES ('run-before', ?, 'ws-before', 'it-before', '', 'working', ?, 'code', 'on_it')`,
          name,
          AT,
        ),
      );
      const before = await runsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await runsIn(name);
      expect(after.map((row) => [row.conversation_id, row.last_report_at])).toEqual(before.map(() => [null, null]));
      expect(after.map(({ conversation_id: _conversation, last_report_at: _at, start_id: _start, typed_line: _typed, ask_label: _label, offer_answer: _answer, ...row }) => row)).toEqual(before);
      const index = await inStoreAsItIs(name, (sql) =>
        sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'agent_runs_tenant_conversation'").toArray(),
      );
      expect(index).toHaveLength(1);

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await runsIn(name)).toEqual(after);
    });
  });

  /**
   * "Send to Claude: a way of starting used on every send has to be typed every time…" (issue 2144): an account from before it
   * gains an empty table of starts, and the four columns and two indexes its runs record how they began in. Every run it already
   * had reads as one that began with no start, no typed line and no offer.
   */
  describe('every run an account already had reads as having begun with no start', () => {
    const CLAUDE_STARTS = '0142-claude-starts';
    const runsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM agent_runs ORDER BY id').toArray());

    it('adds the table, the columns and the indexes, leaves every run as it was, and holds nothing in them', async () => {
      const name = 'aged-store-before-claude-starts';
      await agedTo(name, justBefore(CLAUDE_STARTS));
      await fillWithWhatIsAlreadyThere(name);
      await inStoreAsItIs(name, (sql) =>
        sql.exec(
          `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at, destination, stage)
           VALUES ('run-before-starts', ?, 'ws-before', 'it-before', '', 'working', ?, 'code', 'on_it')`,
          name,
          AT,
        ),
      );
      const before = await runsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await runsIn(name);
      const gained = ['start_id', 'typed_line', 'ask_label', 'offer_answer'];
      expect(after.map((row) => gained.map((column) => row[column]))).toEqual(before.map(() => [null, null, null, null]));
      expect(after.map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => !gained.includes(column))))).toEqual(before);
      expect(await inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM claude_starts').toArray())).toEqual([]);
      const indexes = await inStoreAsItIs(name, (sql) =>
        sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('agent_runs_tenant_item_started', 'agent_runs_tenant_label_unanswered') ORDER BY name").toArray(),
      );
      expect(indexes.map((row) => row.name)).toEqual(['agent_runs_tenant_item_started', 'agent_runs_tenant_label_unanswered']);

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await runsIn(name)).toEqual(after);
    });
  });

  /**
   * "Send to Claude: a saved start has to be switched on by hand on every Item…" (issue 2145): an account from before it gains the
   * index a start's latest sends are read through, and nothing else. Every run it already had is as it was.
   */
  describe('every run an account already had is as it was once a start’s sends have an index', () => {
    const AGENT_RUNS_START_STARTED = '0143-agent-runs-start-started';
    const runsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM agent_runs ORDER BY id').toArray());

    it('adds the index, leaves every run as it was, and applies once', async () => {
      const name = 'aged-store-before-agent-runs-start-started';
      await agedTo(name, justBefore(AGENT_RUNS_START_STARTED));
      await fillWithWhatIsAlreadyThere(name);
      await inStoreAsItIs(name, (sql) =>
        sql.exec(
          `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at, destination, stage, start_id)
           VALUES ('run-before-start-index', ?, 'ws-before', 'it-before', '', 'working', ?, 'code', 'on_it', 'start-before')`,
          name,
          AT,
        ),
      );
      const before = await runsIn(name);
      expect(before.length).toBeGreaterThan(0);
      const indexes = () =>
        inStoreAsItIs(name, (sql) => sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'agent_runs_tenant_start_started'").toArray());
      expect(await indexes()).toHaveLength(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(await indexes()).toHaveLength(1);
      expect(await runsIn(name)).toEqual(before);

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await runsIn(name)).toEqual(before);
    });
  });

  /**
   * "Board view: a Panel can only be a list" (issue 1896): an account from
   * before it gains a column on its Panels, and every Panel it already had is
   * drawn as the list it was.
   */
  describe('every Panel an account already had is a list once a Panel can be a board', () => {
    const PANEL_VIEW = '0121-panel-view';
    const panelsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM panels ORDER BY id').toArray());

    it('adds the column, leaves every Panel as it was, and reads each as a list', async () => {
      const name = 'aged-store-before-panel-view';
      await agedTo(name, justBefore(PANEL_VIEW));
      await fillWithWhatIsAlreadyThere(name);
      const before = await panelsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      // The Panels it already had: its whiteboard's content gets a Panel of its own on the same open (`0123-whiteboards-belong-to-panels`).
      const after = (await panelsIn(name)).filter((row) => before.some((one) => one.id === row.id));
      expect(after.map((row) => row.view)).toEqual(before.map(() => null));
      expect(after.map(({ view: _view, new_sections_at: _at, show_categories: _on, card_size: _size, grouped_by: _grouped, deleted_place: _place, ...row }) => kindAsBefore(row))).toEqual(before);
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.panels : [];
      expect(read.length).toBeGreaterThan(0);
      expect(read.map((panel) => panel.view)).toEqual(read.map(() => null));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect((await panelsIn(name)).filter((row) => before.some((one) => one.id === row.id))).toEqual(after);
    });
  });

  /**
   * "Description notebook: today's notes need a heading typed by hand" (issue
   * 1959): an account from before it gains a column on its Panels, and every
   * Panel it already had puts a new section at the bottom, as it always did.
   */
  /**
   * "Item categories: showing them is a Sort criterion you have to edit the sort
   * for…" (issue 2017): an account from before it gains a nullable column on its
   * Panels, and each Panel reads as it did: categories shown where its sort starts
   * with Category, and none anywhere else.
   */
  describe('every Panel an account already had shows categories as its sort says once a Panel can be switched', () => {
    const PANEL_SHOW_CATEGORIES = '0131-panel-show-categories';
    const panelsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM panels ORDER BY id').toArray());

    it('adds the column, leaves every Panel as it was, and reads each from its stored sort', async () => {
      const name = 'aged-store-before-panel-show-categories';
      await agedTo(name, justBefore(PANEL_SHOW_CATEGORIES));
      await fillWithWhatIsAlreadyThere(name);
      const before = await panelsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await panelsIn(name);
      expect(after.map((row) => row.show_categories)).toEqual(before.map(() => null));
      expect(after.map(({ show_categories: _on, card_size: _size, grouped_by: _grouped, deleted_place: _place, ...row }) => row)).toEqual(before);
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.panels : [];
      expect(read.length).toBeGreaterThan(0);
      expect(read.map((panel) => panel.showCategories)).toEqual(read.map(() => false));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await panelsIn(name)).toEqual(after);
    });
  });

  /**
   * "Reading digest: a Panel can't show which day its Items came in…" (issue 2444): an account from before it gains a nullable
   * column on its Panels, and each Panel reads as it did: its categories on or off by its switch, or by its sort.
   */
  describe('every Panel an account already had is grouped as it was once a Panel can be grouped by date', () => {
    const PANEL_GROUPED_BY = '0154-panel-grouped-by';
    const panelsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM panels ORDER BY id').toArray());

    it('adds the column, leaves every Panel as it was, and reads each by its categories as before', async () => {
      const name = 'aged-store-before-panel-grouped-by';
      await agedTo(name, justBefore(PANEL_GROUPED_BY));
      await fillWithWhatIsAlreadyThere(name);
      const before = await panelsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await panelsIn(name);
      expect(after.map((row) => row.grouped_by)).toEqual(before.map(() => null));
      expect(after.map(({ grouped_by: _grouped, ...row }) => row)).toEqual(before);
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.panels : [];
      expect(read.length).toBeGreaterThan(0);
      expect(read.map((panel) => [panel.groupedBy, panel.showCategories])).toEqual(read.map((panel) => [panel.showCategories ? 'category' : 'none', panel.showCategories]));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await panelsIn(name)).toEqual(after);
    });
  });

  /**
   * "Reading digest: there is nowhere to say what to read…" (issue 2445): an account from before it gains four empty tables
   * and their indexes, no row is touched, and it reads no digest and no newsletter.
   */
  describe('an account already in use reads no reading digest once there is one, and keeps everything it held', () => {
    const READING_DIGEST = '0155-reading-digest';

    it('adds the tables empty, reads no digest in its Workspace, and changes nothing the second time it is opened', async () => {
      const name = 'aged-store-before-reading-digest';
      await agedTo(name, justBefore(READING_DIGEST));
      await fillWithWhatIsAlreadyThere(name);
      const countsBefore = await inStoreAsItIs(name, (sql) => rowCountsOf(sql));
      expect(countsBefore).not.toHaveProperty('digests');

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const countsAfter = await inStoreAsItIs(name, (sql) => rowCountsOf(sql));
      expect([countsAfter.digests, countsAfter.digest_mailboxes, countsAfter.digest_sources, countsAfter.digest_editions]).toEqual([0, 0, 0, 0]);
      const { account_changes: _ranBefore, ...othersBefore } = countsBefore;
      const { account_changes: _ranAfter, ...othersAfter } = countsAfter;
      const { digests: _a, digest_mailboxes: _b, digest_sources: _c, digest_editions: _d, digest_stories: _e, digest_runs: _f, ...kept } = othersAfter;
      expect(kept).toEqual(othersBefore);
      const page = await storeNamed(name).digestPage(name, 'ws-before', {});
      expect(page).toMatchObject({ status: 'ok', value: { digest: null, sources: [], mailboxes: [], hasConnection: false } });

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await inStoreAsItIs(name, (sql) => rowCountsOf(sql))).toEqual(countsAfter);
    });
  });

  /**
   * "Reading digest: nothing reads the newsletters you added…" (issue 2446): an account from before it gains two empty tables and their
   * indexes, no row is touched, and it holds no story and no run.
   */
  describe('an account already in use holds no story and no run once the digest can make them, and keeps everything it held', () => {
    const READING_DIGEST_STORIES = '0156-reading-digest-stories';

    it('adds the tables empty, touches no row, and changes nothing the second time it is opened', async () => {
      const name = 'aged-store-before-reading-digest-stories';
      await agedTo(name, justBefore(READING_DIGEST_STORIES));
      await fillWithWhatIsAlreadyThere(name);
      const countsBefore = await inStoreAsItIs(name, (sql) => rowCountsOf(sql));
      expect(countsBefore).not.toHaveProperty('digest_stories');
      expect(countsBefore).not.toHaveProperty('digest_runs');

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const countsAfter = await inStoreAsItIs(name, (sql) => rowCountsOf(sql));
      expect([countsAfter.digest_stories, countsAfter.digest_runs]).toEqual([0, 0]);
      const { account_changes: _ranBefore, ...othersBefore } = countsBefore;
      const { account_changes: _ranAfter, digest_stories: _a, digest_runs: _b, ...othersAfter } = countsAfter;
      expect(othersAfter).toEqual(othersBefore);

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await inStoreAsItIs(name, (sql) => rowCountsOf(sql))).toEqual(countsAfter);
    });
  });

  /**
   * "Whiteboard cards: long titles are cut off at a fixed 220 px…" (issue 2302): an account from before it gains a nullable
   * column on its Panels, no row is touched, and every Panel, whiteboards and Panels of items alike, reads as Standard.
   */
  describe('every Panel an account already had draws its cards Standard once a whiteboard can be set Wide', () => {
    const PANEL_CARD_SIZE = '0151-panel-card-size';
    const panelsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM panels ORDER BY id').toArray());

    it('adds the column, leaves every row of every table as it was, and reads each Panel as Standard', async () => {
      const name = 'aged-store-before-panel-card-size';
      await agedTo(name, justBefore(PANEL_CARD_SIZE));
      await fillWithWhatIsAlreadyThere(name);
      // A whiteboard among the Panels, which the fixture rows predate.
      await inStoreAsItIs(name, (sql) =>
        sql.exec(`INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, kind, created_at) VALUES ('pn-board', ?, 'db-before', 'Plot', 'plot', 'whiteboard', ?)`, name, AT),
      );
      const before = await panelsIn(name);
      const countsBefore = await inStoreAsItIs(name, (sql) => rowCountsOf(sql));
      expect(before.some((row) => row.kind === 'whiteboard')).toBe(true);
      expect(before.some((row) => row.kind === 'items')).toBe(true);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await panelsIn(name);
      expect(after.map((row) => row.card_size)).toEqual(before.map(() => null));
      expect(after.map(({ card_size: _size, grouped_by: _grouped, deleted_place: _place, ...row }) => row)).toEqual(before);
      // Every table holds as many rows as it did, but the records of the changes run on this opening.
      const { account_changes: _ranBefore, ...othersBefore } = countsBefore;
      const { account_changes: _ranAfter, ...othersAfter } = await inStoreAsItIs(name, (sql) => rowCountsOf(sql));
      expect(withoutTheLaterTables(othersAfter)).toEqual(othersBefore);
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.panels : [];
      expect(read.length).toBe(before.filter((row) => row.deleted_at === null).length);
      expect(read.map((panel) => panel.cardSize)).toEqual(read.map(() => null));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await panelsIn(name)).toEqual(after);
    });
  });

  /**
   * "MCP structure tools: a Panel or Dashboard deleted over MCP can't be put back…" (issue 2317): an account from before it
   * gains a nullable column on its Panels and two on its Items, and an index, no row is touched, and a Panel it had
   * already deleted reads as kept with no record, which its restore puts at the foot with no stages.
   */
  describe('every Panel and Item an account already had keeps no record of a delete once deletes keep what they cleared', () => {
    const DELETES_KEEP_WHAT_THEY_CLEARED = '0152-deletes-keep-what-they-cleared';
    const rowsIn = (name: string) =>
      inStoreAsItIs(name, (sql) => ({
        panels: sql.exec('SELECT * FROM panels ORDER BY id').toArray(),
        items: sql.exec('SELECT * FROM items ORDER BY id').toArray(),
        index: sql.exec("SELECT sql FROM sqlite_master WHERE name = 'items_tenant_stage_cleared_by'").toArray(),
      }));

    it('adds the columns and the index, leaves every row of every table as it was, and reads no record on any', async () => {
      const name = 'aged-store-before-deletes-keep-what-they-cleared';
      await agedTo(name, justBefore(DELETES_KEEP_WHAT_THEY_CLEARED));
      await fillWithWhatIsAlreadyThere(name);
      const before = await rowsIn(name);
      const countsBefore = await inStoreAsItIs(name, (sql) => rowCountsOf(sql));
      expect(before.items.length).toBeGreaterThan(0);
      expect(before.panels.some((row) => row.deleted_at !== null)).toBe(true);
      expect(before.index).toEqual([]);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await rowsIn(name);
      expect(after.panels.map((row) => row.deleted_place)).toEqual(before.panels.map(() => null));
      expect(after.items.map((row) => [row.stage_before_delete, row.stage_cleared_by])).toEqual(before.items.map(() => [null, null]));
      expect(after.panels.map(({ deleted_place: _place, grouped_by: _grouped, ...row }) => row)).toEqual(before.panels);
      expect(after.items.map(withoutTheDeleteRecord)).toEqual(before.items);
      expect(after.index).toHaveLength(1);
      // Every table holds as many rows as it did, but the records of the changes run on this opening.
      const { account_changes: _ranBefore, ...othersBefore } = countsBefore;
      const { account_changes: _ranAfter, ...othersAfter } = await inStoreAsItIs(name, (sql) => rowCountsOf(sql));
      expect(withoutTheLaterTables(othersAfter)).toEqual(othersBefore);

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await rowsIn(name)).toEqual(after);
    });
  });

  describe('every Panel an account already had adds a new section at the bottom once a Panel can say otherwise', () => {
    const PANEL_NEW_SECTIONS_AT = '0126-panel-new-sections-at';
    const panelsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM panels ORDER BY id').toArray());

    it('adds the column, leaves every Panel as it was, and reads each as the bottom', async () => {
      const name = 'aged-store-before-panel-new-sections-at';
      await agedTo(name, justBefore(PANEL_NEW_SECTIONS_AT));
      await fillWithWhatIsAlreadyThere(name);
      const before = await panelsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await panelsIn(name);
      expect(after.map((row) => row.new_sections_at)).toEqual(before.map(() => null));
      expect(after.map(({ new_sections_at: _at, show_categories: _on, card_size: _size, grouped_by: _grouped, deleted_place: _place, ...row }) => row)).toEqual(before);
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      const read = snapshot.status === 'ok' ? snapshot.value.panels : [];
      expect(read.length).toBeGreaterThan(0);
      expect(read.map((panel) => panel.newSectionsAt)).toEqual(read.map(() => null));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await panelsIn(name)).toEqual(after);
    });
  });
});

/**
 * "Choose in Settings how many days to wait for a reply" (issue 1465): an
 * account from before it gains an empty table, every row it already held stays
 * as it was, and it waits 3 days until it chooses.
 */
/**
 * The rows of an account kept before `0103-connection-history-started-at`, as the same open leaves them: each line with no start, and (with
 * `0106-connector-accounts-granted` and `0107-connector-accounts-own-alias`) each connection granting none and holding no alias.
 */
const withTheStartAdded = <T extends Record<string, unknown[]>>(kept: T): T => ({
  ...withFilingsUnstamped(withoutTheOldRecurringItems(kept)),
  connector_accounts: (kept.connector_accounts ?? []).map((row) => ({ ...(row as object), granted: null, own_alias: null })),
  connection_history: (kept.connection_history ?? []).map((row) => ({ ...(row as object), started_at: null })),
  // `0125-account-reply-days`'s column, null on the Follow-ups row an account already had.
  ...(kept.account_follow_ups ? { account_follow_ups: kept.account_follow_ups.map((row) => ({ ...(row as object), reply_days: null })) } : {}),
});

/**
 * An account as it was before `0109-panels-become-items` gave each of its
 * Panels an Item on the same open: without those Items, what they hold, and
 * the columns `0108-item-children` adds; nor the empty boards
 * `0114-whiteboards` adds, nor `0115-item-links`'
 * empty tables, nor the Panels' null colours `0116-panel-colours` adds, nor
 * `0119-stage-lists`' empty table and the Panels' null lists, nor the Items'
 * null stages `0120-item-stage` adds, nor the Panels' null views `0121-panel-view` adds, nor their null places for a new section `0126-panel-new-sections-at` adds, nor the Items' null endings `0128-item-ending` adds, nor their null categories `0129-item-category` adds, nor their null filing suggestions `0132-item-filing-suggestions` adds,
 * nor their null colours `0139-item-colour` adds, nor their null addresses `0140-item-addresses` adds, nor the kind `0122-panels-without-kind-rules` stores a Filter as, nor `0136-board-link-ends`' empty table,
 * nor the guides `0144-account-guides` and `0145-guides-settled-for-existing` add.
 */
const withoutPanelsAsItems = <T extends Record<string, unknown[]>>(kept: T): T => {
  const rows = (table: string) => (kept[table] ?? []) as Record<string, unknown>[];
  const panelIds = new Set(rows('panels').map((row) => row.id));
  const {
    item_children: _held,
    board_boxes: _boxes,
    board_cards: _cards,
    line_kinds: _kinds,
    item_links: _links,
    board_lines: _lines,
    board_link_ends: _linkEnds,
    stage_lists: _stages,
    filing_decisions: _choices,
    // `0142-claude-starts`' empty table.
    claude_starts: _starts,
    // `0144-account-guides`' table, holding the *core, existing* row `0145-guides-settled-for-existing` gives an account in use.
    account_guides: _guides,
    ...rest
  } = withoutTheLaterTables(kept);
  return {
    ...rest,
    items: rows('items')
      .filter((row) => !panelIds.has(row.id))
      .map(({ children_count: _count, children_done: _done, merged_into_id: _into, keeps_story: _story, story_proposal: _proposal, story_proposed_at: _proposedAt, thumbnail_attachment_id: _thumbnail, stage_id: _stage, ending_id: _ending, category: _category, filing_suggestions: _filingSuggestions, colour: _colour, addresses: _addresses, repeat_frequency: _repeatFrequency, repeat_anchor_on: _repeatAnchorOn, repeat_time_zone: _repeatTimeZone, stage_before_delete: _stageBeforeDelete, stage_cleared_by: _stageClearedBy, ...row }) => row),
    panels: rows('panels').map(({ item_id: _itemId, colour: _colour, stage_list_id: _stageList, view: _view, new_sections_at: _newSectionsAt, show_categories: _showCategories, card_size: _cardSize, grouped_by: _groupedBy, deleted_place: _deletedPlace, ...row }) => kindAsBefore(row)),
    // `0111-merge-trail`'s columns, null on every row an account already had.
    ...(kept.item_additions ? { item_additions: rows('item_additions').map(({ from_item_id: _from, ...row }) => row) } : {}),
    ...(kept.attachments ? { attachments: rows('attachments').map(({ moved_from_item_id: _from, ...row }) => row) } : {}),
  } as unknown as T;
};

/** A Panel with the kind it had before `0122-panels-without-kind-rules` stored a Filter as `filter`. */
const kindAsBefore = <T extends Record<string, unknown>>(row: T): T =>
  row.kind === 'filter' ? { ...row, kind: 'items' } : row;

/** Every filing as it was, with `0105-panel-items-filed-at`'s column null: when it landed is unknown for every filing made before it. */
/** The rows of an account kept before `0150-old-recurring-items-dropped`, as the same open leaves them: no old recurring items, and no Item linked to one. */
const withoutTheOldRecurringItems = <T extends Record<string, unknown[]>>(kept: T): T => {
  const { series: _series, series_panels: _seriesPanels, ...rest } = kept;
  return { ...rest, ...(kept.items ? { items: (kept.items as Record<string, SqlStorageValue>[]).map(withoutTheLink) } : {}) } as unknown as T;
};

const withFilingsUnstamped = <T extends Record<string, unknown[]>>(kept: T): T => ({
  ...kept,
  panel_items: (kept.panel_items ?? []).map((row) => ({ ...(row as object), filed_at: null })),
});

describe('Triage', () => {
  describe('an account already in use waits 3 days for a reply until it chooses, and keeps everything it held', () => {
    const FOLLOW_UPS = '0097-account-follow-ups';
    const everyRowIn = (name: string) =>
      inStoreAsItIs(name, (sql) => {
        const tables = sql
          .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
          .toArray()
          .map((row) => row.name);
        return Object.fromEntries(tables.map((table) => [table, sql.exec(`SELECT * FROM \`${table}\` ORDER BY rowid`).toArray()]));
      });
    const timesApplied = (name: string) =>
      inStoreAsItIs(name, (sql) => sql.exec('SELECT COUNT(*) AS n FROM account_changes WHERE name = ?', FOLLOW_UPS).one().n);

    it('adds the table empty, reads 3 in its Workspace, and changes nothing the second time it is opened', async () => {
      const name = 'aged-store-before-follow-ups';
      await agedTo(name, justBefore(FOLLOW_UPS));
      await fillWithWhatIsAlreadyThere(name);
      const before = await everyRowIn(name);
      expect(before).not.toHaveProperty('account_follow_ups');

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await everyRowIn(name);
      expect(after.account_follow_ups).toEqual([]);
      // Left out: the change ledger, the Agent that every open marks retired
      // whatever change it applies (`retire-agents.ts`), and
      // the tables later changes add empty on the same open
      // (`0099-item-additions`, `0100-item-conversations`).
      // `0098-account-email-address`'s table is added and dropped again by
      // `0149-drop-account-email-address` on the same open.
      const {
        account_follow_ups: _added,
        item_additions: _laterStill,
        item_conversations: _laterYet,
        account_changes: changesAfter,
        agents: _a,
        remembered_sentences: _r,
        ...keptAfter
      } = after;
      const { account_changes: changesBefore, agents: _b, remembered_sentences: _s, ...keptBefore } = before;
      expect(withoutPanelsAsItems(keptAfter)).toEqual(withTheStartAdded(keptBefore));
      expect(changesAfter!.slice(0, changesBefore!.length)).toEqual(changesBefore);
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot).toMatchObject({ status: 'ok', value: { followUpDays: 3 } });

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await timesApplied(name)).toBe(1);
      expect(await everyRowIn(name)).toEqual(after);
    });
  });
});

/**
 * "Waiting for reply: ending a wait, or their reply in a followed
 * conversation, leaves the wrong due date" (issue 1952): an account from
 * before it gains a column on its Follow-ups row, its wait kept and its reply
 * delay read as 1.
 */
describe('Settings', () => {
  describe('an account’s store gains the days to answer a reply without losing a row', () => {
    const REPLY_DAYS_CHANGE = '0125-account-reply-days';
    const followUpsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM account_follow_ups ORDER BY tenant_id').toArray());
    const timesApplied = (name: string) =>
      inStoreAsItIs(name, (sql) => sql.exec('SELECT COUNT(*) AS n FROM account_changes WHERE name = ?', REPLY_DAYS_CHANGE).one().n);

    it.each([
      { situation: 'a store with a Follow-ups row at 5', filled: true, row: [{ days: 5, reply_days: null }], read: { followUpDays: 5, replyDays: 1 } },
      { situation: 'a store with no row', filled: false, row: [], read: { followUpDays: 3, replyDays: 1 } },
    ])('$situation reads its wait as before and its reply delay as 1, and changes nothing the second time it is opened', async ({ filled, row, read }) => {
      const name = `aged-store-before-reply-days-${filled ? 'row' : 'none'}`;
      await agedTo(name, justBefore(REPLY_DAYS_CHANGE));
      if (filled) await fillWithWhatIsAlreadyThere(name);

      const listed = await storeNamed(name).workspaces(name);
      expect(listed).toMatchObject({ status: 'ok' });

      const after = await followUpsIn(name);
      expect(after.map(({ days, reply_days }) => ({ days, reply_days }))).toEqual(row);
      const workspaceId = listed.status === 'ok' ? listed.value[0]!.id : '';
      expect(await storeNamed(name).snapshot(name, workspaceId)).toMatchObject({ status: 'ok', value: read });

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await timesApplied(name)).toBe(1);
      expect(await followUpsIn(name)).toEqual(after);
    });
  });
});

/**
 * "Capture append: add to the Item you just captured with an Add to this
 * button" (issue 1640): an account from before it gains an empty table, every
 * row it already held stays as it was, and its Items read with no additions.
 */
describe('Capture', () => {
  describe('an account already in use reads its Items with nothing added to them, and keeps everything it held', () => {
    const ADDITIONS = '0099-item-additions';
    const everyRowIn = (name: string) =>
      inStoreAsItIs(name, (sql) => {
        const tables = sql
          .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
          .toArray()
          .map((row) => row.name);
        return Object.fromEntries(tables.map((table) => [table, sql.exec(`SELECT * FROM \`${table}\` ORDER BY rowid`).toArray()]));
      });
    const timesApplied = (name: string) =>
      inStoreAsItIs(name, (sql) => sql.exec('SELECT COUNT(*) AS n FROM account_changes WHERE name = ?', ADDITIONS).one().n);

    it('adds the table empty, reads no additions in its Workspace, and changes nothing the second time it is opened', async () => {
      const name = 'aged-store-before-additions';
      await agedTo(name, justBefore(ADDITIONS));
      await fillWithWhatIsAlreadyThere(name);
      const before = await everyRowIn(name);
      expect(before).not.toHaveProperty('item_additions');

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await everyRowIn(name);
      expect(after.item_additions).toEqual([]);
      // Left out: the change ledger, the Agent every open marks retired
      // whatever change it applies (`retire-agents.ts`),
      // and the table a later change adds empty on the same open
      // (`0100-item-conversations`), and the address table
      // `0149-drop-account-email-address` drops on the same open.
      const {
        item_additions: _added,
        item_conversations: _later,
        account_changes: changesAfter,
        agents: _a,
        remembered_sentences: _r,
        ...keptAfter
      } = after;
      const { account_changes: changesBefore, agents: _b, remembered_sentences: _s, account_email_address: _dropped, ...keptBefore } = before;
      expect(withoutPanelsAsItems(keptAfter)).toEqual(withTheStartAdded(keptBefore));
      expect(changesAfter!.slice(0, changesBefore!.length)).toEqual(changesBefore);
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot).toMatchObject({ status: 'ok', value: { additions: [] } });

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await timesApplied(name)).toBe(1);
      expect(await everyRowIn(name)).toEqual(after);
    });
  });
});

/**
 * "A Gmail starred conversation is one Item whose status follows who wrote
 * last" (issue 1705): an account from before it gains an empty table, every
 * row it already held stays as it was - an Item a star brought in one email at
 * a time among them - and its Items read following no conversation.
 */
describe('Capture', () => {
  describe('an account already in use reads its Items following no conversation, and keeps everything it held', () => {
    const CONVERSATIONS = '0100-item-conversations';
    const everyRowIn = (name: string) =>
      inStoreAsItIs(name, (sql) => {
        const tables = sql
          .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
          .toArray()
          .map((row) => row.name);
        return Object.fromEntries(tables.map((table) => [table, sql.exec(`SELECT * FROM \`${table}\` ORDER BY rowid`).toArray()]));
      });
    const timesApplied = (name: string) =>
      inStoreAsItIs(name, (sql) => sql.exec('SELECT COUNT(*) AS n FROM account_changes WHERE name = ?', CONVERSATIONS).one().n);

    it('adds the table empty, reads no conversation in its Workspace, and changes nothing the second time it is opened', async () => {
      const name = 'aged-store-before-conversations';
      await agedTo(name, justBefore(CONVERSATIONS));
      await fillWithWhatIsAlreadyThere(name);
      const before = await everyRowIn(name);
      expect(before).not.toHaveProperty('item_conversations');

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await everyRowIn(name);
      expect(after.item_conversations).toEqual([]);
      // Left out: the change ledger, the Agent every open marks retired
      // whatever change it applies (`retire-agents.ts`), and the address table
      // `0149-drop-account-email-address` drops on the same open.
      const { item_conversations: _added, account_changes: changesAfter, agents: _a, remembered_sentences: _r, ...keptAfter } = after;
      const { account_changes: changesBefore, agents: _b, remembered_sentences: _s, account_email_address: _dropped, ...keptBefore } = before;
      expect(withoutPanelsAsItems(keptAfter)).toEqual(withTheStartAdded(keptBefore));
      expect(changesAfter!.slice(0, changesBefore!.length)).toEqual(changesBefore);
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot).toMatchObject({ status: 'ok', value: { conversations: [] } });

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await timesApplied(name)).toBe(1);
      expect(await everyRowIn(name)).toEqual(after);
    });
  });
});

/**
 * "Mail follow-up: a Claude draft looks like any other and cannot be redone…"
 * (issue 1732): an account from before it gains the fingerprint column on every
 * followed conversation, every row it held unchanged, and every draft it waits
 * on reading as yours - so none made before it is ever rewritten.
 */
describe('Triage', () => {
  describe('an account already in use reads every draft it waits on as yours, and keeps everything it held', () => {
    const DIGEST = '0104-item-conversations-claude-draft-digest';
    const everyRowIn = (name: string) =>
      inStoreAsItIs(name, (sql) => {
        const tables = sql
          .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
          .toArray()
          .map((row) => row.name);
        return Object.fromEntries(tables.map((table) => [table, sql.exec(`SELECT * FROM \`${table}\` ORDER BY rowid`).toArray()]));
      });
    const timesApplied = (name: string) =>
      inStoreAsItIs(name, (sql) => sql.exec('SELECT COUNT(*) AS n FROM account_changes WHERE name = ?', DIGEST).one().n);

    it('adds the column empty to every conversation, reads no draft as Claude’s, and changes nothing the second time it is opened', async () => {
      const name = 'aged-store-before-claude-draft-digest';
      await agedTo(name, justBefore(DIGEST));
      await fillWithWhatIsAlreadyThere(name);
      // A draft Reply… made before it, still waited on.
      await inStoreAsItIs(name, (sql) =>
        sql.exec(
          "UPDATE item_conversations SET draft_id = 'r-before', draft_link = 'https://mail.google.com/mail/#drafts', status_before_draft = ?",
          JSON.stringify({ startedAt: null, waitingSince: null, opened: false }),
        ),
      );
      const before = await everyRowIn(name);
      expect(before.item_conversations).toHaveLength(1);
      expect(before.item_conversations![0]).not.toHaveProperty('claude_draft_digest');

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await everyRowIn(name);
      // Every row as it was, with the new column null; the change ledger, the
      // Agent every open marks retired (`retire-agents.ts`) and the address
      // table `0149-drop-account-email-address` drops on the same open aside.
      const { account_changes: changesAfter, agents: _a, remembered_sentences: _r, ...keptAfter } = after;
      const { account_changes: changesBefore, agents: _b, remembered_sentences: _s, account_email_address: _dropped, ...keptBefore } = before;
      expect(withoutPanelsAsItems(keptAfter)).toEqual({
        ...withFilingsUnstamped(withoutTheOldRecurringItems(keptBefore)),
        item_conversations: keptBefore.item_conversations!.map((row) => ({ ...(row as object), claude_draft_digest: null })),
        connector_accounts: keptBefore.connector_accounts!.map((row) => ({ ...(row as object), granted: null, own_alias: null })),
        account_follow_ups: keptBefore.account_follow_ups!.map((row) => ({ ...(row as object), reply_days: null })),
      });
      expect(changesAfter!.slice(0, changesBefore!.length)).toEqual(changesBefore);
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot).toMatchObject({ status: 'ok', value: { conversations: [expect.objectContaining({ conversationId: 'thread-before', draftStarted: true })] } });
      expect(snapshot).toMatchObject({ value: { conversations: [expect.not.objectContaining({ claudeDrafted: expect.anything() })] } });

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await timesApplied(name)).toBe(1);
      expect(await everyRowIn(name)).toEqual(after);
    });
  });
});
describe('Panels', () => {
  describe('an account already in use gains when each filing landed, every existing filing left without one', () => {
    const FILED_AT = '0105-panel-items-filed-at';
    const filingsAndIndexesIn = (name: string) =>
      inStoreAsItIs(name, (sql) => ({
        filings: sql.exec('SELECT * FROM panel_items ORDER BY panel_id, item_id').toArray(),
        indexes: sql
          .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'panel_items' ORDER BY name")
          .toArray()
          .map((row) => row.name),
        applied: sql.exec('SELECT COUNT(*) AS n FROM account_changes WHERE name = ?', FILED_AT).one().n,
      }));

    it('adds the column and its index, leaves every filing unstamped, and changes nothing the second time it is opened', async () => {
      const name = 'aged-store-before-panel-items-filed-at';
      await agedTo(name, justBefore(FILED_AT));
      await fillWithWhatIsAlreadyThere(name);
      // A filing from before it: nothing in `rowsFor` makes one.
      await inStoreAsItIs(name, (sql) =>
        sql.exec(
          `INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at)
           VALUES (?, 'pn-before', 'it-before', 0, ?)`,
          name,
          AT,
        ),
      );

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const once = await filingsAndIndexesIn(name);
      expect(once.indexes).toContain('panel_items_tenant_filed');
      expect(once.filings).toContainEqual(
        expect.objectContaining({ panel_id: 'pn-before', item_id: 'it-before', created_at: AT, filed_at: null }),
      );
      expect(once.filings.filter((row) => row.filed_at !== null)).toEqual([]);
      expect(once.applied).toBe(1);

      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await filingsAndIndexesIn(name)).toEqual(once);
    });
  });
});

/**
 * `0107-connector-accounts-own-alias` ("Outlook capture: a mail you Cc to your
 * Cockpit alias arrives To do…", issue 1760) meets connections from before it:
 * every one, an Outlook one among them, reads as holding no alias, which is how
 * each behaved before, and nothing else about it changes.
 */
describe('Connector management', () => {
  describe('adding the Cockpit alias loses nothing already stored', () => {
    const OWN_ALIAS = '0107-connector-accounts-own-alias';
    const connectionsIn = (name: string) =>
      inStoreAsItIs(name, (sql) => ({
        connections: sql.exec('SELECT * FROM connector_accounts ORDER BY id').toArray(),
        applied: sql.exec('SELECT COUNT(*) AS n FROM account_changes WHERE name = ?', OWN_ALIAS).one().n,
      }));

    it('reads every existing connection, an Outlook one among them, as holding no alias, and is skipped the second time it is opened', async () => {
      const name = 'aged-store-before-own-alias';
      await agedTo(name, justBefore(OWN_ALIAS));
      await fillWithWhatIsAlreadyThere(name);
      await inStoreAsItIs(name, (sql) =>
        sql.exec(
          `INSERT INTO connector_accounts
             (id, tenant_id, workspace_id, connector_id, external_account_key,
              display_name, encrypted_credential, credential_nonce, connected_at, updated_at, choice, due_in_days)
           VALUES ('cn-outlook-before', ?, 'ws-before', 'outlook', 'tenant:anna', 'Anna', 'c2VhbGVk', 'bm9uY2UtMTItYnl0', ?, ?, 'flag', 3)`,
          name,
          AT,
          AT,
        ),
      );
      const before = await connectionsIn(name);
      expect(before.connections[0]).not.toHaveProperty('own_alias');

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      const read = await storeNamed(name).sourceAccounts(name, 'ws-before');
      const once = await connectionsIn(name);

      expect(read.status === 'ok' ? read.value.map((one) => [one.connectorId, one.ownAlias]) : []).toEqual(
        expect.arrayContaining([['outlook', null]]),
      );
      expect(read.status === 'ok' ? read.value.every((one) => one.ownAlias === null) : false).toBe(true);
      expect(once.connections).toEqual(before.connections.map((row) => ({ ...row, own_alias: null })));
      expect(once.applied).toBe(1);

      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await connectionsIn(name)).toEqual(once);
    });
  });
});

describe('Panels', () => {
  /**
   * `0109-panels-become-items` ("Brainstorming: give every Panel an Item and
   * store filings as Item-in-Item relations", issue 1824), against a store
   * aged to just before it and holding every kind of Panel and filing it has
   * to meet. Its failure modes are its header's (changes.ts).
   */
  const PANELS_BECOME_ITEMS = '0109-panels-become-items';
  const BIG = 250;

  /** A store from just before Panels became Items, holding the Panels and filings each case reads. */
  async function storeOfPanels(name: string): Promise<void> {
    await agedTo(name, justBefore(PANELS_BECOME_ITEMS));
    await inStoreAsItIs(name, (sql) => {
      sql.exec(
        `INSERT INTO workspaces (id, tenant_id, name, folded_name, color, created_at) VALUES ('ws-a', ?, 'Novel', 'novel', '#6f62b5', ?)`,
        name,
        AT,
      );
      sql.exec(
        `INSERT INTO dashboards (id, tenant_id, workspace_id, name, folded_name, created_at, deleted_at)
         VALUES ('db-live', ?, 'ws-a', 'Book', 'book', ?, NULL), ('db-gone', ?, 'ws-a', 'Gone', 'gone', ?, ?)`,
        name,
        AT,
        name,
        AT,
        LATER,
      );
      const panel = (id: string, dashboard: string, title: string, extra: { kind?: string; filter?: string; deletedAt?: string } = {}) =>
        sql.exec(
          `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, kind, filter_conditions, created_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          name,
          dashboard,
          title,
          title.toLowerCase(),
          extra.kind ?? 'items',
          extra.filter ?? null,
          AT,
          extra.deletedAt ?? null,
        );
      panel('pn-people', 'db-live', 'People');
      panel('pn-acts', 'db-live', 'Acts');
      panel('pn-big', 'db-live', 'Big');
      panel('pn-due', 'db-live', 'Due', { filter: '{"conditions":[],"match":"all","groupBy":"none"}' });
      panel('pn-notes', 'db-live', 'Notes', { kind: 'text' });
      panel('pn-deleted', 'db-live', 'Deleted', { deletedAt: LATER });
      panel('pn-orphan', 'db-gone', 'Orphan');
      const item = (id: string, title: string, extra: { completedAt?: string; deletedAt?: string } = {}) =>
        sql.exec(
          `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at, completed_at, deleted_at)
           VALUES (?, ?, 'ws-a', 'internal', ?, 'to_process', 0, ?, ?, ?, ?)`,
          id,
          name,
          title,
          AT,
          AT,
          extra.completedAt ?? null,
          extra.deletedAt ?? null,
        );
      item('it-mentor', 'Mentor');
      item('it-hero', 'Hero', { completedAt: FINISHED_AT });
      item('it-villain', 'Villain');
      item('it-ferry', 'Book the ferry', { deletedAt: LATER });
      item('it-loose', 'Loose note');
      item('it-left-behind', 'On a deleted Panel');
      item('it-on-gone', 'On a deleted Dashboard');
      const file = (panelId: string, itemId: string, position: number) =>
        sql.exec(
          'INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, ?, ?, ?, ?)',
          name,
          panelId,
          itemId,
          position,
          AT,
        );
      // Out of the order they were made in, so a copy that kept the made order would show.
      file('pn-people', 'it-villain', 0);
      file('pn-people', 'it-mentor', 1);
      file('pn-people', 'it-hero', 2);
      file('pn-acts', 'it-mentor', 0);
      file('pn-acts', 'it-ferry', 1);
      // Filed by a person before Acts was last reordered, which `created_at` forgets and `filed_at` keeps.
      sql.exec("UPDATE panel_items SET filed_at = ? WHERE panel_id = 'pn-acts' AND item_id = 'it-mentor'", FILED);
      file('pn-deleted', 'it-left-behind', 0);
      file('pn-orphan', 'it-on-gone', 0);
      for (let n = 0; n < BIG; n += 1) {
        const id = `it-big-${String(n).padStart(3, '0')}`;
        item(id, `Scene ${n}`);
        file('pn-big', id, BIG - 1 - n);
      }
    });
  }

  /** Each of the fixture's Panels with the Item it became, if any. */
  const panelsAndTheirItems = (name: string) =>
    inStoreAsItIs(name, (sql) =>
      sql
        .exec<{ id: string; item_id: string | null; title: string | null; workspace_id: string | null; settled: number | null; source: string | null }>(
          `SELECT p.id, p.item_id, i.title, i.workspace_id, i.texts_settled_at IS NOT NULL AS settled, i.source
             FROM panels p LEFT JOIN items i ON i.id = p.item_id
            WHERE p.id LIKE 'pn-%' ORDER BY p.id`,
        )
        .toArray(),
    );

  /** What the Item one Panel became holds, in its order, with its two counts. */
  const heldBy = (name: string, panelId: string) =>
    inStoreAsItIs(name, (sql) => ({
      held: sql
        .exec<{ child_id: string }>(
          `SELECT c.child_id FROM item_children c JOIN panels p ON p.item_id = c.parent_id
            WHERE p.id = ? AND c.deleted_at IS NULL ORDER BY c.position, c.child_id`,
          panelId,
        )
        .toArray()
        .map((row) => row.child_id),
      counts: sql
        .exec<{ children_count: number; children_done: number }>(
          'SELECT i.children_count, i.children_done FROM items i JOIN panels p ON p.item_id = i.id WHERE p.id = ?',
          panelId,
        )
        .toArray()[0],
    }));

  const everyRowCount = (name: string) => inStoreAsItIs(name, rowCountsOf);
  const ledgerHas = (name: string) =>
    inStoreAsItIs(name, (sql) => sql.exec('SELECT name FROM account_changes WHERE name = ?', PANELS_BECOME_ITEMS).toArray().length === 1);

  /** The Workspace's Inbox as a person sees it, by title. */
  async function inboxOf(name: string): Promise<string[]> {
    const read = await storeNamed(name).snapshot(name, 'ws-a');
    if (read.status !== 'ok') throw new Error(JSON.stringify(read));
    const { items, filings, panels } = read.value;
    return itemsInTheInbox(items, filingsThatFile(filings, panels))
      .map((one) => one.title)
      .sort();
  }

  describe('every live Panel becomes an Item of its own, with its title and Workspace, and none of them reaches the Inbox', () => {
    it.each([
      { situation: 'a Panel of Items', panelId: 'pn-people', title: 'People' },
      { situation: 'a Filter panel', panelId: 'pn-due', title: 'Due' },
      { situation: 'a Panel of text', panelId: 'pn-notes', title: 'Notes' },
    ])('$situation has one, settled so Claude never rewrites it', async ({ panelId, title }) => {
      const name = `aged-store-panel-item-${panelId}`;
      await storeOfPanels(name);

      await applyChange(name, PANELS_BECOME_ITEMS);

      const found = (await panelsAndTheirItems(name)).find((row) => row.id === panelId);
      expect(found).toEqual({ id: panelId, item_id: panelId, title, workspace_id: 'ws-a', settled: 1, source: 'internal' });
    });

    it.each([
      { situation: 'a Panel on a deleted Dashboard', panelId: 'pn-orphan' },
      { situation: 'a deleted Panel', panelId: 'pn-deleted' },
    ])('$situation has none', async ({ panelId }) => {
      const name = `aged-store-panel-item-none-${panelId}`;
      await storeOfPanels(name);

      await applyChange(name, PANELS_BECOME_ITEMS);

      expect((await panelsAndTheirItems(name)).find((row) => row.id === panelId)?.item_id).toBeNull();
      expect(
        await inStoreAsItIs(name, (sql) => sql.exec('SELECT id FROM items WHERE id = ?', panelId).toArray()),
      ).toEqual([]);
    });

    it('leaves the Inbox holding the same Items as before', async () => {
      const name = 'aged-store-panel-item-inbox';
      await storeOfPanels(name);

      expect(await inboxOf(name)).toEqual(['Loose note', 'On a deleted Dashboard', 'On a deleted Panel']);
    });
  });

  describe('every Item already filed on a live Panel is held by that Panel’s Item, in the same order', () => {
    it.each([
      { situation: 'a Panel with three filings', panelId: 'pn-people', held: ['it-villain', 'it-mentor', 'it-hero'] },
      { situation: 'an Item on two Panels, held by the second as well', panelId: 'pn-acts', held: ['it-mentor', 'it-ferry'] },
      {
        situation: `a Panel with ${BIG} filings`,
        panelId: 'pn-big',
        held: Array.from({ length: BIG }, (_, n) => `it-big-${String(BIG - 1 - n).padStart(3, '0')}`),
      },
    ])('$situation', async ({ panelId, held }) => {
      const name = `aged-store-panel-holds-${panelId}`;
      await storeOfPanels(name);

      await applyChange(name, PANELS_BECOME_ITEMS);

      expect((await heldBy(name, panelId)).held).toEqual(held);
    });

    it.each([
      { situation: 'a person filed it, from when they did', childId: 'it-mentor', heldFrom: FILED },
      { situation: 'nobody recorded filing it, from the Panel’s last reorder', childId: 'it-ferry', heldFrom: AT },
    ])('holds a filing where $situation', async ({ childId, heldFrom }) => {
      const name = `aged-store-panel-holds-from-${childId}`;
      await storeOfPanels(name);

      await applyChange(name, PANELS_BECOME_ITEMS);

      expect(
        await inStoreAsItIs(name, (sql) =>
          sql.exec("SELECT created_at FROM item_children WHERE parent_id = 'pn-acts' AND child_id = ?", childId).one(),
        ),
      ).toEqual({ created_at: heldFrom });
    });

    it('keeps a dismissed Item dismissed while it is held', async () => {
      const name = 'aged-store-panel-holds-dismissed';
      await storeOfPanels(name);

      await applyChange(name, PANELS_BECOME_ITEMS);

      expect(
        await inStoreAsItIs(name, (sql) => sql.exec("SELECT deleted_at FROM items WHERE id = 'it-ferry'").one()),
      ).toEqual({ deleted_at: LATER });
      expect((await heldBy(name, 'pn-acts')).held).toContain('it-ferry');
    });

    it.each([
      { situation: 'three held, one of them done', panelId: 'pn-people', counts: { children_count: 3, children_done: 1 } },
      { situation: 'two held, one of them dismissed', panelId: 'pn-acts', counts: { children_count: 1, children_done: 0 } },
    ])('counts what it holds and how many are done: $situation', async ({ panelId, counts }) => {
      const name = `aged-store-panel-counts-${panelId}`;
      await storeOfPanels(name);

      await applyChange(name, PANELS_BECOME_ITEMS);

      expect((await heldBy(name, panelId)).counts).toEqual(counts);
    });
  });

  describe('turning Panels into Items changes nothing the second time, and nothing when it stops halfway', () => {
    it('adds no row when it runs a second time', async () => {
      const name = 'aged-store-panel-items-twice';
      await storeOfPanels(name);
      await applyChange(name, PANELS_BECOME_ITEMS);
      const once = await everyRowCount(name);
      const children = await inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM item_children ORDER BY parent_id, child_id').toArray());

      // As the switch's copy step will carry the same statements again (issue 1825).
      await inStoreAsItIs(name, (sql) => {
        for (const statement of accountChanges(name).find((change) => change.name === PANELS_BECOME_ITEMS)!.statements) {
          runStep(sql, statement);
        }
      });

      expect(await everyRowCount(name)).toEqual(once);
      expect(await inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM item_children ORDER BY parent_id, child_id').toArray())).toEqual(children);
    });

    it('leaves the store as it was when it fails before it commits, and runs whole on the next request', async () => {
      // Its last statement counts what each Panel's Item holds, after every
      // other row is written; refusing that is the one way in from outside.
      const name = 'aged-store-panel-items-fails-partway';
      await storeOfPanels(name);
      await inStoreAsItIs(name, (sql) =>
        sql.exec("CREATE TRIGGER in_the_way BEFORE UPDATE OF children_count ON items BEGIN SELECT RAISE(ABORT, 'in the way'); END"),
      );
      const before = await everyRowCount(name);

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain(PANELS_BECOME_ITEMS);
      expect(await everyRowCount(name)).toEqual(before);
      expect(await ledgerHas(name)).toBe(false);

      await inStoreAsItIs(name, (sql) => sql.exec('DROP TRIGGER in_the_way'));

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await ledgerHas(name)).toBe(true);
    });

    it('fails loudly, writing nothing, on a filing whose Panel row is missing', async () => {
      const name = 'aged-store-panel-items-missing-panel';
      await storeOfPanels(name);
      await inStoreAsItIs(name, (sql) => {
        // The one way such a row can exist: written while the store's links were not held.
        sql.exec('PRAGMA foreign_keys = OFF');
        sql.exec(
          "INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, 'pn-missing', 'it-loose', 0, ?)",
          name,
          AT,
        );
      });
      const before = await everyRowCount(name);

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain(PANELS_BECOME_ITEMS);
      expect(await everyRowCount(name)).toEqual(before);
      expect(await ledgerHas(name)).toBe(false);
    });
  });
  /**
   * `0110-filings-copied-again`, the switch's copy step ("Brainstorming: an
   * Item can't hold other Items", issue 1825): a store `0109` had already
   * reached, where an older Worker then went on writing `panel_items` alone.
   */
  describe('the switch brings over what an older release filed on its own, once', () => {
    const COPIED_AGAIN = '0110-filings-copied-again';

    /** The Panels store after `0109`, then everything an older Worker could write there alone. */
    async function writtenByAnOlderRelease(name: string): Promise<void> {
      await storeOfPanels(name);
      await applyChange(name, PANELS_BECOME_ITEMS);
      await inStoreAsItIs(name, (sql) => {
        const at = '2026-08-13T10:00:00.000Z';
        // Filed: on Acts, at its foot.
        sql.exec("INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at, filed_at) VALUES (?, 'pn-acts', 'it-loose', 5, ?, ?)", name, at, at);
        // Unfiled: Villain off People.
        sql.exec("DELETE FROM panel_items WHERE panel_id = 'pn-people' AND item_id = 'it-villain'");
        // Reordered: Hero above Mentor on People.
        sql.exec("UPDATE panel_items SET position = 0 WHERE panel_id = 'pn-people' AND item_id = 'it-hero'");
        // Filed again after this release took it off: Mentor off Acts in both tables, then back on in one.
        sql.exec("UPDATE item_children SET deleted_at = ? WHERE parent_id = 'pn-acts' AND child_id = 'it-mentor'", at);
        // Made: a Panel with no Item, holding a Scene.
        sql.exec(
          "INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, kind, created_at) VALUES ('pn-made', ?, 'db-live', 'Made', 'made', 'items', ?)",
          name,
          at,
        );
        sql.exec("INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, 'pn-made', 'it-big-000', 0, ?)", name, at);
        // Renamed, deleted and finished alone.
        sql.exec("UPDATE panels SET name = 'Cast', folded_name = 'cast' WHERE id = 'pn-big'");
        sql.exec("UPDATE panels SET deleted_at = ? WHERE id = 'pn-due'", at);
        sql.exec("UPDATE items SET completed_at = ? WHERE id = 'it-mentor'", at);
      });
    }

    it.each([
      { situation: 'a filing it made', panelId: 'pn-acts', held: ['it-mentor', 'it-ferry', 'it-loose'] },
      { situation: 'a filing it took away, and an order it changed', panelId: 'pn-people', held: ['it-hero', 'it-mentor'] },
      { situation: 'a Panel it made', panelId: 'pn-made', held: ['it-big-000'] },
    ])('holds what the Panel holds: $situation', async ({ panelId, held }) => {
      const name = `aged-store-copied-again-${panelId}`;
      await writtenByAnOlderRelease(name);

      await applyChange(name, COPIED_AGAIN);

      expect((await heldBy(name, panelId)).held).toEqual(held);
    });

    it('names, dismisses and counts each Panel’s Item as the Panel now stands', async () => {
      const name = 'aged-store-copied-again-panels';
      await writtenByAnOlderRelease(name);

      await applyChange(name, COPIED_AGAIN);

      const items = await inStoreAsItIs(name, (sql) =>
        sql
          .exec<{ id: string; title: string; dismissed: number }>(
            "SELECT id, title, deleted_at IS NOT NULL AS dismissed FROM items WHERE id IN ('pn-big', 'pn-due', 'pn-made') ORDER BY id",
          )
          .toArray(),
      );
      expect(items).toEqual([
        { id: 'pn-big', title: 'Cast', dismissed: 0 },
        { id: 'pn-due', title: 'Due', dismissed: 1 },
        { id: 'pn-made', title: 'Made', dismissed: 0 },
      ]);
      expect((await heldBy(name, 'pn-people')).counts).toEqual({ children_count: 2, children_done: 2 });
      expect(await inboxOf(name)).toContain('Villain');
    });

    it('adds and changes nothing when it runs a second time', async () => {
      const name = 'aged-store-copied-again-twice';
      await writtenByAnOlderRelease(name);
      await applyChange(name, COPIED_AGAIN);
      const rows = (sql: SqlStorage) => ({
        counts: rowCountsOf(sql),
        held: sql.exec('SELECT * FROM item_children ORDER BY parent_id, child_id').toArray(),
        items: sql.exec('SELECT * FROM items ORDER BY id').toArray(),
      });
      const once = await inStoreAsItIs(name, rows);

      await inStoreAsItIs(name, (sql) => {
        for (const statement of accountChanges(name).find((change) => change.name === COPIED_AGAIN)!.statements) {
          runStep(sql, statement);
        }
      });

      expect(await inStoreAsItIs(name, rows)).toEqual(once);
    });
  });

  /**
   * `0117-panels-items-dismissed`, the contract of the Panels' own Items
   * ("Brainstorming: Panels still carry a hidden Item each", issue 1833,
   * release C), against a store aged to just before it: each Panel an Item as
   * releases 1 to S left it, the rows under it, and an Item holding an Item.
   * Its failure modes are its header's (changes.ts).
   */
  describe('a Panel’s own Item is dismissed and stops holding anything, and nothing else moves', () => {
    const DISMISSED = '0117-panels-items-dismissed';
    const KEPT = '2026-08-11T10:00:00.000Z';

    /** A store from just before the contract: live, deleted and orphaned Panels with their Items, and a real parent. */
    async function storeOfPanelItems(name: string): Promise<void> {
      await agedTo(name, justBefore(DISMISSED));
      await inStoreAsItIs(name, (sql) => {
        sql.exec(
          `INSERT INTO workspaces (id, tenant_id, name, folded_name, color, created_at) VALUES ('ws-a', ?, 'Novel', 'novel', '#6f62b5', ?)`,
          name,
          AT,
        );
        sql.exec(
          `INSERT INTO dashboards (id, tenant_id, workspace_id, name, folded_name, created_at, deleted_at)
           VALUES ('db-live', ?, 'ws-a', 'Book', 'book', ?, NULL), ('db-gone', ?, 'ws-a', 'Gone', 'gone', ?, ?)`,
          name,
          AT,
          name,
          AT,
          LATER,
        );
        const item = (id: string, title: string, extra: { completedAt?: string; deletedAt?: string; counts?: [number, number] } = {}) =>
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, workspace_decided, source, title, status, unseen, created_at, updated_at,
                                completed_at, deleted_at, children_count, children_done)
             VALUES (?, ?, 'ws-a', 1, 'internal', ?, 'to_process', 0, ?, ?, ?, ?, ?, ?)`,
            id,
            name,
            title,
            AT,
            extra.deletedAt ?? AT,
            extra.completedAt ?? null,
            extra.deletedAt ?? null,
            extra.counts?.[0] ?? 0,
            extra.counts?.[1] ?? 0,
          );
        const panel = (id: string, dashboard: string, title: string, deletedAt: string | null, itemId: string | null) =>
          sql.exec(
            `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, kind, created_at, deleted_at, item_id)
             VALUES (?, ?, ?, ?, ?, 'items', ?, ?, ?)`,
            id,
            name,
            dashboard,
            title,
            title.toLowerCase(),
            AT,
            deletedAt,
            itemId,
          );
        // Each Panel's Item, as releases 1 to S keep it: live for a live Panel, dismissed with a deleted one.
        item('pn-people', 'People', { counts: [3, 1] });
        item('pn-gone', 'Gone', { deletedAt: LATER, counts: [2, 0] });
        item('pn-orphan', 'Orphan', { deletedAt: LATER, counts: [1, 0] });
        panel('pn-people', 'db-live', 'People', null, 'pn-people');
        panel('pn-gone', 'db-live', 'Gone', LATER, 'pn-gone');
        panel('pn-orphan', 'db-gone', 'Orphan', null, 'pn-orphan');
        // Deleted before any Panel had an Item, so it never got one.
        panel('pn-none', 'db-live', 'Never', LATER, null);
        item('it-villain', 'Villain');
        item('it-mentor', 'Mentor');
        item('it-hero', 'Hero', { completedAt: FINISHED_AT });
        item('it-loose', 'Loose note');
        item('it-chapter', 'Chapter 3', { counts: [1, 0] });
        item('it-scene', 'Storm scene');
        item('it-old', 'Taken off long ago');
        const file = (panelId: string, itemId: string, position: number) =>
          sql.exec('INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, ?, ?, ?, ?)', name, panelId, itemId, position, AT);
        const hold = (parentId: string, childId: string, position: number, deletedAt: string | null = null) =>
          sql.exec(
            'INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)',
            name,
            parentId,
            childId,
            position,
            AT,
            deletedAt,
          );
        file('pn-people', 'it-villain', 0);
        file('pn-people', 'it-mentor', 1);
        file('pn-people', 'it-hero', 2);
        file('pn-gone', 'it-loose', 0);
        file('pn-orphan', 'it-scene', 0);
        hold('pn-people', 'it-villain', 0);
        hold('pn-people', 'it-mentor', 1);
        hold('pn-people', 'it-hero', 2);
        // Taken off People long ago: tombstoned already, and left as it was.
        hold('pn-people', 'it-old', 3, KEPT);
        hold('pn-gone', 'it-loose', 0);
        // Under a deleted Panel's Item with no filing beside it, which the switch's copy step left as it was.
        hold('pn-gone', 'it-scene', 1);
        hold('pn-orphan', 'it-scene', 0);
        // An Item holding an Item, which is no Panel's.
        hold('it-chapter', 'it-scene', 0);
      });
    }

    const rowsOf = (name: string) =>
      inStoreAsItIs(name, (sql) => ({
        counts: rowCountsOf(sql),
        items: sql.exec('SELECT * FROM items ORDER BY id').toArray(),
        held: sql.exec('SELECT * FROM item_children ORDER BY parent_id, child_id').toArray(),
        filings: sql.exec('SELECT * FROM panel_items ORDER BY panel_id, item_id').toArray(),
        panels: sql.exec('SELECT * FROM panels ORDER BY id').toArray(),
      }));
    const recorded = (name: string) =>
      inStoreAsItIs(name, (sql) => sql.exec('SELECT name FROM account_changes WHERE name = ?', DISMISSED).toArray().length);

    /** Each Item's dismissal and counts, by id. */
    const itemsOf = (name: string) =>
      inStoreAsItIs(name, (sql) =>
        Object.fromEntries(
          sql
            .exec<{ id: string; deleted_at: string | null; children_count: number; children_done: number }>(
              "SELECT id, deleted_at, children_count, children_done FROM items WHERE id LIKE 'pn-%' OR id LIKE 'it-%' ORDER BY id",
            )
            .toArray()
            .map(({ id, ...rest }) => [id, rest]),
        ),
      );
    const heldRows = (name: string) =>
      inStoreAsItIs(name, (sql) =>
        sql
          .exec<{ parent_id: string; child_id: string; deleted_at: string | null }>(
            "SELECT parent_id, child_id, deleted_at FROM item_children WHERE child_id LIKE 'it-%' ORDER BY parent_id, child_id",
          )
          .toArray(),
      );

    /** What the Workspace's read files on each Panel, in order, and what its Inbox holds, by title. */
    async function whatAPersonSees(name: string) {
      const read = await storeNamed(name).snapshot(name, 'ws-a');
      if (read.status !== 'ok') throw new Error(JSON.stringify(read));
      const { items, filings, panels } = read.value;
      // The rows of Items held by Items, which the store's read carries beside the rest.
      const children = (read.value as unknown as { children?: Parameters<typeof itemsInTheInbox>[2] }).children;
      const titleOf = (id: string) => items.find((one) => one.id === id)?.title ?? id;
      return {
        onPanels: Object.fromEntries(
          panels.map((one) => [
            one.name,
            filings
              .filter((filing) => filing.panelId === one.id)
              .sort((a, b) => a.position - b.position)
              .map((filing) => titleOf(filing.itemId)),
          ]),
        ),
        inbox: itemsInTheInbox(items, filingsThatFile(filings, panels), children ?? [])
          .map((one) => one.title)
          .sort(),
      };
    }

    it('dismisses each Panel’s Item not yet dismissed, keeps the others’ dismissal, and leaves every other Item as it was', async () => {
      const name = 'aged-store-panels-items-dismissed';
      await storeOfPanelItems(name);
      const before = await itemsOf(name);

      await applyChange(name, DISMISSED);

      const after = await itemsOf(name);
      // As of its own last write, so the same store comes out the same wherever it runs.
      expect(after['pn-people']).toEqual({ deleted_at: AT, children_count: 0, children_done: 0 });
      expect(after['pn-gone']).toEqual({ deleted_at: LATER, children_count: 0, children_done: 0 });
      expect(after['pn-orphan']).toEqual({ deleted_at: LATER, children_count: 0, children_done: 0 });
      const { 'pn-people': _p, 'pn-gone': _g, 'pn-orphan': _o, ...others } = after;
      const { 'pn-people': _pb, 'pn-gone': _gb, 'pn-orphan': _ob, ...othersBefore } = before;
      expect(others).toEqual(othersBefore);
    });

    it('tombstones every row under a Panel’s Item, keeps one tombstoned already as it was, and leaves an Item’s own children held', async () => {
      const name = 'aged-store-panels-items-rows';
      await storeOfPanelItems(name);

      await applyChange(name, DISMISSED);

      expect(await heldRows(name)).toEqual([
        { parent_id: 'it-chapter', child_id: 'it-scene', deleted_at: null },
        { parent_id: 'pn-gone', child_id: 'it-loose', deleted_at: LATER },
        { parent_id: 'pn-gone', child_id: 'it-scene', deleted_at: LATER },
        { parent_id: 'pn-orphan', child_id: 'it-scene', deleted_at: LATER },
        { parent_id: 'pn-people', child_id: 'it-hero', deleted_at: AT },
        { parent_id: 'pn-people', child_id: 'it-mentor', deleted_at: AT },
        { parent_id: 'pn-people', child_id: 'it-old', deleted_at: KEPT },
        { parent_id: 'pn-people', child_id: 'it-villain', deleted_at: AT },
      ]);
      expect((await itemsOf(name))['it-chapter']).toEqual({ deleted_at: null, children_count: 1, children_done: 0 });
    });

    it('deletes no row and leaves every filing and Panel as it was, and a person sees them as before once the account is up to date', async () => {
      const name = 'aged-store-panels-items-kept';
      await storeOfPanelItems(name);
      const before = await rowsOf(name);

      await applyChange(name, DISMISSED);

      const after = await rowsOf(name);
      // Without the empty table and null column `0119-stage-lists`, applied on the same open, adds.
      const { stage_lists: _lists, ...counts } = after.counts;
      expect({ ...counts, account_changes: 0 }).toEqual({ ...before.counts, account_changes: 0 });
      expect(after.filings).toEqual(before.filings);
      expect(after.panels.map(({ stage_list_id: _list, view: _view, ...panel }) => panel)).toEqual(before.panels);
      expect(await whatAPersonSees(name)).toEqual({
        // Hero, finished long before the day the read keeps, is filed there as well.
        onPanels: { People: ['Villain', 'Mentor'] },
        inbox: ['Chapter 3', 'Loose note', 'Taken off long ago'],
      });
    });

    it('changes nothing when it runs a second time', async () => {
      const name = 'aged-store-panels-items-twice';
      await storeOfPanelItems(name);
      await applyChange(name, DISMISSED);
      const once = await rowsOf(name);

      await inStoreAsItIs(name, (sql) => {
        for (const statement of accountChanges(name).find((change) => change.name === DISMISSED)!.statements) {
          runStep(sql, statement);
        }
      });

      expect(await rowsOf(name)).toEqual(once);
    });

    it('leaves the account exactly as it was and records nothing when it fails before it commits, and runs whole on the next request', async () => {
      // Its third statement tombstones the rows, after the Items are dismissed; refusing it is the one way in from outside.
      const name = 'aged-store-panels-items-fails-partway';
      await storeOfPanelItems(name);
      await inStoreAsItIs(name, (sql) =>
        sql.exec("CREATE TRIGGER in_the_way BEFORE UPDATE OF deleted_at ON item_children BEGIN SELECT RAISE(ABORT, 'in the way'); END"),
      );
      const before = await rowsOf(name);

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain(DISMISSED);
      expect(await rowsOf(name)).toEqual(before);
      expect(await recorded(name)).toBe(0);

      await inStoreAsItIs(name, (sql) => sql.exec('DROP TRIGGER in_the_way'));

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await recorded(name)).toBe(1);
    });

    it('fails loudly, changing and recording nothing, on an Item held by a live Panel’s Item but not filed on the Panel', async () => {
      const name = 'aged-store-panels-items-unfiled-row';
      await storeOfPanelItems(name);
      await inStoreAsItIs(name, (sql) =>
        sql.exec(
          "INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at) VALUES (?, 'pn-people', 'it-loose', 4, ?)",
          name,
          AT,
        ),
      );
      const before = await rowsOf(name);

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain(DISMISSED);
      expect(await rowsOf(name)).toEqual(before);
      expect(await recorded(name)).toBe(0);
    });
  });

  /**
   * `0118-panels-items-deleted`, release D of "Brainstorming: Panels still
   * carry a hidden Item each" (issue 1833), against a store aged to just before
   * it and filled as every update's is: the fixture's Item every table names
   * (`it-before`) made a Panel's live Item, as a release promoted back to S
   * gives one, beside a Panel's dismissed Item as release C left it, and real
   * Items holding, filed, linked and carded. Its failure modes are its header's
   * (changes.ts).
   */
  describe('the Panels’ own Items are deleted with every row naming them, and nothing else moves', () => {
    const DELETED = '0118-panels-items-deleted';

    /** A store from just before release D, holding the Panels' Items in every table that points at an Item. */
    async function storeOfPanelItemsToDelete(name: string): Promise<void> {
      await agedTo(name, justBefore(DELETED));
      await fillWithWhatIsAlreadyThere(name);
      await inStoreAsItIs(name, (sql) => {
        const item = (id: string, title: string, deletedAt: string | null = null) =>
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, workspace_decided, source, title, status, unseen, created_at, updated_at, deleted_at)
             VALUES (?, ?, 'ws-before', 1, 'internal', ?, 'to_process', 0, ?, ?, ?)`,
            id,
            name,
            title,
            AT,
            AT,
            deletedAt,
          );
        const hold = (parentId: string, childId: string, deletedAt: string | null = null) =>
          sql.exec(
            'INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at, deleted_at) VALUES (?, ?, ?, 0, ?, ?)',
            name,
            parentId,
            childId,
            AT,
            deletedAt,
          );
        const file = (panelId: string, itemId: string) =>
          sql.exec('INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, ?, ?, 0, ?)', name, panelId, itemId, AT);
        // Live, and named by a row in every table `rowsFor` fills.
        sql.exec("UPDATE panels SET item_id = 'it-before' WHERE id = 'pn-wrapped'");
        // Dismissed with the rows under it tombstoned, as `0117-panels-items-dismissed` leaves one; its id is its Panel's.
        sql.exec(
          "INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, created_at, item_id) VALUES ('pn-people', ?, 'db-before', 'People', 'people', ?, 'pn-people')",
          name,
          AT,
        );
        item('pn-people', 'People', AT);
        item('it-chapter', 'Chapter 3');
        item('it-scene', 'Storm scene');
        item('it-mentor', 'Mentor');
        item('it-loose', 'Loose note');
        file('pn-people', 'it-mentor');
        hold('pn-people', 'it-mentor', AT);
        hold('it-chapter', 'it-scene');
        file('pn-before', 'it-chapter');
        // The tables `rowsFor` leaves empty, a row each for a Panel's Item and for a real one.
        file('pn-people', 'it-before');
        hold('it-chapter', 'pn-people', AT);
        for (const [n, itemId] of ['it-before', 'it-chapter'].entries()) {
          sql.exec(
            `INSERT INTO attachments (id, tenant_id, item_id, r2_key, filename, size, content_type, created_at)
             VALUES (?, ?, ?, ?, 'a.png', 1, 'image/png', ?)`,
            `at-${n}`,
            name,
            itemId,
            `${name}/at-${n}`,
            AT,
          );
          sql.exec(
            `INSERT INTO text_corrections (item_id, tenant_id, captured_message, proposed_title, settled_title, recorded_at, updated_at)
             VALUES (?, ?, 'boiler', 'Boiler', 'Fix the boiler', ?, ?)`,
            itemId,
            name,
            AT,
            AT,
          );
          sql.exec(
            `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at)
             VALUES (?, ?, 'ws-before', ?, 'ag-before', 'working', ?)`,
            `run-${n}`,
            name,
            itemId,
            AT,
          );
          sql.exec('INSERT INTO agent_run_activity (run_id, tenant_id, waiting, reported_at) VALUES (?, ?, 0, ?)', `run-${n}`, name, AT);
        }
        sql.exec(
          `INSERT INTO item_links (id, tenant_id, workspace_id, from_item_id, to_item_id, kind_id, label, created_at)
           VALUES ('ln-real', ?, 'ws-before', 'it-chapter', 'it-scene', 'lk-before', NULL, ?)`,
          name,
          AT,
        );
        sql.exec(
          `INSERT INTO item_links (id, tenant_id, workspace_id, from_item_id, to_item_id, kind_id, label, created_at)
           VALUES ('ln-to-theirs', ?, 'ws-before', 'it-chapter', 'pn-people', 'lk-before', NULL, ?)`,
          name,
          AT,
        );
        // The pair's other half a Panel's Item, the smaller id first as the CHECK asks.
        sql.exec(
          "INSERT INTO item_duplicates (tenant_id, item_id, other_item_id, how_alike, found_at) VALUES (?, 'it-chapter', 'pn-people', 0.9, ?)",
          name,
          AT,
        );
        sql.exec("INSERT INTO duplicate_settlements (tenant_id, item_id, other_item_id, settled_at) VALUES (?, 'it-chapter', 'pn-people', ?)", name, AT);
        sql.exec(
          `INSERT INTO pulled_links (tenant_id, workspace_id, connector_id, external_account_key, source_id, item_id, linked_at)
           VALUES (?, 'ws-before', 'teams', 'a-tenant:somebody', 'source-theirs', 'pn-people', ?)`,
          name,
          AT,
        );
        sql.exec(
          `INSERT INTO board_cards (id, tenant_id, dashboard_id, item_id, box_id, x, y, created_at)
           VALUES ('cd-real', ?, 'db-before', 'it-chapter', 'bx-before', 0, 0, ?)`,
          name,
          AT,
        );
      });
    }

    /**
     * The Items the Panels were given and the Runs on them, read before the change: the fixture's two, and the
     * dismissed Items of the first Workspace's and the guide's Panels, which every account carries from `0109`.
     */
    const theirsIn = (name: string) =>
      inStoreAsItIs(name, (sql) => {
        const items = sql
          .exec<{ item_id: string }>('SELECT item_id FROM panels WHERE item_id IS NOT NULL ORDER BY item_id')
          .toArray()
          .map((row) => row.item_id);
        const runs = sql
          .exec<{ id: string }>(`SELECT id FROM agent_runs WHERE item_id IN (${items.map(() => '?').join(', ')})`, ...items)
          .toArray()
          .map((row) => row.id);
        return { items, runs };
      });
    type Theirs = Awaited<ReturnType<typeof theirsIn>>;

    /** Every column of every table that points at an Item, as the store holds them. */
    const pointingAtItems = (sql: SqlStorage) =>
      sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .toArray()
        .flatMap(({ name: table }) =>
          sql
            .exec<{ table: string; from: string }>(`PRAGMA foreign_key_list(${table})`)
            .toArray()
            .filter((link) => link.table === 'items')
            .map((link) => ({ table, column: link.from })),
        );

    /** How many rows name one of the Panels' Items, keyed `table.column`: every table pointing at an Item, the Items, and their Runs' activity. */
    const naming = (name: string, { items, runs }: Theirs) =>
      inStoreAsItIs(name, (sql) => {
        const count = (table: string, column: string, ids: readonly string[]) =>
          sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE ${column} IN (${ids.map(() => '?').join(', ')})`, ...ids).one().n;
        const counts: Record<string, number> = {};
        for (const { table, column } of pointingAtItems(sql)) counts[`${table}.${column}`] = count(table, column, items);
        counts['items.id'] = count('items', 'id', items);
        counts['agent_run_activity.run_id'] = count('agent_run_activity', 'run_id', runs);
        return counts;
      });

    /** Every row of the store naming none of the Panels' Items, with `panels.item_id` left out. */
    const everythingElse = (name: string, { items, runs }: Theirs) =>
      inStoreAsItIs(name, (sql) => {
        const links = pointingAtItems(sql);
        const theirs = (table: string, row: Record<string, SqlStorageValue>) =>
          links.some((link) => link.table === table && items.includes(row[link.column] as string)) ||
          (table === 'items' && items.includes(row.id as string)) ||
          (table === 'agent_run_activity' && runs.includes(row.run_id as string));
        const tables = sql
          .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'account_changes' ORDER BY name")
          .toArray()
          .map((row) => row.name);
        return Object.fromEntries(
          tables.map((table) => [
            table,
            sql
              .exec<Record<string, SqlStorageValue>>(`SELECT * FROM ${table} ORDER BY rowid`)
              .toArray()
              .filter((row) => !theirs(table, row))
              .map((row) => {
                if (table !== 'panels') return row;
                const { item_id: _itemId, ...rest } = row;
                return rest;
              }),
          ]),
        );
      });

    const shapeOfPanels = (name: string) =>
      inStoreAsItIs(name, (sql) => ({
        columns: columnsOf(sql, 'panels'),
        indexes: sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'panels'").toArray().map((row) => row.name),
      }));
    const recorded = (name: string) =>
      inStoreAsItIs(name, (sql) => sql.exec('SELECT name FROM account_changes WHERE name = ?', DELETED).toArray().length);

    it('holds a row naming a Panel’s Item in every table that points at an Item, before it runs', async () => {
      const name = 'aged-store-panels-items-deleted-fixture';
      await storeOfPanelItemsToDelete(name);
      const theirs = await theirsIn(name);

      expect(theirs.items).toEqual(expect.arrayContaining(['it-before', 'pn-people']));
      expect(Object.entries(await naming(name, theirs)).filter(([, n]) => n === 0)).toEqual([]);
    });

    it('deletes the dismissed and the live Items a Panel was given, and every row naming either', async () => {
      const name = 'aged-store-panels-items-deleted';
      await storeOfPanelItemsToDelete(name);
      const theirs = await theirsIn(name);
      const before = await naming(name, theirs);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      // Every column that named one, and the ones a later change adds (`filing_decisions`, `0133-filing-decisions`), which hold nothing.
      const after = await naming(name, theirs);
      expect(Object.keys(after)).toEqual(expect.arrayContaining(Object.keys(before)));
      expect(after).toEqual(Object.fromEntries(Object.keys(after).map((key) => [key, 0])));
    });

    it('leaves every real Item and every row of theirs as it was', async () => {
      const name = 'aged-store-panels-items-deleted-kept';
      await storeOfPanelItemsToDelete(name);
      const theirs = await theirsIn(name);
      const before = await everythingElse(name, theirs);

      // Alone, since opening the account also runs what an open does besides.
      await applyChange(name, DELETED);

      expect(await everythingElse(name, theirs)).toEqual(before);
      expect(before.items!.map((row) => row.id)).toEqual(expect.arrayContaining(['it-chapter', 'it-scene', 'it-mentor', 'it-loose', 'it-done-before']));
      expect(before.item_children).toContainEqual(expect.objectContaining({ parent_id: 'it-chapter', child_id: 'it-scene', deleted_at: null }));
    });

    it('counts a real Item that held a live one as holding nothing more', async () => {
      const name = 'aged-store-panels-items-deleted-recount';
      await storeOfPanelItemsToDelete(name);
      // `rowsFor` has it hold the fixture's Item, live, which is now a Panel's.
      await inStoreAsItIs(name, (sql) => sql.exec("UPDATE items SET children_count = 1 WHERE id = 'it-done-before'"));

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(
        await inStoreAsItIs(name, (sql) => sql.exec("SELECT children_count, children_done FROM items WHERE id = 'it-done-before'").one()),
      ).toEqual({ children_count: 0, children_done: 0 });
    });

    it('drops `panels.item_id` and its index', async () => {
      const name = 'aged-store-panels-items-deleted-column';
      await storeOfPanelItemsToDelete(name);
      const before = await shapeOfPanels(name);
      expect(before.columns).toContain('item_id');
      expect(before.indexes).toContain('panels_item');

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await shapeOfPanels(name);
      // With the columns `0119-stage-lists`, `0121-panel-view` and `0126-panel-new-sections-at`, applied on the same open, add.
      expect(after.columns).toEqual([...before.columns.filter((column) => column !== 'item_id'), 'stage_list_id', 'view', 'new_sections_at', 'show_categories', 'card_size', 'deleted_place', 'grouped_by']);
      expect(after.indexes).toEqual(before.indexes.filter((index) => index !== 'panels_item'));
    });

    it('changes nothing and fails nothing when the account is opened again', async () => {
      const name = 'aged-store-panels-items-deleted-twice';
      await storeOfPanelItemsToDelete(name);
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      const once = await inStoreAsItIs(name, (sql) => ({ counts: rowCountsOf(sql), panels: columnsOf(sql, 'panels') }));

      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      expect(await inStoreAsItIs(name, (sql) => ({ counts: rowCountsOf(sql), panels: columnsOf(sql, 'panels') }))).toEqual(once);
      expect(await recorded(name)).toBe(1);
    });

    it('leaves the account exactly as it was and records nothing when it fails before it commits, and runs whole on the next request', async () => {
      // The Items go after every row naming them, and refusing that is the one way in from outside.
      const name = 'aged-store-panels-items-deleted-fails-partway';
      await storeOfPanelItemsToDelete(name);
      await inStoreAsItIs(name, (sql) => sql.exec("CREATE TRIGGER in_the_way BEFORE DELETE ON items BEGIN SELECT RAISE(ABORT, 'in the way'); END"));
      const everything = (sql: SqlStorage) =>
        Object.fromEntries(
          sql
            .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
            .toArray()
            .map(({ name: table }) => [table, sql.exec(`SELECT * FROM ${table} ORDER BY rowid`).toArray()]),
        );
      const before = await inStoreAsItIs(name, everything);

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain(DELETED);
      expect(await inStoreAsItIs(name, everything)).toEqual(before);
      expect(await recorded(name)).toBe(0);

      await inStoreAsItIs(name, (sql) => sql.exec('DROP TRIGGER in_the_way'));

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await recorded(name)).toBe(1);
      expect(await inStoreAsItIs(name, (sql) => sql.exec("SELECT id FROM items WHERE id IN ('it-before', 'pn-people')").toArray())).toEqual([]);
    });

    it('opens with every Panel, filing and Inbox Item a person had', async () => {
      const name = 'aged-store-panels-items-deleted-opens';
      await storeOfPanelItemsToDelete(name);

      const read = await storeNamed(name).snapshot(name, 'ws-before');
      if (read.status !== 'ok') throw new Error(JSON.stringify(read));

      const { items, filings, panels } = read.value;
      // The rows of Items held by Items, which the store's read carries beside the rest.
      const children = (read.value as unknown as { children?: { parentId: string; childId: string; position: number }[] }).children;
      const titleOf = (id: string) => items.find((one) => one.id === id)?.title ?? id;
      expect(
        Object.fromEntries(
          panels
            .filter((one) => ['pn-before', 'pn-people', 'pn-wrapped'].includes(one.id))
            .map((one) => [one.name, filings.filter((filing) => filing.panelId === one.id).map((filing) => titleOf(filing.itemId))]),
        ),
      ).toEqual({ Before: ['Chapter 3'], People: ['Mentor'], Wrapped: [] });
      expect(itemsInTheInbox(items, filingsThatFile(filings, panels), children ?? []).map((one) => one.title).sort()).toEqual(['Finished before the update', 'Loose note']);
      expect((children ?? []).map((row) => [row.parentId, row.childId])).toEqual([['it-chapter', 'it-scene']]);
    });
  });

  describe('an account from before Panels had Items comes up to date with none of their Items left and every filing where it was', () => {
    it('keeps no Item a Panel was given, nor the column naming one, and shows each Panel and the Inbox as before', async () => {
      const name = 'aged-store-panels-items-from-before';
      await storeOfPanels(name);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const left = await inStoreAsItIs(name, (sql) => ({
        items: sql.exec("SELECT id FROM items WHERE id LIKE 'pn-%'").toArray(),
        held: sql.exec("SELECT * FROM item_children WHERE parent_id LIKE 'pn-%' OR child_id LIKE 'pn-%'").toArray(),
        column: columnsOf(sql, 'panels').includes('item_id'),
      }));
      expect(left).toEqual({ items: [], held: [], column: false });
      expect(await inboxOf(name)).toEqual(['Loose note', 'On a deleted Dashboard', 'On a deleted Panel']);
      const read = await storeNamed(name).snapshot(name, 'ws-a');
      if (read.status !== 'ok') throw new Error(JSON.stringify(read));
      expect(
        read.value.filings
          .filter((filing) => filing.panelId === 'pn-big')
          .sort((a, b) => a.position - b.position)
          .map((filing) => filing.itemId),
      ).toEqual(Array.from({ length: BIG }, (_, n) => `it-big-${String(BIG - 1 - n).padStart(3, '0')}`));
    });
  });
});

describe('Triage', () => {
  /**
   * "Inbox filing suggestions: a Gmail email's addresses are dropped when it is
   * brought in…" (issue 2168): an account from before it gains a nullable column
   * on its Items, every Item reads as having no address known, and nothing else
   * about any Item moves.
   */
  describe('a store from before Items kept addresses gains the column and loses nothing', () => {
    const ITEM_ADDRESSES = '0140-item-addresses';
    const itemsIn = (name: string) => inStoreAsItIs(name, (sql) => sql.exec('SELECT * FROM items ORDER BY id').toArray());

    it('reads every Item as none known, as it was, does nothing the second time, and keeps what a check reports after', async () => {
      const name = 'aged-store-before-item-addresses';
      await agedTo(name, justBefore(ITEM_ADDRESSES));
      await fillWithWhatIsAlreadyThere(name);
      const before = await itemsIn(name);
      expect(before.length).toBeGreaterThan(0);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await itemsIn(name);
      expect(after.map((row) => row.addresses)).toEqual(before.map(() => null));
      expect(after.map(({ addresses: _addresses, repeat_frequency: _repeatFrequency, repeat_anchor_on: _repeatAnchorOn, repeat_time_zone: _repeatTimeZone, stage_before_delete: _stageBeforeDelete, stage_cleared_by: _stageClearedBy, ...row }) => row)).toEqual(before.map(withoutTheLink));

      // Opened again, it is not applied a second time and nothing moves.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await itemsIn(name)).toEqual(after);

      // A check reporting addresses right after: they are kept.
      const open = after.find((row) => row.deleted_at === null)!;
      const at = '2026-12-03T09:00:00.000Z';
      const followed = await storeNamed(name).applyChange(name, 'follow_conversation', {
        commandId: crypto.randomUUID(),
        issuedAt: at,
        workspaceId: String(open.workspace_id),
        itemId: String(open.id),
        connectorId: 'gmail',
        externalAccountKey: 'google-anna',
        conversationId: 't-1',
        link: 'https://mail.google.com/mail/#all/t-1',
        latest: { by: 'them', from: 'Bart', at, excerpt: 'Hello' },
        messageCount: 1,
        startedAt: at,
        withWhom: 'Bart',
        connectionDays: null,
        addresses: ['bart@cubigo.com'],
      });
      expect(followed).toMatchObject({ status: 'ok' });
      const kept = await inStoreAsItIs(name, (sql) => sql.exec<{ addresses: string | null }>('SELECT addresses FROM items WHERE id = ?', open.id).one().addresses);
      expect(JSON.parse(kept!)).toEqual(['bart@cubigo.com']);
    });
  });
});

/**
 * "Recurring items: ones made in the Recurring items window do not follow the
 * new chip: carry each onto its open Item…" (issue 2236): a store holding
 * recurring items of the old kind - `series` rows, the Panels they file on, and
 * Items naming them by `series_id` - is brought up to date, and each running one
 * becomes a schedule on its open Item. The rule is the store's own change, so
 * only a real store over real rows can prove it.
 */
const CARRY_OVER = '0148-recurring-items-onto-their-items';
const CARRIED_LOG = 'carried running recurring items onto their open Items as schedules';
const NO_OPEN_COPY = 'running recurring items with no open Item, or a frequency outside the five, were left as they are, and repeat no more';

/** One recurring item of the old kind, and the Items made from it. */
interface OldRecurringItem {
  id: string;
  frequency: string;
  nextOn: string;
  timeZone: string;
  stopped?: boolean;
  copies: {
    id: string;
    made: string;
    due?: string;
    finished?: boolean;
    dismissed?: boolean;
    /** A schedule the Item already holds, as `[frequency, anchor, time zone]`. */
    schedule?: [string, string, string];
    /** The Workspace it is in, `ws-before` where absent. */
    workspace?: string;
    /** That it is in every Inbox rather than one Workspace's. */
    everyInbox?: boolean;
  }[];
}

const OLD_KIND: OldRecurringItem[] = [
  { id: 'se-weekly', frequency: 'weekly', nextOn: '2026-12-28', timeZone: 'Europe/Brussels', copies: [{ id: 'it-weekly', made: AT, due: '2026-12-21' }] },
  { id: 'se-undated', frequency: 'monthly', nextOn: '2027-01-31', timeZone: 'America/New_York', copies: [{ id: 'it-undated', made: AT }] },
  {
    id: 'se-twice',
    frequency: 'quarterly',
    nextOn: '2027-06-01',
    timeZone: 'Europe/Brussels',
    copies: [
      { id: 'it-twice-older', made: AT, due: '2026-12-01', finished: true },
      { id: 'it-twice-open', made: LATER, due: '2027-03-01' },
    ],
  },
  {
    id: 'se-two-open',
    frequency: 'daily',
    nextOn: '2026-12-22',
    timeZone: 'Asia/Tokyo',
    copies: [
      { id: 'it-two-open-older', made: AT, due: '2026-12-20' },
      { id: 'it-two-open-latest', made: LATER, due: '2026-12-21' },
    ],
  },
  {
    id: 'se-ended',
    frequency: 'yearly',
    nextOn: '2027-04-01',
    timeZone: 'Europe/Brussels',
    copies: [
      { id: 'it-ended-finished', made: AT, due: '2026-04-01', finished: true },
      { id: 'it-ended-dismissed', made: LATER, dismissed: true },
    ],
  },
  { id: 'se-stopped', frequency: 'weekly', nextOn: '2026-12-28', timeZone: 'Europe/Brussels', stopped: true, copies: [{ id: 'it-stopped', made: AT, due: '2026-12-21' }] },
  {
    id: 'se-scheduled',
    frequency: 'weekly',
    nextOn: '2026-12-28',
    timeZone: 'Europe/Brussels',
    copies: [{ id: 'it-scheduled', made: AT, due: '2026-12-21', schedule: ['yearly', '2027-05-05', 'UTC'] }],
  },
];

/** Writes recurring items of the old kind as the Recurring items window and the account's alarm left them. */
async function holdingOldKind(name: string, held: readonly OldRecurringItem[]): Promise<void> {
  await inStoreAsItIs(name, (sql) => {
    for (const one of held) {
      sql.exec(
        `INSERT INTO series (id, tenant_id, frequency, next_on, due_after_days, time_zone, stopped_at, created_at, updated_at,
                             anchor_on, last_on, workspace_id, title, description, priority)
           VALUES (?, ?, ?, ?, 3, ?, ?, ?, ?, ?, '2026-12-14', 'ws-before', ?, 'Made in the Recurring items window', 'high')`,
        one.id,
        name,
        one.frequency,
        one.nextOn,
        one.timeZone,
        one.stopped ? LATEST : null,
        AT,
        AT,
        one.nextOn,
        `Recurring ${one.id}`,
      );
      sql.exec(`INSERT INTO series_panels (tenant_id, series_id, panel_id, position, created_at) VALUES (?, ?, 'pn-before', 0, ?)`, name, one.id, AT);
      for (const copy of one.copies) {
        sql.exec(
          `INSERT INTO items (id, tenant_id, workspace_id, workspace_decided, source, title, status, unseen, created_at, updated_at,
                              due_date, completed_at, deleted_at, series_id, repeat_frequency, repeat_anchor_on, repeat_time_zone)
             VALUES (?, ?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          copy.id,
          name,
          copy.workspace ?? 'ws-before',
          copy.everyInbox ? 0 : 1,
          `Recurring ${one.id}`,
          copy.made,
          copy.made,
          copy.due ?? null,
          copy.finished ? FINISHED_AT : null,
          copy.dismissed ? FINISHED_AT : null,
          one.id,
          ...(copy.schedule ?? [null, null, null]),
        );
      }
    }
  });
}

/**
 * Every Item, as the store holds it. The rows of the old kind are not read: opening the store runs
 * `0150-old-recurring-items-dropped` straight after the carry-over, so they are gone by the time a case looks.
 */
const oldKindIn = (name: string) =>
  inStoreAsItIs(name, (sql) => ({
    items: sql.exec('SELECT * FROM items ORDER BY id').toArray(),
  }));

/** Each Item's schedule, as `[frequency, anchor, time zone]`, by id. */
const schedulesIn = (name: string) =>
  inStoreAsItIs(name, (sql) =>
    Object.fromEntries(
      sql
        .exec<{ id: string; repeat_frequency: string | null; repeat_anchor_on: string | null; repeat_time_zone: string | null }>(
          'SELECT id, repeat_frequency, repeat_anchor_on, repeat_time_zone FROM items ORDER BY id',
        )
        .toArray()
        .map((row) => [row.id, [row.repeat_frequency, row.repeat_anchor_on, row.repeat_time_zone]]),
    ),
  );

/** An Item's row without its schedule, and without the link `0150-old-recurring-items-dropped` drops: what the carry-over must leave as it was. */
const withoutSchedule = ({ repeat_frequency: _f, repeat_anchor_on: _a, repeat_time_zone: _t, series_id: _s, stage_before_delete: _b, stage_cleared_by: _c, ...row }: Record<string, SqlStorageValue>) => row;

/** A store just before the carry-over holding `held`, opened as the first request of the day opens it; what was logged comes back. */
async function carriedOver(name: string, held: readonly OldRecurringItem[] = OLD_KIND, also?: (sql: SqlStorage) => void) {
  await agedTo(name, justBefore(CARRY_OVER));
  await fillWithWhatIsAlreadyThere(name);
  await holdingOldKind(name, held);
  if (also) await inStoreAsItIs(name, also);
  const before = await oldKindIn(name);
  const warn = vi.spyOn(console, 'warn');
  const info = vi.spyOn(console, 'info');
  try {
    expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
    return {
      before,
      after: await oldKindIn(name),
      schedules: await schedulesIn(name),
      endedLogged: leftAloneIn(warn.mock.calls, NO_OPEN_COPY),
      carriedLogged: info.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.includes(CARRIED_LOG))
        .map((line) => (JSON.parse(line) as { data: { itemsGivenASchedule: number } }).data.itemsGivenASchedule),
    };
  } finally {
    warn.mockRestore();
    info.mockRestore();
  }
}

describe('Item editing', () => {
  describe('a running recurring item with an open copy becomes a schedule on that Item, and nothing else changes', () => {
    it.each([
      {
        situation: 'weekly, open copy due Mon 21 Dec: that Item repeats weekly, counted from 21 Dec, in the recurring item’s time zone',
        expected: { 'it-weekly': ['weekly', '2026-12-21', 'Europe/Brussels'] },
      },
      {
        situation: 'open copy with no due date: counted from the recurring item’s next day',
        expected: { 'it-undated': ['monthly', '2027-01-31', 'America/New_York'] },
      },
      {
        situation: 'two copies, the older finished: only the open one gets the schedule',
        expected: { 'it-twice-older': [null, null, null], 'it-twice-open': ['quarterly', '2027-03-01', 'Europe/Brussels'] },
      },
      {
        situation: 'two open copies: only the latest made gets the schedule, so finishing makes one next Item',
        expected: { 'it-two-open-older': [null, null, null], 'it-two-open-latest': ['daily', '2026-12-21', 'Asia/Tokyo'] },
      },
      {
        situation: 'a stopped recurring item: nothing written',
        expected: { 'it-stopped': [null, null, null] },
      },
      {
        situation: 'an open copy that already has a schedule: left as it is',
        expected: { 'it-scheduled': ['yearly', '2027-05-05', 'UTC'] },
      },
    ])('$situation', async ({ situation, expected }) => {
      const { schedules } = await carriedOver(`aged-store-carry-over-${Object.keys(expected).join('-')}`);
      expect(Object.fromEntries(Object.keys(expected).map((id) => [id, schedules[id]])), situation).toEqual(expected);
    });

    it('no open copy: nothing written, nothing made, and counted in the log', async () => {
      const { before, after, schedules, endedLogged } = await carriedOver('aged-store-carry-over-no-open-copy');

      expect([schedules['it-ended-finished'], schedules['it-ended-dismissed']]).toEqual([
        [null, null, null],
        [null, null, null],
      ]);
      expect(after.items.map((row) => row.id)).toEqual(before.items.map((row) => row.id));
      // se-ended, and the fixture's own se-before, which no Item names.
      expect(endedLogged).toEqual([2]);
    });

    it('an open copy in a Workspace deleted since is not open, as the old alarm judged it; a frequency outside the five is not carried', async () => {
      const held: OldRecurringItem[] = [
        {
          id: 'se-moved',
          frequency: 'weekly',
          nextOn: '2026-12-28',
          timeZone: 'Europe/Brussels',
          copies: [
            { id: 'it-moved-live', made: AT, due: '2026-12-14' },
            { id: 'it-moved-gone', made: LATER, due: '2026-12-21', workspace: 'ws-after' },
          ],
        },
        { id: 'se-gone', frequency: 'weekly', nextOn: '2026-12-28', timeZone: 'Europe/Brussels', copies: [{ id: 'it-gone-only', made: AT, workspace: 'ws-after' }] },
        {
          id: 'se-every-inbox',
          frequency: 'monthly',
          nextOn: '2027-01-31',
          timeZone: 'Europe/Brussels',
          copies: [{ id: 'it-every-inbox', made: AT, due: '2026-12-31', workspace: 'ws-after', everyInbox: true }],
        },
        { id: 'se-fortnightly', frequency: 'fortnightly', nextOn: '2026-12-28', timeZone: 'Europe/Brussels', copies: [{ id: 'it-fortnightly', made: AT, due: '2026-12-21' }] },
      ];
      const { before, after, schedules, endedLogged, carriedLogged } = await carriedOver('aged-store-carry-over-not-open', held, (sql) =>
        sql.exec(`UPDATE workspaces SET deleted_at = ? WHERE id = 'ws-after'`, LATEST),
      );

      expect({
        'it-moved-live': schedules['it-moved-live'],
        'it-moved-gone': schedules['it-moved-gone'],
        'it-gone-only': schedules['it-gone-only'],
        'it-every-inbox': schedules['it-every-inbox'],
        'it-fortnightly': schedules['it-fortnightly'],
      }).toEqual({
        'it-moved-live': ['weekly', '2026-12-14', 'Europe/Brussels'],
        'it-moved-gone': [null, null, null],
        'it-gone-only': [null, null, null],
        'it-every-inbox': ['monthly', '2026-12-31', 'Europe/Brussels'],
        'it-fortnightly': [null, null, null],
      });
      // se-gone, se-fortnightly, and the fixture's own se-before, which no Item names.
      expect(endedLogged).toEqual([3]);
      expect(carriedLogged).toEqual([2]);
      expect(after.items.map(withoutSchedule)).toEqual(before.items.map(withoutSchedule));
    });

    it('each Item changed in its schedule alone', async () => {
      const { before, after, carriedLogged } = await carriedOver('aged-store-carry-over-old-rows');

      expect(after.items.map(withoutSchedule)).toEqual(before.items.map(withoutSchedule));
      // it-weekly, it-undated, it-twice-open and it-two-open-latest.
      expect(carriedLogged).toEqual([4]);
    });

    it.each([
      { situation: 'an account with none', count: 0 },
      { situation: 'an account with two hundred', count: 200 },
    ])('$situation opens cleanly, in one transaction', async ({ situation, count }) => {
      const many: OldRecurringItem[] = Array.from({ length: count }, (_, nth) => ({
        id: `se-many-${String(nth).padStart(3, '0')}`,
        frequency: 'weekly',
        nextOn: '2026-12-28',
        timeZone: 'Europe/Brussels',
        copies: [{ id: `it-many-${String(nth).padStart(3, '0')}`, made: AT, due: '2026-12-21' }],
      }));
      const name = `aged-store-carry-over-${count}`;
      const { before, after, schedules, carriedLogged } = await carriedOver(name, many);

      expect(Object.values(schedules).filter(([frequency]) => frequency !== null), situation).toHaveLength(count);
      expect(after.items.map(withoutSchedule)).toEqual(before.items.map(withoutSchedule));
      expect(carriedLogged).toEqual(count === 0 ? [] : [count]);
      const recorded = await inStoreAsItIs(name, (sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM account_changes WHERE name = ?', CARRY_OVER).one().n);
      expect(recorded).toBe(1);
    });
  });

  describe('the carry-over survives being interrupted or repeated', () => {
    it('it fails partway: nothing of it is written or recorded, and the next opening runs it whole', async () => {
      const name = 'aged-store-carry-over-fails-partway';
      await agedTo(name, justBefore(CARRY_OVER));
      await fillWithWhatIsAlreadyThere(name);
      await holdingOldKind(name, OLD_KIND);
      // Refuses the schedule on one Item, so the Items written before it in the same statement have to be put back.
      await inStoreAsItIs(name, (sql) =>
        sql.exec(`CREATE TRIGGER refuse_one BEFORE UPDATE OF repeat_frequency ON items WHEN NEW.id = 'it-undated' BEGIN SELECT RAISE(ABORT, 'refused'); END`),
      );
      const before = await oldKindIn(name);

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain(CARRY_OVER);
      expect(await oldKindIn(name)).toEqual(before);
      const recorded = () => inStoreAsItIs(name, (sql) => sql.exec('SELECT name FROM account_changes WHERE name = ?', CARRY_OVER).toArray().length);
      expect(await recorded()).toBe(0);

      await inStoreAsItIs(name, (sql) => sql.exec('DROP TRIGGER refuse_one'));
      await abortAllDurableObjects();

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await recorded()).toBe(1);
      const schedules = await schedulesIn(name);
      expect([schedules['it-weekly'], schedules['it-undated']]).toEqual([
        ['weekly', '2026-12-21', 'Europe/Brussels'],
        ['monthly', '2027-01-31', 'America/New_York'],
      ]);
    });

    it('it is opened again: it is not applied a second time, and nothing changes', async () => {
      const name = 'aged-store-carry-over-twice';
      const { after } = await carriedOver(name);

      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await oldKindIn(name)).toEqual(after);
    });

    it('the alarm fires before anything reads it: the store is brought up to date first, so the carry-over has run', async () => {
      const name = 'aged-store-carry-over-alarm-first';
      await agedTo(name, justBefore(CARRY_OVER));
      await fillWithWhatIsAlreadyThere(name);
      await holdingOldKind(name, OLD_KIND);
      // An alarm the release before armed for a recurring item, with the account it is for beside it.
      await runInDurableObject(storeNamed(name), async (_instance, state) => {
        state.storage.kv.put('gmail-check-account', name);
        await state.storage.setAlarm(Date.parse('2027-01-04T09:00:00.000Z'));
      });

      expect(await runDurableObjectAlarm(storeNamed(name))).toBe(true);

      const recorded = await inStoreAsItIs(name, (sql) => sql.exec('SELECT name FROM account_changes WHERE name = ?', CARRY_OVER).toArray().length);
      expect(recorded).toBe(1);
      expect((await schedulesIn(name))['it-weekly']).toEqual(['weekly', '2026-12-21', 'Europe/Brussels']);
    });
  });
});

/**
 * "Recurring items: the old recurring tables and the Item's link to them are
 * stored but no longer read: drop them from every account's store" (issue
 * 2237): a store that ran the carry-over, holding recurring items of the old
 * kind, is brought up to date, and `series`, `series_panels` and
 * `items.series_id` go while every Item reads as before. Only a real store
 * over real rows can say what a dropped table takes with it.
 */
const OLD_KIND_DROPPED = '0150-old-recurring-items-dropped';

/** What is left of the old kind: whether each table and the column are still there, and every Item. */
const leftOfTheOldKind = (name: string) =>
  inStoreAsItIs(name, (sql) => ({
    tables: sql
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('series', 'series_panels') ORDER BY name")
      .toArray()
      .map((row) => row.name),
    column: sql.exec<{ n: number }>("SELECT count(*) AS n FROM pragma_table_info('items') WHERE name = 'series_id'").one().n === 1,
    recorded: sql.exec<{ n: number }>('SELECT count(*) AS n FROM account_changes WHERE name = ?', OLD_KIND_DROPPED).one().n,
    items: sql.exec('SELECT * FROM items ORDER BY id').toArray(),
  }));

/** A store that has run the carry-over over `held` and not the drop yet, as the release before leaves it. */
async function carriedNotDropped(name: string, held: readonly OldRecurringItem[] = OLD_KIND): Promise<void> {
  await agedTo(name, justBefore(CARRY_OVER));
  await fillWithWhatIsAlreadyThere(name);
  await holdingOldKind(name, held);
  await applyChange(name, CARRY_OVER);
}

describe('Item editing', () => {
  describe('dropping the old recurring items loses nothing an Item shows', () => {
    it('an account with carried-over Items: every Item reads as before, schedules included', async () => {
      const name = 'aged-store-dropped-carried';
      await carriedNotDropped(name);
      const before = await leftOfTheOldKind(name);
      expect(before).toMatchObject({ tables: ['series', 'series_panels'], column: true });

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await leftOfTheOldKind(name);
      expect(after).toMatchObject({ tables: [], column: false, recorded: 1 });
      expect(after.items.map(withoutTheDeleteRecord)).toEqual(before.items.map(withoutTheLink));
      const snapshot = await storeNamed(name).snapshot(name, 'ws-before');
      expect(snapshot.status).toBe('ok');
      const read = snapshot.status === 'ok' ? snapshot.value.items : [];
      expect(read.find((item) => item.id === 'it-weekly')).toMatchObject({ repeatFrequency: 'weekly', repeatAnchorOn: '2026-12-21', repeatTimeZone: 'Europe/Brussels' });
      expect(read.find((item) => item.id === 'it-undated')).toMatchObject({ repeatFrequency: 'monthly', repeatAnchorOn: '2027-01-31' });
      expect(read.every((item) => item.seriesId === undefined)).toBe(true);
    });

    it('an account with old rows never carried over: opens cleanly, the rows gone', async () => {
      const name = 'aged-store-dropped-never-carried';
      // Stopped, and running with no open Item: neither was carried.
      await carriedNotDropped(name, OLD_KIND.filter((one) => ['se-stopped', 'se-ended'].includes(one.id)));
      const before = await leftOfTheOldKind(name);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await leftOfTheOldKind(name);
      expect(after).toMatchObject({ tables: [], column: false, recorded: 1 });
      expect(after.items.map(withoutTheDeleteRecord)).toEqual(before.items.map(withoutTheLink));
    });

    it('an account that never had any: opens cleanly', async () => {
      const name = 'aged-store-dropped-never-had-any';
      await agedTo(name, justBefore(OLD_KIND_DROPPED));
      await fillWithWhatIsAlreadyThere(name);
      await inStoreAsItIs(name, (sql) => {
        sql.exec('DELETE FROM series_panels');
        sql.exec('DELETE FROM series');
      });
      const before = await leftOfTheOldKind(name);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      const after = await leftOfTheOldKind(name);
      expect(after).toMatchObject({ tables: [], column: false, recorded: 1 });
      expect(after.items.map(withoutTheDeleteRecord)).toEqual(before.items.map(withoutTheLink));
    });

    it('a repeating Item finished afterwards makes one next Item, as before', async () => {
      const name = 'aged-store-dropped-then-finished';
      const carriedId = '018f0000-0000-7000-8000-0000000c0149';
      await carriedNotDropped(name, [
        { id: 'se-finished-after', frequency: 'weekly', nextOn: '2026-12-28', timeZone: 'Europe/Brussels', copies: [{ id: carriedId, made: AT, due: '2026-12-21' }] },
      ]);
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      const before = await leftOfTheOldKind(name);

      const finished = await storeNamed(name).applyChange(name, 'set_done', {
        commandId: '018f0000-0000-7000-8000-0000000d0149',
        issuedAt: '2026-12-21T09:00:00.000Z',
        workspaceId: 'ws-before',
        itemId: carriedId,
        done: true,
      });
      expect(finished).toMatchObject({ status: 'ok', value: { applied: true } });

      const made = (await leftOfTheOldKind(name)).items.filter((row) => !before.items.some((one) => one.id === row.id));
      expect(made).toEqual([
        expect.objectContaining({ title: 'Recurring se-finished-after', completed_at: null, deleted_at: null, repeat_frequency: 'weekly', due_date: '2026-12-28' }),
      ]);
    });
  });

  describe('dropping the old recurring items lands whole or not at all, and once', () => {
    it('it runs a second time: nothing changes', async () => {
      const name = 'aged-store-dropped-twice';
      await carriedNotDropped(name);
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      const once = await leftOfTheOldKind(name);
      const shape = () => inStoreAsItIs(name, (sql) => sql.exec("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY name").toArray());
      const shapeOnce = await shape();

      // Its steps run again over what the first run left, as a change whose record was lost would be.
      await inStoreAsItIs(name, (sql) => {
        for (const step of accountChanges(name).find((change) => change.name === OLD_KIND_DROPPED)!.statements) runStep(sql, step);
      });

      expect(await leftOfTheOldKind(name)).toEqual(once);
      expect(await shape()).toEqual(shapeOnce);

      // And opened again, it is not applied a second time.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await leftOfTheOldKind(name)).toEqual(once);
    });

    it('it fails partway: nothing of it is applied or recorded, and the next opening runs it whole', async () => {
      const name = 'aged-store-dropped-fails-partway';
      await carriedNotDropped(name);
      // An index on the link makes SQLite refuse the column's drop, after `series_panels` has gone in the same transaction.
      await inStoreAsItIs(name, (sql) => sql.exec('CREATE INDEX refuse_the_drop ON items (series_id)'));
      const before = await inStoreAsItIs(name, (sql) => ({
        seriesPanels: sql.exec('SELECT * FROM series_panels ORDER BY series_id, panel_id').toArray(),
        series: sql.exec('SELECT * FROM series ORDER BY id').toArray(),
        items: sql.exec('SELECT * FROM items ORDER BY id').toArray(),
      }));
      expect(before.seriesPanels.length).toBeGreaterThan(0);
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const failed = await storeNamed(name).workspaces(name);

      expect(failed).toMatchObject({ status: 'not-up-to-date' });
      expect(JSON.stringify(failed)).toContain(OLD_KIND_DROPPED);
      expect(
        await inStoreAsItIs(name, (sql) => ({
          seriesPanels: sql.exec('SELECT * FROM series_panels ORDER BY series_id, panel_id').toArray(),
          series: sql.exec('SELECT * FROM series ORDER BY id').toArray(),
          items: sql.exec('SELECT * FROM items ORDER BY id').toArray(),
        })),
      ).toEqual(before);
      expect((await leftOfTheOldKind(name)).recorded).toBe(0);
      vi.restoreAllMocks();

      await inStoreAsItIs(name, (sql) => sql.exec('DROP INDEX refuse_the_drop'));
      await abortAllDurableObjects();

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await leftOfTheOldKind(name)).toMatchObject({ tables: [], column: false, recorded: 1 });
    });
  });
});

/**
 * "Email to Cockpit removal: two address tables stay in the register and every
 * account store after the feature is gone" (issue 2266): a store holding an
 * Email to Cockpit address is brought up to date with the table gone, and
 * nothing else in it moves. Integration because whether a table exists is a
 * fact about a real store, and a drop meeting an empty one proves nothing
 * about its rows.
 */
describe('Accounts', () => {
  describe('an account that once got an Email to Cockpit address opens without it, and keeps everything else', () => {
    const DROP = '0149-drop-account-email-address';
    const everyRowIn = (name: string) =>
      inStoreAsItIs(name, (sql) => {
        const tables = sql
          .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
          .toArray()
          .map((row) => row.name);
        return Object.fromEntries(tables.map((table) => [table, sql.exec(`SELECT * FROM \`${table}\` ORDER BY rowid`).toArray()]));
      });

    /** A store aged to just before the drop, holding an address, then opened. */
    async function droppedFrom(name: string) {
      await agedTo(name, justBefore(DROP));
      await fillWithWhatIsAlreadyThere(name);
      const before = await everyRowIn(name);
      expect(before.account_email_address).toHaveLength(1);

      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });

      return { before, after: await everyRowIn(name) };
    }

    it('the table is gone, and every other table keeps its rows', async () => {
      const { before, after } = await droppedFrom('aged-store-before-email-address-drop');

      expect(after).not.toHaveProperty('account_email_address');
      // Left out: the change ledger, compared below, and the Agent that every
      // open marks retired whatever change it applies (`retire-agents.ts`).
      const { account_email_address: _dropped, account_changes: changesBefore, agents: _a, ...keptBefore } = before;
      const { account_changes: changesAfter, agents: _b, ...keptAfter } = after;
      // The same open runs `0150-old-recurring-items-dropped` after it, which takes the old recurring items, and
      // `0151-panel-card-size`, which adds a column null on every Panel, and `0152-deletes-keep-what-they-cleared`, which
      // adds one to every Panel and two to every Item, all null.
      const { panels: panelsAfter, items: itemsAfter, ...othersAfter } = keptAfter;
      expect(panelsAfter!.map((row) => (row as Record<string, unknown>).card_size)).toEqual(panelsAfter!.map(() => null));
      expect(
        {
          ...withoutTheLaterTables(othersAfter),
          panels: panelsAfter!.map((row) => { const { card_size: _size, grouped_by: _grouped, deleted_place: _place, ...rest } = row as Record<string, unknown>; return rest; }),
          ...(itemsAfter ? { items: itemsAfter.map((row) => withoutTheDeleteRecord(row as Record<string, SqlStorageValue>)) } : {}),
        },
      ).toEqual(withoutTheOldRecurringItems(keptBefore));
      expect(changesAfter!.slice(0, changesBefore!.length)).toEqual(changesBefore);
      expect(changesAfter!.filter((change) => change.name === DROP)).toHaveLength(1);
    });

    it('the drop met again finishes and changes nothing', async () => {
      const name = 'aged-store-email-address-dropped-twice';
      const { after } = await droppedFrom(name);

      // Its statements run again over what the first run left, as a change whose record was lost would be.
      await inStoreAsItIs(name, (sql) => {
        for (const statement of accountChanges(name).find((change) => change.name === DROP)!.statements) runStep(sql, statement);
      });
      expect(await everyRowIn(name)).toEqual(after);

      // And opened again, it is not applied a second time.
      await abortAllDurableObjects();
      expect(await storeNamed(name).workspaces(name)).toMatchObject({ status: 'ok' });
      expect(await everyRowIn(name)).toEqual(after);
    });
  });
});
