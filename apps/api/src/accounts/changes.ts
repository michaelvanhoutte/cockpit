import {
  CORE_GUIDE,
  FIRST_DASHBOARD_NAME,
  FIRST_PANEL_NAME,
  FIRST_WORKSPACE_NAME,
  GRID_COLUMNS,
  MAX_ROW_HEIGHT,
  MIN_ROW_HEIGHT,
  MOST_ACROSS,
  NAME_MAX_LENGTH,
  UNTITLED,
  attachmentFilenameSchema,
  demoAddress,
  filterGroupingSchema,
  panelFilterSchema,
} from '@cockpit/shared';
import {
  FIXED_LINE_KINDS,
  LINE_KIND_ROLES,
  boardCoordinateSchema,
  boxLabelSchema,
  boxSizeSchema,
  fixedLineKindId,
  lineLabelSchema,
  swatchSchema,
} from '@cockpit/shared/board';
import { STAGES_AT_MOST, stageNameSchema } from '@cockpit/shared/stages';
import type { AssociationKind } from '@cockpit/shared';
import { GUEST_ACCOUNT_NAME } from './new-user.js';
import { foldName } from '../domain/names.js';
import {
  GUEST_DEMO,
  GUEST_DEMO_CONNECTIONS,
  GUEST_DEMO_PLACEHOLDER_CREDENTIAL,
  isAlsoOn,
  isFilter,
  isWhiteboard,
  itemsFiledOn,
  titlesAlsoOn,
  type SeedAlsoOn,
  type SeedChildItem,
  type SeedDashboard,
  type SeedInboxItem,
  type SeedItem,
  type SeedPanel,
  type SeedWhiteboardPanel,
  type SeedWorkspace,
} from './guest-seed-data.js';
import { GUEST_DEMO_IMAGES, GUEST_DEMO_IMAGE_NAMES } from './guest-demo-images.js';
import { attachmentR2Key, thumbnailR2Key } from '../domain/attachments.js';
import {
  GETTING_STARTED_PANEL_NAME,
  GETTING_STARTED_TASKS,
  INBOX_TASK,
  EARLIER_INBOX_TASKS,
  EARLIER_STEPS,
  type GuideTask,
} from './getting-started-data.js';
import { DEAD_STATUS_VALUE } from './schema.js';
import type { Change, Statement, Step } from './up-to-date.js';

/**
 * Every change an account's store has ever needed, oldest first. An account
 * applies the ones it has not applied yet the next time somebody opens it -
 * which is the price of the storage decision (see
 * [account-storage-options.md](../../../../docs/account-storage-options.md)):
 * a Durable Object is reached by name at runtime and created on first touch,
 * so nothing can bring it up to date ahead of a request the way
 * `wrangler d1 migrations apply` does for the register.
 *
 * **Never edit a change that has shipped.** An account that already applied it
 * will not apply it again, so an edit only ever reaches the accounts that had
 * not - which is two schemas in production and no way to tell them apart. Add
 * the next change instead.
 *
 * **Renaming one is editing it, and the name is the only thing a store keys
 * on.** A store records what it has applied by name and compares by name, so a
 * rename makes an applied change look unapplied and it runs a second time -
 * `duplicate column name`, and the account cannot be opened at all. Renaming is
 * therefore safe only against stores that never applied the old name, and
 * "shipped" for this rule means *applied anywhere*, not *deployed*: a
 * developer's own store counts, and is the one you are most likely to forget
 * because you filled it yourself an hour earlier. That is exactly how
 * `0005-workspace-bar` broke the machine it was written on.
 *
 * **And it bought nothing.** It was renumbered from `0004` because
 * `0004-workspace-order` merged first and two `0004`s read badly - but a
 * shared number is not a fault. Names are compared whole, so both applied in
 * list order and nothing was skipped; the collision was untidy, and untidy is
 * not worth an edit that can stop an account opening. **A duplicate *name* is
 * the fault worth acting on** - the second change then looks applied and never
 * runs - and that is what tests/unit/accounts/changes.test.ts holds. Where a
 * rename is genuinely unavoidable, the cost is that everyone carrying the old
 * name resets their local stores (readme, "Resetting local data"); it is never
 * paid a second time by renaming back.
 *
 * **The SQL is written out, not generated.** drizzle-kit generates against a
 * database it can connect to, and there is no such thing for a Durable Object
 * that is created on demand; it also cannot emit STRICT (see `schema.ts`), so
 * even the generated output would be hand-edited. `schema.ts` remains what
 * queries are written against, and
 * apps/api/tests/integration/accounts/constraints.test.ts is what keeps the
 * two from drifting: it asserts the conventions against the schema an account
 * actually ends up with, rather than against the TypeScript that describes it.
 */
export function accountChanges(accountId: string): readonly Change[] {
  return [
    ACCOUNT_SCHEMA,
    DASHBOARDS,
    WORKSPACE_ORDER,
    PANELS,
    WORKSPACE_BAR,
    PANEL_ITEMS,
    ITEM_COMPLETED_AT,
    itemTypes(accountId),
    ITEM_WORKSPACE_DECIDED,
    ITEM_TEXTS,
    WORKSPACE_INK,
    LAYOUT_NAMES,
    standardTypes(accountId),
    PANEL_ROWS,
    // Last, because these are the ones that have not shipped: everything above
    // is applied in accounts already, and a change that has shipped can never
    // be reordered any more than it can be edited.
    DROP_ITEM_PREVIEW,
    TEXT_PANELS,
    PANEL_TEXT_FORMAT,
    TITLE_FROM_CAPTURED_MESSAGE,
    SCREEN_SIZES,
    DROP_LAYOUT_NAME_AND_WIDTH,
    ITEM_TEXTS_SETTLED,
    ITEM_READINGS,
    ITEM_PROPOSED_PANEL,
    DECISION_HISTORY,
    WORKSPACE_ROUTING_SUMMARY,
    ITEM_TEXTS_PROPOSED,
    TEXT_CORRECTIONS,
    ITEM_MEANINGS,
    ACCOUNT_TEXT_RULES,
    firstWorkspace(accountId),
    DUPLICATE_SETTLEMENTS,
    PINNED_TEXT_EXAMPLES,
    ITEMS_TENANT_ID,
    ATTACHMENTS,
    REWRITE_HISTORY,
    PANEL_FILTERS,
    ITEM_DUE_DATE_SET_AT,
    CONNECTOR_ACCOUNTS,
    ITEM_FORM_PRESENTATION,
    ITEM_SOURCE_CONNECTOR,
    DASHBOARD_ORDER,
    PANEL_SORT,
    ITEM_MEANINGS_READ_AT,
    ITEM_STARTED_AT,
    CONNECTOR_ACCOUNTS_LAST_TESTED_AT,
    AGENTS,
    HIDDEN_DASHBOARD_AGENTS,
    ACCOUNT_AGENT_SETTINGS,
    AGENT_RUNS,
    CONNECTION_FAILURES,
    CLAUDE_CODE_HOOKS,
    DROP_WORKSPACE_ROUTING_SUMMARY,
    REWRITE_HISTORY_LOOKS_AT,
    REWRITE_HISTORY_PANEL_BEFORE,
    ONE_LAYOUT_PER_DASHBOARD,
    GMAIL_CONVERSATIONS,
    GMAIL_CONVERSATIONS_LISTED_IN,
    GMAIL_FOLLOWED_MARK,
    PANEL_NEVER_PROPOSE,
    gettingStarted(accountId),
    END_RUNS_ON_CLOSED_ITEMS,
    PULLED_CONNECTIONS,
    LAYOUT_ROW_TITLES,
    PULLED_OPEN_WANTED,
    gmailItemsUnderTheirConnector(accountId),
    PULLED_LINK_CHOICE,
    gmailItemsUnderTheirConnectorAgain(accountId),
    CONNECTION_CHOICE,
    gmailConnectionsReconnect(accountId),
    DROP_GMAIL_TABLES,
    connectorItemsStoredInternal(accountId),
    ITEM_PRIORITY_SET_AT,
    REWRITE_HISTORY_PRIORITY_SET,
    filterRows(accountId),
    ITEM_CAPTURED_TIME_ZONE,
    ITEM_DUE_DATE_CHOSEN_AT,
    REWRITE_HISTORY_DUE_DATE_SET,
    REWRITE_HISTORY_WORKSPACE_SET,
    PROPOSED_PANEL_FIT,
    REWRITE_HISTORY_PANELS_FILED_ON,
    CONNECTION_HISTORY,
    FILES_BY_NAME,
    CONNECTION_HISTORY_DID,
    AGENT_RUNS_SENT_TO_CLAUDE,
    AGENT_RUNS_NOTE,
    CONNECTION_HISTORY_STATUS,
    ITEM_CLAUDE_PROPOSALS,
    CONNECTION_HISTORY_WRITTEN,
    CLAUDE_SENDS,
    REMEMBERED_SENTENCES,
    AGENTS_REMEMBERED,
    CONNECTION_HISTORY_LISTED,
    PANEL_COLUMNS,
    DROP_WORKSPACE_COLOURS,
    DUE_IN_DAYS,
    SERIES,
    SERIES_DAYS,
    SERIES_MASTERS,
    seriesMastersFromLatestCopy(accountId),
    ITEM_WAITING_SINCE,
    ACCOUNT_FOLLOW_UPS,
    ACCOUNT_EMAIL_ADDRESS,
    ITEM_ADDITIONS,
    ITEM_CONVERSATIONS,
    ITEM_CONVERSATIONS_STOPPED,
    ITEM_CONVERSATIONS_DRAFT_LINK,
    CONNECTION_HISTORY_STARTED_AT,
    ITEM_CONVERSATIONS_CLAUDE_DRAFT_DIGEST,
    PANEL_ITEMS_FILED_AT,
    CONNECTOR_ACCOUNTS_GRANTED,
    CONNECTOR_ACCOUNTS_OWN_ALIAS,
    ITEM_CHILDREN,
    PANELS_BECOME_ITEMS,
    FILINGS_COPIED_AGAIN,
    MERGE_TRAIL,
    STORY_PROPOSAL,
    ITEM_THUMBNAIL,
    WHITEBOARDS,
    ITEM_LINKS,
    PANEL_COLOURS,
    PANELS_ITEMS_DISMISSED,
    PANELS_ITEMS_DELETED,
    STAGE_LISTS,
    ITEM_STAGE,
    PANEL_VIEW,
    PANELS_WITHOUT_KIND_RULES,
    WHITEBOARDS_BELONG_TO_PANELS,
    TEXT_PANELS_DELETED,
    ACCOUNT_REPLY_DAYS,
    PANEL_NEW_SECTIONS_AT,
    STAGE_LIST_ENDINGS,
    ITEM_ENDING,
    WHITEBOARD_DASHBOARD_COLUMNS_DROPPED,
    ITEM_CATEGORY,
    ONE_FLOW_PER_ITEM,
    PANEL_SHOW_CATEGORIES,
    ITEM_FILING_SUGGESTIONS,
    FILING_DECISIONS,
    COMBINED_TITLES_RENAMED,
    BOARD_LINE_HELD_ENDS,
    BOARD_LINK_ENDS,
    ITEM_CHILDREN_MERGED_FROM,
    FILING_DECISIONS_HOW,
    ITEM_COLOUR,
    ITEM_ADDRESSES,
    AGENT_RUNS_CONVERSATION,
    CLAUDE_STARTS,
    AGENT_RUNS_START_STARTED,
    ACCOUNT_GUIDES,
    guidesSettledForExisting(accountId),
    firstPanelGoneWhereUnused(accountId),
    ITEM_REPEAT,
    recurringItemsOntoTheirItems(accountId),
    DROP_ACCOUNT_EMAIL_ADDRESS,
    OLD_RECURRING_ITEMS_DROPPED,
    PANEL_CARD_SIZE,
    DELETES_KEEP_WHAT_THEY_CLEARED,
    ASSISTANT_CONVERSATION,
    PANEL_GROUPED_BY,
    READING_DIGEST,
    READING_DIGEST_STORIES,
    READING_DIGEST_PLACES,
    // Always last, so the demonstration is written into every column the
    // changes above leave - a Filter's conditions and an Item's start among
    // them. Append new changes above this line. The one exception to never
    // reordering a shipped change, and safe for the reason that rule exists:
    // every account but the guest applied it with no statements, so its place
    // changes nothing in them, and the guest account is dropped and rebuilt
    // from this list every night (`resetGuest`, store.ts).
    guestDemoSeed(accountId),
  ];
}

/**
 * What the generic host keeps for each connection of a source Cockpit pulls
 * from, and which Item each of its source ids became ("Check a pulled
 * connector on its cadence through the generic host", issue 891) - see
 * `schema.ts` for what each column carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): `CREATE` statements only. No existing row is read,
 *   rewritten or moved.
 * - **If it stops halfway:** it cannot. The statements and the record that
 *   they ran commit in one `transactionSync` (store.ts), so a store has both
 *   tables or neither, and the next request retries.
 * - **The second time it runs:** it does not, having been recorded; and every
 *   statement is `IF NOT EXISTS`, so a retry over a table somehow there is a
 *   no-op.
 * - **Rows that already break the new rule:** none - both tables start empty.
 * - **What is in each environment:** real Items, connections and Gmail rows in
 *   staging and production, none of which this touches.
 * - **Rolled back after it has run:** an older release never names either
 *   table and queues no check; the Items already filed stay as ordinary Items.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PULLED_CONNECTIONS: Change = {
  name: '0059-pulled-connections',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`pulled_connections\` (
	\`source_account_id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`state\` text,
	\`due_at\` text NOT NULL,
	\`queued_at\` text,
	\`run_id\` text,
	\`lease_until\` text,
	CONSTRAINT "pulled_connections_state_is_json" CHECK(state IS NULL OR json_valid(state)),
	CONSTRAINT "pulled_connections_due_at_is_timestamp" CHECK(due_at IS NULL OR (datetime(due_at) IS NOT NULL AND substr(due_at, 11, 1) = 'T' AND substr(due_at, -1) = 'Z' AND length(due_at) >= 20 AND date(due_at) = substr(due_at, 1, 10))),
	CONSTRAINT "pulled_connections_queued_at_is_timestamp" CHECK(queued_at IS NULL OR (datetime(queued_at) IS NOT NULL AND substr(queued_at, 11, 1) = 'T' AND substr(queued_at, -1) = 'Z' AND length(queued_at) >= 20 AND date(queued_at) = substr(queued_at, 1, 10))),
	CONSTRAINT "pulled_connections_lease_until_is_timestamp" CHECK(lease_until IS NULL OR (datetime(lease_until) IS NOT NULL AND substr(lease_until, 11, 1) = 'T' AND substr(lease_until, -1) = 'Z' AND length(lease_until) >= 20 AND date(lease_until) = substr(lease_until, 1, 10)))
) STRICT`,
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS \`pulled_links\` (
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`connector_id\` text NOT NULL,
	\`external_account_key\` text NOT NULL,
	\`source_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`linked_at\` text NOT NULL,
	PRIMARY KEY(\`workspace_id\`, \`connector_id\`, \`external_account_key\`, \`source_id\`),
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "pulled_links_linked_at_is_timestamp" CHECK(linked_at IS NULL OR (datetime(linked_at) IS NOT NULL AND substr(linked_at, 11, 1) = 'T' AND substr(linked_at, -1) = 'Z' AND length(linked_at) >= 20 AND date(linked_at) = substr(linked_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `pulled_links_one_per_item` ON `pulled_links` (`item_id`)',
    },
  ],
};

/**
 * A Section's title on a Layout's row ("Add, rename and delete a titled Section
 * on a Dashboard", issue 896) - one nullable column on `layout_rows`, null on
 * every row of Panels; `schema.ts` says what it carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** it cannot. One statement, committed with the
 *   record that it ran in one `transactionSync` (store.ts).
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** none can. Every existing row
 *   takes NULL, which the CHECK accepts, and reads as the row of Panels it was.
 * - **What is in each environment:** staging and production Layouts are real
 *   and keep their rows; nothing is rewritten.
 * - **Rolled back after it has run:** an older release reads rows by explicit
 *   column and drops a row with no placements, so a Section is not drawn; its
 *   next save of that Dashboard replaces the rows whole and the titles go.
 *   Accepted, since only titles are lost.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const LAYOUT_ROW_TITLES: Change = {
  name: '0060-layout-row-titles',
  statements: [
    {
      sql: `ALTER TABLE \`layout_rows\` ADD COLUMN \`title\` text CONSTRAINT "layout_rows_title_is_a_title" CHECK(title IS NULL OR length(title) BETWEEN 1 AND ${NAME_MAX_LENGTH})`,
    },
  ],
};

/**
 * What Cockpit wants a pulled source to show of an Item's open state, kept on
 * the link the host holds for the Item ("Mirror an Item's open state back to
 * a pulled source through the generic host", issue 893) - one column on
 * `pulled_links`; `schema.ts` says what it carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** the statement landed or did not; the change is
 *   recorded only once it has, in the same `transactionSync` (store.ts).
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** none. Every existing link takes
 *   null, which the CHECK accepts: nothing is waiting for any source.
 * - **What is in each environment:** no environment holds a pulled link
 *   outside tests yet; any that does keeps its rows whole.
 * - **Rolled back after it has run:** an older release names the columns it
 *   reads, ignores this one, and mirrors nothing - which loses nothing, the
 *   source being read afresh on its next check.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PULLED_OPEN_WANTED: Change = {
  name: '0061-pulled-open-wanted',
  statements: [
    {
      sql: 'ALTER TABLE `pulled_links` ADD COLUMN `open_wanted` integer CONSTRAINT "pulled_links_open_wanted_is_flag" CHECK(open_wanted IS NULL OR open_wanted IN (0, 1))',
    },
  ],
};

/**
 * Every Gmail Item names its connector, `gmail`, in `source_connector` ("Store
 * Gmail Items under their connector id", issue 926), the way `asStored`
 * (domain/items.ts) writes a new one. `source` keeps `mail`, so its CHECK -
 * frozen, the Items table having children under RESTRICT - is never touched.
 * Scoped to the account's own rows, though a store holds no other.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `UPDATE` of one column, and only where it is empty.
 *   `pnpm backup:export` runs before the deploy that carries it.
 * - **If it stops halfway:** it cannot. One statement, committed with the
 *   record that it ran in one `transactionSync` (store.ts), so an account has
 *   every Gmail Item rewritten or none.
 * - **The second time it runs:** it does not, having been recorded; and its
 *   `WHERE` matches nothing once applied, so a retry changes nothing.
 * - **Rows that already break the rule:** a `mail` row already naming another
 *   connector is left as it is, reading as that connector as it already does;
 *   `leavesAlone` counts them and the store logs the count.
 * - **What is in each environment:** real Gmail Items in staging and
 *   production, rewritten in place on each account's first open after the
 *   deploy; no parameter count grows with them.
 * - **The windows it can be interrupted in.** *Before it runs*: nothing has
 *   changed. *After it*: the read serves a Gmail Item as `mail` still
 *   (`itemColumns`, repo.ts), so every installed client reads it as before.
 * - **Rolled back after it has run:** a release from "Read a connector id as
 *   an Item's source" (issue 925, merge 2fd8efb9) on reads the rewritten rows
 *   as `gmail` - which a client built before that release refuses, so roll
 *   back no further than this release while such clients remain. A release
 *   before it cannot read `gmail` at all: 2fd8efb9 is the earliest rollback
 *   target. **A rollback also leaves rows this never revisits**, being
 *   recorded (deployment.md, "Migrations and rollback", on one-shot
 *   backfills): a Gmail Item captured meanwhile is stored `mail` with no
 *   connector, and one edited under 2fd8efb9 as `internal` naming `gmail`.
 *   Both serve `mail` through the alias, so "Take source names out of the
 *   shared contract" (issue 927) carries these statements again, and covers
 *   the `internal` form, before it removes it.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
function gmailItemsUnderTheirConnector(accountId: string): Change {
  return {
    name: '0062-gmail-items-under-their-connector',
    leavesAlone: {
      count: {
        sql: `SELECT count(*) AS n FROM items
               WHERE tenant_id = ? AND source = 'mail' AND source_connector IS NOT NULL AND source_connector <> 'gmail'`,
        params: [accountId],
      },
      because: 'Gmail Items already naming another connector were left as they are',
    },
    statements: [
      {
        sql: `UPDATE items SET source_connector = 'gmail'
               WHERE tenant_id = ? AND source = 'mail' AND source_connector IS NULL`,
        params: [accountId],
      },
    ],
  };
}

/**
 * The choice a pulled connector's Item came in under, kept on its link
 * ("Close a pulled connector's Items its complete listing no longer sees",
 * issue 938) - one nullable column on `pulled_links`; `schema.ts` says what it
 * carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** the statement landed or did not; the change is
 *   recorded only once it has, in the same `transactionSync` (store.ts).
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** none. Every existing link takes
 *   null, which no complete listing closes: they behave as they did.
 * - **What is in each environment:** no environment holds a pulled link
 *   outside tests yet; any that does keeps its rows whole.
 * - **Rolled back after it has run:** an older release names the columns it
 *   reads and ignores this one; links filed meanwhile keep their choice for
 *   when the newer release serves again.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PULLED_LINK_CHOICE: Change = {
  name: '0063-pulled-link-choice',
  statements: [{ sql: 'ALTER TABLE `pulled_links` ADD COLUMN `choice` text' }],
};

/**
 * The one choice a connection made when it was connected ("Ask a connection's
 * one choice on connecting, and change it later", issue 942) - one nullable
 * column on `connector_accounts`; `schema.ts` says what it carries. Gmail's
 * `follows` column stays its own and unread by this.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** the statement landed or did not; the change is
 *   recorded only once it has, in the same `transactionSync` (store.ts).
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** none. Every existing connection
 *   takes null, which a connector that declares no choice reads as it always
 *   has.
 * - **What is in each environment:** Teams, Gmail and Claude Code connections,
 *   none of which declares a choice; all keep their rows whole.
 * - **Rolled back after it has run:** an older release names the columns it
 *   reads and ignores this one; a choice made meanwhile is kept for when the
 *   newer release serves again.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CONNECTION_CHOICE: Change = {
  name: '0065-connection-choice',
  statements: [{ sql: 'ALTER TABLE `connector_accounts` ADD COLUMN `choice` text' }],
};

/**
 * Who set an Item's priority, and the priority a refinement set from what the
 * note said ("Read a priority you say when you capture", issue 1076) - one
 * nullable column on `items` and one on `rewrite_history`, each a change of
 * its own so each is one statement tracked on its own.
 *
 * Their failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): two `ADD COLUMN`s, and no statement that writes to a row.
 * - **If it stops halfway:** the first column exists and the second does not;
 *   the first is recorded as applied, so the next open applies only the second.
 * - **The second time it runs:** neither re-runs once recorded, and SQLite
 *   refuses a column that already exists rather than adding it twice.
 * - **Rows that predate it:** every Item reads NULL, so no Item is marked; a
 *   priority it already holds is protected by the rule that the reading only
 *   fills an empty one, so nothing is backfilled. Every history row reads
 *   NULL, which is true: nothing set a priority before this.
 * - **Rolled back after it has run:** an older release never names either
 *   column, and a `set_priority` it applies leaves the marker unstamped: a
 *   priority set then is still protected by holding a value, and one cleared
 *   then may be filled by a reading still in flight - the whole cost.
 */
const ITEM_PRIORITY_SET_AT: Change = {
  name: '0069-item-priority-set-at',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `priority_set_at` text' }],
};

/** The second of the two columns above, under the same failure modes. */
const REWRITE_HISTORY_PRIORITY_SET: Change = {
  name: '0070-rewrite-history-priority-set',
  statements: [{ sql: 'ALTER TABLE `rewrite_history` ADD COLUMN `priority_set` text' }],
};

/**
 * The time zone a capture was made in, the person's marker on the due date,
 * and the due date a refinement set from what the note said ("Read a due date
 * you say when you capture, on your own calendar", issue 1077) - three
 * nullable columns, each a change of its own so each is one statement tracked
 * on its own.
 *
 * Their failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): three `ADD COLUMN`s, and no statement that writes to a row.
 * - **If it stops halfway:** the columns added so far are recorded as applied,
 *   so the next open applies only the rest.
 * - **The second time it runs:** none re-runs once recorded, and SQLite
 *   refuses a column that already exists rather than adding it twice.
 * - **Rows that predate it:** every Item reads NULL for its zone, so a
 *   re-read of one reads a date only on the zone of the account's latest
 *   capture that carried one, and none while there is none. Every Item reads
 *   NULL for its marker, and a due date it already holds is protected by the
 *   rule that the reading only fills an empty one, so nothing is backfilled.
 *   Every history row reads NULL, which is true: nothing set a due date before.
 * - **Rolled back after it has run:** an older release never names any of the
 *   three; a capture it takes stores no zone and a `set_due_date` it applies
 *   leaves the marker unstamped - a date cleared then may be filled by a
 *   reading still in flight, the same cost `0069-item-priority-set-at` names.
 */
const ITEM_CAPTURED_TIME_ZONE: Change = {
  name: '0072-item-captured-time-zone',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `captured_time_zone` text' }],
};

/** The second of the three columns above, under the same failure modes. */
const ITEM_DUE_DATE_CHOSEN_AT: Change = {
  name: '0073-item-due-date-chosen-at',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `due_date_chosen_at` text' }],
};

/** The third of the three columns above, under the same failure modes. */
const REWRITE_HISTORY_DUE_DATE_SET: Change = {
  name: '0074-rewrite-history-due-date-set',
  statements: [{ sql: 'ALTER TABLE `rewrite_history` ADD COLUMN `due_date_set` text' }],
};

/**
 * The name of the Workspace a refinement settled an Item in from what the note
 * said ("Settle an Any workspace capture in the workspace you name", issue
 * 1078) - one nullable column on the history row, beside `due_date_set`.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** the change is recorded only once applied, so the
 *   next open applies it again from the start - there is one statement.
 * - **The second time it runs:** it does not re-run once recorded, and SQLite
 *   refuses a column that already exists rather than adding it twice.
 * - **Rows that predate it:** every history row reads NULL, which is true:
 *   nothing settled a Workspace before. Nothing is backfilled.
 * - **Rolled back after it has run:** an older release never names the column.
 */
const REWRITE_HISTORY_WORKSPACE_SET: Change = {
  name: '0075-rewrite-history-workspace-set',
  statements: [{ sql: 'ALTER TABLE `rewrite_history` ADD COLUMN `workspace_set` text' }],
};

/**
 * How sure a proposed Panel is, on the Item and on the decision-history entry
 * a filing copies it into ("Propose the closest Panel at capture, and draw a
 * less certain one dashed", issue 1107) - two nullable columns, one change, so
 * they arrive together.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): two `ADD COLUMN`s, and no statement that writes to a row.
 * - **If it stops halfway:** one change is one transaction, so a failure on the
 *   second column takes the first back with it, and the next open applies both.
 * - **The second time it runs:** it does not re-run once recorded.
 * - **Rows that predate it:** NULL in both, which reads as `clear` - how every
 *   earlier proposal was offered. Nothing is backfilled.
 * - **Rolled back after it has run:** an older release never names either
 *   column, and the chips draw as one kind again.
 */
const PROPOSED_PANEL_FIT: Change = {
  name: '0076-proposed-panel-fit',
  statements: [
    { sql: 'ALTER TABLE `items` ADD COLUMN `proposed_panel_fit` text' },
    { sql: 'ALTER TABLE `decision_history` ADD COLUMN `proposed_panel_fit` text' },
  ],
};

/**
 * The names of the Panels a refinement filed a note on from what it said ("List
 * the panels a capture was filed on in What Cockpit changed", issue 1117) - one
 * nullable column on the history row, beside `workspace_set`, holding a JSON
 * array of the names as they were then.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** the change is recorded only once applied, so the
 *   next open applies it again from the start - there is one statement.
 * - **The second time it runs:** it does not re-run once recorded, and SQLite
 *   refuses a column that already exists rather than adding it twice.
 * - **Rows that predate it:** every history row reads NULL, which reads as filed
 *   on nothing, which is true: no refinement filed a note before. Nothing is
 *   backfilled.
 * - **Rolled back after it has run:** an older release never names the column.
 */
const REWRITE_HISTORY_PANELS_FILED_ON: Change = {
  name: '0077-rewrite-history-panels-filed-on',
  statements: [{ sql: 'ALTER TABLE `rewrite_history` ADD COLUMN `panels_filed_on` text' }],
};

/** `isTimestamp` (schema.ts) written out, for the hand-written statements below. */
function timestampCheck(table: string, column: string): string {
  return `CONSTRAINT "${table}_${column}_is_timestamp" CHECK(${column} IS NULL OR (datetime(${column}) IS NOT NULL AND substr(${column}, 11, 1) = 'T' AND substr(${column}, -1) = 'Z' AND length(${column}) >= 20 AND date(${column}) = substr(${column}, 1, 10)))`;
}

/**
 * Each connection's history, and why its next check runs ("See when a pulled
 * connection was checked, and why it failed, from its row's History…", issue
 * 1140) - a new table, its index, and one nullable column on
 * `pulled_connections`; `schema.ts` says what each carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): a `CREATE TABLE`, a `CREATE INDEX` and an `ADD COLUMN`, and
 *   no statement that reads or writes a row.
 * - **If it stops halfway:** one change is one transaction, so a failure on any
 *   statement takes the others back with it, and the next open applies all.
 * - **The second time it runs:** it does not re-run once recorded; the table
 *   and index are `IF NOT EXISTS` besides.
 * - **Rows that predate it:** none in the new table. Every pulled connection
 *   reads `check_reason` NULL, which is the cadence - what its next check is
 *   unless the one before said there was more to do. Nothing is backfilled.
 * - **What is in each environment:** staging and production gain an empty
 *   table, and their pulled connections keep every row whole.
 * - **Rolled back after it has run:** an older release never names the table
 *   or the column; its checks write no line, and the history resumes on the
 *   next release forward.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CONNECTION_HISTORY: Change = {
  name: '0078-connection-history',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`connection_history\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`source_account_id\` text NOT NULL,
	\`outcome\` text NOT NULL,
	\`reason\` text NOT NULL,
	\`message\` text,
	\`message_cut\` integer NOT NULL,
	\`count\` integer NOT NULL,
	\`first_at\` text NOT NULL,
	\`last_at\` text NOT NULL,
	CONSTRAINT "connection_history_outcome_is_known" CHECK(outcome IN ('worked', 'failed')),
	CONSTRAINT "connection_history_message_cut_is_flag" CHECK(message_cut IN (0, 1)),
	CONSTRAINT "connection_history_count_is_positive" CHECK(count >= 1),
	${timestampCheck('connection_history', 'first_at')},
	${timestampCheck('connection_history', 'last_at')}
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `connection_history_newest` ON `connection_history` (`tenant_id`,`source_account_id`,`last_at`)',
    },
    { sql: 'ALTER TABLE `pulled_connections` ADD COLUMN `check_reason` text' },
  ],
};

/**
 * Filing mail on the Panel named after its label or category ("File Outlook
 * mail on the Panel named after its category", issue 1146): the switch on the
 * connection, and the names last reported on each link; `schema.ts` says what
 * each carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): two `ADD COLUMN`s, and no statement that writes to a row.
 * - **If it stops halfway:** one change is one transaction, so a failure on the
 *   second column takes the first back with it. Were one column ever there
 *   without the other, the switch reads as off and a link with no names as no
 *   baseline, so nothing files.
 * - **The second time it runs:** it does not re-run once recorded, and SQLite
 *   refuses a column that already exists rather than adding it twice.
 * - **Rows that predate it:** every connection reads off and every link reads
 *   as having no names recorded; its next report records them and files
 *   nothing. Nothing is backfilled.
 * - **What is in each environment:** real connections in staging and
 *   production, all off until a person ticks the box.
 * - **Rolled back after it has run:** an older release names neither column;
 *   a switch left on is honoured again when the newer release serves.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const FILES_BY_NAME: Change = {
  name: '0078-files-by-name',
  statements: [
    {
      sql: 'ALTER TABLE `connector_accounts` ADD COLUMN `files_by_name` integer DEFAULT 0 NOT NULL CONSTRAINT "connector_accounts_files_by_name_is_a_flag" CHECK(files_by_name IN (0, 1))',
    },
    {
      sql: 'ALTER TABLE `pulled_links` ADD COLUMN `names` text CONSTRAINT "pulled_links_names_is_json" CHECK(names IS NULL OR json_valid(names))',
    },
  ],
};

/**
 * What each check of a connection did ("Say what each check of a connection
 * brought in, closed and sent back", issue 1141) - one nullable column on
 * `connection_history`; `schema.ts` says what it holds.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, no statement that reads or writes a row.
 * - **If it stops halfway:** one change is one transaction, so the column is
 *   added or it is not, and the next open applies it.
 * - **The second time it runs:** it does not re-run once recorded.
 * - **Rows that predate it:** every line reads `did` NULL, which is a check
 *   that did nothing - what none of them recorded. Nothing is backfilled.
 * - **What is in each environment:** staging and production keep every line
 *   whole, each now reading NULL.
 * - **Rolled back after it has run:** an older release never names the column;
 *   its lines record what they did before, and the column stays.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CONNECTION_HISTORY_DID: Change = {
  name: '0079-connection-history-did',
  statements: [{ sql: 'ALTER TABLE `connection_history` ADD COLUMN `did` text' }],
};

/**
 * What a Run sent to Cowork or Claude Code carries ("Send an item to Cowork or
 * Claude Code with its prompt reviewed first", issue 1159): where it was sent,
 * the folder, how far it has got and what it made - four columns on
 * `agent_runs`, which is not rebuilt. `schema.ts` says what each carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): four `ADD COLUMN`s, and no statement that writes to a row.
 * - **If it stops halfway:** one change is one transaction, so a failure on a
 *   later column takes the earlier ones back with it.
 * - **The second time it runs:** it does not re-run once recorded, and SQLite
 *   refuses a column that already exists rather than adding it twice.
 * - **Rows that already break the new rule:** none. Every existing run takes
 *   null in all four, which reads as an Agent's run, as it was.
 * - **What is in each environment:** real runs in staging and production keep
 *   their rows whole; nothing is rewritten.
 * - **Rolled back after it has run:** an older release names the columns it
 *   reads and ignores these, so a sent Run reads as an Agent's run that is
 *   working on a deleted agent until the release goes forward again.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const AGENT_RUNS_SENT_TO_CLAUDE: Change = {
  name: '0080-agent-runs-sent-to-claude',
  statements: [
    {
      sql: 'ALTER TABLE `agent_runs` ADD COLUMN `destination` text CONSTRAINT "agent_runs_destination_is_known" CHECK(destination IS NULL OR destination IN (\'cowork\', \'code\'))',
    },
    { sql: 'ALTER TABLE `agent_runs` ADD COLUMN `folder` text' },
    { sql: 'ALTER TABLE `agent_runs` ADD COLUMN `stage` text' },
    { sql: 'ALTER TABLE `agent_runs` ADD COLUMN `result_url` text' },
  ],
};

/**
 * What Claude said with its last report on a sent Run ("Follow on the row what
 * Claude reports back", issue 1160): one nullable column on `agent_runs`.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`.
 * - **Stopped halfway, or run twice:** a single statement in one transaction;
 *   SQLite refuses a column that already exists.
 * - **Existing rows:** take null, which reads as no note.
 * - **Rolled back after it has run:** an older release names the columns it
 *   reads and ignores this one.
 * - **A backup restored from before it:** the recorded changes are replayed,
 *   so it applies the next time the account is opened.
 */
const AGENT_RUNS_NOTE: Change = {
  name: '0081-agent-runs-note',
  statements: [{ sql: 'ALTER TABLE `agent_runs` ADD COLUMN `note` text' }],
};

/**
 * The source's HTTP status on a failed check ("Show the source's HTTP status
 * on a connection's failed check", issue 1142) - one nullable column on
 * `connection_history`; `schema.ts` says what it holds.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, no statement that reads or writes a row.
 * - **If it stops halfway:** one change is one transaction, so the column is
 *   added or it is not, and the next open applies it.
 * - **The second time it runs:** it does not re-run once recorded.
 * - **Rows that predate it:** every line reads `status` NULL, which is a
 *   failure that gave no status - what none of them recorded. Nothing is
 *   backfilled, and alike failures already folded stay folded.
 * - **What is in each environment:** staging and production keep every line
 *   whole, each now reading NULL.
 * - **Rolled back after it has run:** an older release never names the column;
 *   its lines record no status, and the column stays.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CONNECTION_HISTORY_STATUS: Change = {
  name: '0082-connection-history-status',
  statements: [{ sql: 'ALTER TABLE `connection_history` ADD COLUMN `status` integer' }],
};

/**
 * What Cockpit proposes doing with each Item ("Propose what to do with each
 * item before you look", issue 1161): one nullable JSON column on `items`.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`.
 * - **Stopped halfway, or run twice:** a single statement in one transaction;
 *   SQLite refuses a column that already exists.
 * - **Existing rows:** take null, which the window reads as no proposal yet and
 *   opens on the plain prompt. Nothing is backfilled.
 * - **Rolled back after it has run:** an older release names the columns it
 *   reads and ignores this one.
 * - **A backup restored from before it:** the recorded changes are replayed,
 *   so it applies the next time the account is opened.
 */
const ITEM_CLAUDE_PROPOSALS: Change = {
  name: '0083-item-claude-proposals',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `claude_proposals` text' }],
};

/**
 * The index the live-updates poll reads a connection's new history lines
 * through ("Check a pulled connection now, from its row or its history", issue
 * 1143): one `CREATE INDEX` on `connection_history`.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): an index, and no statement that reads or writes a row.
 * - **If it stops halfway:** one change is one transaction, so the index is
 *   there or it is not, and the next open applies it.
 * - **The second time it runs:** it does not re-run once recorded, and the
 *   statement is `IF NOT EXISTS` besides.
 * - **Rows that predate it:** indexed as the index is built; none is changed.
 * - **What is in each environment:** staging and production keep every line
 *   whole.
 * - **Rolled back after it has run:** an older release never names the index;
 *   SQLite keeps it up to date on each write, which costs a line one more
 *   entry.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CONNECTION_HISTORY_WRITTEN: Change = {
  name: '0084-connection-history-written',
  statements: [
    {
      sql: 'CREATE INDEX IF NOT EXISTS `connection_history_written` ON `connection_history` (`tenant_id`,`last_at`)',
    },
  ],
};

/**
 * What was sent to Claude, kept as an example for later proposals ("Learn from
 * what you sent to Claude", issue 1162): a new table and its index;
 * `schema.ts` says what each column carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): a `CREATE TABLE` and a `CREATE INDEX`, and no statement
 *   that reads or writes a row.
 * - **If it stops halfway:** one change is one transaction, so a failure on
 *   either statement takes the other back with it, and the next open applies
 *   both.
 * - **The second time it runs:** it does not re-run once recorded; both
 *   statements are `IF NOT EXISTS` besides.
 * - **Rows that predate it:** none. Sends made before it left no record and
 *   are not rebuilt - their prompts were never kept - so the first proposals
 *   learn from nothing and are made as before.
 * - **What is in each environment:** staging and production gain an empty
 *   table; every existing row is untouched.
 * - **Rolled back after it has run:** an older release never names the table,
 *   so its sends write no record and the table keeps what it held.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CLAUDE_SENDS: Change = {
  name: '0085-claude-sends',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`claude_sends\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`item_title\` text NOT NULL,
	\`item_description\` text,
	\`proposed_destination\` text NOT NULL,
	\`proposed_folder\` text NOT NULL,
	\`proposed_prompt\` text NOT NULL,
	\`sent_destination\` text NOT NULL,
	\`sent_folder\` text NOT NULL,
	\`sent_prompt\` text NOT NULL,
	\`sent_at\` text NOT NULL,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "claude_sends_proposed_destination_is_known" CHECK(proposed_destination IN ('cowork', 'code')),
	CONSTRAINT "claude_sends_sent_destination_is_known" CHECK(sent_destination IN ('cowork', 'code')),
	${timestampCheck('claude_sends', 'sent_at')}
) STRICT`,
    },
    { sql: 'CREATE INDEX IF NOT EXISTS `claude_sends_tenant_sent_at` ON `claude_sends` (`tenant_id`,`sent_at`)' },
  ],
};

/**
 * The sentences a person chose to remember from an edit ("Remember an edit as a
 * sentence you confirm", issue 1163): a new table and its index; `schema.ts`
 * says what each column carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): a `CREATE TABLE` and a `CREATE INDEX`, and no statement
 *   that reads or writes a row.
 * - **If it stops halfway:** one change is one transaction, so a failure on
 *   either statement takes the other back with it, and the next open applies
 *   both.
 * - **The second time it runs:** it does not re-run once recorded; both
 *   statements are `IF NOT EXISTS` besides.
 * - **Rows that predate it:** none. Nothing was remembered before it, and
 *   proposals made without sentences read exactly as they did.
 * - **What is in each environment:** staging and production gain an empty
 *   table; every existing row is untouched.
 * - **Rolled back after it has run:** an older release never names the table,
 *   so it reads and writes no sentence and the table keeps what it held.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const REMEMBERED_SENTENCES: Change = {
  name: '0086-remembered-sentences',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`remembered_sentences\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text,
	\`source_kind\` text NOT NULL,
	\`action\` text NOT NULL,
	\`sentence\` text NOT NULL,
	\`use_count\` integer DEFAULT 0 NOT NULL,
	\`last_used_at\` text,
	\`created_at\` text NOT NULL,
	CONSTRAINT "remembered_sentences_use_count_is_not_negative" CHECK(use_count >= 0),
	${timestampCheck('remembered_sentences', 'created_at')},
	${timestampCheck('remembered_sentences', 'last_used_at')}
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `remembered_sentences_tenant_source` ON `remembered_sentences` (`tenant_id`,`source_kind`)',
    },
  ],
};

/**
 * Where each Agent went when Agents were retired ("Retire the agents' dock and
 * routines, keeping what each agent knew", issue 1165): two nullable columns on
 * `agents` and one on `remembered_sentences`, with an index that holds a
 * sentence to one per Agent. `schema.ts` says what each carries.
 *
 * **The columns only.** Turning each Agent into a sentence, and disconnecting
 * a routine connection once an account's Agents are done, is
 * `retireAgents` (retire-agents.ts), which the store runs after every change
 * has applied: what a sentence becomes is the product's own rule
 * (`domain/agent-sentence.ts`), which SQL cannot hold, and an Agent it cannot
 * convert has to be logged and passed over rather than fail the change - a
 * change that throws stops every account opening.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): three `ADD COLUMN`s and a `CREATE INDEX`, and no statement
 *   that reads or writes a row.
 * - **If it stops halfway:** one change is one transaction, so a failure on any
 *   statement takes the others back with it, and the next open applies all.
 * - **The second time it runs:** it does not re-run once recorded; SQLite
 *   refuses a column that already exists, which the transaction makes safe.
 * - **Rows that predate it:** every Agent reads not yet retired and every
 *   sentence reads as remembered from an edit, which is what each was.
 * - **What is in each environment:** production holds one Agent and two
 *   routine connections; staging is read before this merges. Neither is
 *   touched by this change, only by the retirement after it.
 * - **Rolled back after it has run:** an older release names none of the
 *   columns; it would draw the dock again from the kept Agents, and a sentence
 *   already written stays a sentence.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened, and the
 *   retirement after it converts what the backup held.
 */
const AGENTS_REMEMBERED: Change = {
  name: '0087-agents-remembered',
  statements: [
    { sql: `ALTER TABLE \`agents\` ADD COLUMN \`retired_at\` text ${timestampCheck('agents', 'retired_at')}` },
    { sql: 'ALTER TABLE `agents` ADD COLUMN `retired_as` text' },
    { sql: 'ALTER TABLE `remembered_sentences` ADD COLUMN `agent_id` text' },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `remembered_sentences_one_per_agent` ON `remembered_sentences` (`agent_id`) WHERE `agent_id` IS NOT NULL',
    },
  ],
};

/**
 * How many messages a pulled check's complete listing returned ("Say how many
 * messages each pulled check listed, on its history line", issue 1196): one
 * nullable column on `connection_history`; `schema.ts` says what it holds.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, no statement that reads or writes a row.
 * - **Stopped halfway, or run twice:** a single statement in one transaction;
 *   SQLite refuses a column that already exists.
 * - **Rows that predate it:** take null, which reads as no count. Nothing is
 *   backfilled, and lines already folded stay folded.
 * - **What is in each environment:** staging and production keep every line
 *   whole, each now reading NULL.
 * - **Rolled back after it has run:** an older release never names the column;
 *   its lines record no count, and the column stays.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CONNECTION_HISTORY_LISTED: Change = {
  name: '0088-connection-history-listed',
  statements: [{ sql: 'ALTER TABLE `connection_history` ADD COLUMN `listed` integer' }],
};

/**
 * How wide a Panel's columns may be made ("Split a wide Panel's rows into
 * columns, at a minimum width set in its settings", issue 1207): one nullable
 * column on `panels`; `schema.ts` says what it holds and why it has no CHECK.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway, or runs twice:** one statement in the transaction
 *   that records it; SQLite refuses a column that already exists.
 * - **Rows that already break the new rule:** there can be none. Every Panel
 *   takes NULL, which is one list - the way it was already drawn.
 * - **What is in each environment:** every Panel reads one list.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a Panel set to columns is drawn as one list until the release goes
 *   forward again.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PANEL_COLUMNS: Change = {
  name: '0089-panel-columns',
  statements: [{ sql: 'ALTER TABLE `panels` ADD COLUMN `columns` text' }],
};

/**
 * A Workspace's band, top bar and page grey, taken off `workspaces` now that
 * they are the palette's rather than the row's ("Drop a Workspace's band, top
 * bar and page grey columns from every account's store", issue 1214). Only the
 * accent is stored; repo.ts gives the other three from the theme it names.
 *
 * **The contract half of an expand-then-contract**, a release after "Stop
 * storing a Workspace's band, top bar and page grey" (issue 1213) stopped every
 * read and write naming them (deployment, "Migrations and rollback").
 *
 * **A plain `DROP COLUMN` each, not a table rebuild.** SQLite refuses to drop a
 * column carried by an index, a primary key or a CHECK, and none of the three
 * is: `workspaces_tenant_live_folded_name` names `tenant_id` and `folded_name`,
 * and the table's two CHECKs name `created_at` and `deleted_at`.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **If it stops halfway:** the three drops and the record that they ran
 *   commit in one `transactionSync` (store.ts), so an account has all three
 *   columns or none, and no record of the change; the next open retries it
 *   whole.
 * - **The second time it runs:** only an unfinished change runs again, and an
 *   unfinished one left all three columns. SQLite has no `DROP COLUMN IF
 *   EXISTS`, so that transaction is what makes a retry safe.
 * - **Rows that break the new rule:** none are refused. What goes is three
 *   copies of colours the accent already implies, which is why it is promoted
 *   only once staging's and production's `pnpm backup:export` shows every
 *   stored set is a palette entry, past or present, or the columns' defaults.
 * - **What is in each environment:** staging, production and the guest account
 *   drop on their next open, and the guest's nightly rebuild replays it; a
 *   laptop on its next `pnpm dev`.
 * - **Rolled back after it has run:** a release before issue 1213 names the
 *   columns, and every Workspace read fails. That is the rollback floor, and
 *   going back past it takes a restore.
 * - **A backup restored from before it:** the restore replays only the changes
 *   the backup recorded, so the columns come back with its rows, and this drop
 *   runs again as the restore brings the account up to date.
 */
const DROP_WORKSPACE_COLOURS: Change = {
  name: '0090-drop-workspace-colours',
  statements: [
    { sql: 'ALTER TABLE `workspaces` DROP COLUMN `bar`' },
    { sql: 'ALTER TABLE `workspaces` DROP COLUMN `ground`' },
    { sql: 'ALTER TABLE `workspaces` DROP COLUMN `header`' },
  ],
};

/**
 * A due date a connection gives each Item it brings in ("Give each email a
 * Gmail or Outlook connection brings in a due date a set number of days out",
 * issue 1409): the days on the connection, and the date it gave on each link;
 * `schema.ts` says what each carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): two `ADD COLUMN`s, nullable, and no statement that writes
 *   to a row. `pnpm backup:export` runs before the deploy that carries it.
 * - **If it stops halfway:** one change is one transaction, so a failure on the
 *   second column takes the first back with it. Were one column ever there
 *   without the other, a connection with no days gives no date and a link with
 *   no date is never "still the connection's", so nothing is written.
 * - **The second time it runs:** it does not re-run once recorded, and SQLite
 *   refuses a column that already exists rather than adding it twice.
 * - **Rows that predate it:** every connection reads none and every link reads
 *   as having given no date. Nothing is backfilled.
 * - **What is in each environment:** real connections and links in staging and
 *   production, all reading none until a person ticks the box.
 * - **Rolled back after it has run:** an older release names neither column;
 *   days left on a connection are honoured again when the newer release
 *   serves, and a date already given stays on its Item as any date does.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const DUE_IN_DAYS: Change = {
  name: '0091-due-in-days',
  statements: [
    {
      sql: 'ALTER TABLE `connector_accounts` ADD COLUMN `due_in_days` integer CONSTRAINT "connector_accounts_due_in_days_is_in_range" CHECK(due_in_days IS NULL OR due_in_days BETWEEN 1 AND 365)',
    },
    {
      sql: 'ALTER TABLE `pulled_links` ADD COLUMN `given_due_date` text CONSTRAINT "pulled_links_given_due_date_is_date" CHECK(given_due_date IS NULL OR (date(given_due_date) IS NOT NULL AND date(given_due_date) = given_due_date))',
    },
  ],
};

/**
 * What a repeating Item repeats by ("Repeat an Item on a schedule, so it comes
 * back every Monday or every quarter", issue 1405): a new table, `series`, and
 * one nullable column on `items` naming the series an Item is an occurrence of;
 * `schema.ts` says what each carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): a `CREATE TABLE` and an `ADD COLUMN`, and no statement that
 *   reads or writes a row. It is the whole of the expand; there is no contract
 *   step.
 * - **If it stops halfway:** one change is one transaction, so a failure on
 *   either statement takes the other back, and the next open applies both.
 * - **The second time it runs:** it does not re-run once recorded; the table is
 *   `IF NOT EXISTS`, and SQLite refuses a column that already exists, which the
 *   transaction makes safe.
 * - **Rows that predate it:** none in the table, and every Item reads NULL: it
 *   repeats nothing. Nothing is backfilled.
 * - **What is in each environment:** staging and production gain an empty table
 *   and a NULL on every Item; no series exists until a person sets one, so
 *   nothing is written on deploy.
 * - **Rolled back after it has run:** an older release names neither, so it
 *   reads every Item as one that does not repeat; the table and column keep
 *   what they held.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const SERIES: Change = {
  name: '0092-series',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`series\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`frequency\` text NOT NULL,
	\`next_on\` text NOT NULL,
	\`due_after_days\` integer,
	\`time_zone\` text NOT NULL,
	\`stopped_at\` text,
	\`created_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	CONSTRAINT "series_next_on_is_date" CHECK(next_on IS NULL OR (date(next_on) IS NOT NULL AND date(next_on) = next_on)),
	CONSTRAINT "series_due_after_days_is_not_negative" CHECK(due_after_days >= 0),
	${timestampCheck('series', 'stopped_at')},
	${timestampCheck('series', 'created_at')},
	${timestampCheck('series', 'updated_at')}
) STRICT`,
    },
    {
      sql: 'ALTER TABLE `items` ADD COLUMN `series_id` text REFERENCES `series`(`id`) ON UPDATE no action ON DELETE restrict',
    },
  ],
};

/**
 * The two days a series counts by once it brings its Items back ("Bring a
 * repeating Item back on its day, as a fresh copy", issue 1407): `anchor_on`,
 * the *Next on* a person last set, which a monthly 31st is counted from, and
 * `last_on`, the day it last came round; `schema.ts` says what each carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): two `ADD COLUMN`s, and no statement that reads or writes a
 *   row. It is the whole of the expand; there is no contract step.
 * - **If it stops halfway:** one change is one transaction, so a failure on
 *   either statement takes the other back, and the next open applies both.
 * - **The second time it runs:** it does not re-run once recorded, and SQLite
 *   refuses a column that already exists, which the transaction makes safe.
 * - **Rows that predate it:** a series set before it reads NULL for both: it
 *   has never come round, and counts from its own *Next on*, which coming round
 *   then keeps as its anchor. Nothing is backfilled.
 * - **What is in each environment:** a series exists only where a person set
 *   one since `0092-series`; each gains two NULLs, and nothing is written on deploy.
 * - **Rolled back after it has run:** an older release names neither column and
 *   brings nothing back, but its *Next on* moves leave `anchor_on` behind. On
 *   rolling forward an anchor `next_on` is no longer counted from is read as
 *   `next_on` (`countedFrom`), so the series comes round on the day it shows.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const SERIES_DAYS: Change = {
  name: '0093-series-days',
  statements: [
    {
      sql: 'ALTER TABLE `series` ADD COLUMN `anchor_on` text CONSTRAINT "series_anchor_on_is_date" CHECK(anchor_on IS NULL OR (date(anchor_on) IS NOT NULL AND date(anchor_on) = anchor_on))',
    },
    {
      sql: 'ALTER TABLE `series` ADD COLUMN `last_on` text CONSTRAINT "series_last_on_is_date" CHECK(last_on IS NULL OR (date(last_on) IS NOT NULL AND date(last_on) = last_on))',
    },
  ],
};

/**
 * What each copy of a recurring item is made from ("Make each copy of a
 * recurring item from its own series", issue 1448): four nullable columns on
 * `series` - the Workspace, title, description and priority - and a new table,
 * `series_panels`, of the Panels each copy is filed on; `schema.ts` says what
 * each carries. The expand half: `0095-series-masters-from-latest-copy` fills
 * them.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): four `ADD COLUMN`s and a `CREATE TABLE`, and no statement
 *   that reads or writes a row.
 * - **If it stops halfway:** one change is one transaction, so a failure on any
 *   statement takes the others back, and the next open applies all.
 * - **The second time it runs:** it does not re-run once recorded; the table is
 *   `IF NOT EXISTS`, and SQLite refuses a column that already exists, which the
 *   transaction makes safe.
 * - **Rows that predate it:** every series reads NULL in all four and files on
 *   no Panel until the next change fills it, which runs in the same opening.
 * - **What is in each environment:** a series exists only where a person set
 *   one with the Repeats chip; each gains four NULLs.
 * - **Rolled back after it has run:** an older release names none of them and
 *   copies from the latest occurrence, as it did.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const SERIES_MASTERS: Change = {
  name: '0094-series-masters',
  statements: [
    {
      sql: 'ALTER TABLE `series` ADD COLUMN `workspace_id` text REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE restrict',
    },
    { sql: 'ALTER TABLE `series` ADD COLUMN `title` text' },
    { sql: 'ALTER TABLE `series` ADD COLUMN `description` text' },
    {
      sql: `ALTER TABLE \`series\` ADD COLUMN \`priority\` text CONSTRAINT "series_priority_is_known" CHECK(priority IN ('low', 'normal', 'high'))`,
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS \`series_panels\` (
	\`tenant_id\` text NOT NULL,
	\`series_id\` text NOT NULL,
	\`panel_id\` text NOT NULL,
	\`position\` integer NOT NULL,
	\`created_at\` text NOT NULL,
	PRIMARY KEY(\`series_id\`, \`panel_id\`),
	FOREIGN KEY (\`series_id\`) REFERENCES \`series\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`panel_id\`) REFERENCES \`panels\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "series_panels_position_is_an_order" CHECK(position >= 0),
	${timestampCheck('series_panels', 'created_at')}
) STRICT`,
    },
  ],
};

/** The latest Item of the series aliased `s`, dismissed or not - the order the account's alarm read it in until "Recurring items: ones made in the Recurring items window do not follow the new chip…" (issue 2236) removed the bring-back. */
const LATEST_COPY_OF = (s: string) =>
  `(SELECT i.id FROM items AS i WHERE i.tenant_id = ${s}.tenant_id AND i.series_id = ${s}.id
     ORDER BY i.created_at DESC, i.id DESC LIMIT 1)`;

/** A running series of `s` holding nothing yet: what the change fills, and all it touches. */
const RUNNING_AND_EMPTY = (s: string) => `${s}.stopped_at IS NULL AND ${s}.title IS NULL`;

/** A series of `s` with a latest Item in a Workspace still there - what it can be made a recurring item from. */
const HAS_A_COPY_TO_FILL_FROM = (s: string) =>
  `EXISTS (SELECT 1 FROM items AS c JOIN workspaces AS w ON w.id = c.workspace_id AND w.tenant_id = c.tenant_id AND w.deleted_at IS NULL
            WHERE c.id = ${LATEST_COPY_OF(s)})`;

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

/** Space, tab, line feed and carriage return: what a title or next action is trimmed of before it counts as saying something. */
const BLANKS = `' ' || char(9) || char(10) || char(13)`;

/**
 * Every series the Repeats chip set becomes a recurring item that owns its
 * content ("Make each copy of a recurring item from its own series", issue
 * 1448; "Make a recurring item from its own list, and copy each occurrence from
 * it", issue 1444): its Workspace, title, description and priority from its
 * latest Item, dismissed or not, and its Panels from that Item's live filings,
 * in the order the Item was filed on them. A stopped series is left stopped and
 * empty.
 *
 * **A latest Item with no title gives the Item's label**, as its row shows it
 * (`itemLabel`): its next action on one line, or *Untitled*. A run of spaces
 * inside a next action is kept as it is, where the row closes it up.
 *
 * Its failure modes, per the `scoping` skill and issue 1444's:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): an `UPDATE` that stops, an `INSERT` of filings and an
 *   `UPDATE` that fills, each only on a running series whose content is empty.
 *   No Item, filing or file is touched. `pnpm backup:export` runs before the
 *   deploy that carries it.
 * - **Stops halfway:** one change is one transaction with its record
 *   (`transactionSync`, store.ts), so every running series in the account gets
 *   its content or none does, and an unrecorded change runs again on the next
 *   opening.
 * - **Runs twice:** it fills only series whose content is empty, so a second
 *   run finds nothing to fill; the Panels are written first, while the content
 *   is still empty, and a filing already there is kept (`DO NOTHING`).
 * - **Rows that break the rule:** a running series no Item names, or whose
 *   latest Item's Workspace is gone, is stopped and logged rather than filled
 *   with blanks (`leavesAlone` counts them before anything runs, and the store
 *   logs the count). A latest Item with no title gives the Item's label, as
 *   above.
 * - **Environments:** production holds no series (product owner, 2026-10-23)
 *   unless the old chip is used first; staging and local stores may hold some,
 *   so it opens cleanly over none and over many, set-based, with no parameter
 *   count growing with them.
 * - **Interruption points:** before it runs nothing reads the new content,
 *   since the store applies its changes before its alarm or any read
 *   (`#bringUpToDate`, store.ts); during it, the transaction lands whole or not
 *   at all; after it, a copy is made from the series alone.
 * - **Rolled back after it has run:** an older release copies from the latest
 *   occurrence again and reads none of the content; a series it sets is empty
 *   when the newer release is back, so the Repeats chip fills it on its next
 *   change and the alarm stops it rather than write an Item with nothing in it.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
function seriesMastersFromLatestCopy(accountId: string): Change {
  return {
    name: '0095-series-masters-from-latest-copy',
    leavesAlone: {
      count: {
        sql: `SELECT count(*) AS n FROM series AS s
               WHERE s.tenant_id = ? AND ${RUNNING_AND_EMPTY('s')} AND NOT ${HAS_A_COPY_TO_FILL_FROM('s')}`,
        params: [accountId],
      },
      because: 'Running series no Item names, or whose Workspace is gone, were stopped rather than given nothing to copy',
    },
    statements: [
      {
        sql: `UPDATE series AS s SET stopped_at = ${NOW}
               WHERE s.tenant_id = ? AND ${RUNNING_AND_EMPTY('s')} AND NOT ${HAS_A_COPY_TO_FILL_FROM('s')}`,
        params: [accountId],
      },
      {
        sql: `INSERT INTO series_panels (tenant_id, series_id, panel_id, position, created_at)
              SELECT s.tenant_id, s.id, f.panel_id,
                     ROW_NUMBER() OVER (PARTITION BY s.id ORDER BY f.created_at, f.panel_id) - 1, ${NOW}
                FROM series AS s
                JOIN items AS c ON c.id = ${LATEST_COPY_OF('s')}
                JOIN panel_items AS f ON f.tenant_id = s.tenant_id AND f.item_id = c.id
                JOIN panels AS p ON p.id = f.panel_id AND p.tenant_id = s.tenant_id AND p.deleted_at IS NULL AND p.kind = 'items'
                JOIN dashboards AS d ON d.id = p.dashboard_id AND d.tenant_id = s.tenant_id AND d.deleted_at IS NULL
                                    AND d.workspace_id = c.workspace_id
               WHERE s.tenant_id = ? AND ${RUNNING_AND_EMPTY('s')}
              ON CONFLICT DO NOTHING`,
        params: [accountId],
      },
      {
        sql: `UPDATE series
                 SET workspace_id = latest.workspace_id,
                     title = CASE
                               WHEN trim(latest.title, ${BLANKS}) <> '' THEN latest.title
                               WHEN trim(coalesce(latest.next_action, ''), ${BLANKS}) <> ''
                                 THEN trim(replace(replace(replace(latest.next_action, char(13), ' '), char(10), ' '), char(9), ' '))
                               ELSE ?
                             END,
                     description = latest.description,
                     priority = latest.priority
                FROM (SELECT s.id AS series_id, c.workspace_id, c.title, c.next_action, c.description, c.priority
                        FROM series AS s JOIN items AS c ON c.id = ${LATEST_COPY_OF('s')}
                       WHERE s.tenant_id = ?) AS latest
               WHERE series.id = latest.series_id AND series.tenant_id = ? AND ${RUNNING_AND_EMPTY('series')}`,
        params: [UNTITLED, accountId, accountId],
      },
    ],
  };
}

/**
 * When an Item started waiting for a reply ("Set an Item Waiting for reply, and
 * wait again after chasing", issue 1463): one nullable column on `items`, the
 * third time `itemStatus` reads; `schema.ts` says what it carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that reads or writes a
 *   row. It is the whole of the expand; there is no contract step.
 * - **If it stops halfway:** it cannot. One statement, committed with the
 *   record that it ran in one `transactionSync` (store.ts), so an account has
 *   the column or does not, and the next open applies it.
 * - **The second time it runs:** it does not, having been recorded; a change
 *   that failed is not recorded, so it runs again on the next open.
 * - **Rows that break the new rule:** none can; every existing Item reads NULL,
 *   which is not waiting. Nothing is backfilled.
 * - **What is in each environment:** real Items in staging and production, each
 *   gaining a NULL; nothing is written on deploy.
 * - **Interruptible at:** an account opening mid-change, where the transaction
 *   rolls back and the account answers as before.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a waiting Item reads there as To do or In progress with its due date, and
 *   loses nothing.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_WAITING_SINCE: Change = {
  name: '0096-item-waiting-since',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `waiting_since` text' }],
};

/**
 * How many days *Wait for reply…* starts on ("Choose in Settings how many days
 * to wait for a reply", issue 1465): one row per account, the shape
 * `ITEM_FORM_PRESENTATION` is; `schema.ts` says what it carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `CREATE TABLE`, and no statement that reads or writes a
 *   row. It is the whole of the expand; there is no contract step.
 * - **If it stops halfway:** it cannot. One statement, committed with the
 *   record that it ran in one `transactionSync` (store.ts), so an account has
 *   the table or does not, and the next open applies it.
 * - **The second time it runs:** it does not, having been recorded; a change
 *   that failed is not recorded, so it runs again on the next open.
 * - **Rows that break the new rule:** none can; the table starts empty, and an
 *   account with no row reads as 3 (`getFollowUpDays`).
 * - **What is in each environment:** real data in staging and production, none
 *   of it touched; nothing is written on deploy.
 * - **Interruptible at:** an account opening mid-change, where the transaction
 *   rolls back and the account answers as before.
 * - **Rolled back after it has run:** an older release never names the table,
 *   so its popover starts on 3, and a number chosen is unread until the
 *   release goes forward again.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ACCOUNT_FOLLOW_UPS: Change = {
  name: '0097-account-follow-ups',
  statements: [
    {
      sql: `CREATE TABLE \`account_follow_ups\` (
	\`tenant_id\` text PRIMARY KEY NOT NULL,
	\`days\` integer NOT NULL,
	CONSTRAINT "account_follow_ups_days_is_in_range" CHECK(days BETWEEN 1 AND 365)
) STRICT`,
    },
  ],
};

/**
 * The account's Email to Cockpit address ("Get an Email to Cockpit address,
 * and receive mail at it", issue 1466): one row per account, the shape
 * `ACCOUNT_FOLLOW_UPS` is; `schema.ts` says what it carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `CREATE TABLE`, and no statement that reads or writes a
 *   row. It is the whole of the expand; there is no contract step.
 * - **If it stops halfway:** it cannot. One statement, committed with the
 *   record that it ran in one `transactionSync` (store.ts).
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that break the new rule:** none can; the table starts empty, since
 *   no account has an address before this release.
 * - **What is in each environment:** real data in staging and production, none
 *   of it touched; nothing is written on deploy.
 * - **Interruptible at:** an account opening mid-change, where the transaction
 *   rolls back and the account answers as before.
 * - **Rolled back after it has run:** an older release never names the table,
 *   so it draws no address and has no email event to receive mail with; an
 *   address got is held again when the release goes forward.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ACCOUNT_EMAIL_ADDRESS: Change = {
  name: '0098-account-email-address',
  statements: [
    {
      sql: `CREATE TABLE \`account_email_address\` (
	\`tenant_id\` text PRIMARY KEY NOT NULL,
	\`local_part\` text NOT NULL,
	\`held_at\` text NOT NULL,
	CONSTRAINT "account_email_address_held_at_is_timestamp" CHECK(held_at IS NULL OR (datetime(held_at) IS NOT NULL AND substr(held_at, 11, 1) = 'T' AND substr(held_at, -1) = 'Z' AND length(held_at) >= 20 AND date(held_at) = substr(held_at, 1, 10)))
) STRICT`,
    },
  ],
};

/**
 * The notes added to an Item after it was captured ("Capture append: add to
 * the Item you just captured with an Add to this button", issue 1640): a table
 * of its own beside `items`, which is untouched; `schema.ts` says what each
 * column carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `CREATE TABLE` and its index, and no statement that
 *   reads or writes a row. It is the whole of the expand; there is no contract
 *   step. `pnpm backup:export` runs before the deploy that carries it.
 * - **If it stops halfway:** it cannot. The statements commit with the record
 *   that they ran in one `transactionSync` (store.ts), so a store has the table
 *   and its index or neither, and the next request retries.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that break the new rule:** none can; the table starts empty, and an
 *   Item with no additions reads as it always did.
 * - **What is in each environment:** real Items in staging and production, none
 *   of them touched; nothing is written on deploy.
 * - **Interruptible at:** an account opening mid-change, where the transaction
 *   rolls back and the account answers as before.
 * - **Rolled back after it has run:** an older release never names the table,
 *   so its Details tab shows the captured message alone and its routes refuse
 *   `append_to_item` as unknown; the rows stay, and show again when the release
 *   goes forward.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_ADDITIONS: Change = {
  name: '0099-item-additions',
  statements: [
    {
      sql: `CREATE TABLE \`item_additions\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`message\` text NOT NULL,
	\`created_at\` text NOT NULL,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "item_additions_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `item_additions_tenant_item` ON `item_additions` (`tenant_id`,`item_id`)',
    },
  ],
};

/**
 * The conversations Items follow at their source ("A Gmail starred
 * conversation is one Item whose status follows who wrote last", issue 1705): a
 * table of its own beside `items` and `pulled_links`, both untouched;
 * `schema.ts` says what each column carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `CREATE TABLE` and its index, and no statement that
 *   reads or writes a row. It is the whole of the expand; there is no contract
 *   step. `pnpm backup:export` runs before the deploy that carries it.
 * - **If it stops halfway:** it cannot. The statements commit with the record
 *   that they ran in one `transactionSync` (store.ts), so a store has the table
 *   and its index or neither, and the next request retries.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that break the new rule:** none can; the table starts empty. Items a
 *   star brought in one email at a time stay as they are and never follow.
 * - **What is in each environment:** real Items and connections in staging and
 *   production, none of them touched; nothing is written on deploy.
 * - **Interruptible at:** an account opening mid-change, where the transaction
 *   rolls back and the account answers as before.
 * - **Rolled back after it has run:** an older release never names the table,
 *   so its rows show each followed Item's source and sender, and a Gmail
 *   connection following the star reads stars by email again; the rows stay,
 *   and show again when the release goes forward.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_CONVERSATIONS: Change = {
  name: '0100-item-conversations',
  statements: [
    {
      sql: `CREATE TABLE \`item_conversations\` (
	\`tenant_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`connector_id\` text NOT NULL,
	\`external_account_key\` text NOT NULL,
	\`conversation_id\` text NOT NULL,
	\`link\` text NOT NULL,
	\`last_by\` text NOT NULL,
	\`last_from\` text,
	\`last_at\` text NOT NULL,
	\`last_excerpt\` text NOT NULL,
	\`message_count\` integer NOT NULL,
	\`started_at\` text NOT NULL,
	\`with_whom\` text,
	\`draft_id\` text,
	\`status_before_draft\` text,
	PRIMARY KEY(\`item_id\`, \`connector_id\`, \`external_account_key\`, \`conversation_id\`),
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "item_conversations_last_by_is_known" CHECK(last_by IN ('you', 'them')),
	CONSTRAINT "item_conversations_message_count_is_positive" CHECK(message_count > 0),
	CONSTRAINT "item_conversations_last_at_is_timestamp" CHECK(last_at IS NULL OR (datetime(last_at) IS NOT NULL AND substr(last_at, 11, 1) = 'T' AND substr(last_at, -1) = 'Z' AND length(last_at) >= 20 AND date(last_at) = substr(last_at, 1, 10))),
	CONSTRAINT "item_conversations_started_at_is_timestamp" CHECK(started_at IS NULL OR (datetime(started_at) IS NOT NULL AND substr(started_at, 11, 1) = 'T' AND substr(started_at, -1) = 'Z' AND length(started_at) >= 20 AND date(started_at) = substr(started_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `item_conversations_by_conversation` ON `item_conversations` (`connector_id`,`external_account_key`,`conversation_id`)',
    },
  ],
};

/**
 * When an Item stopped following its conversation (`item_conversations.stopped_at`,
 * whose meaning `schema.ts` gives): a nullable column added, nothing else.
 * A change of its own rather than an edit of `0100-item-conversations`, so a
 * store that already ran that one gains the column too.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ALTER TABLE ADD
 *   COLUMN`, every row null, which is "still following" - what every row was.
 * - **If it stops halfway, or runs twice:** it commits with its record in one
 *   transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a stopped Item follows again until the release goes forward.
 */
const ITEM_CONVERSATIONS_STOPPED: Change = {
  name: '0101-item-conversations-stopped',
  statements: [
    {
      sql: `ALTER TABLE \`item_conversations\` ADD COLUMN \`stopped_at\` text ${timestampCheck('item_conversations', 'stopped_at')}`,
    },
  ],
};

/**
 * Where the draft an Item waits on opens (`item_conversations.draft_link`,
 * whose meaning `schema.ts` gives): a nullable column added, nothing else.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ALTER TABLE ADD
 *   COLUMN`, every row null, which links the conversation - what every row did.
 * - **If it stops halfway, or runs twice:** it commits with its record in one
 *   transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so Open goes to the conversation again while a draft is unsent; the
 *   column's values stay, and a draft recorded meanwhile keeps a link that a
 *   later release still reads.
 */
const ITEM_CONVERSATIONS_DRAFT_LINK: Change = {
  name: '0102-item-conversations-draft-link',
  statements: [{ sql: 'ALTER TABLE `item_conversations` ADD COLUMN `draft_link` text' }],
};

/**
 * Adds when a check began to its line of a connection's history (`0103-connection-history-started-at`,
 * issue 1725): NULL for a delivery and for every line written before it, which
 * a release before it ignores. Expand only.
 */
const CONNECTION_HISTORY_STARTED_AT: Change = {
  name: '0103-connection-history-started-at',
  statements: [{ sql: 'ALTER TABLE `connection_history` ADD COLUMN `started_at` text' }],
};

/**
 * The fingerprint of a draft Claude wrote (`item_conversations.claude_draft_digest`,
 * whose meaning `schema.ts` gives; "Mail follow-up: a Claude draft looks like
 * any other and cannot be redone…", issue 1732): a nullable column added,
 * nothing else. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ALTER TABLE ADD
 *   COLUMN`, every row null, which is a draft of yours - so every draft made
 *   before it is never rewritten.
 * - **If it stops halfway, or runs twice:** it commits with its record in one
 *   transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so every draft reads as *Draft started* and none is rewritten; a
 *   fingerprint left on a row whose draft that release sends or deletes is
 *   cleared by the next draft recorded there, and a draft mistaken for Claude's
 *   meanwhile is still read back and kept where it was edited.
 */
const ITEM_CONVERSATIONS_CLAUDE_DRAFT_DIGEST: Change = {
  name: '0104-item-conversations-claude-draft-digest',
  statements: [{ sql: 'ALTER TABLE `item_conversations` ADD COLUMN `claude_draft_digest` text' }],
};

/**
 * What a source granted a connection (`connector_accounts.granted`, whose
 * meaning `schema.ts` gives; "Read pasted Teams links: connecting Teams asks
 * for no read permission", issue 1754): a nullable column added, nothing else.
 * Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ALTER TABLE ADD
 *   COLUMN`, every row null, which reads as granting nothing, as every
 *   connection made before it did.
 * - **If it stops halfway, or runs twice:** it commits with its record in one
 *   transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a connection reads as granting nothing; the next reconnect there
 *   leaves what was stored, and a release that returns reads it again.
 */
const CONNECTOR_ACCOUNTS_GRANTED: Change = {
  name: '0106-connector-accounts-granted',
  statements: [{ sql: 'ALTER TABLE `connector_accounts` ADD COLUMN `granted` text' }],
};

/**
 * When an Item landed on a Panel (`panel_items.filed_at`, whose meaning
 * `schema.ts` gives; "Capture: offer today's and this week's most-used
 * Panels…", issue 1743), and the index the most-used read ranges over. Expand
 * only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN` and
 *   one `CREATE INDEX`. Every existing row is left null, which is "not
 *   counted"; nothing is backfilled or guessed from `created_at`.
 * - **If it stops halfway, or runs twice:** both commit with the change's record
 *   in one transaction, and once recorded it never runs again; the index is
 *   `IF NOT EXISTS` besides.
 * - **Rolled back after it has run:** an older release rewrites a Panel's rows
 *   without the column, so they go back to null and count less until filed again.
 */
const PANEL_ITEMS_FILED_AT: Change = {
  name: '0105-panel-items-filed-at',
  statements: [
    { sql: `ALTER TABLE \`panel_items\` ADD COLUMN \`filed_at\` text ${timestampCheck('panel_items', 'filed_at')}` },
    { sql: 'CREATE INDEX IF NOT EXISTS `panel_items_tenant_filed` ON `panel_items` (`tenant_id`,`filed_at`)' },
  ],
};

/**
 * Your Cockpit alias on a connection's mailbox (`connector_accounts.own_alias`,
 * whose meaning `schema.ts` gives; "Outlook capture: a mail you Cc to your
 * Cockpit alias arrives To do…", issue 1760): a nullable column added, nothing
 * else. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ALTER TABLE ADD
 *   COLUMN`, every row null, which reads as no alias, the behaviour every
 *   connection had before it.
 * - **If it stops halfway, or runs twice:** it commits with its record in one
 *   transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a connection behaves as having no alias; a release that returns reads
 *   it again.
 */
const CONNECTOR_ACCOUNTS_OWN_ALIAS: Change = {
  name: '0107-connector-accounts-own-alias',
  statements: [{ sql: 'ALTER TABLE `connector_accounts` ADD COLUMN `own_alias` text' }],
};

/**
 * Where an Item sits in another ("Brainstorming: give every Panel an Item and
 * store filings as Item-in-Item relations", issue 1824): the `item_children`
 * table and its two indexes, the two counts on `items`, and `panels.item_id`
 * with its unique index; `schema.ts` says what each carries. Expand only: the
 * rows are `0109-panels-become-items`'s.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: a `CREATE TABLE`,
 *   three `ADD COLUMN`s and three indexes, and no statement that writes a row.
 * - **If it stops halfway, or runs twice:** it commits with its record in one
 *   transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release names none of it and
 *   writes `panel_items` alone, which the switch's copy step repairs (issue 1825).
 */
const ITEM_CHILDREN: Change = {
  name: '0108-item-children',
  statements: [
    {
      sql: `CREATE TABLE \`item_children\` (
	\`tenant_id\` text NOT NULL,
	\`parent_id\` text NOT NULL,
	\`child_id\` text NOT NULL,
	\`position\` integer DEFAULT 0 NOT NULL,
	\`x\` real,
	\`y\` real,
	\`w\` real,
	\`h\` real,
	\`collapsed\` integer DEFAULT 0 NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	PRIMARY KEY(\`parent_id\`, \`child_id\`),
	FOREIGN KEY (\`parent_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`child_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "item_children_position_is_an_order" CHECK(position >= 0),
	CONSTRAINT "item_children_collapsed_is_a_flag" CHECK(collapsed IN (0, 1)),
	${timestampCheck('item_children', 'created_at')},
	${timestampCheck('item_children', 'deleted_at')}
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `item_children_tenant_child` ON `item_children` (`tenant_id`,`child_id`) WHERE `deleted_at` IS NULL',
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `item_children_tenant_parent` ON `item_children` (`tenant_id`,`parent_id`) WHERE `deleted_at` IS NULL',
    },
    { sql: 'ALTER TABLE `items` ADD COLUMN `children_count` integer DEFAULT 0 NOT NULL' },
    { sql: 'ALTER TABLE `items` ADD COLUMN `children_done` integer DEFAULT 0 NOT NULL' },
    { sql: 'ALTER TABLE `panels` ADD COLUMN `item_id` text' },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `panels_item` ON `panels` (`item_id`) WHERE `item_id` IS NOT NULL',
    },
  ],
};

/**
 * Every live Panel becomes an Item, and every filing on one is also held by
 * that Item (issue 1824), in one transaction per account, after
 * `0108-item-children` as the Agents' retirement runs after its columns.
 * Reads still come from `panel_items`.
 *
 * - **Every live Panel's Item** - filter and text Panels included - is
 *   `internal`, carries the Panel's title and Workspace, has its texts settled
 *   at the Panel's own creation so Claude never rewrites it, and takes the
 *   Panel's id; the reads kept it out of the Inbox and every list until
 *   `0118-panels-items-deleted` deleted it.
 * - **Stopping halfway:** one change is one transaction (store.ts), so an
 *   interruption leaves the account exactly as it was, the ledger records
 *   nothing, and the next request runs it whole.
 * - **Running a second time:** it touches only Panels whose `item_id` is null
 *   and inserts filings `ON CONFLICT DO NOTHING`, so a re-run - after an
 *   interruption, or carried again by the switch's copy step - adds nothing
 *   twice; the counts are counted again, to the same values.
 * - **Rows that already break the new rule:**
 *   - a filing on a deleted Panel, or on a Panel of a deleted Dashboard, is not
 *     copied, since the Inbox already ignores it, and neither Panel gets an Item;
 *   - a filing whose Item is dismissed is copied with that tombstone kept, and
 *     counted in neither count;
 *   - a cycle cannot exist, since today's filings are one level;
 *   - a filing whose Panel row (or that Panel's Dashboard row) is missing
 *     fails the change loudly: its holder is null, which `parent_id NOT NULL`
 *     refuses, rather than being dropped.
 * - **What each environment holds:** staging and production hold real Panels
 *   and filings. This only adds rows and leaves `panel_items` untouched, so a
 *   rollback loses nothing. `pnpm
 *   backup:export` runs before each release.
 * - **The interruption windows:** before the transaction commits, nothing has
 *   happened; between `0108-item-children` and this, the account is not served
 *   until both finish; during the rollout, an older Worker can write
 *   `panel_items` alone, which the switch's copy step repairs before any read
 *   moves (issue 1825).
 */
const PANELS_BECOME_ITEMS: Change = {
  name: '0109-panels-become-items',
  statements: panelsBecomeItems(),
};

/**
 * A filing is held from when a person filed it (`filed_at`), which survives a
 * Panel's reorders, and otherwise from the Panel's last rewrite (`created_at`).
 */
function panelsBecomeItems(): Statement[] {
  return [
    {
      sql: `INSERT INTO items (id, tenant_id, workspace_id, workspace_decided, source, title, texts_settled_at,
                               status, unseen, created_at, updated_at)
              SELECT p.id, p.tenant_id, d.workspace_id, 1, 'internal', p.name, p.created_at,
                     ?, 0, p.created_at, p.created_at
                FROM panels p JOIN dashboards d ON d.id = p.dashboard_id
               WHERE p.item_id IS NULL AND p.deleted_at IS NULL AND d.deleted_at IS NULL`,
      params: [DEAD_STATUS_VALUE],
    },
    {
      sql: `UPDATE panels SET item_id = id
             WHERE item_id IS NULL AND deleted_at IS NULL
               AND EXISTS (SELECT 1 FROM dashboards d WHERE d.id = panels.dashboard_id AND d.deleted_at IS NULL)`,
    },
    {
      sql: `INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at)
              SELECT f.tenant_id, p.item_id, f.item_id, f.position, coalesce(f.filed_at, f.created_at)
                FROM panel_items f
                LEFT JOIN panels p ON p.id = f.panel_id
                LEFT JOIN dashboards d ON d.id = p.dashboard_id
               WHERE p.id IS NULL OR (p.deleted_at IS NULL AND d.deleted_at IS NULL)
              ON CONFLICT (parent_id, child_id) DO NOTHING`,
    },
    {
      sql: `UPDATE items SET
              children_count = (SELECT count(*) FROM item_children c JOIN items k ON k.id = c.child_id
                                 WHERE c.parent_id = items.id AND c.deleted_at IS NULL AND k.deleted_at IS NULL),
              children_done = (SELECT count(*) FROM item_children c JOIN items k ON k.id = c.child_id
                                WHERE c.parent_id = items.id AND c.deleted_at IS NULL AND k.deleted_at IS NULL
                                  AND k.completed_at IS NOT NULL)
             WHERE id IN (SELECT item_id FROM panels WHERE item_id IS NOT NULL)`,
    },
  ];
}

/**
 * The switch's copy step ("Brainstorming: an Item can't hold other Items",
 * issue 1825): before any read moves to `item_children`, every Panel's Item is
 * made to hold exactly what `panel_items` says the Panel holds, which an older
 * Worker went on writing alone during `0109-panels-become-items`'s rollout.
 * From this release the Workspace's read, a Panel's order, the Inbox and
 * `find_items` read `item_children`; both tables are still written.
 *
 * What an older Worker could have done there, and what each statement puts right:
 * - **made a Panel**, which has no Item: it gets one, as `0109` gives one;
 * - **deleted a Panel, or its Dashboard**: the Panel's Item is dismissed then,
 *   so it holds nothing anybody sees;
 * - **renamed a Panel**: its Item takes the name;
 * - **filed, refiled, reordered or unfiled**: each live Panel's Item holds the
 *   Panel's rows in its order - a row it lacks is put in, one taken out before
 *   is put back (`DO UPDATE`, where `0109` did nothing), and one the Panel no
 *   longer has is taken out. An Item parent that is not a Panel is untouched.
 * - **finished, reopened or dismissed an Item**: every holder's counts are
 *   counted again.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: rows are added or
 *   tombstoned, and `panel_items` is only read.
 * - **Stopping halfway:** one change is one transaction (store.ts), so an
 *   interruption leaves the account as it was and the next request runs it whole.
 * - **Running a second time:** each statement touches only rows that still
 *   disagree with `panel_items`, so a second run changes nothing.
 * - **The interruption window:** an older Worker still writing `panel_items`
 *   alone after this has run is what promoting production at
 *   `0109-panels-become-items`, and at no later commit, until every account has
 *   been opened on it rules out (the pull request says so).
 */
const FILINGS_COPIED_AGAIN: Change = {
  name: '0110-filings-copied-again',
  statements: filingsCopiedAgain(),
};

/** `0110-filings-copied-again`'s statements, in the order each needs the one before. */
function filingsCopiedAgain(): Statement[] {
  const livePanel = `p.item_id IS NOT NULL AND p.deleted_at IS NULL AND d.deleted_at IS NULL`;
  return [
    // A Panel an older Worker made: its Item and `item_id`, as `0109` gives them.
    ...panelsBecomeItems().slice(0, 2),
    {
      sql: `UPDATE items SET
              deleted_at = (SELECT coalesce(p.deleted_at, d.deleted_at) FROM panels p JOIN dashboards d ON d.id = p.dashboard_id
                             WHERE p.item_id = items.id),
              updated_at = (SELECT coalesce(p.deleted_at, d.deleted_at) FROM panels p JOIN dashboards d ON d.id = p.dashboard_id
                             WHERE p.item_id = items.id)
             WHERE deleted_at IS NULL
               AND id IN (SELECT p.item_id FROM panels p JOIN dashboards d ON d.id = p.dashboard_id
                           WHERE p.item_id IS NOT NULL AND (p.deleted_at IS NOT NULL OR d.deleted_at IS NOT NULL))`,
    },
    {
      sql: `UPDATE items SET title = (SELECT p.name FROM panels p WHERE p.item_id = items.id), updated_at = ${NOW}
             WHERE id IN (SELECT p.item_id FROM panels p WHERE p.item_id IS NOT NULL AND p.name IS NOT items.title)`,
    },
    {
      sql: `UPDATE item_children SET deleted_at = ${NOW}
             WHERE deleted_at IS NULL
               AND parent_id IN (SELECT p.item_id FROM panels p JOIN dashboards d ON d.id = p.dashboard_id WHERE ${livePanel})
               AND NOT EXISTS (SELECT 1 FROM panel_items f JOIN panels p ON p.id = f.panel_id
                                WHERE p.item_id = item_children.parent_id AND f.item_id = item_children.child_id)`,
    },
    {
      sql: `INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at)
              SELECT f.tenant_id, p.item_id, f.item_id, f.position, coalesce(f.filed_at, f.created_at)
                FROM panel_items f JOIN panels p ON p.id = f.panel_id JOIN dashboards d ON d.id = p.dashboard_id
               WHERE ${livePanel}
              ON CONFLICT (parent_id, child_id) DO UPDATE SET
                position = excluded.position,
                created_at = CASE WHEN item_children.deleted_at IS NULL THEN item_children.created_at ELSE excluded.created_at END,
                deleted_at = NULL
              WHERE item_children.deleted_at IS NOT NULL OR item_children.position <> excluded.position`,
    },
    {
      sql: `UPDATE items SET
              children_count = (SELECT count(*) FROM item_children c JOIN items k ON k.id = c.child_id
                                 WHERE c.parent_id = items.id AND c.deleted_at IS NULL AND k.deleted_at IS NULL),
              children_done = (SELECT count(*) FROM item_children c JOIN items k ON k.id = c.child_id
                                WHERE c.parent_id = items.id AND c.deleted_at IS NULL AND k.deleted_at IS NULL
                                  AND k.completed_at IS NOT NULL)
             WHERE id IN (SELECT parent_id FROM item_children)`,
    },
  ];
}

/**
 * What Combine writes ("Brainstorming: related loose notes can't be brought
 * together", issue 1826): the trail a Merge leaves on the rows, so `unmerge`
 * can put every one of them back in one transaction (decision 11 of "Brainstorming in
 * Cockpit: loose Items can't be grouped, split or laid out as a storyline",
 * issue 1818), and the setting a parent made by Combine starts with.
 *
 * - **`items.merged_into_id`**: the Item an original was merged into, null
 *   for every Item that never was.
 * - **`items.keeps_story`**: whether Claude keeps this Item's description up
 *   to date as children join or leave ("Brainstorming: a parent's description goes stale as children join or leave", issue 1827), 0 for every Item there is.
 * - **`attachments.moved_from_item_id`**: the Item a file was moved from.
 * - **`item_additions.from_item_id`**: the original an Addition was made from.
 *
 * Four nullable or defaulted columns on tables not rebuilt for them, nothing
 * written to an existing row and nothing read until a Merge writes one, so:
 * - **Nothing is deleted, re-seeded, wiped or restored**.
 * - **Stopping halfway:** one change is one transaction (store.ts), so an
 *   interruption leaves the account as it was.
 * - **Running a second time:** the store records the change as applied, so it
 *   never runs twice.
 * - **Rolled back after it has run:** an older release names none of the
 *   columns and ignores them; a merged Item stays dismissed Items and one new
 *   Item, which is what an older release shows of any Item.
 */
const MERGE_TRAIL: Change = {
  name: '0111-merge-trail',
  statements: [
    { sql: 'ALTER TABLE `items` ADD COLUMN `merged_into_id` text' },
    { sql: 'ALTER TABLE `items` ADD COLUMN `keeps_story` integer DEFAULT 0 NOT NULL' },
    { sql: 'ALTER TABLE `attachments` ADD COLUMN `moved_from_item_id` text' },
    { sql: 'ALTER TABLE `item_additions` ADD COLUMN `from_item_id` text' },
  ],
};

/**
 * What a rewrite of a parent's story leaves for a Review ("Brainstorming: a
 * parent's description goes stale as children join or leave", issue 1827), the
 * second half of what `0111-merge-trail` began with `keeps_story`:
 *
 * - **`items.story_proposal`**: Claude's new description once the one the Item
 *   has is yours, held until *Use it* or *Keep mine*; null on every Item that
 *   never had one.
 * - **`items.story_proposed_at`**: when it was written.
 *
 * Two nullable columns on a table not rebuilt for them, nothing written to
 * an existing row and nothing read until a rewrite writes one, so:
 * - **Nothing is deleted, re-seeded, wiped or restored.**
 * - **Stopping halfway:** one change is one transaction (store.ts), so an
 *   interruption leaves the account as it was.
 * - **Running a second time:** the store records the change as applied, so it
 *   never runs twice.
 * - **Rolled back after it has run:** an older release names neither column and
 *   ignores them; an Item keeps the description it has, and a proposal waiting
 *   on it is simply never offered.
 */
const STORY_PROPOSAL: Change = {
  name: '0112-story-proposal',
  statements: [
    { sql: 'ALTER TABLE `items` ADD COLUMN `story_proposal` text' },
    { sql: 'ALTER TABLE `items` ADD COLUMN `story_proposed_at` text' },
  ],
};

/**
 * Which image attachment stands for an Item ("Item form: there is no way to
 * mark which image stands for an Item", issue 1863): one nullable column on
 * `items`; `schema.ts` says what it carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that reads or writes a
 *   row. It is the whole of the expand; there is no contract step.
 * - **If it stops halfway:** it cannot. One statement, committed with the
 *   record that it ran in one `transactionSync` (store.ts).
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** none can; every existing Item
 *   reads NULL, which is no thumbnail. Nothing is backfilled.
 * - **What is in each environment:** real Items in staging and production, each
 *   gaining a NULL; nothing is written on deploy.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a picked thumbnail is not drawn and its small copy sits unused in R2.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_THUMBNAIL: Change = {
  name: '0113-item-thumbnail',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `thumbnail_attachment_id` text' }],
};

/**
 * Every Dashboard's whiteboard ("Brainstorming: give every Dashboard a
 * whiteboard of its own", issue 1829): the `board_boxes` and `board_cards`
 * tables with their indexes, and `dashboards.layout_view` and `split_share`;
 * `schema.ts` says what each carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: two `CREATE TABLE`s,
 *   four indexes and two `ADD COLUMN`s, and no statement that reads or writes a
 *   row. Every board starts empty and every Dashboard reads null, its Panels
 *   alone.
 * - **If it stops halfway, or runs twice:** it commits with its record in one
 *   transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release names none of it; boards
 *   are not drawn, a Dashboard draws its Panels, and the rows wait unread. Its
 *   filing commands ignore cards, so an Item taken to the Inbox there keeps a
 *   card the next release still draws, which `place_card`'s own rule would not
 *   have made.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const WHITEBOARDS: Change = {
  name: '0114-whiteboards',
  statements: [
    {
      sql: `CREATE TABLE \`board_boxes\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`dashboard_id\` text NOT NULL,
	\`parent_box_id\` text,
	\`label\` text NOT NULL,
	\`colour\` text,
	\`x\` real NOT NULL,
	\`y\` real NOT NULL,
	\`w\` real NOT NULL,
	\`h\` real NOT NULL,
	\`collapsed\` integer DEFAULT 0 NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	FOREIGN KEY (\`dashboard_id\`) REFERENCES \`dashboards\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "board_boxes_size_is_positive" CHECK(w > 0 AND h > 0),
	CONSTRAINT "board_boxes_collapsed_is_a_flag" CHECK(collapsed IN (0, 1)),
	${timestampCheck('board_boxes', 'created_at')},
	${timestampCheck('board_boxes', 'deleted_at')}
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `board_boxes_tenant_dashboard` ON `board_boxes` (`tenant_id`,`dashboard_id`) WHERE `deleted_at` IS NULL',
    },
    {
      sql: `CREATE TABLE \`board_cards\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`dashboard_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`box_id\` text,
	\`x\` real NOT NULL,
	\`y\` real NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	FOREIGN KEY (\`dashboard_id\`) REFERENCES \`dashboards\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`box_id\`) REFERENCES \`board_boxes\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	${timestampCheck('board_cards', 'created_at')},
	${timestampCheck('board_cards', 'deleted_at')}
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `board_cards_dashboard_live_item` ON `board_cards` (`dashboard_id`,`item_id`) WHERE `deleted_at` IS NULL',
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `board_cards_tenant_dashboard` ON `board_cards` (`tenant_id`,`dashboard_id`) WHERE `deleted_at` IS NULL',
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `board_cards_tenant_item` ON `board_cards` (`tenant_id`,`item_id`) WHERE `deleted_at` IS NULL',
    },
    { sql: 'ALTER TABLE `dashboards` ADD COLUMN `layout_view` text' },
    { sql: 'ALTER TABLE `dashboards` ADD COLUMN `split_share` real' },
  ],
};

/**
 * Links between Items, line kinds and free lines ("Brainstorming: the
 * whiteboard can't show how Items connect", issue 1831): the `line_kinds`,
 * `item_links` and `board_lines` tables with their indexes; `schema.ts` says
 * what each carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: three `CREATE
 *   TABLE`s and five indexes, and no statement that reads or writes a row. No
 *   Workspace is given its two kinds here: the read supplies *Leads to* and
 *   *Related* until the first link or kind writes them.
 * - **If it stops halfway, or runs twice:** it commits with its record in one
 *   transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release names none of it; links
 *   and free lines are not drawn, and the rows wait unread.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_LINKS: Change = {
  name: '0115-item-links',
  statements: [
    {
      sql: `CREATE TABLE \`line_kinds\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`folded_name\` text NOT NULL,
	\`style\` text NOT NULL,
	\`colour\` text NOT NULL,
	\`arrow\` integer NOT NULL,
	\`role\` text,
	\`position\` integer NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "line_kinds_arrow_is_a_flag" CHECK(arrow IN (0, 1)),
	${timestampCheck('line_kinds', 'created_at')},
	${timestampCheck('line_kinds', 'deleted_at')}
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `line_kinds_workspace_live_folded_name` ON `line_kinds` (`tenant_id`,`workspace_id`,`folded_name`) WHERE `deleted_at` IS NULL',
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `line_kinds_tenant_workspace` ON `line_kinds` (`tenant_id`,`workspace_id`) WHERE `deleted_at` IS NULL',
    },
    {
      sql: `CREATE TABLE \`item_links\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`from_item_id\` text NOT NULL,
	\`to_item_id\` text NOT NULL,
	\`kind_id\` text NOT NULL,
	\`label\` text,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`from_item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`to_item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`kind_id\`) REFERENCES \`line_kinds\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "item_links_not_to_itself" CHECK(from_item_id <> to_item_id),
	${timestampCheck('item_links', 'created_at')},
	${timestampCheck('item_links', 'deleted_at')}
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `item_links_tenant_from` ON `item_links` (`tenant_id`,`from_item_id`) WHERE `deleted_at` IS NULL',
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `item_links_tenant_to` ON `item_links` (`tenant_id`,`to_item_id`) WHERE `deleted_at` IS NULL',
    },
    {
      sql: `CREATE TABLE \`board_lines\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`dashboard_id\` text NOT NULL,
	\`x1\` real NOT NULL,
	\`y1\` real NOT NULL,
	\`x2\` real NOT NULL,
	\`y2\` real NOT NULL,
	\`label\` text NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	FOREIGN KEY (\`dashboard_id\`) REFERENCES \`dashboards\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	${timestampCheck('board_lines', 'created_at')},
	${timestampCheck('board_lines', 'deleted_at')}
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `board_lines_tenant_dashboard` ON `board_lines` (`tenant_id`,`dashboard_id`) WHERE `deleted_at` IS NULL',
    },
  ],
};

/**
 * A colour per Panel ("Brainstorming: Panels can't be told apart at a glance",
 * issue 1832): `panels.colour`, one of the eight swatches by name or null for
 * *None*. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, so no row is written and every Panel reads *None*.
 *   No CHECK: which colours exist is the product's, and `set_panel_colour`'s
 *   schema is the one writer.
 * - **If it stops halfway, or runs twice:** it commits with its record in one
 *   transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release names no such column;
 *   Panels are drawn uncoloured, and the stored colours wait unread.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PANEL_COLOURS: Change = {
  name: '0116-panel-colours',
  statements: [{ sql: 'ALTER TABLE `panels` ADD COLUMN `colour` text' }],
};

/**
 * The contract of the Panels' own Items ("Brainstorming: Panels still carry a
 * hidden Item each", issue 1833, release C): every Item a Panel is
 * (`panels.item_id`) is dismissed and the `item_children` rows under it are
 * tombstoned, in one transaction per account, and from this release no change
 * writes either - filings are `panel_items` alone. Reads already come from
 * `panel_items` ("Brainstorming: a Panel is an Item nobody can open", issue
 * 1846). `panels.item_id`, its index and the dismissed Items stay until a
 * later release drops them.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: rows are dismissed or
 *   tombstoned, and their counts set to the nothing they now hold. An Item is
 *   dismissed as of its last write, and a row under it no earlier than that or
 *   its own arrival, rather than at the clock: the same store comes out the
 *   same wherever it runs, which the guest's nightly reset compares.
 * - **Stopping halfway:** one change is one transaction (store.ts), so an
 *   interruption leaves the account exactly as it was, the ledger records
 *   nothing, and the next request runs it whole.
 * - **Running a second time:** each statement touches only a Panel's Item not
 *   yet dismissed, a live row under one, or a count not yet nothing, so a
 *   second run changes nothing.
 * - **Rows that break the rule:**
 *   - a live row under the Item of a live Panel on a live Dashboard whose Item
 *     is not filed on that Panel in `panel_items` cannot exist, since every
 *     filing wrote both tables (`0110-filings-copied-again` made them equal);
 *     one that does fails the change loudly - its holder is null, which
 *     `parent_id NOT NULL` refuses - rather than being tombstoned unread;
 *   - a row under the Item of a deleted Panel, or of a Panel on a deleted
 *     Dashboard, is tombstoned without that check: `0110` dismissed such an
 *     Item and left its rows as they were on purpose, so they need not match.
 * - **What each environment holds:** staging and production hold real Panels
 *   and filings, and staging holds Panels' Items. `pnpm backup:export` runs
 *   before the release.
 * - **The rollback floor:** release S ("Brainstorming: a Panel is an Item
 *   nobody can open", issue 1846) reads filings from `panel_items`, so it is
 *   the floor; a release before it would read filings from tombstoned rows.
 *   Promoted back to S, a Panel made then gets a live Item again, which the
 *   reads left out and this does not revisit, as a recorded change never runs
 *   twice; `0118-panels-items-deleted` deletes it.
 */
const PANELS_ITEMS_DISMISSED: Change = {
  name: '0117-panels-items-dismissed',
  statements: [
    {
      sql: `INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at)
              SELECT c.tenant_id, NULL, c.child_id, c.position, c.created_at
                FROM item_children c
                JOIN panels p ON p.item_id = c.parent_id
                JOIN dashboards d ON d.id = p.dashboard_id
               WHERE c.deleted_at IS NULL AND p.deleted_at IS NULL AND d.deleted_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM panel_items f WHERE f.panel_id = p.id AND f.item_id = c.child_id)`,
    },
    {
      sql: `UPDATE items SET deleted_at = updated_at
             WHERE deleted_at IS NULL AND id IN (SELECT item_id FROM panels WHERE item_id IS NOT NULL)`,
    },
    {
      sql: `UPDATE item_children SET deleted_at = max(created_at, (SELECT i.updated_at FROM items i WHERE i.id = item_children.parent_id))
             WHERE deleted_at IS NULL AND parent_id IN (SELECT item_id FROM panels WHERE item_id IS NOT NULL)`,
    },
    {
      sql: `UPDATE items SET children_count = 0, children_done = 0
             WHERE (children_count <> 0 OR children_done <> 0)
               AND id IN (SELECT item_id FROM panels WHERE item_id IS NOT NULL)`,
    },
  ],
};

/**
 * The Panels' own Items go ("Brainstorming: Panels still carry a hidden Item
 * each", issue 1833, release D): every Item `panels.item_id` names is deleted,
 * dismissed or live, with every row naming it, and then the column and its
 * index `panels_item`. Nothing has read a filing from those Items since
 * "Brainstorming: a Panel is an Item nobody can open" (issue 1846), and nothing
 * has written one since `0117-panels-items-dismissed`. Live ones exist only
 * where production was promoted back to release S and forward again, and S
 * wrote every filing to `panel_items` as well.
 *
 * - **What is deleted, and why that is allowed**: the issue decided it, and
 *   only rows of these Items - never a real Item, nor a real Item's own rows. A
 *   row naming one is deleted wherever it is (its `item_children` under it or
 *   holding it, its filings, links, cards and every other table pointing at
 *   `items`), as foreign keys hold under RESTRICT; `agent_run_activity`, which
 *   names a Run rather than an Item, goes with that Run. A real Item that held
 *   a live one has its counts counted again without it. A real Item's
 *   `merged_into_id` or an attachment's `moved_from_item_id` cannot name one,
 *   nor can an attachment's file sit in R2 for one, since no command could
 *   reach these Items. `pnpm backup:export` runs before the release.
 * - **Stopping halfway:** one change is one transaction (store.ts), so an
 *   interruption leaves the account exactly as it was, the ledger records
 *   nothing, and the next request runs it whole.
 * - **Running a second time:** it does not, once recorded, and it cannot: every
 *   statement but the index's `DROP INDEX IF EXISTS` reads the column it drops,
 *   and SQLite has no `DROP COLUMN IF EXISTS`. The transaction is what makes it safe to retry, as for
 *   `0067-drop-gmail-tables`: a run that failed left the column in place.
 * - **The rollback floor:** this release. Every release before it reads
 *   `panels.item_id` on every Item read (`notAPanelsOwnItem`), so promoting
 *   back past it fails every account it has opened, and is recovered by a
 *   restore, not another promotion (deployment, "Migrations and rollback").
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so its Panels' Items land with the column and go with this change
 *   the next time the account is opened.
 */
const PANELS_ITEMS_DELETED: Change = {
  name: '0118-panels-items-deleted',
  statements: panelsItemsDeleted(),
};

/**
 * `0118-panels-items-deleted`'s statements: the counts of a real Item holding
 * one counted without it, each table's rows before the Items they point at,
 * then the column.
 */
function panelsItemsDeleted(): Statement[] {
  const theirs = 'SELECT item_id FROM panels WHERE item_id IS NOT NULL';
  const naming = (table: string, ...columns: string[]): Statement => ({
    sql: `DELETE FROM ${table} WHERE ${columns.map((column) => `${column} IN (${theirs})`).join(' OR ')}`,
  });
  const heldWithoutThem = (done: string) => `(SELECT count(*) FROM item_children c JOIN items k ON k.id = c.child_id
                         WHERE c.parent_id = items.id AND c.deleted_at IS NULL AND k.deleted_at IS NULL${done}
                           AND c.child_id NOT IN (${theirs}))`;
  return [
    {
      sql: `UPDATE items SET children_count = ${heldWithoutThem('')}, children_done = ${heldWithoutThem(' AND k.completed_at IS NOT NULL')}
             WHERE id NOT IN (${theirs})
               AND id IN (SELECT c.parent_id FROM item_children c JOIN items k ON k.id = c.child_id
                           WHERE c.deleted_at IS NULL AND k.deleted_at IS NULL AND c.child_id IN (${theirs}))`,
    },
    { sql: `DELETE FROM agent_run_activity WHERE run_id IN (SELECT id FROM agent_runs WHERE item_id IN (${theirs}))` },
    naming('agent_runs', 'item_id'),
    naming('claude_sends', 'item_id'),
    naming('pulled_links', 'item_id'),
    naming('rewrite_history', 'item_id'),
    naming('item_conversations', 'item_id'),
    naming('item_additions', 'item_id'),
    naming('attachments', 'item_id'),
    naming('text_corrections', 'item_id'),
    naming('duplicate_settlements', 'item_id', 'other_item_id'),
    naming('item_duplicates', 'item_id', 'other_item_id'),
    naming('item_meanings', 'item_id'),
    naming('decision_history', 'item_id'),
    naming('associations', 'item_id'),
    naming('item_links', 'from_item_id', 'to_item_id'),
    naming('board_cards', 'item_id'),
    naming('panel_items', 'item_id'),
    naming('item_children', 'parent_id', 'child_id'),
    naming('items', 'id'),
    { sql: 'DROP INDEX IF EXISTS `panels_item`' },
    { sql: 'ALTER TABLE `panels` DROP COLUMN `item_id`' },
  ];
}

/**
 * A Workspace's stage lists and the list each Panel's board draws ("Board view:
 * a Panel has no stages of its own", issue 1894): the `stage_lists` table, its
 * index `stage_lists_tenant_workspace`, and `panels.stage_list_id`; `schema.ts`
 * says what each carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `CREATE TABLE`,
 *   one index and one `ADD COLUMN`, nullable with no default, and no statement
 *   that reads or writes a row. Every Panel reads as having no stages.
 * - **If it stops halfway, or runs twice:** it commits with its record in one
 *   transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release names none of it;
 *   Panel settings shows no Stages, and the lists wait unread.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const STAGE_LISTS: Change = {
  name: '0119-stage-lists',
  statements: [
    {
      sql: `CREATE TABLE \`stage_lists\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`stages\` text NOT NULL,
	\`created_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	${timestampCheck('stage_lists', 'created_at')},
	${timestampCheck('stage_lists', 'updated_at')}
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `stage_lists_tenant_workspace` ON `stage_lists` (`tenant_id`,`workspace_id`)',
    },
    { sql: 'ALTER TABLE `panels` ADD COLUMN `stage_list_id` text' },
  ],
};

/**
 * The stage an Item is at inside In progress ("Board view: an Item's step in a
 * process can't be recorded", issue 1895): `items.stage_id`; `schema.ts` says
 * what it carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row.
 *   Every Item reads as in no stage, which is what each was.
 * - **If it stops halfway, or runs twice:** one statement, committed with its
 *   record in one transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so an Item in a stage reads there as plain In progress, and keeps its stage
 *   for when the release comes back.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_STAGE: Change = {
  name: '0120-item-stage',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `stage_id` text' }],
};

/**
 * Whether a Panel is drawn as a list or a board ("Board view: a Panel can only
 * be a list", issue 1896): `panels.view`; `schema.ts` says what it carries.
 * Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row.
 *   Every Panel reads as a list, which is what each was.
 * - **If it stops halfway, or runs twice:** one statement, committed with its
 *   record in one transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a board Panel is drawn there as a list, and is a board again when the
 *   release comes back.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PANEL_VIEW: Change = {
  name: '0121-panel-view',
  statements: [{ sql: 'ALTER TABLE `panels` ADD COLUMN `view` text' }],
};

/**
 * `panels` without its rules on `kind` and `format`, and a Filter stored as
 * kind `filter` ("Whiteboard Panels: Panel kinds are a database rule…", issue
 * 1916): which kinds and formats exist is the product's, so the contract is
 * their only lock and a new kind changes no table. Every other column, rule,
 * foreign key and index is kept, and every Panel with conditions set becomes a
 * `filter`; `schema.ts` says what each column carries.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: the rebuild copies
 *   every Panel and every row naming one, filings, Layout places, recurring
 *   Items' Panels, an Item's proposed Panel and both history tables' Panels,
 *   out and back (`rebuildTable`, rebuild.ts).
 * - **If it stops halfway:** it cannot; the rebuild, the rewrite and the record
 *   that they ran commit in one transaction.
 * - **Runs twice:** it cannot. One that failed is not recorded and runs again
 *   on the next opening, failing the same way until a fix ships, and that
 *   account cannot open meanwhile.
 * - **Rows already breaking the rule:** a row naming a Panel the rebuilt table
 *   does not hold makes it refuse and roll back, naming table and row; none is
 *   dropped.
 * - **Rolled back after it has run:** the previous release reads a Filter from
 *   `filter_conditions`, so it still reads one, and never meets another kind.
 *   But a Filter it makes is stored as `items`, which this change, once
 *   recorded, never rewrites: back on this release it reads as a Panel of
 *   items. So a rollback past it is the softer floor docs/deployment.md
 *   ("Migrations and rollback") describes for a one-shot backfill, repaired by
 *   another change carrying this one's `UPDATE`.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PANELS_WITHOUT_KIND_RULES: Change = {
  name: '0122-panels-without-kind-rules',
  statements: [
    {
      rebuild: {
        table: 'panels',
        definition: `
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`dashboard_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`folded_name\` text NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	\`kind\` text DEFAULT 'items' NOT NULL,
	\`body\` text DEFAULT '' NOT NULL,
	\`read_only\` integer DEFAULT 0 NOT NULL,
	\`format\` text DEFAULT 'plain' NOT NULL,
	\`filter_conditions\` text,
	\`sort_criteria\` text,
	\`never_propose\` integer DEFAULT 0 NOT NULL,
	\`columns\` text,
	\`colour\` text,
	\`stage_list_id\` text,
	\`view\` text,
	FOREIGN KEY (\`dashboard_id\`) REFERENCES \`dashboards\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "panels_read_only_is_a_flag" CHECK(read_only IN (0, 1)),
	CONSTRAINT "panels_never_propose_is_a_flag" CHECK(never_propose IN (0, 1)),
	${timestampCheck('panels', 'created_at')},
	${timestampCheck('panels', 'deleted_at')}
`,
      },
    },
    { sql: "UPDATE panels SET kind = 'filter' WHERE filter_conditions IS NOT NULL" },
  ],
};

/**
 * A live Dashboard with live whiteboard content, a card, box or free line not
 * taken off: the Dashboards `0123-whiteboards-belong-to-panels` gives a
 * *Whiteboard* Panel. `d` is the Dashboard.
 */
const HOLDS_A_WHITEBOARD = `d.deleted_at IS NULL AND (
     EXISTS (SELECT 1 FROM board_cards c WHERE c.dashboard_id = d.id AND c.deleted_at IS NULL)
  OR EXISTS (SELECT 1 FROM board_boxes b WHERE b.dashboard_id = d.id AND b.deleted_at IS NULL)
  OR EXISTS (SELECT 1 FROM board_lines l WHERE l.dashboard_id = d.id AND l.deleted_at IS NULL))`;

/** The rows of one whiteboard table no *Whiteboard* Panel will hold: their Dashboard is deleted, or holds nothing live. */
const leftOutOf = (table: string) =>
  `(SELECT count(*) FROM ${table} t WHERE NOT EXISTS (SELECT 1 FROM dashboards d WHERE d.id = t.dashboard_id AND ${HOLDS_A_WHITEBOARD}))`;

/** A random uuid, in SQL, of the kind `add_panel`'s `panelId` takes. */
const RANDOM_UUID = `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-'
  || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))`;

/** One whiteboard table rebuilt to belong to a whiteboard Panel: `panel_id` required, `dashboard_id` optional with no rule. */
function boardTableOnPanels(table: string, columns: string, rules: readonly string[]): Step {
  return {
    rebuild: {
      table,
      definition: `
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`panel_id\` text NOT NULL,
	\`dashboard_id\` text,
${columns}
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	FOREIGN KEY (\`panel_id\`) REFERENCES \`panels\`(\`id\`) ON UPDATE no action ON DELETE restrict,
${rules.map((rule) => `\t${rule},\n`).join('')}	${timestampCheck(table, 'created_at')},
	${timestampCheck(table, 'deleted_at')}
`,
      keep: 'panel_id IS NOT NULL',
    },
  };
}

/**
 * Every whiteboard belongs to a whiteboard Panel ("Whiteboard Panels: the
 * whiteboard is a pane every Dashboard carries…", issue 1917): `board_cards`,
 * `board_boxes` and `board_lines` rebuilt with `panel_id` required and pointing
 * at `panels`, `dashboard_id` left optional with no rule, unread and unwritten,
 * and their indexes on a Dashboard replaced by ones on a Panel. Whatever a
 * Dashboard's whiteboard held is given a Panel first: each live Dashboard with
 * a live card, box or free line gets a whiteboard Panel named *Whiteboard*, or
 * *Whiteboard (2)* and on where that name is taken, at the foot of its Layout,
 * holding all of that Dashboard's rows, taken-off ones included so their Undo
 * still works. `schema.ts` says what each column carries.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**, except the rows below
 *   that no Panel can hold; every other row is copied out and back by
 *   `rebuildTable` (rebuild.ts), boxes inside boxes and every position kept.
 * - **If it stops halfway:** it cannot; the Panels, the backfill, the three
 *   rebuilds and the record that they ran commit in one transaction.
 * - **Runs twice:** it cannot. One that failed is not recorded and runs again
 *   on the next opening, failing the same way until a fix ships, and that
 *   account cannot open meanwhile.
 * - **Rows already breaking the rule:** a card, box or line whose Dashboard is
 *   deleted, or whose Dashboard holds nothing live, is left out of the copy and
 *   counted in the log (`leavesAlone`), never given a Panel; a row naming a box
 *   or Panel the rebuilt tables do not hold makes it refuse and roll back,
 *   naming table and row.
 * - **What is in each environment:** whiteboard tables expected empty in
 *   staging and production, so no Panel is expected to be made; `pnpm
 *   backup:export` runs before the deploy.
 * - **Rolled back after it has run:** the previous release reads boards by
 *   Dashboard and finds none, drawing an empty whiteboard pane, and its
 *   `place_card`, `draw_box` and `draw_line` fail on the required `panel_id`,
 *   refusing rather than corrupting. A *Whiteboard* Panel it reads is of a kind
 *   it cannot draw, an empty Panel with its name ("Whiteboard Panels: Panel
 *   kinds are a database rule…", issue 1916).
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const WHITEBOARDS_BELONG_TO_PANELS: Change = {
  name: '0123-whiteboards-belong-to-panels',
  leavesAlone: {
    count: { sql: `SELECT ${leftOutOf('board_cards')} + ${leftOutOf('board_boxes')} + ${leftOutOf('board_lines')} AS n` },
    because: 'whiteboard cards, boxes or lines on a deleted Dashboard, or one holding nothing live, were left out: no Panel holds them',
  },
  statements: [
    { sql: 'ALTER TABLE `board_cards` ADD COLUMN `panel_id` text' },
    { sql: 'ALTER TABLE `board_boxes` ADD COLUMN `panel_id` text' },
    { sql: 'ALTER TABLE `board_lines` ADD COLUMN `panel_id` text' },
    // The Panel each Dashboard holding a whiteboard gets, and its name: the first of Whiteboard, Whiteboard (2), … no live Panel there has.
    {
      sql: `CREATE TABLE \`_whiteboards_found\` AS
            WITH RECURSIVE n(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM n WHERE k < 999)
            SELECT d.id AS dashboard_id, d.tenant_id AS tenant_id, ${RANDOM_UUID} AS panel_id,
                   (SELECT CASE WHEN k = 1 THEN 'Whiteboard' ELSE 'Whiteboard (' || k || ')' END FROM n
                     WHERE NOT EXISTS (SELECT 1 FROM panels p WHERE p.tenant_id = d.tenant_id AND p.dashboard_id = d.id AND p.deleted_at IS NULL
                                         AND p.folded_name = CASE WHEN k = 1 THEN 'whiteboard' ELSE 'whiteboard (' || k || ')' END)
                     ORDER BY k LIMIT 1) AS name
              FROM dashboards d WHERE ${HOLDS_A_WHITEBOARD}`,
    },
    {
      sql: `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, kind, created_at)
            SELECT panel_id, tenant_id, dashboard_id, name, lower(name), 'whiteboard', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              FROM _whiteboards_found ORDER BY dashboard_id`,
    },
    // At the foot of the Dashboard's Layout, where it has one, in a row of its own: what `add_panel` appends.
    {
      sql: `CREATE TABLE \`_whiteboards_placed\` AS
            SELECT f.tenant_id AS tenant_id, l.id AS layout_id, f.panel_id AS panel_id,
                   1 + coalesce((SELECT max(row_index) FROM (SELECT row_index FROM layout_rows r WHERE r.layout_id = l.id
                                                              UNION ALL SELECT row_index FROM panel_placements p WHERE p.layout_id = l.id)), -1) AS row_index
              FROM _whiteboards_found f JOIN layouts l ON l.dashboard_id = f.dashboard_id AND l.tenant_id = f.tenant_id`,
    },
    {
      sql: `INSERT INTO layout_rows (tenant_id, layout_id, row_index, height, title)
            SELECT tenant_id, layout_id, row_index, NULL, NULL FROM _whiteboards_placed`,
    },
    {
      sql: `INSERT INTO panel_placements (tenant_id, layout_id, panel_id, row_index, position, span)
            SELECT tenant_id, layout_id, panel_id, row_index, 0, 12 FROM _whiteboards_placed`,
    },
    ...['board_cards', 'board_boxes', 'board_lines'].map((table) => ({
      sql: `UPDATE ${table} SET panel_id = (SELECT f.panel_id FROM _whiteboards_found f WHERE f.dashboard_id = ${table}.dashboard_id)`,
    })),
    // Cards first: nothing points at them, and they point at boxes, whose rebuild then finds every card's box still held.
    boardTableOnPanels(
      'board_cards',
      `	\`item_id\` text NOT NULL,
	\`box_id\` text,
	\`x\` real NOT NULL,
	\`y\` real NOT NULL,`,
      [
        'FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE restrict',
        'FOREIGN KEY (`box_id`) REFERENCES `board_boxes`(`id`) ON UPDATE no action ON DELETE restrict',
      ],
    ),
    { sql: 'DROP INDEX IF EXISTS `board_cards_dashboard_live_item`' },
    { sql: 'DROP INDEX IF EXISTS `board_cards_tenant_dashboard`' },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `board_cards_panel_live_item` ON `board_cards` (`panel_id`,`item_id`) WHERE `deleted_at` IS NULL',
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `board_cards_tenant_panel` ON `board_cards` (`tenant_id`,`panel_id`) WHERE `deleted_at` IS NULL',
    },
    boardTableOnPanels(
      'board_boxes',
      `	\`parent_box_id\` text,
	\`label\` text NOT NULL,
	\`colour\` text,
	\`x\` real NOT NULL,
	\`y\` real NOT NULL,
	\`w\` real NOT NULL,
	\`h\` real NOT NULL,
	\`collapsed\` integer DEFAULT 0 NOT NULL,`,
      ['CONSTRAINT "board_boxes_size_is_positive" CHECK(w > 0 AND h > 0)', 'CONSTRAINT "board_boxes_collapsed_is_a_flag" CHECK(collapsed IN (0, 1))'],
    ),
    { sql: 'DROP INDEX IF EXISTS `board_boxes_tenant_dashboard`' },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `board_boxes_tenant_panel` ON `board_boxes` (`tenant_id`,`panel_id`) WHERE `deleted_at` IS NULL',
    },
    boardTableOnPanels(
      'board_lines',
      `	\`x1\` real NOT NULL,
	\`y1\` real NOT NULL,
	\`x2\` real NOT NULL,
	\`y2\` real NOT NULL,
	\`label\` text NOT NULL,`,
      [],
    ),
    { sql: 'DROP INDEX IF EXISTS `board_lines_tenant_dashboard`' },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `board_lines_tenant_panel` ON `board_lines` (`tenant_id`,`panel_id`) WHERE `deleted_at` IS NULL',
    },
    { sql: 'DROP TABLE `_whiteboards_placed`' },
    { sql: 'DROP TABLE `_whiteboards_found`' },
  ],
};

/**
 * Every Panel of text is deleted, as its menu's *Delete* would ("Dashboards:
 * Panels of text go unused", issue 1932): its places in every Layout go, then
 * any untitled row that leaves holding nothing, then the Panel is tombstoned.
 * The same three steps `delete_panel` takes (`removedFromItsLayouts`,
 * command-service.ts), over every live Panel of kind `text` at once. `body`,
 * `format` and `read_only` stay, unused (`NO_LONGER_USED`, schema.ts).
 *
 * - **What is deleted, and why that is allowed**: the issue decided it. Only a
 *   live text Panel's placements and the untitled rows they alone filled are
 *   deleted, as `delete_panel` deletes them; a Section, and a row still holding
 *   another Panel, stay. The Panel itself is tombstoned, its text kept in the
 *   row. `pnpm backup:export` runs before the release, and production's count
 *   of text Panels is read from it first (deployment, "Migrations and
 *   rollback").
 * - **No bound value lists**: each statement selects the Panels itself, so none
 *   grows with how many there are (architecture, "No statement's parameter
 *   count grows with the data"). Rows go before placements, since which rows
 *   to delete is read off the placements.
 * - **Rows that already break the rule:** a text Panel holding a filing, which
 *   no release allowed, is tombstoned with its filing left in place, as
 *   `delete_panel` leaves one.
 * - **If it stops halfway:** it commits with its record in one transaction
 *   (store.ts), so an interruption leaves the account as it was, text Panels
 *   included, and the next request runs it whole.
 * - **Running a second time:** it does not, once recorded; and over an account
 *   already done it finds no live text Panel and changes nothing.
 * - **Rolled back after it has run:** an older release skips tombstoned Panels,
 *   so it draws each Dashboard without them, and nothing brings them back. A
 *   Panel of text made on that release is never deleted, since this change is
 *   recorded and does not run again: every read hides it (`panelIsLive`,
 *   repo.ts), so it is drawn nowhere and nothing can be filed onto it.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const TEXT_PANELS_DELETED: Change = {
  name: '0124-text-panels-deleted',
  statements: textPanelsDeleted(),
};

/**
 * How many days after today a reply makes an Item due ("Waiting for reply:
 * ending a wait, or their reply in a followed conversation, leaves the wrong
 * due date", issue 1952): `account_follow_ups.reply_days`; `schema.ts` says
 * what it carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row.
 * - **If it stops halfway:** it cannot; one statement, committed with its
 *   record in one transaction, so the account has the column or answers as
 *   before.
 * - **Runs twice:** once recorded it never runs again; one that failed is not
 *   recorded, finds no column on the next open and adds it.
 * - **Rows that break the new rule:** none can; every existing row gets null,
 *   which the rule allows and which reads as 1.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a reply is due today again there, and a number chosen is unread until
 *   the release comes back.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ACCOUNT_REPLY_DAYS: Change = {
  name: '0125-account-reply-days',
  statements: [
    {
      sql: 'ALTER TABLE `account_follow_ups` ADD COLUMN `reply_days` integer CONSTRAINT "account_follow_ups_reply_days_is_in_range" CHECK(reply_days IS NULL OR reply_days BETWEEN 0 AND 365)',
    },
  ],
};

/**
 * The endings a stage list holds beside its steps ("Endings: a Panel's stages
 * have no endings to choose from", issue 1955): `stage_lists.endings`;
 * `schema.ts` says what it carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   not null with the default `'[]'`, and no statement that reads or writes a
 *   row. Every list reads as having no endings, which is what each had.
 * - **If it stops halfway, or runs twice:** one statement, committed with its
 *   record in one transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so endings are neither shown nor changed, and a list that release saves
 *   keeps them for when the release comes back.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const STAGE_LIST_ENDINGS: Change = {
  name: '0127-stage-list-endings',
  statements: [{ sql: "ALTER TABLE `stage_lists` ADD COLUMN `endings` text DEFAULT '[]' NOT NULL" }],
};

/**
 * How an Item ended ("Endings: closing an Item records nothing about how it
 * ended", issue 1956): `items.ending_id`; `schema.ts` says what it carries.
 * Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row.
 *   Every Item reads as ended no particular way, which is what each was.
 * - **If it stops halfway, or runs twice:** one statement, committed with its
 *   record in one transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a closed Item reads there as plain Done, and keeps its ending for when
 *   the release comes back.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_ENDING: Change = {
  name: '0128-item-ending',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `ending_id` text' }],
};

/**
 * The contract half of `0123-whiteboards-belong-to-panels` ("Whiteboard
 * Panels: five columns stay behind once boards belong to Panels…", issue
 * 1919): `dashboard_id` on `board_cards`, `board_boxes` and `board_lines`, and
 * `layout_view` and `split_share` on `dashboards`, which no code has named
 * since "Whiteboard Panels: stop naming a board's Dashboard and a Dashboard's
 * view and divider…" (pull request 1963).
 *
 * **A plain `DROP COLUMN` each, not a table rebuild.** SQLite refuses to drop a
 * column carried by an index, a key, a foreign key or a CHECK, and none of the
 * five is: `0123-whiteboards-belong-to-panels` rebuilt the three board tables
 * with `dashboard_id` under no rule, and `0114-whiteboards` added the two
 * `dashboards` columns bare.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** but the five columns'
 *   values, which nothing reads; every row stays.
 * - **If it stops halfway:** the five drops and the record that they ran
 *   commit in one transaction (store.ts), so a failure leaves all five columns.
 * - **Runs twice:** it cannot; a failed change is not recorded and runs again
 *   on the next opening.
 * - **Rows already breaking the rule:** none possible; the columns hold no
 *   rule, and any non-empty Dashboard, view or divider value is discarded,
 *   unused by design.
 * - **What is in each environment:** real Dashboards and boards in staging and
 *   production; `pnpm backup:export` runs before the deploy, and the count of
 *   non-null values in the five is read before promoting it (deployment,
 *   "Migrations and rollback").
 * - **The windows it can be interrupted in:** before the change, the columns
 *   are present and unread; after its commit they are gone.
 * - **Rolled back after it has run:** every release from pull request 1963 on
 *   declares none of the five, so re-promoting one is safe, and production ran
 *   one before this change was promoted; a release older than 1963 selects
 *   them, so going back past it needs a restore.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so the columns come back with its rows and this drop runs again
 *   the next time the account is opened.
 */
const WHITEBOARD_DASHBOARD_COLUMNS_DROPPED: Change = {
  name: '0129-whiteboard-dashboard-columns-dropped',
  statements: [
    { sql: 'ALTER TABLE `board_cards` DROP COLUMN `dashboard_id`' },
    { sql: 'ALTER TABLE `board_boxes` DROP COLUMN `dashboard_id`' },
    { sql: 'ALTER TABLE `board_lines` DROP COLUMN `dashboard_id`' },
    { sql: 'ALTER TABLE `dashboards` DROP COLUMN `layout_view`' },
    { sql: 'ALTER TABLE `dashboards` DROP COLUMN `split_share`' },
  ],
};

/**
 * An Item's category ("Item categories: an Item can't be given a category",
 * issue 1997): `items.category`; `schema.ts` says what it carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row.
 *   Every Item reads as having no category, which is what each had. Nothing is
 *   backfilled.
 * - **If it stops halfway, or runs twice:** one statement, committed with its
 *   record in one transaction, and once recorded never runs again; a failed
 *   attempt leaves no column and runs again on the next open.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a category set is not drawn there, and is kept for when the release
 *   comes back.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_CATEGORY: Change = {
  name: '0129-item-category',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `category` text' }],
};

/**
 * Every live filing of a live Item on a live Panel of items with stages, on a
 * live Dashboard: the filings the one-flow rule counts (`flowListOf`, shared).
 * A filing on a deleted Panel or Dashboard, or of a deleted Item, is not one.
 * `filed` is when the Item landed on the Panel: `filed_at`, which every rewrite
 * of the Panel's order carries, else `created_at`, which each one resets. So
 * where `filed_at` is null (a filing made before `0105-panel-items-filed-at`, or
 * by a source or a recurring Item) "filed on first" is the best the rows say:
 * the Panel whose order was rewritten least recently.
 */
const STAGED_FILINGS = `staged AS (
  SELECT f.item_id, f.panel_id, p.stage_list_id AS list_id, coalesce(f.filed_at, f.created_at) AS filed
    FROM panel_items f
    JOIN items i ON i.id = f.item_id AND i.tenant_id = f.tenant_id
    JOIN panels p ON p.id = f.panel_id AND p.tenant_id = f.tenant_id
    JOIN dashboards d ON d.id = p.dashboard_id AND d.tenant_id = p.tenant_id
   WHERE i.deleted_at IS NULL AND p.deleted_at IS NULL AND d.deleted_at IS NULL
     AND p.kind = 'items' AND p.stage_list_id IS NOT NULL)`;

/**
 * That the Item `i` is inside another, dismissed or not, as `factsOf` (one-flow.ts)
 * counts it: a dismissed parent keeps its children, and brought back holds them again.
 */
const isInside = (i: string) => `EXISTS (SELECT 1 FROM item_children c
   WHERE c.tenant_id = ${i}.tenant_id AND c.child_id = ${i}.id AND c.deleted_at IS NULL)`;

/**
 * The list of the Item `i`'s Workspace holding its stage, a deleted stage
 * included (`listHoldingStage`, shared); null where none does. A list whose
 * JSON this release cannot read holds no stage, as `stagesFrom` reads it,
 * rather than failing the account's bring-up.
 */
const listOfStage = (i: string) => `(SELECT l.id FROM stage_lists l, json_each(CASE WHEN json_valid(l.stages) THEN l.stages ELSE '[]' END) st
   WHERE l.tenant_id = ${i}.tenant_id AND l.workspace_id = ${i}.workspace_id
     AND CASE WHEN st.type = 'object' THEN json_extract(st.value, '$.id') END = ${i}.stage_id
   ORDER BY l.created_at, l.id LIMIT 1)`;

/**
 * The filings an Item on staged Panels of more than one list is taken off: the
 * list it keeps is the one holding its stage, else the one of the Panel it was
 * filed on first, and every other list's filings go. Panels without stages are
 * no list and keep it.
 */
const SECOND_LIST_FILINGS = `WITH ${STAGED_FILINGS},
  spread AS (SELECT item_id FROM staged GROUP BY item_id HAVING count(DISTINCT list_id) > 1),
  kept AS (SELECT i.id AS item_id,
                  coalesce((SELECT s.list_id FROM staged s WHERE s.item_id = i.id AND s.list_id = ${listOfStage('i')} LIMIT 1),
                           (SELECT s.list_id FROM staged s WHERE s.item_id = i.id ORDER BY s.filed, s.panel_id LIMIT 1)) AS list_id
             FROM items i WHERE i.id IN (SELECT item_id FROM spread)),
  off AS (SELECT s.panel_id, s.item_id FROM staged s JOIN kept k ON k.item_id = s.item_id WHERE s.list_id <> k.list_id)`;

/** A live Item inside a live Item that holds a stage. `i` is the Item. */
const childWithAStage = (i: string) => `${i}.stage_id IS NOT NULL AND ${i}.deleted_at IS NULL AND ${isInside(i)}`;

/**
 * A live top-level Item whose stage no Panel it is filed on offers: its list is
 * none of its Workspace's, or none of the lists of its staged filings. Read
 * before or after the second-list filings go, the answer is the same, since an
 * Item keeps the list holding its stage wherever it is on that list.
 */
const strayStage = (i: string) => `${i}.stage_id IS NOT NULL AND ${i}.deleted_at IS NULL AND NOT ${isInside(i)}
   AND NOT coalesce(${listOfStage(i)} IN (SELECT s.list_id FROM staged s WHERE s.item_id = ${i}.id), 0)`;

/** A live Filter panel with stages, which a Filter does not take ("One flow per Item: a child keeps a stage…", issue 1991). */
const FILTER_WITH_STAGES = `kind = 'filter' AND stage_list_id IS NOT NULL AND deleted_at IS NULL`;

/**
 * Every account brought under the one-flow rule once ("One flow per Item:
 * existing children hold stages and Items sit on two stage lists", issue 1996,
 * under "Board view: an Item can look as if it follows several stage flows…",
 * issue 1989): **an Item follows at most one stage list, and has a stage or a
 * parent, never both.** Since "One flow per Item: a child keeps a stage…" (issue
 * 1991) and "…an Item can sit on two boards…" (issue 1992) the store refuses or
 * clears every new violation; this fixes the rows written before them.
 *
 * - **Second-list filings go first**, so the list an Item keeps is read off the
 *   stage it held before any is cleared: each live Item filed on staged Panels
 *   of more than one list keeps the list holding its stage, else the one it was
 *   filed on first, and is taken off the others' Panels.
 * - **Then every live child's stage is cleared**, a finished one's included.
 * - **Then every stage no Panel the Item is on offers**, counted apart: a stage
 *   of a list it is on no Panel of, of a list of another Workspace, or of none.
 * - **Then every live Filter panel's list is unset**; a list it shared stays
 *   with the Panels using it.
 *
 * Its failure modes:
 *
 * - **What is deleted, and why that is allowed**: the issue decided it. Only
 *   the second-list filings are deleted, and a filing is a link (`panel_items`,
 *   schema.ts); stages and Filters' lists are set to null. `pnpm backup:export`
 *   of staging and production runs before the release is deployed and promoted,
 *   and the backup is the only record of what it took.
 * - **No bound value lists**: each statement selects its rows itself, so none
 *   grows with how many there are (architecture, "No statement's parameter
 *   count grows with the data").
 * - **If it stops halfway:** it cannot; the statements and the record that they
 *   ran commit in one transaction (store.ts), so an account is wholly before or
 *   wholly after, and a failure is named by bringing the account up to date.
 * - **Runs twice:** once recorded it never runs again, and over an account
 *   already brought under the rule each statement finds nothing, so a repair
 *   after a rollback is another change carrying these same statements.
 * - **Rows that already break the rule:** they are its target. A filing on a
 *   deleted Panel or Dashboard, or of a deleted Item, and a deleted Item's
 *   stage, are left alone and not counted.
 * - **What is in each environment:** staging and production hold real children
 *   with stages and Items on two boards. `reports` counts each set before the
 *   statements run, and the store logs the counts once they have, where any is
 *   above 0: read them in each environment after its first openings.
 * - **The windows it can be interrupted in:** before the transaction, nothing
 *   has changed and the next request tries again; inside it, it is rolled back
 *   whole; after it commits, an older tab's change that breaks the rule is
 *   refused or cleared by the store.
 * - **Rolled back after it has run:** an older release writes stages on
 *   children and filings on two lists again, which this change, once recorded,
 *   never revisits: the softer floor docs/deployment.md ("Migrations and
 *   rollback") describes for a one-shot backfill.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ONE_FLOW_PER_ITEM: Change = {
  name: '0130-one-flow-per-item',
  reports: {
    message: 'brought the account under the one-flow rule: stages cleared, filings taken off a second list, Filter panels’ stages unset',
    counts: {
      secondListFilingsRemoved: { sql: `${SECOND_LIST_FILINGS} SELECT count(*) AS n FROM off` },
      childStagesCleared: { sql: `SELECT count(*) AS n FROM items i WHERE ${childWithAStage('i')}` },
      strayStagesCleared: { sql: `WITH ${STAGED_FILINGS} SELECT count(*) AS n FROM items i WHERE ${strayStage('i')}` },
      filterPanelsUnstaged: { sql: `SELECT count(*) AS n FROM panels WHERE ${FILTER_WITH_STAGES}` },
    },
  },
  statements: oneFlowPerItem(),
};

/** `0130-one-flow-per-item`'s statements, in the order its header gives. */
function oneFlowPerItem(): Statement[] {
  return [
    { sql: `${SECOND_LIST_FILINGS} DELETE FROM panel_items WHERE (panel_id, item_id) IN (SELECT panel_id, item_id FROM off)` },
    { sql: `UPDATE items SET stage_id = NULL WHERE ${childWithAStage('items')}` },
    { sql: `WITH ${STAGED_FILINGS} UPDATE items SET stage_id = NULL WHERE ${strayStage('items')}` },
    { sql: `UPDATE panels SET stage_list_id = NULL WHERE ${FILTER_WITH_STAGES}` },
  ];
}

/** `0124-text-panels-deleted`'s statements: the rows a text Panel alone filled, its placements, then the Panel. */
function textPanelsDeleted(): Statement[] {
  const textPanels = `SELECT id FROM panels WHERE kind = 'text' AND deleted_at IS NULL`;
  const inTheRow = `p.tenant_id = layout_rows.tenant_id AND p.layout_id = layout_rows.layout_id AND p.row_index = layout_rows.row_index`;
  return [
    {
      // A Section holds no Panels and stays; a row is deleted only where a text
      // Panel was in it and nothing else is.
      sql: `DELETE FROM layout_rows
             WHERE title IS NULL
               AND EXISTS (SELECT 1 FROM panel_placements p WHERE ${inTheRow} AND p.panel_id IN (${textPanels}))
               AND NOT EXISTS (SELECT 1 FROM panel_placements p WHERE ${inTheRow} AND p.panel_id NOT IN (${textPanels}))`,
    },
    { sql: `DELETE FROM panel_placements WHERE panel_id IN (${textPanels})` },
    { sql: `UPDATE panels SET deleted_at = ${NOW} WHERE kind = 'text' AND deleted_at IS NULL` },
  ];
}

/**
 * Where *New section* goes in an Item's description ("Description notebook:
 * today's notes need a heading typed by hand", issue 1959): `panels.new_sections_at`;
 * `schema.ts` says what it carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row.
 *   Every Panel reads as the bottom, which is where nothing was ever placed.
 * - **If it stops halfway, or runs twice:** one statement, committed with its
 *   record in one transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so the setting is ignored there and holds again when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PANEL_NEW_SECTIONS_AT: Change = {
  name: '0126-panel-new-sections-at',
  statements: [{ sql: 'ALTER TABLE `panels` ADD COLUMN `new_sections_at` text' }],
};

/**
 * Whether a Panel draws its rows under a heading per category ("Item categories:
 * showing them is a Sort criterion you have to edit the sort for…", issue 2017):
 * `panels.show_categories`; `schema.ts` says what it carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row.
 *   Every Panel reads as null, which takes the answer from its stored sort, so
 *   each draws just as it did.
 * - **If it stops halfway, or runs twice:** one statement, committed with its
 *   record in one transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so the switch is ignored there, a sort stored with Category first still
 *   groups, and the switch holds again when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PANEL_SHOW_CATEGORIES: Change = {
  name: '0131-panel-show-categories',
  statements: [{ sql: 'ALTER TABLE `panels` ADD COLUMN `show_categories` integer' }],
};

/**
 * How a Panel of items puts its rows under headings ("Reading digest: a Panel can't show which day its Items came in…", issue
 * 2444): `panels.grouped_by`; `schema.ts` says what it carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`, nullable with no default, and no statement that
 *   reads or writes a row. Every Panel reads as null, which takes the answer from `show_categories`, so each draws as it did.
 *   `show_categories` is not dropped or rewritten here: it is still written for one release, for a tab on the older release.
 * - **If it stops halfway, or runs twice:** one statement, committed with its record in one transaction, and once recorded
 *   never runs again.
 * - **Rolled back after it has run:** an older release never names the column, so a Panel grouped by date draws as its
 *   switch says there (on for category, off otherwise) and by date again when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded changes, so this one applies the next time the
 *   account is opened.
 */
const PANEL_GROUPED_BY: Change = {
  name: '0154-panel-grouped-by',
  statements: [{ sql: 'ALTER TABLE `panels` ADD COLUMN `grouped_by` text' }],
};

/**
 * The reading digest ("Reading digest: there is nowhere to say what to read…", issue 2445): `digests`, `digest_mailboxes`,
 * `digest_sources` and `digest_editions` with their indexes; `schema.ts` says what each carries. Expand only. The stories
 * and the runs that make them are the next issue's tables.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: `CREATE` statements only, and no statement reads or writes a
 *   row. The tables start empty, so no row can break a rule.
 * - **If it stops halfway, or runs twice:** the statements and the record that they ran commit in one transaction, so a
 *   store has all four tables or none; once recorded it never runs again, and each statement is `IF NOT EXISTS`.
 * - **Rolled back after it has run:** an older release never names the tables, so a digest turned on waits unread until
 *   the release returns.
 * - **A backup restored from before it:** the restore replays the recorded changes, so this one applies the next time
 *   the account is opened.
 */
const READING_DIGEST: Change = {
  name: '0155-reading-digest',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`digests\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`panel_id\` text,
	\`wants\` text NOT NULL,
	\`most\` integer NOT NULL,
	\`outside\` integer NOT NULL,
	\`categories\` text NOT NULL,
	\`time_zone\` text NOT NULL,
	\`turned_on_at\` text,
	\`next_at\` text,
	\`created_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "digests_categories_is_json" CHECK(json_valid(categories)),
	${timestampCheck('digests', 'turned_on_at')},
	${timestampCheck('digests', 'next_at')},
	${timestampCheck('digests', 'created_at')},
	${timestampCheck('digests', 'updated_at')}
) STRICT`,
    },
    { sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `digests_tenant_workspace` ON `digests` (`tenant_id`,`workspace_id`)' },
    {
      sql: `CREATE TABLE IF NOT EXISTS \`digest_mailboxes\` (
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`connector_id\` text NOT NULL,
	\`external_account_key\` text NOT NULL,
	\`looked_from\` text,
	\`looked_until\` text,
	\`looked_at\` text,
	\`cursor\` text,
	\`failure\` text,
	PRIMARY KEY(\`workspace_id\`, \`connector_id\`, \`external_account_key\`),
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "digest_mailboxes_cursor_is_json" CHECK(cursor IS NULL OR json_valid(cursor)),
	${timestampCheck('digest_mailboxes', 'looked_from')},
	${timestampCheck('digest_mailboxes', 'looked_until')},
	${timestampCheck('digest_mailboxes', 'looked_at')}
) STRICT`,
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS \`digest_sources\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`kind\` text NOT NULL,
	\`connector_id\` text NOT NULL,
	\`external_account_key\` text NOT NULL,
	\`address\` text NOT NULL,
	\`name\` text NOT NULL,
	\`added_at\` text,
	\`latest_subject\` text,
	\`latest_at\` text,
	\`created_at\` text NOT NULL,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	${timestampCheck('digest_sources', 'added_at')},
	${timestampCheck('digest_sources', 'latest_at')},
	${timestampCheck('digest_sources', 'created_at')}
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `digest_sources_one_per_name` ON `digest_sources` (`workspace_id`,`connector_id`,`external_account_key`,`address`,`name`)',
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS \`digest_editions\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`source_id\` text NOT NULL,
	\`source_ref\` text NOT NULL,
	\`subject\` text NOT NULL,
	\`received_at\` text NOT NULL,
	\`link\` text NOT NULL,
	\`run_id\` text,
	\`split_at\` text,
	\`tries\` integer DEFAULT 0 NOT NULL,
	\`read_state\` text,
	\`created_at\` text NOT NULL,
	FOREIGN KEY (\`source_id\`) REFERENCES \`digest_sources\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	${timestampCheck('digest_editions', 'received_at')},
	${timestampCheck('digest_editions', 'split_at')},
	${timestampCheck('digest_editions', 'created_at')}
) STRICT`,
    },
    { sql: 'CREATE INDEX IF NOT EXISTS `digest_editions_workspace_received` ON `digest_editions` (`tenant_id`,`workspace_id`,`received_at`)' },
    { sql: 'CREATE INDEX IF NOT EXISTS `digest_editions_run` ON `digest_editions` (`tenant_id`,`run_id`) WHERE run_id IS NOT NULL' },
    { sql: "CREATE INDEX IF NOT EXISTS `digest_editions_due` ON `digest_editions` (`tenant_id`,`workspace_id`) WHERE read_state = 'due'" },
  ],
};

/**
 * The reading digest's stories and runs ("Reading digest: nothing reads the newsletters you added…", issue 2446):
 * `digest_stories` and `digest_runs` with their indexes; `schema.ts` says what each carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: `CREATE` statements only, and no statement reads or writes a
 *   row. The tables start empty, so no row can break a rule.
 * - **If it stops halfway, or runs twice:** the statements and the record that they ran commit in one transaction, so a
 *   store has both tables or none; once recorded it never runs again, and each statement is `IF NOT EXISTS`.
 * - **Rolled back after it has run:** an older release never names the tables and never starts a digest, so a digest
 *   turned on waits until the release returns; the stories and runs written meanwhile stay.
 * - **A backup restored from before it:** the restore replays the recorded changes, so this one applies the next time
 *   the account is opened.
 */
const READING_DIGEST_STORIES: Change = {
  name: '0156-reading-digest-stories',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`digest_runs\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`reason\` text NOT NULL,
	\`step\` text NOT NULL,
	\`started_at\` text NOT NULL,
	\`lease_until\` text NOT NULL,
	\`ended_at\` text,
	\`failure\` text,
	\`picked\` integer DEFAULT 0 NOT NULL,
	\`newsletters\` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "digest_runs_step_is_known" CHECK(step IN ('look', 'split', 'choose')),
	${timestampCheck('digest_runs', 'started_at')},
	${timestampCheck('digest_runs', 'lease_until')},
	${timestampCheck('digest_runs', 'ended_at')}
) STRICT`,
    },
    { sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `digest_runs_one_open` ON `digest_runs` (`workspace_id`) WHERE ended_at IS NULL' },
    { sql: 'CREATE INDEX IF NOT EXISTS `digest_runs_workspace_started` ON `digest_runs` (`tenant_id`,`workspace_id`,`started_at`)' },
    {
      sql: `CREATE TABLE IF NOT EXISTS \`digest_stories\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`edition_id\` text NOT NULL,
	\`position\` integer NOT NULL,
	\`title\` text NOT NULL,
	\`summary\` text NOT NULL,
	\`link\` text,
	\`advertisement\` integer DEFAULT false NOT NULL,
	\`pick\` text,
	\`category\` text,
	\`chosen_at\` text,
	\`same_as_id\` text,
	\`item_id\` text,
	\`placed_panel_id\` text,
	\`left_at\` text,
	\`rating\` text,
	\`rated_at\` text,
	\`created_at\` text NOT NULL,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`edition_id\`) REFERENCES \`digest_editions\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`same_as_id\`) REFERENCES \`digest_stories\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "digest_stories_pick_is_known" CHECK(pick IS NULL OR pick IN ('fits', 'outside', 'no')),
	CONSTRAINT "digest_stories_rating_is_known" CHECK(rating IS NULL OR rating IN ('up', 'down')),
	${timestampCheck('digest_stories', 'chosen_at')},
	${timestampCheck('digest_stories', 'left_at')},
	${timestampCheck('digest_stories', 'rated_at')},
	${timestampCheck('digest_stories', 'created_at')}
) STRICT`,
    },
    { sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `digest_stories_item` ON `digest_stories` (`item_id`) WHERE item_id IS NOT NULL' },
    { sql: 'CREATE INDEX IF NOT EXISTS `digest_stories_same_as` ON `digest_stories` (`tenant_id`,`same_as_id`) WHERE same_as_id IS NOT NULL' },
    { sql: 'CREATE INDEX IF NOT EXISTS `digest_stories_workspace_created` ON `digest_stories` (`tenant_id`,`workspace_id`,`created_at`)' },
    { sql: 'CREATE INDEX IF NOT EXISTS `digest_stories_waiting` ON `digest_stories` (`tenant_id`,`workspace_id`) WHERE chosen_at IS NULL' },
    { sql: 'CREATE INDEX IF NOT EXISTS `digest_stories_rated` ON `digest_stories` (`tenant_id`,`workspace_id`,`rated_at`) WHERE rated_at IS NOT NULL' },
  ],
};

/**
 * How wide a whiteboard's cards are drawn ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302):
 * `panels.card_size`; `schema.ts` says what it carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row.
 *   Every Panel reads as null, which is Standard, as every board is drawn today.
 * - **If it stops halfway, or runs twice:** one statement, committed with its
 *   record in one transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a Wide board draws Standard there and Wide again when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PANEL_CARD_SIZE: Change = {
  name: '0151-panel-card-size',
  statements: [{ sql: 'ALTER TABLE `panels` ADD COLUMN `card_size` text' }],
};

/**
 * What a delete keeps so a restore can put it back ("MCP structure tools: a Panel or Dashboard deleted over MCP can't be
 * put back…", issue 2317): `panels.deleted_place`, `items.stage_before_delete` and `items.stage_cleared_by`, and the
 * partial index a restore reads its Items through. `schema.ts` says what each carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: three `ADD COLUMN`s, nullable with no default, and one
 *   `CREATE INDEX`; no statement reads or writes a row. A Panel or Item deleted or cleared before it holds NULL, which is
 *   no record, and a restore of one says so.
 * - **Rows the new rule rejects:** none; an index is no rule, and the partial index holds no row until a delete clears a stage.
 * - **If it stops halfway, or runs twice:** the four statements and the record that they ran commit in one transaction,
 *   so a failure leaves none of them and the change is retried whole; once recorded it never runs again.
 * - **Rolled back after it has run:** an older release names its columns on insert and never reads these, so its deletes
 *   keep no record, and a record kept meanwhile is used again when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded changes, so this one applies the next time
 *   the account is opened.
 */
const DELETES_KEEP_WHAT_THEY_CLEARED: Change = {
  name: '0152-deletes-keep-what-they-cleared',
  statements: [
    { sql: 'ALTER TABLE `panels` ADD COLUMN `deleted_place` text' },
    { sql: 'ALTER TABLE `items` ADD COLUMN `stage_before_delete` text' },
    { sql: 'ALTER TABLE `items` ADD COLUMN `stage_cleared_by` text' },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `items_tenant_stage_cleared_by` ON `items` (`tenant_id`,`stage_cleared_by`) WHERE `stage_cleared_by` IS NOT NULL',
    },
  ],
};

/**
 * Places to watch in the reading digest ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue
 * 2452): `digest_sources.read_at` and `read_failure`, `digest_editions.votes`, `digest_runs.places_read_at`, and the unique index
 * that finds a place by its feed's address. `schema.ts` says what each carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: four nullable `ADD COLUMN`s (on three tables) with no default and one `CREATE UNIQUE
 *   INDEX` that covers only rows whose kind is `place`, which none is yet, so no row can break it.
 * - **Rows the new rules reject:** none; a source is a newsletter until a place is added, and a newsletter's rows hold NULL in all four.
 * - **If it stops halfway, or runs twice:** the statements and the record that they ran commit in one transaction, so a store
 *   has all of them or none; once recorded it never runs again, and the index is `IF NOT EXISTS`.
 * - **Rolled back after it has run:** an older release names its columns on insert and never reads these; a place added meanwhile is
 *   a source it never reads (its connection is empty), so the digest goes on from newsletters, and it is read again when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded changes, so this one applies the next time the account is opened.
 */
const READING_DIGEST_PLACES: Change = {
  name: '0157-reading-digest-places',
  statements: [
    { sql: 'ALTER TABLE `digest_sources` ADD COLUMN `read_at` text' },
    { sql: 'ALTER TABLE `digest_sources` ADD COLUMN `read_failure` text' },
    { sql: 'ALTER TABLE `digest_editions` ADD COLUMN `votes` integer' },
    { sql: 'ALTER TABLE `digest_runs` ADD COLUMN `places_read_at` text' },
    {
      sql: "CREATE UNIQUE INDEX IF NOT EXISTS `digest_sources_one_place_per_address` ON `digest_sources` (`tenant_id`,`workspace_id`,`address`) WHERE kind = 'place'",
    },
  ],
};

/**
 * The assistant's conversation ("Assistant: Claude's own app can't see where you are in Cockpit: ask from a chat beside
 * the Dashboard and get an answer about your Items", issue 2406): `assistant_replies`, `assistant_messages` and
 * `assistant_changes`; `schema.ts` says what each carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: `CREATE` statements only, and no statement reads or writes a
 *   row. The tables start empty, so no row can break a rule.
 * - **If it stops halfway, or runs twice:** the statements and the record that they ran commit in one transaction, so a
 *   store has all three tables or none; once recorded it never runs again, and each statement is `IF NOT EXISTS`.
 * - **Rolled back after it has run:** an older release never names the tables, so a conversation waits unread until the
 *   release returns.
 * - **A backup restored from before it:** the restore replays the recorded changes, so this one applies the next time
 *   the account is opened.
 */
const ASSISTANT_CONVERSATION: Change = {
  name: '0153-assistant-conversation',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`assistant_replies\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`position\` integer NOT NULL,
	\`status\` text NOT NULL,
	\`reason\` text,
	\`started_at\` text NOT NULL,
	\`settled_at\` text,
	${timestampCheck('assistant_replies', 'started_at')},
	${timestampCheck('assistant_replies', 'settled_at')}
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `assistant_replies_tenant_position` ON `assistant_replies` (`tenant_id`,`position`)',
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS \`assistant_messages\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`reply_id\` text NOT NULL,
	\`position\` integer NOT NULL,
	\`role\` text NOT NULL,
	\`content\` text NOT NULL,
	\`created_at\` text NOT NULL,
	FOREIGN KEY (\`reply_id\`) REFERENCES \`assistant_replies\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "assistant_messages_content_is_json" CHECK(json_valid(content)),
	${timestampCheck('assistant_messages', 'created_at')}
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `assistant_messages_tenant_position` ON `assistant_messages` (`tenant_id`,`position`)',
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS \`assistant_changes\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`reply_id\` text NOT NULL,
	\`tool\` text NOT NULL,
	\`arguments\` text NOT NULL,
	\`shown\` text NOT NULL,
	\`status\` text NOT NULL,
	\`created_at\` text NOT NULL,
	\`settled_at\` text,
	FOREIGN KEY (\`reply_id\`) REFERENCES \`assistant_replies\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "assistant_changes_arguments_is_json" CHECK(json_valid(arguments)),
	CONSTRAINT "assistant_changes_shown_is_json" CHECK(json_valid(shown)),
	${timestampCheck('assistant_changes', 'created_at')},
	${timestampCheck('assistant_changes', 'settled_at')}
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `assistant_changes_tenant_reply` ON `assistant_changes` (`tenant_id`,`reply_id`)',
    },
  ],
};

/** A free line end's side: one of the four, or null for a loose end. */
const aSideOrNull = (column: string) => `CHECK (${column} IN ('top', 'right', 'bottom', 'left'))`;

/**
 * The dot each end of a free line is held to ("Whiteboard lines: a free line
 * drawn to a card's dot is left behind when the card moves…", issue 2066):
 * `board_lines.start_on`, `start_inside`, `start_side` and the same three for
 * `end`; `schema.ts` says what they carry. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: six `ADD COLUMN`s,
 *   nullable with no default, and no statement that reads or writes a row.
 *   Every line reads as having two loose ends, which is what each had.
 * - **Rows the new rule rejects:** none; each CHECK constrains only a side that
 *   is not null.
 * - **If it stops halfway, or runs twice:** the six statements and the record
 *   that they ran commit in one transaction, so a failure leaves none of them
 *   and the change is retried whole; once recorded it never runs again.
 * - **Rolled back after it has run:** an older release names its columns on
 *   insert and never reads these, so its lines are loose there, and the held
 *   ends written meanwhile are used again when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const BOARD_LINE_HELD_ENDS: Change = {
  name: '0135-board-line-held-ends',
  statements: [
    { sql: 'ALTER TABLE `board_lines` ADD COLUMN `start_on` text' },
    { sql: 'ALTER TABLE `board_lines` ADD COLUMN `start_inside` text' },
    { sql: `ALTER TABLE \`board_lines\` ADD COLUMN \`start_side\` text ${aSideOrNull('start_side')}` },
    { sql: 'ALTER TABLE `board_lines` ADD COLUMN `end_on` text' },
    { sql: 'ALTER TABLE `board_lines` ADD COLUMN `end_inside` text' },
    { sql: `ALTER TABLE \`board_lines\` ADD COLUMN \`end_side\` text ${aSideOrNull('end_side')}` },
  ],
};

/**
 * The sides each link is held to on each whiteboard Panel ("Whiteboard lines: a
 * link ignores the dots it was drawn between…", issue 2067): the
 * `board_link_ends` table and its unique index; `schema.ts` says what it carries.
 * Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `CREATE TABLE` and
 *   one index, and no statement that reads or writes a row. Every link has no
 *   row, so it is drawn facing, as it was.
 * - **Rows the new rule rejects:** none; the table starts empty, and each side's
 *   CHECK constrains only a side that is not null.
 * - **If it stops halfway, or runs twice:** both statements and the record that
 *   they ran commit in one transaction, so a failure leaves neither and the
 *   change is retried whole; once recorded it never runs again.
 * - **Rolled back after it has run:** an older release never names the table, so
 *   its links are drawn facing, and the sides written meanwhile are used again
 *   when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened; a backup
 *   holding its rows has them inserted after `item_links` and `panels`, which its
 *   foreign keys order.
 */
const BOARD_LINK_ENDS: Change = {
  name: '0136-board-link-ends',
  statements: [
    {
      sql: `CREATE TABLE \`board_link_ends\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`panel_id\` text NOT NULL,
	\`link_id\` text NOT NULL,
	\`from_side\` text,
	\`to_side\` text,
	\`created_at\` text NOT NULL,
	FOREIGN KEY (\`panel_id\`) REFERENCES \`panels\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`link_id\`) REFERENCES \`item_links\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "board_link_ends_from_side_is_a_side" CHECK(from_side IN ('top', 'right', 'bottom', 'left')),
	CONSTRAINT "board_link_ends_to_side_is_a_side" CHECK(to_side IN ('top', 'right', 'bottom', 'left')),
	${timestampCheck('board_link_ends', 'created_at')}
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `board_link_ends_tenant_panel_link` ON `board_link_ends` (`tenant_id`,`panel_id`,`link_id`)',
    },
  ],
};

/**
 * The Item a child link came from by a Merge ("Merge: an Item merged into
 * another…", issue 2090): `item_children.merged_from_id`; `schema.ts` says what
 * it carries. Expand only, with no index: Undo reads it among one parent's
 * children, which `item_children_tenant_parent` already finds.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row.
 *   Every link reads as made by no Merge, which is what each was.
 * - **Rows the new rule rejects:** none; the column carries no CHECK.
 * - **If it stops halfway, or runs twice:** the statement and the record that
 *   it ran commit in one transaction, so a failure leaves neither and the change
 *   is retried whole; once recorded it never runs again.
 * - **Rolled back after it has run:** an older release names its columns on
 *   insert and never reads this one; it also undoes any Merge the way it undid
 *   its own, dismissing the Item it was merged into, so a Merge made by this
 *   release is not one to undo on the release before.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_CHILDREN_MERGED_FROM: Change = {
  name: '0137-item-children-merged-from',
  statements: [{ sql: 'ALTER TABLE `item_children` ADD COLUMN `merged_from_id` text' }],
};

/**
 * How a first filing was made ("Inbox filing suggestions: a match can't tell a
 * taken suggestion from your own choice", issue 2108): `filing_decisions.how`;
 * `schema.ts` says what it carries. Expand only, with no index: the scoring
 * command reads it with the note's other filings, a bounded scan of the tenant's
 * rows, as it did before.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row. Every
 *   filing already there reads as unknown, which is what it is.
 * - **Rows the new rule rejects:** none; each existing row holds NULL, which the
 *   check allows.
 * - **If it stops halfway, or runs twice:** the statement and the record that
 *   it ran commit in one transaction, so a failure leaves neither and the change
 *   is retried whole; once recorded it never runs again.
 * - **Rolled back after it has run:** an older release names its columns on
 *   insert and never reads this one, so it writes NULL; what is held is kept for
 *   when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const FILING_DECISIONS_HOW: Change = {
  name: '0138-filing-decisions-how',
  statements: [
    {
      sql: `ALTER TABLE \`filing_decisions\` ADD COLUMN \`how\` text CONSTRAINT "filing_decisions_how_is_known" CHECK (how IS NULL OR how IN ('suggestion', 'chosen', 'named'))`,
    },
  ],
};

/**
 * An Item's colour ("Item colour: an Item can't carry a mark of your own",
 * issue 2152): `items.colour`; `schema.ts` says what it carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row.
 *   Every Item reads as having no colour, which is what each had. Nothing is
 *   backfilled.
 * - **If it stops halfway, or runs twice:** one statement, committed with its
 *   record in one transaction, and once recorded never runs again; a failed
 *   attempt leaves no column and runs again on the next open.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so a colour set is not drawn there, and is kept for when the release
 *   comes back.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_COLOUR: Change = {
  name: '0139-item-colour',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `colour` text' }],
};

/**
 * The addresses of the others on an Item's conversation ("Inbox filing
 * suggestions: a Gmail email's addresses are dropped when it is brought in…",
 * issue 2168): `items.addresses`; `schema.ts` says what it carries. Expand only,
 * with nothing to contract, and no index: it is read by Item id beside columns
 * already read.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row. Every
 *   Item reads as having no address known, which is what each had; none is
 *   backfilled.
 * - **Rows the new rule rejects:** none; the column carries no CHECK, and only
 *   new writes are checked, by `addressesToCarry` where a check's report becomes
 *   a change (`pulled.ts`).
 * - **If it stops halfway, or runs twice:** the statement and the record that it
 *   ran commit in one transaction, so a failure leaves neither and the change is
 *   retried whole; once recorded it never runs again.
 * - **Rolled back after it has run:** an older release names its columns and
 *   never reads this one; what is held stays, unread, for when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_ADDRESSES: Change = {
  name: '0140-item-addresses',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `addresses` text' }],
};

/**
 * What lets a report find its Run by Claude's conversation id ("Send to Claude:
 * a finished or dropped task never reaches the Item", issue 2142, a child of
 * issue 2109): `agent_runs.conversation_id` and `last_report_at`, and the index
 * a report reads the Run through. `schema.ts` says what each carries. Expand
 * only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: two `ADD COLUMN`s,
 *   nullable with no default, and an index; no statement reads or writes a row.
 *   Every run already there reads as one that has not reported by conversation.
 * - **Rows the new rule rejects:** none; each existing row holds NULL, which the
 *   check allows, and a partial index leaves them out.
 * - **If it stops halfway, or runs twice:** the statements and the record that
 *   they ran commit in one transaction, so a failure leaves none of them and the
 *   change is retried whole; once recorded it never runs again.
 * - **Rolled back after it has run:** an older release names its columns on
 *   insert and never reads these, and finds a Run by its id; a session that
 *   reports by conversation alone is refused until the release returns.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const AGENT_RUNS_CONVERSATION: Change = {
  name: '0141-agent-runs-conversation',
  statements: [
    { sql: 'ALTER TABLE `agent_runs` ADD COLUMN `conversation_id` text' },
    {
      sql: `ALTER TABLE \`agent_runs\` ADD COLUMN \`last_report_at\` text CONSTRAINT "agent_runs_last_report_at_is_timestamp" CHECK(last_report_at IS NULL OR (datetime(last_report_at) IS NOT NULL AND substr(last_report_at, 11, 1) = 'T' AND substr(last_report_at, -1) = 'Z' AND length(last_report_at) >= 20 AND date(last_report_at) = substr(last_report_at, 1, 10)))`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `agent_runs_tenant_conversation` ON `agent_runs` (`tenant_id`,`conversation_id`) WHERE `conversation_id` IS NOT NULL',
    },
  ],
};

/**
 * What lets a send start from a saved line ("Send to Claude: a way of starting
 * used on every send has to be typed every time…", issue 2144, a child of issue
 * 2109): the `claude_starts` table, what a run records of how it began
 * (`agent_runs.start_id`, `typed_line`, `ask_label`, `offer_answer`), and the two
 * indexes its reads go through. `schema.ts` says what each carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: a `CREATE TABLE`, four
 *   `ADD COLUMN`s and two `CREATE INDEX`es; no statement reads or writes a row.
 *   Every run already there reads as one that began with no start, no typed line
 *   and no offer.
 * - **Rows the new rules reject:** none; the table is new and each new column holds
 *   NULL, which its check allows, and the partial index leaves them out.
 * - **If it stops halfway, or runs twice:** the statements and the record that
 *   they ran commit in one transaction, so a failure leaves none of them and the
 *   change is retried whole; once recorded it never runs again.
 * - **Rolled back after it has run:** an older release names its columns on insert
 *   and never reads these, so its sends record no start; the table and columns keep
 *   what they hold.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CLAUDE_STARTS: Change = {
  name: '0142-claude-starts',
  statements: [
    {
      sql: `CREATE TABLE \`claude_starts\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`label\` text NOT NULL,
	\`line\` text NOT NULL,
	\`destination\` text NOT NULL,
	\`folder\` text,
	\`created_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	\`deleted_at\` text,
	CONSTRAINT "claude_starts_destination_is_known" CHECK(destination IN ('cowork', 'code')),
	CONSTRAINT "claude_starts_line_is_not_a_command" CHECK(substr(line, 1, 1) <> '/'),
	${timestampCheck('claude_starts', 'created_at')},
	${timestampCheck('claude_starts', 'updated_at')},
	${timestampCheck('claude_starts', 'deleted_at')}
) STRICT`,
    },
    { sql: 'ALTER TABLE `agent_runs` ADD COLUMN `start_id` text' },
    { sql: 'ALTER TABLE `agent_runs` ADD COLUMN `typed_line` text' },
    { sql: 'ALTER TABLE `agent_runs` ADD COLUMN `ask_label` text' },
    {
      sql: `ALTER TABLE \`agent_runs\` ADD COLUMN \`offer_answer\` text CONSTRAINT "agent_runs_offer_answer_is_known" CHECK(offer_answer IN ('yes', 'no'))`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `agent_runs_tenant_item_started` ON `agent_runs` (`tenant_id`,`item_id`,`started_at`)',
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `agent_runs_tenant_label_unanswered` ON `agent_runs` (`tenant_id`,`ask_label`,`started_at`) WHERE `ask_label` IS NOT NULL AND `start_id` IS NULL AND `offer_answer` IS NULL',
    },
  ],
};

/**
 * The index a start's latest sends are read through ("Send to Claude: a saved start
 * has to be switched on by hand on every Item…", issue 2145, a child of issue 2109):
 * Cockpit's pick reads each start's eight latest Items, and the window counts the
 * sends that used each start. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `CREATE INDEX`; no
 *   statement reads or writes a row, and no column or table changes.
 * - **Rows the new rule rejects:** none; an index is no rule. The partial index
 *   covers only the runs that named a start, and is built over those already there.
 * - **If it stops halfway, or runs twice:** the statement and the record that it
 *   ran commit in one transaction, so a failure leaves neither and the change is
 *   retried whole; once recorded it never runs again.
 * - **Rolled back after it has run:** an older release never names the index, and
 *   the sends it records keep it up to date as they are written.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const AGENT_RUNS_START_STARTED: Change = {
  name: '0143-agent-runs-start-started',
  statements: [
    {
      sql: 'CREATE INDEX IF NOT EXISTS `agent_runs_tenant_start_started` ON `agent_runs` (`tenant_id`,`start_id`,`started_at`) WHERE `start_id` IS NOT NULL',
    },
  ],
};

/**
 * The guides an account has settled ("Getting started: nothing remembers which
 * tours an account has finished…", issue 2190): the
 * `account_guides` table, keyed by account and guide, which the Workspace
 * snapshot reads whole by account and *settle a guide* writes one row of.
 * `schema.ts` says what each column carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `CREATE TABLE`; no
 *   statement reads or writes a row.
 * - **Rows the new rules reject:** none; the table is new.
 * - **If it stops halfway, or runs twice:** the statement and the record that it
 *   ran commit in one transaction, so a failure leaves neither and the change is
 *   retried whole; once recorded it never runs again.
 * - **Rolled back after it has run:** an older release never names the table; the
 *   rows stay, unread, for when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ACCOUNT_GUIDES: Change = {
  name: '0144-account-guides',
  statements: [
    {
      sql: `CREATE TABLE \`account_guides\` (
	\`tenant_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`settled_at\` text NOT NULL,
	\`how\` text NOT NULL,
	PRIMARY KEY(\`tenant_id\`, \`name\`),
	CONSTRAINT "account_guides_how_is_known" CHECK(how IN ('finished', 'skipped', 'seen', 'existing')),
	${timestampCheck('account_guides', 'settled_at')}
) STRICT`,
    },
  ],
};

/** What Combine put before the first Item's title until "Faithful text" (issue 2042) stopped writing it. */
const COMBINED = 'Combined: ';

/**
 * `0134-combined-titles-renamed`'s rows, as common table expressions after
 * `WITH RECURSIVE`: `named` is every Item titled "Combined: …", `made` the
 * Merge and Combine changes in the log, read only where `named` holds one,
 * `stripped` each Item whose title is still exactly the one its making change
 * wrote, with what followed the prefix, less the " +N" that change counted on.
 * `chain` follows a title that is still "Combined: …" once stripped, because
 * its first Item was itself a Merge or Combine, down to that Item's own, only
 * while that Item's title is still exactly what the outer change read; and
 * `renamed` is where each chain ends.
 */
const COMBINED_TITLES = (() => {
  const rest = `substr(named.title, ${COMBINED.length + 1})`;
  const count = `' +' || (made.parts - 1)`;
  return `WITH RECURSIVE named AS MATERIALIZED (
    SELECT tenant_id, id, title FROM items WHERE substr(title, 1, ${COMBINED.length}) = '${COMBINED}'
  ),
  made AS MATERIALIZED (
    SELECT tenant_id,
           json_extract(payload, CASE name WHEN 'merge_items' THEN '$.itemId' ELSE '$.parentId' END) AS item_id,
           json_extract(payload, CASE name WHEN 'merge_items' THEN '$.originalIds[0]' ELSE '$.childIds[0]' END) AS first_id,
           json_extract(payload, '$.title') AS title,
           json_array_length(payload, CASE name WHEN 'merge_items' THEN '$.originalIds' ELSE '$.childIds' END) AS parts
      FROM commands
     WHERE EXISTS (SELECT 1 FROM named) AND name IN ('merge_items', 'combine_under_new_parent')
  ),
  stripped AS MATERIALIZED (
    SELECT DISTINCT named.tenant_id, named.id, named.title AS was, made.first_id,
           CASE WHEN made.parts > 1 AND length(${rest}) > length(${count}) AND substr(${rest}, -length(${count})) = ${count}
                THEN rtrim(substr(${rest}, 1, length(${rest}) - length(${count})))
                ELSE ${rest} END AS title
      FROM named JOIN made ON made.tenant_id = named.tenant_id AND made.item_id = named.id AND made.title = named.title
  ),
  chain (tenant_id, id, title, first_id) AS (
    SELECT tenant_id, id, title, first_id FROM stripped
    UNION
    SELECT chain.tenant_id, chain.id, part.title, part.first_id
      FROM chain JOIN stripped AS part ON part.tenant_id = chain.tenant_id AND part.id = chain.first_id AND part.was = chain.title
  ),
  renamed AS MATERIALIZED (
    SELECT DISTINCT tenant_id, id, title FROM chain
     WHERE NOT EXISTS (SELECT 1 FROM stripped AS part WHERE part.tenant_id = chain.tenant_id AND part.id = chain.first_id AND part.was = chain.title)
  )`;
})();

/**
 * Items a Merge or Combine titled "Combined: X +N" are renamed once, to "X"
 * ("Faithful text: Items merged before the fix still read…", issue 2043, under
 * the decision "Items already titled by a merge or combine are renamed once" of
 * "Merge, Split and note clean-up can change what you wrote…", issue 2035).
 * Only where the Item's title is
 * still exactly what its making change (`merge_items` or
 * `combine_under_new_parent` in the log) wrote, so a title you typed or edited
 * is never touched; the " +N" is taken off only where it is the count that
 * change made, so a title of your own ending in "+1" keeps it, and one cut
 * with "…" keeps its words and the "…". Every status, a dismissed, finished
 * or merged-away Item's included. `items.title` is all it writes: no
 * changed-at, no change in the log, nothing announced and no title correction
 * (`text_corrections`), so text learning never reads it as one of yours.
 *
 * Its failure modes:
 *
 * - **What is rewritten, and why that is allowed**: the issue decided it, and
 *   it cannot be put back but from a backup. `pnpm backup:export` of staging
 *   and production runs before the release carrying it is deployed and
 *   promoted.
 * - **Reads, and no bound value lists**: every Item's title once per
 *   statement; the log only where an Item is titled "Combined: …", once per
 *   statement and never per Item.
 * - **If it stops halfway:** it cannot; the statement and the record that it
 *   ran commit in one transaction (store.ts), so an account is wholly renamed
 *   or not at all, and another account's failure leaves this one alone.
 * - **Runs twice:** once recorded it never runs again, and sent again a
 *   renamed title is no longer the one its making change wrote, so it changes
 *   nothing.
 * - **Rows that already break the rule:** a title edited after the merge, one
 *   you typed starting "Combined: ", and an Item whose making change is not in
 *   the log are left as they are and counted, never guessed at. `reports`
 *   counts the renamed and the left before the statement runs, and the store
 *   logs both on one line once it has, where either is above 0: read it in each
 *   environment after its first openings.
 * - **What is in each environment:** staging and production hold real merges;
 *   nothing is re-seeded to test it.
 * - **The windows it can be interrupted in:** before the transaction, nothing
 *   has changed and the next opening tries again; inside it, it is rolled back
 *   whole; after it commits, it is recorded in the same transaction, so it
 *   never runs again.
 * - **A tab from before "Faithful text" (issue 2042), open across the deploy:**
 *   it still sends "Combined: X +N", and the store gives the Item this
 *   release's title instead (`titleFromAnyTab`), so nothing is made after this
 *   has run that it would have renamed.
 * - **Rolled back after it has run:** no release this runs beside writes
 *   "Combined: " any more ("Faithful text", issue 2042); one older than that
 *   would, and this change, once recorded, never revisits it: the softer floor
 *   docs/deployment.md ("Migrations and rollback") describes for a one-shot
 *   backfill.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 * - **A Merge or Combine of an Item it had already titled "Combined: …"**
 *   wrote the prefix twice: the inner one is taken off too, to that Item's own
 *   new title, only while that Item still reads what the outer change read;
 *   otherwise the title keeps the inner "Combined: …", never guessed at.
 * - **Not covered:** an old title cut with "…" inside its " +N" keeps that
 *   tail, such as "X +…".
 */
const COMBINED_TITLES_RENAMED: Change = {
  name: '0134-combined-titles-renamed',
  reports: {
    message: 'renamed the Items a Merge or Combine titled "Combined: …" to the title that followed it, and left the ones whose title is not what that change wrote',
    counts: {
      renamed: { sql: `${COMBINED_TITLES} SELECT count(*) AS n FROM renamed` },
      leftAsTheyAre: { sql: `${COMBINED_TITLES} SELECT count(*) AS n FROM named WHERE named.id NOT IN (SELECT id FROM renamed)` },
    },
  },
  statements: [
    {
      sql: `${COMBINED_TITLES}
            UPDATE items SET title = renamed.title FROM renamed WHERE renamed.tenant_id = items.tenant_id AND renamed.id = items.id`,
    },
  ],
};

/**
 * The ranked filing suggestions a waiting note carries ("Inbox filing
 * suggestions: a waiting note only ever gets one Panel proposed", issue 2037):
 * `items.filing_suggestions`; `schema.ts` says what it carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `ADD COLUMN`,
 *   nullable with no default, and no statement that reads or writes a row.
 *   Every Item reads as having no suggestions, which is what each had. The
 *   `proposed_panel_*` columns stay as they are and stay written.
 * - **If it stops halfway, or runs twice:** one statement, committed with its
 *   record in one transaction, and once recorded never runs again.
 * - **Rolled back after it has run:** an older release never names the column,
 *   so the list is not drawn there, and is kept for when the release returns.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_FILING_SUGGESTIONS: Change = {
  name: '0132-item-filing-suggestions',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `filing_suggestions` text' }],
};

/**
 * The record of every first filing out of the Inbox, of all three kinds ("Inbox
 * filing suggestions: Cockpit learns only from Panel filings", issue 2038):
 * the `filing_decisions` table and its index; `schema.ts` says what each
 * column carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: it creates a table
 *   and writes to no existing row. `decision_history` stays as it is and is
 *   read until fifty new choices exist, after which a contract step drops it.
 * - **If it stops halfway, or runs twice:** the table, its index and the
 *   record that they ran commit together, so a failure leaves none of them and
 *   the change is retried whole; once recorded it never runs again.
 * - **Rolled back after it has run:** an older release never names the table,
 *   so it is not read there, and what it holds is kept for when the release
 *   returns.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 * - **Data the new rules reject:** none; the table starts empty and nothing
 *   copies past filings into it.
 */
const FILING_DECISIONS: Change = {
  name: '0133-filing-decisions',
  statements: [
    {
      sql: `CREATE TABLE \`filing_decisions\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`kind\` text NOT NULL,
	\`chosen_panel_id\` text,
	\`chosen_item_id\` text,
	\`top_suggestion\` text,
	\`decided_at\` text NOT NULL,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`chosen_panel_id\`) REFERENCES \`panels\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`chosen_item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "filing_decisions_kind_is_known" CHECK(kind IN ('panel', 'parent', 'merge')),
	CONSTRAINT "filing_decisions_names_what_its_kind_chose" CHECK((kind = 'panel' AND chosen_panel_id IS NOT NULL AND chosen_item_id IS NULL) OR (kind IN ('parent', 'merge') AND chosen_item_id IS NOT NULL AND chosen_panel_id IS NULL)),
	${timestampCheck('filing_decisions', 'decided_at')}
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `filing_decisions_tenant_workspace_decided` ON `filing_decisions` (`tenant_id`,`workspace_id`,`decided_at`)',
    },
  ],
};

/** What a Gmail connection made in the core says until it is reconnected (`0066-gmail-connections-reconnect`). */
export const GMAIL_RECONNECT_REASON = 'Gmail connects a new way now. Reconnect it to carry on.';

/**
 * Every Gmail connection made while Gmail ran in the core reads as needing a
 * reconnect ("Switch Gmail onto the generic host, and take it out of the
 * core", issue 944): its credential is in the shape the core's own check
 * sealed, which the Gmail connector never reads, so it is marked failing and
 * its row offers Reconnect. The reconnect stores a new credential on the same
 * connection, and clears the mark as any reconnect does. Nothing is migrated:
 * Gmail's own tables and its Items stay as they are, unread.
 *
 * **Which credential shape is told by `choice`**: the generic sign-in always
 * stores Gmail's choice (label or star), and the core never did, so a Gmail
 * connection with no `choice` holds the core's credential. The store cannot
 * tell by the credential itself, which it never opens.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `INSERT` into `connection_failures`, of a row per
 *   Gmail connection that has none. No connection, Item, link or Gmail row is
 *   rewritten. `pnpm backup:export` runs before the deploy that carries it.
 * - **If it stops halfway:** it cannot. One statement, committed with the
 *   record that it ran in one `transactionSync` (store.ts), so an account has
 *   every such connection marked or none.
 * - **The second time it runs:** it does not, having been recorded; and a
 *   connection already marked failing keeps the reason it has (`DO NOTHING`),
 *   which already offers Reconnect.
 * - **Rows that break the rule:** a Gmail connection already in the generic
 *   shape - reconnected under this release, rolled back and forward again -
 *   has a `choice` and is left working. One reconnected under this release
 *   and then again under an older one keeps its `choice` with the core's
 *   credential: it is not marked, and its first generic run fails with the
 *   connector's own words for a sign-in it cannot read, which are these, so
 *   it reads as needing a reconnect all the same.
 * - **What is in each environment:** real Gmail connections, Items and Gmail
 *   rows in staging and production; only the connections gain a failure row.
 *   The guest account's seeded Gmail row is a demonstration nothing checks,
 *   and is left alone.
 * - **The windows it can be interrupted in.** A deploy during the old alarm's
 *   Gmail check leaves Gmail's tables as that check left them, never read
 *   again. A generic run for a connection not yet reconnected finds no
 *   credential it can read, files nothing, and fails in these same words
 *   (`SIGN_IN_UNREADABLE`, the Gmail connector's), so the mark reads the same
 *   after it.
 * - **Rolled back after it has run:** an older release reads the failure row
 *   as a failing connection until its own check succeeds and clears it; a
 *   connection reconnected under this release holds a credential the older
 *   check cannot read, and shows failing. Nothing is lost either way.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
function gmailConnectionsReconnect(accountId: string): Change {
  return {
    name: '0066-gmail-connections-reconnect',
    statements:
      accountId === GUEST_ACCOUNT_NAME
        ? []
        : [
            {
              sql: `INSERT INTO connection_failures (source_account_id, tenant_id, reason, failed_at)
                     SELECT id, tenant_id, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM connector_accounts
                     WHERE tenant_id = ? AND connector_id = 'gmail' AND choice IS NULL
                     ON CONFLICT (source_account_id) DO NOTHING`,
              params: [GMAIL_RECONNECT_REASON, accountId],
            },
          ],
  };
}

/**
 * The contract half of Gmail's move onto the generic host ("Drop Gmail's old
 * core tables and the follows column", issue 967): `gmail_conversations`,
 * `gmail_checks` and `connector_accounts.follows`, read by nothing since
 * "Switch Gmail onto the generic host, and take it out of the core" (issue
 * 944). Gmail's links and checkpoints are `pulled_links` and
 * `pulled_connections`, and its choice is `connector_accounts.choice`.
 *
 * **It puts a floor under promotion at issue 944's release**: a release before
 * it finds its tables gone and needs a restore (deployment, "Migrations and
 * rollback").
 *
 * **SQLite drops `follows` in place**: its only CHECK is its own, and no index
 * names it, so `connector_accounts` is altered rather than rebuilt.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **What is lost:** the old thread-to-Item mapping and a `star` a connection
 *   not yet reconnected followed in the core. Old Gmail Items stay plain Items;
 *   a reconnect asks the choice again.
 * - **If it stops halfway:** it cannot. The statements and the record that they
 *   ran commit in one `transactionSync` (store.ts), so an account has all three
 *   gone or none, and the next open retries.
 * - **The second time it runs:** it does not, having been recorded. Each table
 *   drop is `IF EXISTS`; SQLite has no `DROP COLUMN IF EXISTS`, and the
 *   transaction is what makes the column's drop safe to retry.
 * - **What is in each environment:** Gmail rows in staging and production; the
 *   guest account rebuilds from this list nightly and takes the drop with it.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so its Gmail rows land in the tables the early changes create and
 *   go with this one the next time the account is opened.
 */
const DROP_GMAIL_TABLES: Change = {
  name: '0067-drop-gmail-tables',
  statements: [
    { sql: 'DROP TABLE IF EXISTS `gmail_conversations`' },
    { sql: 'DROP TABLE IF EXISTS `gmail_checks`' },
    { sql: 'ALTER TABLE `connector_accounts` DROP COLUMN `follows`' },
  ],
};

/**
 * Every Gmail Item stored the one way `asStored` (domain/items.ts) writes it,
 * `mail` naming `gmail`, before the read stops serving Gmail as `mail` ("Take
 * source names out of the shared contract", issue 927). The contract step of
 * `0062-gmail-items-under-their-connector`, which is recorded and so never
 * revisits a row written after it: this carries its rewrite again, for a
 * Gmail Item the previous release captured with no connector while 0062's
 * deploy rolled out, and turns one written as `internal` naming `gmail` - the
 * form a release from 2fd8efb9 to before 0062 writes on an edit - into the same
 * `mail`. Two forms would each be a read path; one is.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): two `UPDATE`s of one column each, each only where its own
 *   `WHERE` says the row is Gmail's. `pnpm backup:export` runs before the
 *   deploy that carries it.
 * - **If it stops halfway:** it cannot. Both statements commit with the record
 *   that they ran in one `transactionSync` (store.ts), so an account has every
 *   Gmail Item in the one form or none rewritten.
 * - **The second time it runs:** it does not, having been recorded; and
 *   neither `WHERE` matches a row once applied, so a retry changes nothing.
 * - **Rows that already break the rule:** a `mail` row naming another
 *   connector is left as it is, reading as that connector as it already does;
 *   `leavesAlone` counts them and the store logs the count, as 0062's does.
 *   An `internal` row naming any connector but `gmail` is a Teams or app Item,
 *   which neither statement reaches.
 * - **What is in each environment:** real Gmail Items in staging and
 *   production, nearly all already rewritten by 0062; each account rewrites
 *   what is left on its first open after the deploy. No parameter count grows
 *   with the rows.
 * - **The windows it can be interrupted in.** *Before it runs*: the release
 *   before this one still serves every Gmail form as `mail`. *After it*: every
 *   Gmail Item reads `gmail`, the same whichever form it was in.
 * - **Rolled back after it has run:** to 0062's release, a rewritten row reads
 *   as `mail` through its alias, as every row 0062 rewrote does; no further
 *   than 2fd8efb9, for 0062's reason. A Gmail Item edited under a release from
 *   2fd8efb9 to before 0062 is written `internal` naming `gmail` again, and
 *   reads as `gmail` under this one, so nothing is lost; a row written that way
 *   is not rewritten again, being recorded.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
function gmailItemsUnderTheirConnectorAgain(accountId: string): Change {
  return {
    name: '0064-gmail-items-under-their-connector-again',
    leavesAlone: {
      count: {
        sql: `SELECT count(*) AS n FROM items
               WHERE tenant_id = ? AND source = 'mail' AND source_connector IS NOT NULL AND source_connector <> 'gmail'`,
        params: [accountId],
      },
      because: 'Items stored as mail but naming a connector other than gmail were left as they are',
    },
    statements: [
      {
        sql: `UPDATE items SET source_connector = 'gmail'
               WHERE tenant_id = ? AND source = 'mail' AND source_connector IS NULL`,
        params: [accountId],
      },
      {
        sql: `UPDATE items SET source = 'mail'
               WHERE tenant_id = ? AND source = 'internal' AND source_connector = 'gmail'`,
        params: [accountId],
      },
    ],
  };
}

/**
 * Every old Gmail Item stored the way every connector's Item is now ("Store
 * every connector Item under its connector id, old Gmail Items included",
 * issue 993): `internal` in `source`, `gmail` kept in `source_connector`
 * beside it, as `asStored` (domain/items.ts) writes a new one. The core's
 * `mail`-to-Gmail mapping goes in the same release, so `mail` is left meaning
 * nothing but what older releases wrote.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `UPDATE` of one column, only where the row is `mail`
 *   naming `gmail`. `pnpm backup:export` runs before the deploy that carries it.
 * - **If it stops halfway:** it cannot. One statement, committed with the
 *   record that it ran in one `transactionSync` (store.ts), so an account has
 *   every old Gmail Item rewritten and the change recorded, or neither, and
 *   the next open retries.
 * - **The second time it runs:** it does not, having been recorded; and its
 *   `WHERE` matches nothing once applied, so a retry after a rollback rewrites
 *   only the rows still `mail` naming `gmail`.
 * - **Rows that break the rule:** a `mail` row naming any other connector, or
 *   none, is left as it is and read as it already is; `leavesAlone` counts
 *   them and the store logs the count.
 * - **What is in each environment:** old Gmail Items in staging and
 *   production, rewritten on each account's first open after the deploy, with
 *   no parameter count growing with them. The guest demo's seeded Gmail Items
 *   are written the new way on its nightly rebuild (`guestDemoSeed`), and this
 *   rewrites the ones it holds until then. Local stores are seeded.
 * - **The windows it can be interrupted in.** *Before it runs*: the old shape,
 *   read as `gmail` by the read that serves the connector column first
 *   (`itemColumns`, repo.ts). *Inside it*: rolled back whole. *After it*: the
 *   same read serves the rewritten rows as `gmail`.
 * - **Rolled back after it has run:** every release from "Switch Gmail onto
 *   the generic host, and take it out of the core" (issue 944) on reads the
 *   connector column first, so a rewritten row reads as `gmail` under any of
 *   them; promoting one from before issue 944 already needs a restore
 *   (`0067-drop-gmail-tables`). A Gmail Item such a release captures or edits
 *   is written `mail` naming `gmail` again and is not revisited, being
 *   recorded, but reads as `gmail` all the same.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
function connectorItemsStoredInternal(accountId: string): Change {
  return {
    name: '0068-connector-items-stored-internal',
    leavesAlone: {
      count: {
        sql: `SELECT count(*) AS n FROM items
               WHERE tenant_id = ? AND source = 'mail' AND (source_connector IS NULL OR source_connector <> 'gmail')`,
        params: [accountId],
      },
      because: 'Items stored as mail naming a connector other than gmail, or none, were left as they are',
    },
    statements: [
      {
        sql: `UPDATE items SET source = 'internal'
               WHERE tenant_id = ? AND source = 'mail' AND source_connector = 'gmail'`,
        params: [accountId],
      },
    ],
  };
}

/**
 * Whether a Filter's stored text is the flat shape stored before rows: a JSON
 * object holding `conditions` as an array of objects, and no `rows`. A `CASE`
 * rather than `AND`, because SQLite does not promise to stop at
 * `json_valid` and the JSON functions throw on text that is not JSON - which
 * would stop the account opening.
 */
const FILTER_IS_FLAT = `CASE
  WHEN filter_conditions IS NULL OR NOT json_valid(filter_conditions) THEN 0
  WHEN json_type(filter_conditions) <> 'object' THEN 0
  WHEN json_type(filter_conditions, '$.rows') IS NOT NULL THEN 0
  WHEN json_type(filter_conditions, '$.conditions') IS NOT 'array' THEN 0
  ELSE NOT EXISTS (SELECT 1 FROM json_each(filter_conditions, '$.conditions') WHERE type <> 'object')
END`;

/** Whether a Filter's stored text is already rows - what a rerun of `filterRowsStatements` leaves alone. */
const FILTER_IS_ROWS = `CASE
  WHEN filter_conditions IS NULL OR NOT json_valid(filter_conditions) THEN 0
  WHEN json_type(filter_conditions) <> 'object' THEN 0
  ELSE json_type(filter_conditions, '$.rows') IS NOT NULL
END`;

/**
 * A flat Filter's conditions, the first of each field alone, in the order they
 * were stored - which is how the reader before rows read a Filter saved with a
 * field twice, so the Filter goes on showing what it showed.
 */
const FIRST_OF_EACH_FIELD = `SELECT c.value AS v FROM json_each(panels.filter_conditions, '$.conditions') AS c
  WHERE NOT EXISTS (
    SELECT 1 FROM json_each(panels.filter_conditions, '$.conditions') AS e
     WHERE e.key < c.key AND json_extract(e.value, '$.field') = json_extract(c.value, '$.field'))
  ORDER BY c.key`;

/**
 * The statements that rewrite every flat Filter into rows (`0071-filter-rows`),
 * named so that the repair after a rollback by promotion can carry them again
 * (deployment.md, "Migrations and rollback", on one-shot backfills): they touch
 * only Filters still flat, so a Filter already in rows is left byte for byte.
 *
 * *All* - and a `match` that is missing or unreadable, which the reader before
 * rows read as *All* - becomes one row per condition; *Any* one row holding
 * them all; no conditions, no rows. `groupBy` and anything else the object
 * holds is kept as it is. Every `json(...)` around a subquery is there because
 * SQLite drops a value's JSON subtype on its way out of one, and would store it
 * as a quoted string.
 */
export function filterRowsStatements(accountId: string): readonly Statement[] {
  return [
    {
      sql: `UPDATE panels
               SET filter_conditions = json_set(
                     json_remove(filter_conditions, '$.conditions', '$.match'),
                     '$.rows',
                     CASE
                       WHEN json_extract(filter_conditions, '$.match') IS NOT 'any'
                         THEN json((SELECT json_group_array(json_array(json(v))) FROM (${FIRST_OF_EACH_FIELD})))
                       WHEN json_array_length(filter_conditions, '$.conditions') = 0 THEN json('[]')
                       ELSE json_array(json((SELECT json_group_array(json(v)) FROM (${FIRST_OF_EACH_FIELD}))))
                     END)
             WHERE tenant_id = ? AND ${FILTER_IS_FLAT}`,
      params: [accountId],
    },
  ];
}

/**
 * Every Filter stored as rows - conditions within a row joined by *or*, rows
 * joined by *and*; later read as one set, "Let a Filter hold sets of rows
 * joined by or", issue 1737 - in place of its flat `conditions` and `match` ("Store every
 * Filter as rows, and save the All / Any choice as rows", issue 1081;
 * `filterRowsStatements` says how each is rewritten).
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `UPDATE` of one column, only on a Filter in the flat
 *   shape. `pnpm backup:export` runs before the deploy that carries it.
 * - **If it stops halfway:** it cannot. One statement, committed with the
 *   record that it ran in one `transactionSync` (store.ts), so an account has
 *   every Filter in rows or none, and the next open retries.
 * - **The second time it runs:** it does not, having been recorded; and its
 *   `WHERE` matches no Filter already in rows, so a repair carrying the same
 *   statements changes nothing already migrated.
 * - **Rows that break the rule:** a Filter whose text is not JSON, or JSON of
 *   no known shape, is left as it is and reads as nothing chosen, as it did;
 *   `leavesAlone` counts them and the store logs the count. A field stored
 *   twice keeps its first condition, and an unreadable `match` is *All*, each
 *   as the reader before rows read it.
 * - **What is in each environment:** real *All* and *Any* Filters in staging
 *   and production, rewritten on each account's first open after the deploy,
 *   with no parameter count growing with them. The guest demo is seeded in
 *   rows (`guestDemoSeed`), and this rewrites what it holds until its nightly
 *   rebuild.
 * - **The windows it can be interrupted in.** *Before it runs*: the flat
 *   shape, read by nothing yet. *Inside it*: rolled back whole. *After it*: a
 *   tab on the previous release reads every Filter as nothing chosen, and its
 *   save is refused (`setPanelFilterSchema`) until it reloads.
 * - **Rolled back after it has run:** this release is a promotion floor. An
 *   older release reads every Filter as nothing chosen, and a Filter it saves
 *   is flat again, which this release reads as nothing; the repair is another
 *   change carrying `filterRowsStatements`, being recorded as applied.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
function filterRows(accountId: string): Change {
  return {
    name: '0071-filter-rows',
    leavesAlone: {
      count: {
        sql: `SELECT count(*) AS n FROM panels
               WHERE tenant_id = ? AND filter_conditions IS NOT NULL
                 AND NOT (${FILTER_IS_FLAT}) AND NOT (${FILTER_IS_ROWS})`,
        params: [accountId],
      },
      because: 'Filters stored as neither conditions nor rows were left as they are',
    },
    statements: filterRowsStatements(accountId),
  };
}

/**
 * Ends every run still open on an Item that is Done or dismissed ("End the
 * agent runs left open on Items already done or dismissed", issue 834). Once
 * an Item's Status ends its run ("End an Item's agent run from its Status",
 * issue 833) nothing else could end these, and their chips would stay.
 *
 * **Stamped with when the Item was closed**: its completion or its dismissal,
 * the earlier where it has both, and the run's own start where the Item was
 * closed before the run began, so no run ends before it started. Compared by
 * `julianday` rather than as text, since two valid timestamps of different
 * precision sort wrongly by bytes. Every value written is one the
 * `agent_runs_ended_at_is_timestamp` CHECK already accepts: `started_at` is
 * held by its own CHECK, `deleted_at` likewise, and `completed_at` carries
 * none but is only ever written with the same value into the CHECKed
 * `updated_at` (`applySetDone`), or copied from it by `0007-item-completed-at`.
 * A writer that sets it alone has to keep to that format, or this statement
 * fails on any account not yet opened since and that account will not open.
 * Setting `ended_at` takes a run out of `agent_runs_one_open_per_item`, so the
 * index cannot refuse it.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `UPDATE` that stamps an end time, and only on a run
 *   that had none. `pnpm backup:export` runs before the deploy that carries it.
 * - **If it stops halfway:** it cannot. One statement, committed with the
 *   record that it ran in one `transactionSync` (store.ts), so either every
 *   matching run is ended or none is.
 * - **The second time it runs:** it finds no open run on a closed Item and
 *   changes nothing.
 * - **Rows that already break the new rule:** they are the ones it targets.
 *   A run already ended keeps its end, and a run on an open Item stays open.
 * - **What is in each environment:** real runs in staging and production,
 *   ended in place on each account's first open after the deploy.
 * - **The windows it can be interrupted in.** *Before it runs*: the store is
 *   unchanged and the older code still serves. *After it*: the code that ends
 *   a run from the Item's Status serves. Each account applies it on its own
 *   first request, so no account is half-migrated.
 * - **Rolled back after it has run:** the older release reads these runs as
 *   ended, which is what its own **Agent finished** would have recorded. It
 *   is a one-shot backfill (docs/deployment.md, "Migrations and rollback"):
 *   a run left open on an Item closed while that older release serves is not
 *   ended once the newer one is back, and is repaired by another change
 *   carrying the same statement.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const END_RUNS_ON_CLOSED_ITEMS: Change = {
  name: '0058-end-runs-on-closed-items',
  statements: [
    {
      sql: `UPDATE agent_runs
               SET ended_at = CASE
                                WHEN julianday(closed.at) < julianday(agent_runs.started_at)
                                  THEN agent_runs.started_at
                                ELSE closed.at
                              END
              FROM (SELECT id,
                           CASE
                             WHEN completed_at IS NULL THEN deleted_at
                             WHEN deleted_at IS NULL THEN completed_at
                             WHEN julianday(deleted_at) < julianday(completed_at) THEN deleted_at
                             ELSE completed_at
                           END AS at
                      FROM items
                     WHERE completed_at IS NOT NULL OR deleted_at IS NOT NULL) AS closed
             WHERE closed.id = agent_runs.item_id
               AND agent_runs.ended_at IS NULL`,
    },
  ],
};

/**
 * Every Dashboard keeps the one Layout made for its widest Screen size, and
 * Screen sizes go ("Convert every Dashboard to its widest Layout and retire
 * Screen sizes", issue 713). `layouts` is rebuilt without `screen_size_id` and
 * unique on its Dashboard, and `screen_sizes` is dropped.
 *
 * **The survivor is the Layout the client was already drawing**: widest size,
 * ties to the size made earliest, then the lowest size id, then the lowest
 * Layout id - the ordering `widestLayout` held in `@cockpit/shared` until this
 * change ("Draw a Dashboard on its one Layout, with nothing to choose it by",
 * issue 712), so what a Dashboard showed before is what it shows after.
 * SQLite compares text by bytes and JavaScript by UTF-16 units; both agree on
 * the ASCII ids and ISO timestamps these columns hold.
 *
 * **Rebuilt with the arrangement copied out first**, as
 * `0020-drop-layout-name-and-width` is and for its reason: a Durable Object's
 * SQLite refuses to drop a table rows still point at under RESTRICT. The refill
 * leaves out only the rows and placements of a Layout that was not kept.
 *
 * **One release with the code that stops reading Screen sizes**, against
 * deployment.md's "Migrations and rollback", on the engineer's decision ("Give
 * a Dashboard one arrangement, and retire Layouts and Screen sizes as things
 * you choose", issue 706): the rollback floor is this release.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **It discards real rows, on purpose.** Every Layout but each Dashboard's
 *   widest, with its rows and placements, and every Screen size. Panels,
 *   filings and Items are untouched. How many Dashboards hold more than one
 *   Layout, and how many have as their only one a Layout made below 480 px, is
 *   counted over a production `pnpm backup:export` before promoting.
 * - **If it stops halfway:** it cannot. A change's statements and the record
 *   that they ran commit in one `transactionSync` (store.ts).
 * - **The second time it runs:** only an unfinished change re-runs, and an
 *   unfinished one left no scratch table, so none uses `IF NOT EXISTS`.
 * - **Rows that already break the new rule:** a Dashboard with several Layouts
 *   keeps one; the survivor cannot break "one per Dashboard" by construction.
 * - **What is in each environment:** real rows in staging and production,
 *   converted in place on first open; nothing is wiped or re-seeded.
 * - **Rolled back after it has run:** every Workspace read of an earlier
 *   release names `screen_sizes` and fails, so only a restore goes back past
 *   this release.
 * - **A backup taken before it:** restored intact - `restore.ts` replays the
 *   changes the backup recorded, so the old shape comes back, and the store
 *   converts on the restore's own bring-up-to-date.
 */
const ONE_LAYOUT_PER_DASHBOARD: Change = {
  name: '0053-one-layout-per-dashboard',
  statements: [
    { sql: 'CREATE TABLE `panel_placements_scratch` AS SELECT * FROM `panel_placements`' },
    { sql: 'CREATE TABLE `layout_rows_scratch` AS SELECT * FROM `layout_rows`' },
    // Emptied, which is what lets `layouts` be dropped under RESTRICT.
    { sql: 'DELETE FROM `panel_placements`' },
    { sql: 'DELETE FROM `layout_rows`' },
    {
      sql: `CREATE TABLE \`layouts_new\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`dashboard_id\` text NOT NULL,
	\`created_at\` text NOT NULL,
	FOREIGN KEY (\`dashboard_id\`) REFERENCES \`dashboards\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "layouts_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10)))
) STRICT`,
    },
    {
      // Each Dashboard's widest - see the ordering above.
      sql: `INSERT INTO layouts_new (id, tenant_id, dashboard_id, created_at)
            SELECT id, tenant_id, dashboard_id, created_at
            FROM (
              SELECT l.id, l.tenant_id, l.dashboard_id, l.created_at,
                     ROW_NUMBER() OVER (
                       PARTITION BY l.dashboard_id
                       ORDER BY s.width DESC, s.created_at, s.id, l.id
                     ) AS place
              FROM layouts AS l
              JOIN screen_sizes AS s ON s.id = l.screen_size_id
            )
            WHERE place = 1`,
    },
    { sql: 'DROP TABLE `layouts`' },
    { sql: 'ALTER TABLE `layouts_new` RENAME TO `layouts`' },
    {
      // Unique, which is the rule: a Dashboard has at most one Layout. Leads
      // with `tenant_id` so it also serves every read of a Dashboard's Layout.
      sql: 'CREATE UNIQUE INDEX `layouts_one_per_dashboard` ON `layouts` (`tenant_id`,`dashboard_id`)',
    },
    {
      sql: `INSERT INTO panel_placements
            SELECT * FROM panel_placements_scratch
            WHERE layout_id IN (SELECT id FROM layouts)`,
    },
    {
      sql: `INSERT INTO layout_rows
            SELECT * FROM layout_rows_scratch
            WHERE layout_id IN (SELECT id FROM layouts)`,
    },
    { sql: 'DROP TABLE `panel_placements_scratch`' },
    { sql: 'DROP TABLE `layout_rows_scratch`' },
    // Last, once nothing points at it.
    { sql: 'DROP TABLE `screen_sizes`' },
  ],
};

/*
 * What a smart refinement looked at, and the suggested Panel it started from
 * ("Rename Rewrite history to Smart refinements, and show each field's
 * change", issue 614) - two nullable columns on `rewrite_history`, the second
 * referencing `panels` as `proposed_panel_id` beside it does. Each is a change
 * of its own, so each is one statement tracked on its own.
 *
 * Their failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): two `ADD COLUMN`s, and no statement that writes to a row.
 * - **If it stops halfway:** the first column exists and the second does not.
 *   The first is recorded as applied, so the next open applies only the
 *   outstanding second.
 * - **The second time it runs:** neither re-runs once recorded.
 * - **Rows that already break the new rule:** there can be none. Every
 *   existing row reads NULL in both, which is exactly "recorded before this
 *   shipped", and the window says so.
 * - **What each environment does:** staging and production hold real history
 *   rows; additive only, nothing is rewritten or dropped.
 * - **The windows it can be interrupted in.** *Before it runs*: the code then
 *   deployed names neither column. *Run, with the older code still writing*
 *   (deploy skew or a rollback): its rows carry NULL in both and read as
 *   recorded before this shipped, which is true of what they hold. *Run,
 *   with this code*: the full behaviour.
 */
const REWRITE_HISTORY_LOOKS_AT: Change = {
  name: '0051-rewrite-history-looks-at',
  statements: [{ sql: 'ALTER TABLE `rewrite_history` ADD COLUMN `looks_at` text' }],
};

/** The second of the two columns above, under the same failure modes. */
const REWRITE_HISTORY_PANEL_BEFORE: Change = {
  name: '0052-rewrite-history-panel-before',
  statements: [
    {
      // The action spelled out, for the reason `0019-screen-sizes` gives.
      sql: 'ALTER TABLE `rewrite_history` ADD COLUMN `panel_before_id` text REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE restrict',
    },
  ],
};

/**
 * Which Item each Gmail conversation became, and where bringing in each
 * connection's labelled conversations has got to ("Bring in the conversations
 * already labelled Cockpit as tasks", issue 725) - see `schema.ts` for what
 * each column carries and why the second table has no foreign key.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): `CREATE` statements only, and none that writes to a row.
 *   No existing row is rewritten, and no Item is linked but by the Gmail
 *   connector bringing it in.
 * - **If it stops halfway:** it cannot leave a half-built table behind, for
 *   the reason `0044-agents` gives.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none - both tables
 *   are new and start empty.
 * - **Rolled back after it has run:** an older release never names either
 *   table and arms no check, so nothing is brought in until the release goes
 *   forward again; the Items already brought in stay, as ordinary Items from
 *   Gmail. An alarm a newer release armed fires into the older one's object,
 *   which has no `alarm` and so does nothing.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const GMAIL_CONVERSATIONS: Change = {
  name: '0054-gmail-conversations',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`gmail_conversations\` (
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`mailbox_key\` text NOT NULL,
	\`thread_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`label_wanted\` integer,
	\`linked_at\` text NOT NULL,
	PRIMARY KEY(\`workspace_id\`, \`mailbox_key\`, \`thread_id\`),
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "gmail_conversations_label_wanted_is_flag" CHECK(label_wanted IS NULL OR label_wanted IN (0, 1)),
	CONSTRAINT "gmail_conversations_linked_at_is_timestamp" CHECK(linked_at IS NULL OR (datetime(linked_at) IS NOT NULL AND substr(linked_at, 11, 1) = 'T' AND substr(linked_at, -1) = 'Z' AND length(linked_at) >= 20 AND date(linked_at) = substr(linked_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `gmail_conversations_one_per_item` ON `gmail_conversations` (`item_id`)',
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS \`gmail_checks\` (
	\`source_account_id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`history_id\` text NOT NULL,
	\`page_token\` text,
	\`started_at\` text NOT NULL,
	\`listed_at\` text,
	CONSTRAINT "gmail_checks_started_at_is_timestamp" CHECK(started_at IS NULL OR (datetime(started_at) IS NOT NULL AND substr(started_at, 11, 1) = 'T' AND substr(started_at, -1) = 'Z' AND length(started_at) >= 20 AND date(started_at) = substr(started_at, 1, 10))),
	CONSTRAINT "gmail_checks_listed_at_is_timestamp" CHECK(listed_at IS NULL OR (datetime(listed_at) IS NOT NULL AND substr(listed_at, 11, 1) = 'T' AND substr(listed_at, -1) = 'Z' AND length(listed_at) >= 20 AND date(listed_at) = substr(listed_at, 1, 10)))
) STRICT`,
    },
  ],
};

/**
 * Which full reconcile last found each Gmail conversation labelled ("Close a
 * Gmail task when its label comes off, and reopen it when it goes back", issue
 * 727) - one nullable column on `gmail_conversations`; `schema.ts` says what
 * it carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** one statement, so it cannot.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** none. Every existing link reads
 *   NULL, found by no listing yet, so the checks after it read each open one
 *   before marking any done.
 * - **Rolled back after it has run:** an older release never names the
 *   column, and closes nothing.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const GMAIL_CONVERSATIONS_LISTED_IN: Change = {
  name: '0055-gmail-conversations-listed-in',
  statements: [{ sql: 'ALTER TABLE `gmail_conversations` ADD COLUMN `listed_in` text' }],
};

/**
 * The mark each Gmail connection follows, and the one each conversation came
 * in under ("Connect Gmail by star, and bring in conversations starred from
 * then on", issue 822) - a column on `connector_accounts` and one on
 * `gmail_conversations`, each defaulting to the label; `schema.ts` says what
 * each carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): two `ADD COLUMN`s, and no statement that writes to a row.
 *   Every existing connection and link reads the label, which is what each
 *   followed.
 * - **If it stops halfway:** it cannot. Both statements and the record that
 *   they ran commit in one `transactionSync` (store.ts).
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** none. The default is a value
 *   the CHECK accepts, and SQLite tests it against every existing row.
 * - **Rolled back after it has run:** an older release never names either
 *   column, and checks every connection as following the label - so a star
 *   connection brings in what is labelled `Cockpit`, or fails for want of the
 *   label, until the release goes forward again. Its Items stay.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const GMAIL_FOLLOWED_MARK: Change = {
  name: '0056-gmail-followed-mark',
  statements: [
    {
      sql: `ALTER TABLE \`connector_accounts\` ADD COLUMN \`follows\` text DEFAULT 'label' NOT NULL CONSTRAINT "connector_accounts_follows_is_mark" CHECK(follows IN ('label', 'star'))`,
    },
    {
      sql: `ALTER TABLE \`gmail_conversations\` ADD COLUMN \`mark\` text DEFAULT 'label' NOT NULL CONSTRAINT "gmail_conversations_mark_is_mark" CHECK(mark IN ('label', 'star'))`,
    },
  ],
};

/**
 * Whether a Panel of items is kept out of routing proposals ("Keep a Panel out
 * of proposals with Never propose", issue 848) - one column on `panels`,
 * defaulting to unflagged; `schema.ts` says what it carries.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** the statement landed or did not; the change is
 *   recorded only once it has, in the same `transactionSync` (store.ts).
 * - **The second time it runs:** it does not, having been recorded; a store
 *   that failed before recording retries a statement that did not land.
 * - **Rows that already break the new rule:** none. Every existing Panel takes
 *   the default, unflagged, which the CHECK accepts, so proposals behave
 *   exactly as before until somebody sets it.
 * - **What is in each environment:** staging and production Panels are real
 *   and keep their rows; nothing is rewritten.
 * - **Rolled back after it has run:** an older release reads Panels by
 *   explicit column (`panelColumns`, repo.ts), ignores this one and proposes
 *   every Panel again - the flag is inert until the release returns, which
 *   loses nothing.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PANEL_NEVER_PROPOSE: Change = {
  name: '0057-panel-never-propose',
  statements: [
    {
      sql: 'ALTER TABLE `panels` ADD COLUMN `never_propose` integer DEFAULT 0 NOT NULL CONSTRAINT "panels_never_propose_is_a_flag" CHECK(never_propose IN (0, 1))',
    },
  ],
};

/**
 * The contract half of `0025-workspace-routing-summary` ("Drop the
 * workspace_routing_summary table", issue 401): nothing has read the table
 * since "Cap the routing prompt to the last 50 decisions on panels that still
 * exist, and drop the correction override" (issue 450), and nothing has written
 * it since "Remove the two learning settings screens, and the commands that
 * write to them" (issue 452).
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **It deletes real data, on purpose.** `correction` is a sentence somebody
 *   wrote, and after this it exists only in a backup - so a production
 *   `pnpm backup:export` is taken and its `workspace_routing_summary` rows are
 *   read before this is promoted (deployment, "Migrations and rollback").
 * - **If it stops halfway:** it cannot. One statement, and nothing rides
 *   beside it; the table's index goes with the table.
 * - **The second time it runs:** `IF EXISTS`, so a store whose table is
 *   already gone records it and carries on rather than failing every request
 *   that opens the account.
 * - **Rows that already break the new rule:** every row goes, which is the
 *   first line of this list.
 * - **Rolled back after it has run:** no release since issue 450 names the
 *   table, so promotion can go back that far and no further (deployment,
 *   "Migrations and rollback").
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, putting the table and its rows back, then brings the account up
 *   to date - which drops them again. The file keeps them.
 */
const DROP_WORKSPACE_ROUTING_SUMMARY: Change = {
  name: '0050-drop-workspace-routing-summary',
  statements: [{ sql: 'DROP TABLE IF EXISTS `workspace_routing_summary`' }],
};

/**
 * How a Panel of items is sorted ("Sort a panel of items by the fields you
 * choose", issue 526) - see `schema.ts` for what the column carries. One
 * nullable column and nothing else, the shape `PANEL_FILTERS` is.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** it cannot. One statement, and a change's
 *   statements and the record that they ran commit in one `transactionSync`
 *   (store.ts) - SQLite has no `ADD COLUMN IF NOT EXISTS` for a half-applied
 *   change to re-run over.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none. Every Panel
 *   takes NULL, which is Manual - the order it was already drawn in.
 * - **Rolled back after it has run:** an older release never reads the column,
 *   so a sorted Panel is drawn in the order you set until the release goes
 *   forward again; the filings were never touched.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PANEL_SORT: Change = {
  name: '0040-panel-sort',
  statements: [{ sql: 'ALTER TABLE `panels` ADD COLUMN `sort_criteria` text' }],
};

/**
 * An index on when a note was read, so the change stream's poll answers "any
 * reading newer than my cursor?" by range rather than by visiting every reading
 * the account holds (`collectInvalidations`, events.ts). Every open tab asks
 * every three seconds, and `item_meanings_tenant_item` narrows by `tenant_id`
 * alone for that question.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `CREATE INDEX`, and no statement that writes to a row.
 * - **If it stops halfway:** it cannot. One statement, and a change's
 *   statements and the record that they ran commit in one `transactionSync`
 *   (store.ts).
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none. The index is
 *   on a non-unique column, so it cannot reject a row.
 * - **Rolled back after it has run:** an older release never names the index,
 *   and the table it sits on is one it already reads, so nothing changes but
 *   the polls costing what they did.
 * - **What it costs to build:** one pass over the account's readings, inside the
 *   request that first opens the account after a deploy. Bounded by what one
 *   poll cost before it.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes and brings the account up to date, so this one applies then.
 */
const ITEM_MEANINGS_READ_AT: Change = {
  name: '0041-item-meanings-read-at',
  statements: [
    {
      sql: 'CREATE INDEX `item_meanings_tenant_read_at` ON `item_meanings` (`tenant_id`,`read_at`)',
    },
  ],
};

/**
 * When work on an Item started, so it can be In progress rather than only To
 * do or Done ("Mark an item In progress, and see since when", issue 568) -
 * see `schema.ts` for what the column carries.
 *
 * **One `ADD COLUMN` and no backfill.** Every existing Item already reads as
 * To do or Done exactly as it did before this shipped - `itemStatus`
 * (`@cockpit/shared`) only calls something In progress once this column holds
 * a time, and nothing here can have written one yet.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** it cannot. One statement, and a change's
 *   statements and the record that they ran commit in one `transactionSync`
 *   (store.ts).
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none - every
 *   existing Item reads with no start time, which is To do or Done exactly as
 *   it is today.
 * - **Rolled back after it has run:** an older release never names the
 *   column, so a row an In progress Item wrote reads there as an ordinary To
 *   do Item until the next release, and loses nothing.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes and brings the account up to date, so this one applies then.
 */
const ITEM_STARTED_AT: Change = {
  name: '0042-item-started-at',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `started_at` text' }],
};

/**
 * When a connected source account was last proven to still work ("Connect a
 * workspace to Claude Code", issue 569) - see `schema.ts` for what the column
 * carries and why it has no CHECK, the shape `PANEL_SORT` above uses for the
 * same reason.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** it cannot. One statement, and a change's
 *   statements and the record that they ran commit in one `transactionSync`
 *   (store.ts).
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none. Every
 *   connected source account takes NULL, which the window reads as "not
 *   tested since this shipped" until its next connect, reconnect or Test
 *   again.
 * - **Rolled back after it has run:** an older release never reads the
 *   column, so a connection tested under the new release simply looks
 *   untested again until the release goes forward.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CONNECTOR_ACCOUNTS_LAST_TESTED_AT: Change = {
  name: '0043-connector-accounts-last-tested-at',
  statements: [
    { sql: 'ALTER TABLE `connector_accounts` ADD COLUMN `last_tested_at` text' },
  ],
};

/**
 * Every Agent an account has made ("Keep your agents in a dock, and choose
 * which each dashboard shows", issue 570) - see `schema.ts` for what each
 * column carries and why it is created whole, with `position` and
 * `deleted_at` already on it, the same reason `0008-item-types` gives.
 *
 * The colour and engine lists are written out rather than built from
 * `AGENT_COLORS`/`AGENT_ENGINES`, for the reason `0006-panel-items`'s own
 * position bound is: a change that has shipped may never be edited, and a
 * constant that later moved would rewrite this statement for the accounts
 * that had not applied it yet. The constraints test is what notices if the
 * two stop agreeing.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): two `CREATE` statements, and no statement that writes to
 *   a row.
 * - **If it stops halfway:** it cannot leave a half-built table behind - a
 *   change's statements and the record that they ran commit in one
 *   `transactionSync` (store.ts), and both statements are `IF NOT EXISTS`.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none - the table
 *   is new and starts empty.
 * - **Rolled back after it has run:** an older release never names the
 *   table, so an Agent made under the new release is simply unread until the
 *   release goes forward again.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const AGENTS: Change = {
  name: '0044-agents',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`agents\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`folded_name\` text NOT NULL,
	\`color\` text NOT NULL,
	\`engine\` text NOT NULL,
	\`message\` text NOT NULL,
	\`asks_for_prompt\` integer NOT NULL,
	\`starts_in_progress\` integer NOT NULL,
	\`position\` integer DEFAULT 0 NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	CONSTRAINT "agents_color_is_known" CHECK(color IN ('#6f62b5', '#3a72c8', '#c06a45', '#3f8f78', '#a8548c', '#b58a2f', '#4f8fa8', '#7d8f3f')),
	CONSTRAINT "agents_engine_is_known" CHECK(engine IN ('claude-code')),
	CONSTRAINT "agents_position_is_an_order" CHECK(position >= 0),
	CONSTRAINT "agents_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10))),
	CONSTRAINT "agents_deleted_at_is_timestamp" CHECK(deleted_at IS NULL OR (datetime(deleted_at) IS NOT NULL AND substr(deleted_at, 11, 1) = 'T' AND substr(deleted_at, -1) = 'Z' AND length(deleted_at) >= 20 AND date(deleted_at) = substr(deleted_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `agents_tenant_live_folded_name` ON `agents` (`tenant_id`,`folded_name`) WHERE `deleted_at` IS NULL',
    },
  ],
};

/**
 * Which Agents are hidden on which Dashboard ("Hiding and showing are per
 * dashboard", issue 570) - see `schema.ts` for why neither `dashboards` nor
 * `agents` needs cleaning up after by this table's own RESTRICT.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: two `CREATE`
 *   statements, and no statement that writes to a row.
 * - **If it stops halfway:** it cannot leave a half-built table behind, for
 *   the reason `0044-agents` above gives.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none - the table
 *   is new and starts empty.
 * - **Rolled back after it has run:** an older release never names the
 *   table, so a hide made under the new release is simply unread until the
 *   release goes forward again - every Agent shows on every Dashboard again
 *   in the meantime, which is the safe direction for this to fail towards.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const HIDDEN_DASHBOARD_AGENTS: Change = {
  name: '0045-hidden-dashboard-agents',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`hidden_dashboard_agents\` (
	\`tenant_id\` text NOT NULL,
	\`dashboard_id\` text NOT NULL,
	\`agent_id\` text NOT NULL,
	\`hidden_at\` text NOT NULL,
	PRIMARY KEY(\`dashboard_id\`, \`agent_id\`),
	FOREIGN KEY (\`dashboard_id\`) REFERENCES \`dashboards\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`agent_id\`) REFERENCES \`agents\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "hidden_dashboard_agents_hidden_at_is_timestamp" CHECK(hidden_at IS NULL OR (datetime(hidden_at) IS NOT NULL AND substr(hidden_at, 11, 1) = 'T' AND substr(hidden_at, -1) = 'Z' AND length(hidden_at) >= 20 AND date(hidden_at) = substr(hidden_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `hidden_dashboard_agents_tenant_dashboard` ON `hidden_dashboard_agents` (`tenant_id`,`dashboard_id`)',
    },
  ],
};

/**
 * Every run an Agent has had on an Item ("Drop an agent on an item to start a
 * Claude Code session on it", issue 571) - see `schema.ts` for what each
 * column carries and why `agent_id` has no foreign key.
 *
 * The status list is written out rather than built from `AGENT_RUN_STATUSES`,
 * for the reason `0044-agents` gives for its own colour list.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): `CREATE` statements only, and none that writes to a row.
 * - **If it stops halfway:** it cannot leave a half-built table behind, for
 *   the reason `0044-agents` gives.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none - the table
 *   is new and starts empty.
 * - **Rolled back after it has run:** an older release never names the
 *   table, so a run started under the new release is simply unread - its
 *   Claude Code session goes on at claude.ai, and the row shows no chip -
 *   until the release goes forward again.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const AGENT_RUNS: Change = {
  name: '0047-agent-runs',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`agent_runs\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`agent_id\` text NOT NULL,
	\`status\` text NOT NULL,
	\`session_url\` text,
	\`reason\` text,
	\`started_at\` text NOT NULL,
	\`settled_at\` text,
	\`ended_at\` text,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "agent_runs_status_is_known" CHECK(status IN ('starting', 'working', 'link_lost', 'unknown', 'failed')),
	CONSTRAINT "agent_runs_started_at_is_timestamp" CHECK(started_at IS NULL OR (datetime(started_at) IS NOT NULL AND substr(started_at, 11, 1) = 'T' AND substr(started_at, -1) = 'Z' AND length(started_at) >= 20 AND date(started_at) = substr(started_at, 1, 10))),
	CONSTRAINT "agent_runs_settled_at_is_timestamp" CHECK(settled_at IS NULL OR (datetime(settled_at) IS NOT NULL AND substr(settled_at, 11, 1) = 'T' AND substr(settled_at, -1) = 'Z' AND length(settled_at) >= 20 AND date(settled_at) = substr(settled_at, 1, 10))),
	CONSTRAINT "agent_runs_ended_at_is_timestamp" CHECK(ended_at IS NULL OR (datetime(ended_at) IS NOT NULL AND substr(ended_at, 11, 1) = 'T' AND substr(ended_at, -1) = 'Z' AND length(ended_at) >= 20 AND date(ended_at) = substr(ended_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `agent_runs_one_open_per_item` ON `agent_runs` (`item_id`) WHERE `ended_at` IS NULL',
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `agent_runs_tenant_workspace_open` ON `agent_runs` (`tenant_id`,`workspace_id`,`ended_at`)',
    },
  ],
};

/**
 * Why Claude last refused a Claude Code connection (issue 571) - see
 * `schema.ts` for why it is a table of its own with no foreign key.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `CREATE TABLE`,
 *   and no statement that writes to a row.
 * - **If it stops halfway:** it cannot. One statement, committed with the
 *   record that it ran.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none - the table
 *   is new and starts empty.
 * - **Rolled back after it has run:** an older release never names the
 *   table, so every connection reads as not failing until the release goes
 *   forward again.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CONNECTION_FAILURES: Change = {
  name: '0048-connection-failures',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`connection_failures\` (
	\`source_account_id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`reason\` text NOT NULL,
	\`failed_at\` text NOT NULL,
	CONSTRAINT "connection_failures_failed_at_is_timestamp" CHECK(failed_at IS NULL OR (datetime(failed_at) IS NOT NULL AND substr(failed_at, 11, 1) = 'T' AND substr(failed_at, -1) = 'Z' AND length(failed_at) >= 20 AND date(failed_at) = substr(failed_at, 1, 10)))
) STRICT`,
    },
  ],
};

/**
 * What Claude Code hooks have said ("See on the item when Claude is waiting on
 * you", issue 572): whether each run's session is waiting on you, and when a
 * hook last reached each connection - see `schema.ts` for why both are tables
 * of their own with no foreign key.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): `CREATE TABLE` statements only, and none that writes to a
 *   row.
 * - **If it stops halfway:** it cannot leave a half-built table behind, for
 *   the reason `0044-agents` gives.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none - both tables
 *   are new and start empty.
 * - **Rolled back after it has run:** an older release never names either
 *   table, so every run reads as working and hooks are refused as an unknown
 *   address until the release goes forward again.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CLAUDE_CODE_HOOKS: Change = {
  name: '0049-claude-code-hooks',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`agent_run_activity\` (
	\`run_id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`waiting\` integer NOT NULL,
	\`reported_at\` text NOT NULL,
	CONSTRAINT "agent_run_activity_waiting_is_flag" CHECK(waiting IN (0, 1)),
	CONSTRAINT "agent_run_activity_reported_at_is_timestamp" CHECK(reported_at IS NULL OR (datetime(reported_at) IS NOT NULL AND substr(reported_at, 11, 1) = 'T' AND substr(reported_at, -1) = 'Z' AND length(reported_at) >= 20 AND date(reported_at) = substr(reported_at, 1, 10)))
) STRICT`,
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS \`claude_code_hook_arrivals\` (
	\`source_account_id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`arrived_at\` text NOT NULL,
	CONSTRAINT "claude_code_hook_arrivals_arrived_at_is_timestamp" CHECK(arrived_at IS NULL OR (datetime(arrived_at) IS NOT NULL AND substr(arrived_at, 11, 1) = 'T' AND substr(arrived_at, -1) = 'Z' AND length(arrived_at) >= 20 AND date(arrived_at) = substr(arrived_at, 1, 10)))
) STRICT`,
    },
  ],
};

/**
 * The account-wide switch for the Agent that was built in rather than made
 * (issue 570) - one row per account. Nothing reads it any more; dropping the
 * table is its own, contract, change.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: one `CREATE TABLE`,
 *   and no statement that writes to a row.
 * - **If it stops halfway:** it cannot. One statement, and a change's
 *   statements and the record that they ran commit in one `transactionSync`
 *   (store.ts).
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none - the table
 *   is new and starts empty.
 * - **Rolled back after it has run:** an older release never names the
 *   table, so a switch thrown under the new release is simply unread until
 *   the release goes forward again.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ACCOUNT_AGENT_SETTINGS: Change = {
  name: '0046-account-agent-settings',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`account_agent_settings\` (
	\`tenant_id\` text PRIMARY KEY NOT NULL,
	\`ask_claude_enabled\` integer NOT NULL
) STRICT`,
    },
  ],
};

/**
 * Where a dashboard sits in its workspace's bar ("Reorder a workspace's
 * dashboards by dragging their tabs", issue 503) - see `schema.ts` for what the
 * column carries and why.
 *
 * **One `ADD COLUMN` and no backfill**, which is the one thing this does not
 * copy from `0004-workspace-order`; `schema.ts` carries what that costs the
 * read.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** it cannot. One statement, and a change's statements
 *   and the record that they ran commit in one `transactionSync` (store.ts) -
 *   load-bearing rather than a nicety, SQLite having no
 *   `ADD COLUMN IF NOT EXISTS` for a half-applied change to re-run over.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none. Every dashboard
 *   takes 0, which the read treats as "nobody has moved these yet".
 * - **Rolled back after it has run:** an older release names neither the column
 *   nor the command, and orders the bar by `created_at` alone - so an order
 *   somebody chose is simply unread until the release goes forward again.
 * - **A backup restored from before it:** the restore replays the changes that
 *   backup recorded - which do not include this one - and then brings the
 *   account up to date at the end of the restore itself (`restoreFrom`,
 *   store.ts), so the column is back before the next request. The exception is
 *   a backup that recorded no changes at all, which is left untouched on
 *   purpose and takes them on its first open.
 */
const DASHBOARD_ORDER: Change = {
  name: '0039-dashboard-order',
  statements: [
    { sql: 'ALTER TABLE `dashboards` ADD COLUMN `position` integer DEFAULT 0 NOT NULL' },
  ],
};

/**
 * When a person took an Item's title and description over from Cockpit ("Clean
 * up a captured note into a clear title and a fuller message", issue 296).
 *
 * **One added column and nothing else** - no backfill and no rebuild. The
 * failure-mode questions the `scoping` skill asks of a change that cannot put
 * state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It adds a column and writes to no row.
 * - **Interrupted partway.** It cannot be: a change's statement and the record
 *   that it ran commit together (up-to-date.ts), so a failure leaves no column
 *   and the change is retried whole. That transaction is load-bearing rather
 *   than a nicety, exactly as for `0009-item-texts`: SQLite has no
 *   `ADD COLUMN IF NOT EXISTS`, so a half-applied change could never re-run.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left no column. Nothing is written to any row, so a second run doubles
 *   nothing.
 * - **Data the new rules reject.** None. The column starts null on every row,
 *   and null means "Cockpit may still propose these two". That is the *unsafe*
 *   direction on the face of it - every Item that exists says its hand-written
 *   title is replaceable - and it is safe here for a reason outside this
 *   column: only `capture_item` enqueues an enrichment, so no existing row is
 *   ever read by the one thing that would act on it (issue 296, "What does it
 *   run on?"). A default of the current time was the alternative and was
 *   rejected: it would state, on every row, that somebody edited its texts at
 *   the moment of a deploy, which is a fact nobody could later trust.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop, in
 *   staging and in production alike.
 * - **The windows it can be interrupted in.** Two, and both are safe because
 *   this is additive. *Before it runs*, the code in front of it is the previous
 *   release, which does not name the column. *After it runs, with that release
 *   promoted back*, its reads name a subset of the columns that exist, which
 *   SQLite is happy with - and its `set_title` writes leave the column null, so
 *   the worst a rollback costs is a title edited during it being proposed over
 *   once when the release goes forward again. The reverse - a release naming a
 *   column that is gone - is what dropping this would cause, which is why that
 *   would need a release of its own (deployment, "Migrations and rollback").
 */
const ITEM_TEXTS_SETTLED: Change = {
  name: '0021-item-texts-settled',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `texts_settled_at` text' }],
};

/**
 * The other ways Cockpit read a captured note, where it genuinely found any
 * ("Offer the other readings when a captured note says two things", issue
 * 297) - JSON, in the same nullable text column `schema.ts` describes.
 *
 * **One added column and nothing else** - no backfill and no rebuild, the
 * same shape `0021-item-texts-settled` is. The failure-mode questions the
 * `scoping` skill asks of a change that cannot put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It adds a column and writes to no row.
 * - **Interrupted partway.** It cannot be: a change's statement and the record
 *   that it ran commit together (up-to-date.ts), so a failure leaves no column
 *   and the change is retried whole. SQLite has no `ADD COLUMN IF NOT EXISTS`,
 *   so a half-applied change could never re-run.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left no column. Nothing is written to any row, so a second run doubles
 *   nothing.
 * - **Data the new rules reject.** None. The column starts null on every row,
 *   which is exactly what "Cockpit found no other reading" means for a row
 *   nothing has proposed readings for yet - the same row every Item has until
 *   its own note is next read.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop,
 *   in staging and in production alike.
 * - **The windows it can be interrupted in.** Two, and both are safe because
 *   this is additive. *Before it runs*, the code in front of it is the
 *   previous release, which does not name the column. *After it runs, with
 *   that release promoted back*, its reads name a subset of the columns that
 *   exist, which SQLite is happy with - and its `propose_item_texts` writes
 *   leave the column untouched, so the worst a rollback costs is a set of
 *   readings from before it that nobody sees until the release goes forward
 *   again.
 */
const ITEM_READINGS: Change = {
  name: '0022-item-readings',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `readings` text' }],
};

/**
 * The Panel Cockpit proposes an Item belongs on, and why ("Propose where a
 * captured note belongs, without filing it there", issue 298) - two nullable
 * columns and nothing else, the same shape `0021-item-texts-settled` and
 * `0022-item-readings` are.
 *
 * **The reference is spelled out, like every foreign key added to a live
 * table here.** SQLite's default action is NO ACTION, which is not what
 * `schema.ts` declares, and nothing in the constraints test compares the two
 * - it reads the target table and not the action.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It adds two columns and writes to no row.
 * - **Interrupted partway.** It cannot be: a change's statements and the
 *   record that they ran commit together (up-to-date.ts), so a failure leaves
 *   neither column and the change is retried whole.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left neither column. Nothing is written to any row, so a second run
 *   doubles nothing.
 * - **Data the new rules reject.** None. Both columns start null on every row,
 *   which is exactly what "nothing has been proposed yet" means.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop,
 *   in staging and in production alike.
 * - **The windows it can be interrupted in.** Two, and both are safe because
 *   this is additive. *Before it runs*, the code in front of it is the
 *   previous release, which does not name either column. *After it runs, with
 *   that release promoted back*, its reads name a subset of the columns that
 *   exist, and its writes never reach these two - so the worst a rollback
 *   costs is a proposal from after it that nobody sees until the release goes
 *   forward again.
 */
const ITEM_PROPOSED_PANEL: Change = {
  name: '0023-item-proposed-panel',
  statements: [
    {
      sql: 'ALTER TABLE `items` ADD COLUMN `proposed_panel_id` text REFERENCES `panels`(`id`) ON UPDATE no action ON DELETE restrict',
    },
    { sql: 'ALTER TABLE `items` ADD COLUMN `proposed_panel_reason` text' },
  ],
};

/**
 * The append-only decision history a routing proposal reads from, bounded
 * rather than whole ("Learn where notes belong from where you actually file
 * them", issue 299) - see `schema.ts` for what each column carries and why.
 *
 * **A brand new table, so it is created whole with its CHECK rather than
 * added to and altered later** - the same shape `SCREEN_SIZES` and
 * `ITEM_READINGS` use, and the reason is the same one this file gives for
 * both: a table created here can carry a CHECK from the start, unlike a
 * column added to `items` or `panels`, which gets one only by a rebuild
 * copying out every row pointing at them.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It adds a table and writes to no existing row.
 * - **Interrupted partway.** It cannot be: the two statements and the record
 *   that they ran commit together (`up-to-date.ts`), so a failure leaves
 *   neither the table nor the index and the change is retried whole.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left nothing behind.
 * - **Data the new rules reject.** None: the table starts empty, and nothing
 *   sweeps past filings into it. History accumulates from this shipping
 *   forward, the same precedent issue 296 set for title cleanup.
 */
const DECISION_HISTORY: Change = {
  name: '0024-decision-history',
  statements: [
    {
      sql: `CREATE TABLE \`decision_history\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`proposed_panel_id\` text,
	\`proposed_panel_reason\` text,
	\`chosen_panel_id\` text NOT NULL,
	\`decided_at\` text NOT NULL,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`proposed_panel_id\`) REFERENCES \`panels\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`chosen_panel_id\`) REFERENCES \`panels\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "decision_history_decided_at_is_timestamp" CHECK(decided_at IS NULL OR (datetime(decided_at) IS NOT NULL AND substr(decided_at, 11, 1) = 'T' AND substr(decided_at, -1) = 'Z' AND length(decided_at) >= 20 AND date(decided_at) = substr(decided_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `decision_history_tenant_workspace_decided` ON `decision_history` (`tenant_id`,`workspace_id`,`decided_at`)',
    },
  ],
};

/**
 * One new, additive table, since dropped by `0050-drop-workspace-routing-summary`
 * ("Drop the workspace_routing_summary table", issue 401); this is its
 * failure-mode account, per the scoping skill, for "Show what the system
 * learned, in a sentence you can correct", issue 301:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It creates a table and writes to no row.
 * - **Interrupted partway.** It cannot be, for the same reason every change
 *   here cannot: the statement and the record that it ran commit together
 *   (up-to-date.ts).
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left no table.
 * - **Rows that already break the new rule.** None - the table is new and
 *   holds nothing to have broken any rule yet.
 * - **What each environment does.** The same thing everywhere: an account
 *   applies its outstanding changes inside the first request that opens it.
 */
const WORKSPACE_ROUTING_SUMMARY: Change = {
  name: '0025-workspace-routing-summary',
  statements: [
    {
      sql: `CREATE TABLE \`workspace_routing_summary\` (
	\`workspace_id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`summary\` text,
	\`summary_generated_at\` text,
	\`correction\` text,
	\`correction_set_at\` text,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "workspace_routing_summary_generated_at_is_timestamp" CHECK(summary_generated_at IS NULL OR (datetime(summary_generated_at) IS NOT NULL AND substr(summary_generated_at, 11, 1) = 'T' AND substr(summary_generated_at, -1) = 'Z' AND length(summary_generated_at) >= 20 AND date(summary_generated_at) = substr(summary_generated_at, 1, 10))),
	CONSTRAINT "workspace_routing_summary_correction_set_at_is_timestamp" CHECK(correction_set_at IS NULL OR (datetime(correction_set_at) IS NOT NULL AND substr(correction_set_at, 11, 1) = 'T' AND substr(correction_set_at, -1) = 'Z' AND length(correction_set_at) >= 20 AND date(correction_set_at) = substr(correction_set_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `workspace_routing_summary_tenant_workspace` ON `workspace_routing_summary` (`tenant_id`,`workspace_id`)',
    },
  ],
};

/**
 * When Cockpit proposed an Item's texts, so a real proposal can be told apart
 * from the mechanical write `capture_item` makes to the same two columns
 * ("Learn how you write from the titles you correct", issue 394;
 * `docs/text-learning.md`, "What is stored") - the same shape
 * `0021-item-texts-settled` is.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It adds a column and writes to no row.
 * - **Interrupted partway.** It cannot be: a change's statement and the record
 *   that it ran commit together (up-to-date.ts), so a failure leaves no column
 *   and the change is retried whole.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left no column. Nothing is written to any row, so a second run doubles
 *   nothing.
 * - **Data the new rules reject.** None. The column starts null on every row -
 *   the honest answer for every Item captured before this ships, since
 *   Cockpit does not know whether it proposed that Item's texts, and this
 *   column says so by staying empty rather than guessing.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop,
 *   in staging and in production alike.
 * - **The windows it can be interrupted in.** Two, and both are safe because
 *   this is additive. *Before it runs*, the code in front of it is the
 *   previous release, which does not name the column. *After it runs, with
 *   that release promoted back*, its reads name a subset of the columns that
 *   exist, and its writes never reach this one - so the worst a rollback costs
 *   is a proposal from after it going unrecorded as a proposal until the
 *   release goes forward again.
 */
const ITEM_TEXTS_PROPOSED: Change = {
  name: '0026-item-texts-proposed',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `texts_proposed_at` text' }],
};

/**
 * The store a title or description proposal reads back ("Learn how you write
 * from the titles you correct", issue 394) - see `schema.ts` for what each
 * column carries and why.
 *
 * **A brand new table, created whole with its CHECKs**, the same shape
 * `DECISION_HISTORY` above uses and for the same reason: a table created here
 * can carry a CHECK from the start, unlike a column added to `items`, which
 * gets one only by a rebuild copying out every row pointing at it.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It adds a table and writes to no existing row.
 * - **Interrupted partway.** It cannot be: the statements and the record that
 *   they ran commit together (`up-to-date.ts`), so a failure leaves neither
 *   the table nor the index and the change is retried whole.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left nothing behind.
 * - **Data the new rules reject.** None: the table starts empty, and nothing
 *   sweeps past edits into it. History accumulates from this shipping
 *   forward, the same precedent `DECISION_HISTORY` set.
 * - **What each environment does.** The same thing everywhere: an account
 *   applies its outstanding changes inside the first request that opens it.
 */
const TEXT_CORRECTIONS: Change = {
  name: '0027-text-corrections',
  statements: [
    {
      sql: `CREATE TABLE \`text_corrections\` (
	\`item_id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`captured_message\` text NOT NULL,
	\`proposed_title\` text NOT NULL,
	\`proposed_description\` text,
	\`settled_title\` text NOT NULL,
	\`settled_description\` text,
	\`recorded_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "text_corrections_recorded_at_is_timestamp" CHECK(recorded_at IS NULL OR (datetime(recorded_at) IS NOT NULL AND substr(recorded_at, 11, 1) = 'T' AND substr(recorded_at, -1) = 'Z' AND length(recorded_at) >= 20 AND date(recorded_at) = substr(recorded_at, 1, 10))),
	CONSTRAINT "text_corrections_updated_at_is_timestamp" CHECK(updated_at IS NULL OR (datetime(updated_at) IS NOT NULL AND substr(updated_at, 11, 1) = 'T' AND substr(updated_at, -1) = 'Z' AND length(updated_at) >= 20 AND date(updated_at) = substr(updated_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `text_corrections_tenant_recorded` ON `text_corrections` (`tenant_id`,`recorded_at`)',
    },
  ],
};

/**
 * What each Item means, and which Items mean the same thing ("Flag a captured
 * note that says what another one already said", issue 407) - see `schema.ts`
 * for what each column carries and why.
 *
 * **Two brand new tables, created whole with their CHECKs** - the same shape
 * `DECISION_HISTORY` and `WORKSPACE_ROUTING_SUMMARY` above use, and for the
 * reason this file gives for both: a table created here carries its CHECKs from
 * the start, unlike a column added to `items`, which gets one only by a
 * rebuild copying out every row pointing at it. `item_duplicates_is_one_unordered_pair`
 * is the one that matters - it is what makes a pair one row rather than two.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It creates two tables and writes to no existing row.
 * - **Interrupted partway.** It cannot be: the statements and the record that
 *   they ran commit together (up-to-date.ts), so a failure leaves neither table
 *   and the change is retried whole.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left nothing behind.
 * - **Data the new rules reject.** None: both tables start empty. Every Item
 *   captured before this shipped therefore has no reading and takes part in
 *   nothing until the operator's own command reads them ("Give every item
 *   already there a vector", issue 409) - the same precedent issue 296 set for
 *   title cleanup.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop, in
 *   staging and in production alike.
 * - **The windows it can be interrupted in.** Two, and both are safe because
 *   this is additive. *Before it runs*, the code in front of it is the previous
 *   release, which names neither table. *After it runs, with that release
 *   promoted back*, its reads name neither table either - so the worst a
 *   rollback costs is a set of readings nobody looks at until the release goes
 *   forward again.
 */
const ITEM_MEANINGS: Change = {
  name: '0028-item-meanings',
  statements: [
    {
      sql: `CREATE TABLE \`item_meanings\` (
	\`item_id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`model\` text NOT NULL,
	\`reading\` text NOT NULL,
	\`read_at\` text NOT NULL,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "item_meanings_read_at_is_timestamp" CHECK(read_at IS NULL OR (datetime(read_at) IS NOT NULL AND substr(read_at, 11, 1) = 'T' AND substr(read_at, -1) = 'Z' AND length(read_at) >= 20 AND date(read_at) = substr(read_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `item_meanings_tenant_item` ON `item_meanings` (`tenant_id`,`item_id`)',
    },
    {
      sql: `CREATE TABLE \`item_duplicates\` (
	\`tenant_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`other_item_id\` text NOT NULL,
	\`how_alike\` real NOT NULL,
	\`found_at\` text NOT NULL,
	PRIMARY KEY(\`item_id\`, \`other_item_id\`),
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`other_item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "item_duplicates_is_one_unordered_pair" CHECK(item_id < other_item_id),
	CONSTRAINT "item_duplicates_found_at_is_timestamp" CHECK(found_at IS NULL OR (datetime(found_at) IS NOT NULL AND substr(found_at, 11, 1) = 'T' AND substr(found_at, -1) = 'Z' AND length(found_at) >= 20 AND date(found_at) = substr(found_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `item_duplicates_tenant_item` ON `item_duplicates` (`tenant_id`,`item_id`)',
    },
    {
      sql: 'CREATE INDEX `item_duplicates_tenant_other` ON `item_duplicates` (`tenant_id`,`other_item_id`)',
    },
  ],
};

/**
 * The account-scoped box for the rules an account writes for how Cockpit
 * writes a title and a message ("Show what Cockpit is told, and say how you
 * want it changed", issue 398) - see `schema.ts` for what the column carries
 * and why.
 *
 * **Numbered `0029`, not `0028`**, despite being written against the same
 * base as `ITEM_MEANINGS` above: that change merged to `main` first, so its
 * name is already shipped and cannot be touched, and a second, different
 * `0028` name here would only be untidy in a way this file's own comment
 * warns is not worth the risk of an edit - a *duplicate* name is the fault
 * that actually breaks an account, not a shared number, but this one was
 * still free to avoid before either shipped.
 *
 * **A brand new table, created whole with its CHECK**, the same shape
 * `TEXT_CORRECTIONS` above uses and for the same reason: a table created here
 * can carry a CHECK from the start, unlike a column added to an existing
 * table.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It adds a table and writes to no existing row.
 * - **Interrupted partway.** It cannot be: the statement and the record that
 *   it ran commit together (`up-to-date.ts`), so a failure leaves neither the
 *   table nor the row and the change is retried whole.
 * - **Run again.** Only an unfinished change runs again, and an unfinished
 *   one left nothing behind.
 * - **Data the new rules reject.** None: the table starts empty, and nothing
 *   sweeps past text into it. An account's rules exist only from the moment
 *   it writes them.
 * - **What each environment does.** The same thing everywhere: an account
 *   applies its outstanding changes inside the first request that opens it.
 */
const ACCOUNT_TEXT_RULES: Change = {
  name: '0029-account-text-rules',
  statements: [
    {
      sql: `CREATE TABLE \`account_text_rules\` (
	\`tenant_id\` text PRIMARY KEY NOT NULL,
	\`rules\` text,
	\`rules_set_at\` text,
	CONSTRAINT "account_text_rules_rules_set_at_is_timestamp" CHECK(rules_set_at IS NULL OR (datetime(rules_set_at) IS NOT NULL AND substr(rules_set_at, 11, 1) = 'T' AND substr(rules_set_at, -1) = 'Z' AND length(rules_set_at) >= 20 AND date(rules_set_at) = substr(rules_set_at, 1, 10)))
) STRICT`,
    },
  ],
};

/**
 * A pair somebody has said is not a duplicate ("Say a flagged pair is not a
 * duplicate", issue 408) - see `schema.ts` for what each column carries and
 * why.
 *
 * **Numbered `0030`**, for the same reason `ACCOUNT_TEXT_RULES` above is
 * `0029` rather than `0028`: that number was free when this change was
 * written and taken by `ACCOUNT_TEXT_RULES` merging to `main` first.
 *
 * **A brand new table, created whole with its CHECKs**, the same shape
 * `ITEM_MEANINGS` above uses and for the same reason: a table created here
 * carries its CHECKs from the start, unlike a column added to `items` or to
 * `item_duplicates`, which gets one only by a rebuild copying out every row
 * pointing at them.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It creates one table and writes to no existing row.
 * - **Interrupted partway.** It cannot be: the statements and the record that
 *   they ran commit together (up-to-date.ts), so a failure leaves neither the
 *   table nor its indexes and the change is retried whole.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left nothing behind.
 * - **Data the new rules reject.** None: the table starts empty, and nothing
 *   sweeps a settling into it after the fact - it is only ever written by the
 *   command that settles a pair, from this release forward.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop,
 *   in staging and in production alike.
 * - **The windows it can be interrupted in.** Two, and both are safe because
 *   this is additive. *Before it runs*, the code in front of it is the
 *   previous release, which names neither the table nor the command. *After
 *   it runs, with that release promoted back*, its reads name neither either
 *   - so the worst a rollback costs is a settling nobody reads until the
 *   release goes forward again.
 */
const DUPLICATE_SETTLEMENTS: Change = {
  name: '0030-duplicate-settlements',
  statements: [
    {
      sql: `CREATE TABLE \`duplicate_settlements\` (
	\`tenant_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`other_item_id\` text NOT NULL,
	\`settled_at\` text NOT NULL,
	PRIMARY KEY(\`item_id\`, \`other_item_id\`),
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`other_item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "duplicate_settlements_is_one_unordered_pair" CHECK(item_id < other_item_id),
	CONSTRAINT "duplicate_settlements_settled_at_is_timestamp" CHECK(settled_at IS NULL OR (datetime(settled_at) IS NOT NULL AND substr(settled_at, 11, 1) = 'T' AND substr(settled_at, -1) = 'Z' AND length(settled_at) >= 20 AND date(settled_at) = substr(settled_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `duplicate_settlements_tenant_item` ON `duplicate_settlements` (`tenant_id`,`item_id`)',
    },
    {
      sql: 'CREATE INDEX `duplicate_settlements_tenant_other` ON `duplicate_settlements` (`tenant_id`,`other_item_id`)',
    },
  ],
};

/**
 * The account's own pinned examples of how a note should be written ("Pin
 * an example of how you want a note written", issue 397) - see `schema.ts`
 * for what each column carries and why.
 *
 * **Numbered `0031`, not `0030`**, for the same reason `ACCOUNT_TEXT_RULES`
 * above is `0029` rather than `0028`: `0030` was free when this change was
 * first written and taken by `DUPLICATE_SETTLEMENTS` above merging to
 * `main` first.
 *
 * **A brand new table, created whole with its CHECKs**, the same shape
 * `TEXT_CORRECTIONS` and `ACCOUNT_TEXT_RULES` above use and for the same
 * reason: a table created here can carry a CHECK from the start, unlike a
 * column added to an existing table.
 *
 * The failure-mode questions the `scoping` skill asks of a change that
 * cannot put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md,
 *   "Deployed data is real"). It adds a table and writes to no existing row.
 * - **Interrupted partway.** It cannot be: the statements and the record
 *   that they ran commit together (`up-to-date.ts`), so a failure leaves
 *   neither the table nor the index and the change is retried whole.
 * - **Run again.** Only an unfinished change runs again, and an unfinished
 *   one left nothing behind.
 * - **Data the new rules reject.** None: the table starts empty, and
 *   nothing sweeps past existing text into it. An account's pinned examples
 *   exist only from the moment it adds one.
 * - **What each environment does.** The same thing everywhere: an account
 *   applies its outstanding changes inside the first request that opens it.
 */
const PINNED_TEXT_EXAMPLES: Change = {
  name: '0031-pinned-text-examples',
  statements: [
    {
      sql: `CREATE TABLE \`pinned_text_examples\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`note\` text NOT NULL,
	\`title\` text NOT NULL,
	\`description\` text,
	\`created_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	CONSTRAINT "pinned_text_examples_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10))),
	CONSTRAINT "pinned_text_examples_updated_at_is_timestamp" CHECK(updated_at IS NULL OR (datetime(updated_at) IS NOT NULL AND substr(updated_at, 11, 1) = 'T' AND substr(updated_at, -1) = 'Z' AND length(updated_at) >= 20 AND date(updated_at) = substr(updated_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `pinned_text_examples_tenant_created` ON `pinned_text_examples` (`tenant_id`,`created_at`)',
    },
  ],
};

/**
 * A second index on `items`, ordered so `itemsToRead` (repo.ts) can walk it by
 * cursor without a scan ("Give every item already there a vector", issue 409).
 *
 * **`items_tenant_workspace_status` does not serve this query.** Every row of
 * an account is one tenant, so `tenant_id` alone picks nothing out, and that
 * index's next column is `workspace_id` - which `itemsToRead` does not filter
 * on - so SQLite has no way to use it for `id > ?` or for the walk's own
 * order. Without `(tenant_id, id)`, every batch reads and sorts every open
 * Item in the account regardless of the cursor, which turns a resumable walk
 * into one that costs the same whether it has ten Items left or ten thousand.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It adds an index and writes to no row.
 * - **Interrupted partway.** It cannot be: a change's statement and the record
 *   that it ran commit together (`up-to-date.ts`), so a failure leaves no
 *   index and the change is retried whole.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left no index behind to conflict with a fresh `CREATE INDEX`.
 * - **Data the new rules reject.** None - an index changes nothing about which
 *   rows exist or what they hold.
 * - **What each environment does.** The same thing everywhere: an account
 *   applies its outstanding changes inside the first request that opens it.
 */
const ITEMS_TENANT_ID: Change = {
  name: '0032-items-tenant-id',
  statements: [{ sql: 'CREATE INDEX `items_tenant_id` ON `items` (`tenant_id`,`id`)' }],
};

/**
 * The account's own attachments on its Items ("Attach a file to an item",
 * issue 441) - see `schema.ts` for what each column carries and why.
 *
 * **A brand new table, created whole with its one CHECK**, the same shape
 * `PINNED_TEXT_EXAMPLES` above uses and for the same reason.
 *
 * The failure-mode questions the `scoping` skill asks of a change that
 * cannot put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md,
 *   "Deployed data is real"). It adds a table and writes to no existing row.
 * - **Interrupted partway.** It cannot be: the statements and the record
 *   that they ran commit together (`up-to-date.ts`), so a failure leaves
 *   neither the table nor the index and the change is retried whole.
 * - **Run again.** Only an unfinished change runs again, and an unfinished
 *   one left nothing behind.
 * - **Data the new rules reject.** None: the table starts empty, and
 *   nothing sweeps past existing Items into it. An account's attachments
 *   exist only from the moment it adds one.
 * - **What each environment does.** The same thing everywhere: an account
 *   applies its outstanding changes inside the first request that opens it.
 */
const ATTACHMENTS: Change = {
  name: '0033-attachments',
  statements: [
    {
      sql: `CREATE TABLE \`attachments\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`r2_key\` text NOT NULL,
	\`filename\` text NOT NULL,
	\`size\` integer NOT NULL,
	\`content_type\` text NOT NULL,
	\`created_at\` text NOT NULL,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "attachments_size_is_positive" CHECK(size > 0),
	CONSTRAINT "attachments_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `attachments_tenant_item` ON `attachments` (`tenant_id`,`item_id`)',
    },
  ],
};

/**
 * The append-only rewrite history a rewrite-history table reads whole per
 * item, or per workspace most recent first ("See the history of what Cockpit
 * proposed for the Inbox's items", issue 444) - see `schema.ts` for what each
 * column carries and why.
 *
 * **A brand new table, created whole with its CHECK** - the same shape
 * `DECISION_HISTORY` above uses, for the same reason: a table created here
 * carries its CHECK from the start, unlike a column added to `items`.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It adds a table and writes to no existing row.
 * - **Interrupted partway.** It cannot be: the statements and the record that
 *   they ran commit together (`up-to-date.ts`), so a failure leaves neither
 *   the table nor its indexes and the change is retried whole.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left nothing behind.
 * - **Data the new rules reject.** None: the table starts empty, and nothing
 *   sweeps past titles into it - history accumulates from this shipping
 *   forward, the same precedent issue 296 set for title cleanup itself.
 * - **What each environment does.** The same thing everywhere: an account
 *   applies its outstanding changes inside the first request that opens it.
 */
const REWRITE_HISTORY: Change = {
  name: '0034-rewrite-history',
  statements: [
    {
      sql: `CREATE TABLE \`rewrite_history\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`title_before\` text NOT NULL,
	\`title_after\` text,
	\`description_before\` text,
	\`description_after\` text,
	\`proposed_panel_id\` text,
	\`proposed_panel_reason\` text,
	\`status\` text NOT NULL,
	\`message\` text,
	\`attempted_at\` text NOT NULL,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`proposed_panel_id\`) REFERENCES \`panels\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "rewrite_history_attempted_at_is_timestamp" CHECK(attempted_at IS NULL OR (datetime(attempted_at) IS NOT NULL AND substr(attempted_at, 11, 1) = 'T' AND substr(attempted_at, -1) = 'Z' AND length(attempted_at) >= 20 AND date(attempted_at) = substr(attempted_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `rewrite_history_tenant_workspace_attempted` ON `rewrite_history` (`tenant_id`,`workspace_id`,`attempted_at`)',
    },
    {
      sql: 'CREATE INDEX `rewrite_history_tenant_item_attempted` ON `rewrite_history` (`tenant_id`,`item_id`,`attempted_at`)',
    },
  ],
};

/**
 * What a Filter gathers ("Add a Filter panel that shows every filed item due in
 * a window", issue 463).
 *
 * **One nullable column, and nothing else.** Being set made a Panel a Filter,
 * its `kind` left at `items`, until `0122-panels-without-kind-rules` rebuilt
 * `panels` and stored the kind as `filter`; the column now holds a Filter's
 * conditions only.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** it cannot. One statement, and a change's
 *   statements and the record that they ran commit in one `transactionSync`
 *   (store.ts) — which is load-bearing rather than a nicety, SQLite having no
 *   `ADD COLUMN IF NOT EXISTS` for a half-applied change to re-run over.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none. Every Panel
 *   takes NULL, which is "not a Filter", and no row is rewritten.
 * - **Rolled back after it has run:** an older release reads a Filter as an
 *   empty Panel of items and will accept a filing onto it. That filing is why
 *   the client counts a filing onto a Filter as no filing at all
 *   (`filingsThatFile`, packages/shared/src/domain/filing.ts): the Item stays in the Inbox
 *   rather than leaving it for a Panel that draws it nowhere.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const PANEL_FILTERS: Change = {
  name: '0035-panel-filters',
  statements: [{ sql: 'ALTER TABLE `panels` ADD COLUMN `filter_conditions` text' }],
};

/**
 * When an Item's due date was last set ("Colour an action's own deadline as
 * it approaches, and mark it red once passed", issue 473) - one nullable
 * column and nothing else, the same shape `PANEL_FILTERS` above is.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** it cannot. One statement, and a change's
 *   statements and the record that they ran commit in one `transactionSync`
 *   (store.ts) — SQLite has no `ADD COLUMN IF NOT EXISTS` for a half-applied
 *   change to re-run over.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none. Every Item
 *   takes NULL, which is what an Item that carried a due date before this
 *   shipped gets too — the ramp falls back to `createdAt` for those rather
 *   than a backfill.
 * - **Rolled back after it has run:** an older release reads the column back
 *   out of existence and colours nothing; `set_due_date` writes to it are
 *   simply unread until the release goes forward again.
 */
const ITEM_DUE_DATE_SET_AT: Change = {
  name: '0036-item-due-date-set-at',
  statements: [{ sql: 'ALTER TABLE `items` ADD COLUMN `due_date_set_at` text' }],
};

/**
 * The source accounts a Workspace has connected ("Connect a Microsoft Teams
 * source account", issue 485) - see `schema.ts` for what each column carries
 * and why, the two sealed ones especially.
 *
 * **A brand new table, created whole with its CHECKs and both indexes**, the
 * same shape `ATTACHMENTS` above uses and for the same reason: a table
 * created here carries them from the start, where a column added to an
 * existing one cannot.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It adds a table and writes to no existing row.
 * - **If it stops halfway:** it cannot. The statements and the record that
 *   they ran commit together (`up-to-date.ts`), so a failure leaves neither
 *   the table nor its indexes and the change is retried whole.
 * - **The second time it runs:** it does not, having been recorded - and an
 *   unfinished run left nothing for a fresh `CREATE TABLE` to conflict with.
 * - **Rows that already break the new rule:** there can be none. The table
 *   starts empty, and nothing sweeps anything into it; a Workspace has the
 *   connections it made from this shipping forward.
 * - **Rolled back after it has run:** an older release names none of these
 *   columns and offers no way to connect anything, so the table simply sits
 *   there unread. The reverse - a release naming a table that is gone - is
 *   what dropping this would cause, which is why that would need a release of
 *   its own (deployment, "Migrations and rollback").
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const CONNECTOR_ACCOUNTS: Change = {
  name: '0037-connector-accounts',
  statements: [
    {
      sql: `CREATE TABLE \`connector_accounts\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`connector_id\` text NOT NULL,
	\`external_account_key\` text NOT NULL,
	\`display_name\` text NOT NULL,
	\`encrypted_credential\` text NOT NULL,
	\`credential_nonce\` text NOT NULL,
	\`connected_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "connector_accounts_connected_at_is_timestamp" CHECK(connected_at IS NULL OR (datetime(connected_at) IS NOT NULL AND substr(connected_at, 11, 1) = 'T' AND substr(connected_at, -1) = 'Z' AND length(connected_at) >= 20 AND date(connected_at) = substr(connected_at, 1, 10))),
	CONSTRAINT "connector_accounts_updated_at_is_timestamp" CHECK(updated_at IS NULL OR (datetime(updated_at) IS NOT NULL AND substr(updated_at, 11, 1) = 'T' AND substr(updated_at, -1) = 'Z' AND length(updated_at) >= 20 AND date(updated_at) = substr(updated_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `connector_accounts_tenant_workspace` ON `connector_accounts` (`tenant_id`,`workspace_id`,`connected_at`)',
    },
    {
      sql: 'CREATE UNIQUE INDEX `connector_accounts_one_per_account` ON `connector_accounts` (`tenant_id`,`workspace_id`,`connector_id`,`external_account_key`)',
    },
  ],
};

/**
 * Whether the account has the Item's form drawn centered or docked to the
 * side ("Let the item's form dock to the side of the screen instead of
 * opening as a dialog", issue 481) - see `schema.ts` for what the column
 * carries and why. The same shape `ACCOUNT_TEXT_RULES` above is.
 *
 * Its failure modes, per the `scoping` skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"). It adds a table and writes to no existing row.
 * - **If it stops halfway:** it cannot. The statement and the record that it
 *   ran commit together (`up-to-date.ts`), so a failure leaves neither the
 *   table nor the row and the change is retried whole.
 * - **The second time it runs:** only an unfinished change runs again, and an
 *   unfinished one left nothing behind.
 * - **Rows that already break the new rule:** none. The table starts empty,
 *   and reads a missing row as centered (`getItemFormPresentation`) - the only
 *   presentation there was before this issue, and what every account already
 *   has.
 * - **Rolled back after it has run:** an older release reads and writes
 *   neither the table nor the command, so the worst a rollback costs is a
 *   choice nobody reads until the release goes forward again.
 */
const ITEM_FORM_PRESENTATION: Change = {
  name: '0037-item-form-presentation',
  statements: [
    {
      sql: `CREATE TABLE \`account_item_form_presentation\` (
	\`tenant_id\` text PRIMARY KEY NOT NULL,
	\`presentation\` text,
	CONSTRAINT "account_item_form_presentation_is_known" CHECK(presentation IN ('centered', 'docked'))
) STRICT`,
    },
  ],
};

/**
 * Which connector an Item came in through, for an Item the store's own
 * `source` column cannot name ("Save a Teams message to Cockpit", issue 486).
 *
 * **One added column instead of a wider CHECK**, which is the same wall issue
 * 463 hit on `panels`: `items_source_is_known` holds `source` to the five
 * values it was created with, and widening a CHECK means rebuilding a table
 * that filings, associations, attachments and an Item's proposed Panel all
 * point at under RESTRICT. So a message saved from Teams keeps `internal` in
 * `source`, names `teams` here, and the read coalesces the two
 * (`itemColumns`, repo.ts).
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **Interrupted partway.** It cannot be. One statement, and a change's
 *   statements and the record that they ran commit in one `transactionSync`
 *   (store.ts) - load-bearing rather than a nicety, SQLite having no
 *   `ADD COLUMN IF NOT EXISTS` for a half-applied change to re-run over.
 * - **The second time it runs:** it does not, having been recorded.
 * - **Rows that already break the new rule:** there can be none. Every Item
 *   takes NULL, which means "it came in as its `source` column says".
 * - **Rolled back after it has run:** an older release reads a saved Teams
 *   message as an ordinary capture that happens to carry a link, a sender and
 *   a time - nothing it has not been able to read since `0001-account-schema`.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_SOURCE_CONNECTOR: Change = {
  name: '0038-item-source-connector',
  statements: [{ sql: 'ALTER TABLE `items` ADD `source_connector` text' }],
};

/**
 * The whole schema in one statement list, because an account's store starts
 * empty and has no history to preserve. The two D1 migrations that produced
 * the same shape are the register's history, not this one's; they stay where
 * they are and are not replayed here.
 */
const ACCOUNT_SCHEMA: Change = {
  name: '0001-account-schema',
  statements: [
    {
      sql: `CREATE TABLE \`workspaces\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`folded_name\` text DEFAULT '' NOT NULL,
	\`color\` text NOT NULL,
	\`ground\` text DEFAULT '#e3e1f2' NOT NULL,
	\`header\` text DEFAULT '#d2cdea' NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	CONSTRAINT "workspaces_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10))),
	CONSTRAINT "workspaces_deleted_at_is_timestamp" CHECK(deleted_at IS NULL OR (datetime(deleted_at) IS NOT NULL AND substr(deleted_at, 11, 1) = 'T' AND substr(deleted_at, -1) = 'Z' AND length(deleted_at) >= 20 AND date(deleted_at) = substr(deleted_at, 1, 10)))
) STRICT`,
    },
    {
      sql: `CREATE TABLE \`items\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`source\` text NOT NULL,
	\`source_id\` text,
	\`source_link\` text,
	\`sender\` text,
	\`source_timestamp\` text,
	\`title\` text NOT NULL,
	\`preview\` text,
	\`source_resolved_at\` text,
	\`status\` text NOT NULL,
	\`next_action\` text,
	\`focus_horizon\` text,
	\`priority\` text,
	\`due_date\` text,
	\`snoozed_until\` text,
	\`unseen\` integer DEFAULT false NOT NULL,
	\`deleted_at\` text,
	\`created_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "items_source_is_known" CHECK(source IN ('internal', 'mail', 'slack', 'notion', 'whatsapp')),
	CONSTRAINT "items_status_is_known" CHECK(status IN ('to_process', 'task', 'waiting', 'snoozed', 'delegated', 'reference', 'done', 'dismissed')),
	CONSTRAINT "items_focus_horizon_is_known" CHECK(focus_horizon IN ('today', 'week', 'month', 'quarter')),
	CONSTRAINT "items_priority_is_known" CHECK(priority IN ('low', 'normal', 'high')),
	CONSTRAINT "items_unseen_is_flag" CHECK(unseen IN (0, 1)),
	CONSTRAINT "items_due_date_is_date" CHECK(due_date IS NULL OR (date(due_date) IS NOT NULL AND date(due_date) = due_date)),
	CONSTRAINT "items_source_timestamp_is_timestamp" CHECK(source_timestamp IS NULL OR (datetime(source_timestamp) IS NOT NULL AND substr(source_timestamp, 11, 1) = 'T' AND substr(source_timestamp, -1) = 'Z' AND length(source_timestamp) >= 20 AND date(source_timestamp) = substr(source_timestamp, 1, 10))),
	CONSTRAINT "items_source_resolved_at_is_timestamp" CHECK(source_resolved_at IS NULL OR (datetime(source_resolved_at) IS NOT NULL AND substr(source_resolved_at, 11, 1) = 'T' AND substr(source_resolved_at, -1) = 'Z' AND length(source_resolved_at) >= 20 AND date(source_resolved_at) = substr(source_resolved_at, 1, 10))),
	CONSTRAINT "items_snoozed_until_is_timestamp" CHECK(snoozed_until IS NULL OR (datetime(snoozed_until) IS NOT NULL AND substr(snoozed_until, 11, 1) = 'T' AND substr(snoozed_until, -1) = 'Z' AND length(snoozed_until) >= 20 AND date(snoozed_until) = substr(snoozed_until, 1, 10))),
	CONSTRAINT "items_deleted_at_is_timestamp" CHECK(deleted_at IS NULL OR (datetime(deleted_at) IS NOT NULL AND substr(deleted_at, 11, 1) = 'T' AND substr(deleted_at, -1) = 'Z' AND length(deleted_at) >= 20 AND date(deleted_at) = substr(deleted_at, 1, 10))),
	CONSTRAINT "items_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10))),
	CONSTRAINT "items_updated_at_is_timestamp" CHECK(updated_at IS NULL OR (datetime(updated_at) IS NOT NULL AND substr(updated_at, 11, 1) = 'T' AND substr(updated_at, -1) = 'Z' AND length(updated_at) >= 20 AND date(updated_at) = substr(updated_at, 1, 10)))
) STRICT`,
    },
    {
      sql: `CREATE TABLE \`associations\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`kind\` text NOT NULL,
	\`label\` text NOT NULL,
	\`created_at\` text NOT NULL,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "associations_kind_is_known" CHECK(kind IN ('person', 'project', 'topic')),
	CONSTRAINT "associations_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10)))
) STRICT`,
    },
    {
      sql: `CREATE TABLE \`commands\` (
	\`command_id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`payload\` text NOT NULL,
	\`issued_at\` text NOT NULL,
	\`received_at\` text NOT NULL,
	CONSTRAINT "commands_payload_is_json" CHECK(json_valid(payload)),
	CONSTRAINT "commands_issued_at_is_timestamp" CHECK(issued_at IS NULL OR (datetime(issued_at) IS NOT NULL AND substr(issued_at, 11, 1) = 'T' AND substr(issued_at, -1) = 'Z' AND length(issued_at) >= 20 AND date(issued_at) = substr(issued_at, 1, 10))),
	CONSTRAINT "commands_received_at_is_timestamp" CHECK(received_at IS NULL OR (datetime(received_at) IS NOT NULL AND substr(received_at, 11, 1) = 'T' AND substr(received_at, -1) = 'Z' AND length(received_at) >= 20 AND date(received_at) = substr(received_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX `workspaces_tenant_live_folded_name` ON `workspaces` (`tenant_id`,`folded_name`) WHERE "deleted_at" IS NULL',
    },
    {
      sql: 'CREATE INDEX `items_tenant_workspace_status` ON `items` (`tenant_id`,`workspace_id`,`status`)',
    },
    { sql: 'CREATE INDEX `associations_tenant_item` ON `associations` (`tenant_id`,`item_id`)' },
    { sql: 'CREATE INDEX `commands_tenant_received` ON `commands` (`tenant_id`,`received_at`)' },
  ],
};


/**
 * Dashboards: the table, and one dashboard for every workspace that was there
 * before it ("Add and switch dashboards", issue 32).
 *
 * **Nothing is rebuilt and nothing is dropped**, so the destructive half of the
 * checklist is genuinely empty. What is left is the backfill, which writes rows
 * a second run must not double.
 *
 * **Interrupted, or run again.** A change is applied atomically here - its
 * statements and the record that they ran, together (up-to-date.ts) - so a
 * change that fails partway leaves nothing of itself behind and is retried
 * whole. That is stronger than the D1 migrations this issue's failure modes
 * were written against, where nothing wraps two statements and a repeat has to
 * survive its own first half. The guards below are kept anyway, because they
 * cost nothing and because "it cannot happen" is a claim about the applier
 * rather than about this file:
 *
 * - `CREATE TABLE IF NOT EXISTS`, so a retry over a table that is somehow
 *   already there is a no-op rather than a failed deploy;
 * - the backfill **skips workspaces that already have a dashboard** rather than
 *   leaning on the unique index to catch the collision, so a second run does
 *   nothing rather than failing over rows that are already correct;
 * - backfilled ids are **derived from the workspace's own id**, matching
 *   `firstDashboardId` in packages/shared/src/domain/starting.ts, so a workspace's first
 *   dashboard has one id whether this change made it or `create_workspace`
 *   did, and no run can produce a second row that merely looks different.
 *
 * **Tombstoned workspaces get one too.** Backfilling them costs a row each and
 * keeps "every workspace has at least one dashboard" unconditional; skipping
 * them leaves a hole that opens the moment a deleted workspace is restored by
 * hand. The unique index is partial on the *dashboard's* tombstone, not the
 * workspace's, so nothing about a deleted workspace makes its dashboard
 * special.
 *
 * **No data can be rejected.** Every workspace gets a name no dashboard of that
 * workspace can already hold, because that workspace has no dashboards at all
 * when this runs; the foreign key holds because the row it points at is the one
 * being read to write it.
 */
const DASHBOARDS: Change = {
  name: '0003-dashboards',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`dashboards\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`workspace_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`folded_name\` text NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	FOREIGN KEY (\`workspace_id\`) REFERENCES \`workspaces\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "dashboards_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10))),
	CONSTRAINT "dashboards_deleted_at_is_timestamp" CHECK(deleted_at IS NULL OR (datetime(deleted_at) IS NOT NULL AND substr(deleted_at, 11, 1) = 'T' AND substr(deleted_at, -1) = 'Z' AND length(deleted_at) >= 20 AND date(deleted_at) = substr(deleted_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `dashboards_workspace_live_folded_name` ON `dashboards` (`tenant_id`,`workspace_id`,`folded_name`) WHERE "deleted_at" IS NULL',
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `dashboards_tenant_workspace` ON `dashboards` (`tenant_id`,`workspace_id`)',
    },
    {
      // One INSERT ... SELECT, so it fills every workspace or none. The name
      // is written out here rather than bound, to keep it beside the fold it
      // must agree with; both match FIRST_DASHBOARD_NAME in
      // src/domain/dashboards.ts, and the constraints test is what notices if
      // they ever stop agreeing.
      sql: `INSERT INTO dashboards (id, tenant_id, workspace_id, name, folded_name, created_at)
              SELECT w.id || '-dashboard-1', w.tenant_id, w.id, 'Dashboard 1', 'dashboard 1', w.created_at
                FROM workspaces w
               WHERE NOT EXISTS (SELECT 1 FROM dashboards d WHERE d.workspace_id = w.id)`,
    },
  ],
};
/**
 * Where each workspace sits in the tabs ("Reorder workspaces", issue 31): the
 * column, and a position for every workspace that was there before it.
 *
 * **Nothing is dropped and nothing is rebuilt**, so the destructive half of the
 * checklist is empty. What is left is one `ALTER TABLE` and one backfill, and
 * the questions worth answering before writing either:
 *
 * - **If it fails partway.** A change is applied atomically here - its
 *   statements and the record that they ran, in one transaction (store.ts), so
 *   a failure leaves neither the column nor the record and the change is
 *   retried whole. That atomicity is load-bearing rather than a nicety: SQLite
 *   has no `ADD COLUMN IF NOT EXISTS`, so a half-applied change that left the
 *   column behind could never be re-run. The other changes here can lean on
 *   `IF NOT EXISTS` as well as on the transaction; this one has only the
 *   transaction.
 * - **If it runs again.** Only an unfinished one runs again, and an unfinished
 *   one left no column - but the backfill is idempotent anyway, because it
 *   computes each position from `created_at` rather than incrementing anything.
 *   Running it twice writes the same numbers. It runs once per account, before
 *   anybody can have reordered anything, so it cannot overwrite an order
 *   somebody chose.
 * - **Data the new rule rejects.** None. Every existing row gets a position, and
 *   the rank is total: `created_at` first, then `id`, so two workspaces created
 *   in the same millisecond still get different numbers rather than sharing one.
 * - **What each environment does.** All of them do this, and they do it the same
 *   way - an account applies its outstanding changes inside the first request
 *   that opens it, whether that account is on a laptop, in staging or in
 *   production. There is no per-environment seeding step to differ,
 *   because nothing outside a store can reach one.
 * - **The windows it can be interrupted in.** Two, and the second is the reason
 *   the column is additive rather than a rebuild. *Before it runs*: the account
 *   is untouched, and the code in front of it is the previous release, which
 *   orders workspaces by `created_at` and never names this column. *After it
 *   runs, with the previous release promoted back*: that same code reads a table
 *   with a column it does not know about, which SQLite is happy with because no
 *   read names every column (`workspaceColumns` in repo.ts). The order somebody
 *   chose is ignored until the rollback is rolled forward; nothing fails and
 *   nothing is lost.
 */
const WORKSPACE_ORDER: Change = {
  name: '0004-workspace-order',
  statements: [
    { sql: 'ALTER TABLE `workspaces` ADD COLUMN `position` integer DEFAULT 0 NOT NULL' },
    {
      // The order they were made in, which is the order they have been shown in
      // until now: counting the workspaces of this account that come before
      // this one gives 0, 1, 2, … with no gaps. `id` breaks a tie on
      // `created_at` so the count cannot be the same for two rows.
      //
      // The unqualified `workspaces` inside the subquery is the row being
      // updated - the subquery's own copy is aliased `earlier` precisely so
      // that it is.
      sql: `UPDATE workspaces
               SET position = (SELECT COUNT(*)
                                 FROM workspaces earlier
                                WHERE earlier.tenant_id = workspaces.tenant_id
                                  AND (earlier.created_at < workspaces.created_at
                                       OR (earlier.created_at = workspaces.created_at
                                           AND earlier.id < workspaces.id)))`,
    },
  ],
};

/**
 * Panels, the layouts that arrange them, and the placements that say where each
 * panel sits in each layout ("Panels on a dashboard, with per-screen-size
 * layouts", issue 33).
 *
 * **Three empty tables and their indexes, and nothing else.** Nothing is
 * rebuilt, nothing is dropped, and there is no backfill: a dashboard with no
 * panels is a dashboard that shows none, which is exactly what every existing
 * dashboard already shows. That is what makes the failure-mode checklist for a
 * change that cannot put state back (the `scoping` skill) short here rather
 * than absent - the questions were asked, and the answers are:
 *
 * - **Interrupted partway.** A change is applied atomically (up-to-date.ts):
 *   its statements and the record that they ran commit together, so a failure
 *   leaves nothing of itself behind and the whole change is retried next time
 *   somebody opens the account.
 * - **Run again.** Every statement is `IF NOT EXISTS`, so a retry over tables
 *   that are somehow already there is a no-op. No rows are written, so there is
 *   nothing a second run could double.
 * - **Data the new rules reject.** None can exist: the tables are created
 *   empty by this change, so the first row any of these constraints ever sees
 *   is one the command handlers wrote.
 * - **What each environment does.** Nothing environment-specific: no seed and
 *   no backfill, so staging and production - neither of them ever re-seeded,
 *   both holding real data - get the same three empty tables. Every account
 *   applies this the next time it is opened, which is the price the account
 *   storage decision records.
 * - **The windows it can be interrupted in.** Two, and both are safe. Before
 *   the tables exist, the code running is the code that never reads them.
 *   After, an account is brought up to date *before* any work in the same
 *   request (store.ts), so there is no moment where the new code meets the old
 *   schema.
 *
 * The one thing worth saying out loud about the shape: `panel_placements` has a
 * composite primary key rather than an id of its own, and no `deleted_at`. The
 * reasons are on the tables in `schema.ts`, which is what queries are written
 * against; this file is only how they are actually created.
 */
const PANELS: Change = {
  name: '0005-panels',
  statements: [
    {
      sql: `CREATE TABLE IF NOT EXISTS \`panels\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`dashboard_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`folded_name\` text NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	FOREIGN KEY (\`dashboard_id\`) REFERENCES \`dashboards\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "panels_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10))),
	CONSTRAINT "panels_deleted_at_is_timestamp" CHECK(deleted_at IS NULL OR (datetime(deleted_at) IS NOT NULL AND substr(deleted_at, 11, 1) = 'T' AND substr(deleted_at, -1) = 'Z' AND length(deleted_at) >= 20 AND date(deleted_at) = substr(deleted_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `panels_dashboard_live_folded_name` ON `panels` (`tenant_id`,`dashboard_id`,`folded_name`) WHERE "deleted_at" IS NULL',
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `panels_tenant_dashboard` ON `panels` (`tenant_id`,`dashboard_id`)',
    },
    {
      sql: `CREATE TABLE IF NOT EXISTS \`layouts\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`dashboard_id\` text NOT NULL,
	\`screen_width\` integer NOT NULL,
	\`created_at\` text NOT NULL,
	FOREIGN KEY (\`dashboard_id\`) REFERENCES \`dashboards\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "layouts_screen_width_is_a_width" CHECK(screen_width BETWEEN 1 AND 100000),
	CONSTRAINT "layouts_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `layouts_tenant_dashboard` ON `layouts` (`tenant_id`,`dashboard_id`)',
    },
    {
      // The spans are written out as numbers rather than interpolated from the
      // shared constants the way schema.ts builds them: a change that has
      // shipped may never be edited, and a constant that later moves would
      // rewrite this statement for the accounts that have not applied it yet -
      // two schemas in production, and no way to tell them apart. The
      // constraints test is what notices if the two ever stop agreeing.
      sql: `CREATE TABLE IF NOT EXISTS \`panel_placements\` (
	\`tenant_id\` text NOT NULL,
	\`layout_id\` text NOT NULL,
	\`panel_id\` text NOT NULL,
	\`position\` integer NOT NULL,
	\`column_span\` integer NOT NULL,
	\`row_span\` integer NOT NULL,
	PRIMARY KEY(\`layout_id\`, \`panel_id\`),
	FOREIGN KEY (\`layout_id\`) REFERENCES \`layouts\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`panel_id\`) REFERENCES \`panels\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "panel_placements_column_span_fits_the_grid" CHECK(column_span BETWEEN 1 AND 12),
	CONSTRAINT "panel_placements_row_span_fits_the_grid" CHECK(row_span BETWEEN 1 AND 8),
	CONSTRAINT "panel_placements_position_is_an_order" CHECK(position >= 0)
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `panel_placements_tenant_layout` ON `panel_placements` (`tenant_id`,`layout_id`)',
    },
  ],
};

/**
 * The fourth workspace color: the strip the dashboard tabs sit on, one step
 * lighter than the header above it ("Modernise the app shell: a fourth
 * workspace colour, connected tabs, and Inbox rows you can read at a glance",
 * issue 125).
 *
 * **The mapping below is written out and frozen, not built from the palette.**
 * A shipped change that read `WORKSPACE_THEMES` would change meaning the day
 * somebody tunes a color, which is the "never edit a change that has shipped"
 * rule arriving by the back door: the accounts that already applied it would
 * keep the old value and the ones that had not would get the new one, with
 * nothing to tell them apart. These are the eight bars as of this change, and
 * they stay these eight whatever the palette does next.
 *
 * **Nothing is rebuilt and nothing is dropped**, so the destructive half of the
 * checklist is empty: one added column and one update of rows that are already
 * there.
 *
 * **Interrupted, or run again.** A change is applied atomically here - its
 * statements and the record that they ran, together (up-to-date.ts) - so a
 * change that fails partway leaves nothing of itself behind and is retried
 * whole. That matters more here than it did for the dashboards change, because
 * SQLite has no `ADD COLUMN IF NOT EXISTS` and there is no guard to write: a
 * re-run over a store that somehow already had the column would fail loudly.
 * That is the outcome to want rather than one to paper over - it means the
 * ledger and the schema disagree, which is a thing to find out about.
 *
 * **No data is rejected, and the update cannot write a NULL.** `ADD COLUMN`
 * gives every existing row the default, which is only the right bar for the
 * first theme; the update then corrects the rest. A workspace whose color is
 * not one of the palette's tints matches no arm and `ELSE bar` writes it back
 * to itself, so it keeps the default rather than being emptied or refused -
 * the same fallback `themeOf` makes, and the same call "Choose a workspace's
 * colors from a palette" (issue 79) made for the same reason: an unfamiliar
 * color is one thing that looks slightly wrong, not a corrupt row.
 */
const WORKSPACE_BAR: Change = {
  // `0005`, and it should have been `0004`. "Reorder workspaces" (issue 31)
  // merged with that number while this was being built, and this was renumbered
  // so the two would not read as one - which fixed nothing, because names are
  // compared whole and two `0004`s apply perfectly well (see the header).
  //
  // What it cost was real: a store recording `0004-workspace-bar` does not
  // recognise `0005-workspace-bar`, so it runs again and fails with `duplicate
  // column name: bar`, and the account cannot be opened. That happened to the
  // machine this was written on.
  //
  // It stays `0005` now for the same reason it should never have moved: this
  // name has been applied and recorded, and renaming it back would break the
  // stores that carry it. Anyone still holding the old one resets (readme,
  // "Resetting local data").
  //
  // **And it sits beside `0005-panels`, deliberately.** That change merged
  // while this branch was open, taking the number the same way
  // `0004-workspace-order` did - so the situation that caused all of the above
  // arrived a second time, and this time nothing was renamed. Both apply, in
  // list order, and no store notices. That is the rule working rather than an
  // oversight, and it is written here because the next person to see two
  // `0005`s will reach for the tidy fix.
  name: '0005-workspace-bar',
  statements: [
    {
      sql: "ALTER TABLE `workspaces` ADD COLUMN `bar` text DEFAULT '#dbd7ee' NOT NULL",
    },
    {
      sql: `UPDATE workspaces SET bar = CASE color
              WHEN '#6f62b5' THEN '#dbd7ee'
              WHEN '#3a72c8' THEN '#cbdef5'
              WHEN '#c06a45' THEN '#eedcc4'
              WHEN '#3f8f78' THEN '#cbe4dc'
              WHEN '#a8548c' THEN '#edd3e4'
              WHEN '#b58a2f' THEN '#eee2c2'
              WHEN '#4f8fa8' THEN '#cde2eb'
              WHEN '#7d8f3f' THEN '#dde4c6'
              ELSE bar
            END`,
    },
  ],
};

/**
 * The table that lets a panel hold items ("Panels hold the items filed into
 * them, and the Inbox holds the rest", issue 36). The reasons for its shape are
 * on `panelItems` in `schema.ts`, which is what queries are written against;
 * this is only how it is created.
 *
 * **Nothing is rebuilt, nothing is dropped and no existing row is written**, so
 * the destructive half of the checklist is empty. One new table, and the app
 * looks exactly as it did until something is filed - every open item is filed
 * nowhere on the day this lands, which is the definition of being in the Inbox.
 *
 * **Interrupted, or run again.** A change is applied atomically (up-to-date.ts)
 * - its statements and the record that they ran, together - so one that fails
 * partway leaves nothing of itself behind and is retried whole. `IF NOT EXISTS`
 * on all three statements makes a re-run over a store that somehow already had
 * the table a no-op rather than a failure, which is what every other schema
 * statement here does.
 */
const PANEL_ITEMS: Change = {
  name: '0006-panel-items',
  statements: [
    {
      // The position bound is written out as a number rather than built from a
      // shared constant, for the reason the placement spans above are: a change
      // that has shipped may never be edited, and a constant that later moved
      // would rewrite this statement for the accounts that had not applied it
      // yet. The constraints test is what notices if the two stop agreeing.
      sql: `CREATE TABLE IF NOT EXISTS \`panel_items\` (
	\`tenant_id\` text NOT NULL,
	\`panel_id\` text NOT NULL,
	\`item_id\` text NOT NULL,
	\`position\` integer NOT NULL,
	\`created_at\` text NOT NULL,
	PRIMARY KEY(\`panel_id\`, \`item_id\`),
	FOREIGN KEY (\`panel_id\`) REFERENCES \`panels\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`item_id\`) REFERENCES \`items\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "panel_items_position_is_an_order" CHECK(position >= 0),
	CONSTRAINT "panel_items_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `panel_items_tenant_panel` ON `panel_items` (`tenant_id`,`panel_id`)',
    },
    {
      sql: 'CREATE INDEX IF NOT EXISTS `panel_items_tenant_item` ON `panel_items` (`tenant_id`,`item_id`)',
    },
  ],
};

/**
 * Being finished with an item stops being one of eight statuses and becomes a
 * time ("An item is either yours to deal with or finished with", issue 154).
 *
 * **Additive, because rebuilding `items` means copying out every row pointing
 * at it.** `panel_items` and `associations` point at it under RESTRICT, and a
 * `DROP TABLE` performs an implicit delete the foreign key refuses.
 * So `status`, `focus_horizon` and `snoozed_until` stay where they are with the
 * CHECKs they were created with, and nothing reads them again.
 *
 * Its failure modes, per the scoping skill:
 *
 * - **If it stops halfway:** it cannot. `transactionSync` wraps the statements
 *   and the record that they ran together (store.ts), so a failure in the
 *   backfill rolls the column back out with it.
 * - **The second time it runs:** it does not, having been recorded; and if the
 *   first attempt failed it starts from an untouched store. The backfill is
 *   idempotent anyway - it only writes rows whose `completed_at` is still null.
 * - **Rows that already break the new rule:** an item marked done today says so
 *   only in `status`, so it is given `updated_at` as its completion time. That
 *   is when it was last changed, which for a done item is when it was done.
 * - **What is in each environment:** no environment seeds an account's own data
 *   and none can (deployment, "Bootstrap runbook"), so every item anywhere was
 *   made by hand through the app.
 * - **The windows it can be interrupted in.** *Before it runs*: the account is
 *   untouched and the previous release is reading `status`, which still says
 *   what it always did. *After it runs, with the previous release promoted
 *   back*: that release reads `status` and ignores a column it does not name,
 *   so a done item is still done and one finished with in between is not - the
 *   only loss, and it is recovered by rolling forward, because `completed_at`
 *   was written and is still there.
 */
const ITEM_COMPLETED_AT: Change = {
  name: '0007-item-completed-at',
  statements: [
    { sql: 'ALTER TABLE `items` ADD COLUMN `completed_at` text' },
    {
      sql: `UPDATE items
               SET completed_at = updated_at
             WHERE status = 'done'
               AND completed_at IS NULL`,
    },
  ],
};

/**
 * Types, and the column on an item that points at one ("Capture a thought or an
 * action, and see which it is", issue 155).
 *
 * **The table is created whole and the column is added.** `item_types` has no
 * children yet, so it can carry every CHECK it will ever need - including on
 * two columns nothing writes until "Manage the types, and put them in the order
 * you want" (issue 156), because the moment `items.type_id` points at it the
 * table can no longer be told anything (architecture, "Schema conventions").
 * `items` is the other way round: it already has children, so the only thing
 * that can be done to it is add a nullable column, and SQLite allows a
 * REFERENCES clause on one exactly when its default is NULL.
 *
 * **Every account gets Action and Thought**, so no account starts with an empty
 * picker and the first capture has something to be. Their ids are derived from
 * the account's, the way the starting workspace's is, so applying this twice
 * cannot make two of them - and `INSERT OR IGNORE` says so out loud. The two
 * are renamed to *Task* and *Note* by `0012-standard-types`, which is what an
 * account ends up with; this change has shipped, so it still writes the names
 * it shipped with.
 *
 * **The colours are written out rather than built from `ITEM_TYPE_COLORS`**,
 * for the reason the position bound in `0006-panel-items` is: a change that has
 * shipped may never be edited, and a constant that later moved would rewrite
 * this statement for the accounts that had not applied it yet. The constraints
 * test is what notices if the two stop agreeing.
 *
 * Its failure modes: nothing here rewrites a row that already exists, so the
 * only loss available is the change failing partway - which `transactionSync`
 * rules out (store.ts), leaving the account to apply it whole next time.
 */
/**
 * The ids of the two types every account is given below - *Task* and *Note*
 * since `0012-standard-types` renamed them, under the ids `0008-item-types`
 * first wrote. Named here because four places derive them and a fifth reads
 * them back in a test; the strings are the ones already in every account, so
 * this is the same value said once rather than an edit to a shipped change.
 */
export const taskTypeId = (accountId: string) => `${accountId}-type-action`;
export const noteTypeId = (accountId: string) => `${accountId}-type-thought`;

function itemTypes(accountId: string): Change {
  const at = '2026-09-04T00:00:00.000Z';
  return {
    name: '0008-item-types',
    statements: [
      {
        sql: `CREATE TABLE IF NOT EXISTS \`item_types\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`folded_name\` text DEFAULT '' NOT NULL,
	\`color\` text NOT NULL,
	\`position\` integer DEFAULT 0 NOT NULL,
	\`created_at\` text NOT NULL,
	\`deleted_at\` text,
	CONSTRAINT "item_types_color_is_known" CHECK(color IN ('#6f62b5', '#3a72c8', '#c06a45', '#3f8f78', '#a8548c', '#b58a2f', '#4f8fa8', '#7d8f3f')),
	CONSTRAINT "item_types_position_is_an_order" CHECK(position >= 0),
	CONSTRAINT "item_types_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10))),
	CONSTRAINT "item_types_deleted_at_is_timestamp" CHECK(deleted_at IS NULL OR (datetime(deleted_at) IS NOT NULL AND substr(deleted_at, 11, 1) = 'T' AND substr(deleted_at, -1) = 'Z' AND length(deleted_at) >= 20 AND date(deleted_at) = substr(deleted_at, 1, 10)))
) STRICT`,
      },
      {
        sql: 'CREATE UNIQUE INDEX IF NOT EXISTS `item_types_tenant_live_folded_name` ON `item_types` (`tenant_id`,`folded_name`) WHERE `deleted_at` IS NULL',
      },
      {
        sql: 'ALTER TABLE `items` ADD COLUMN `type_id` text REFERENCES `item_types`(`id`)',
      },
      {
        sql: `INSERT OR IGNORE INTO item_types (id, tenant_id, name, folded_name, color, position, created_at)
              VALUES (?, ?, 'Action', 'action', '#6f62b5', 0, ?)`,
        params: [taskTypeId(accountId), accountId, at],
      },
      {
        sql: `INSERT OR IGNORE INTO item_types (id, tenant_id, name, folded_name, color, position, created_at)
              VALUES (?, ?, 'Thought', 'thought', '#3a72c8', 1, ?)`,
        params: [noteTypeId(accountId), accountId, at],
      },
    ],
  };
}

/**
 * An Item can belong to no Workspace yet, and then shows in every Workspace's
 * Inbox ("Capture something before you know which workspace it belongs to",
 * issue 165).
 *
 * **One statement, and that is the design rather than a coincidence.** The
 * column's `NOT NULL DEFAULT 1` gives every row that already exists the answer
 * it should have - all of them were captured into a Workspace deliberately - so
 * there is no backfill, and therefore nothing that can be half-done. Additive
 * for the reason `0007` was: `panel_items` and `associations` point at `items`
 * under RESTRICT, so it is not rebuilt for one column, which is also why the
 * column carries no CHECK holding it to 0 or 1.
 *
 * Its failure modes, per the scoping skill:
 *
 * - **If it stops halfway:** it cannot, twice over. One statement, and
 *   `transactionSync` wraps it with the record that it ran (store.ts), so a
 *   failure leaves neither the column nor the record and it is retried whole.
 *   That matters because SQLite has no `ADD COLUMN IF NOT EXISTS`: a column
 *   left behind could never be re-run over.
 * - **The second time it runs:** it does not, having been recorded. A re-run
 *   over a store that somehow already had the column fails loudly with
 *   `duplicate column name`, which is the outcome to want - it says the ledger
 *   and the schema disagree.
 * - **Rows that already break the new rule:** none. Every existing Item belongs
 *   to the Workspace it was captured into, and the default says so.
 * - **What is in each environment:** the same thing everywhere. No environment
 *   seeds an account's own data and none can (deployment, "Bootstrap runbook"),
 *   and an account applies its outstanding changes inside the first request
 *   that opens it, on a laptop, in staging and in production alike.
 * - **The windows it can be interrupted in.** *Before it runs*: the account is
 *   untouched and the previous release never names the column. *After it runs,
 *   with the previous release promoted back*: that release reads a table with a
 *   column it does not name, which SQLite is happy with because no read names
 *   every column (`itemColumns` in repo.ts) - and an Item belonging to no
 *   Workspace reads as belonging to the one it was captured from, which is
 *   where the old code would have put it anyway. Nothing is lost by rolling
 *   back and nothing has to be repaired by rolling forward.
 */
const ITEM_WORKSPACE_DECIDED: Change = {
  name: '0009-item-workspace-decided',
  statements: [
    { sql: 'ALTER TABLE `items` ADD COLUMN `workspace_decided` integer DEFAULT 1 NOT NULL' },  ],
};

/**
 * The two texts an Item gains beside its title: `captured_message`, written
 * once when the Item is made, and `description`, which the Item's form edits
 * ("Edit an item's title and description on a form of its own", issue 159).
 *
 * **Two added columns and nothing else** - no backfill, no rebuild, and
 * `preview` left exactly where it is. The failure-mode questions the `scoping`
 * skill asks of a change that cannot put state back:
 *
 * - **Interrupted partway.** A change is applied atomically (up-to-date.ts):
 *   its statements and the record that they ran commit together, so a failure
 *   leaves neither column and the whole change is retried next time somebody
 *   opens the account. That transaction is load-bearing here rather than a
 *   nicety, exactly as for `0004-workspace-order`: SQLite has no
 *   `ADD COLUMN IF NOT EXISTS`, so a half-applied change that left one column
 *   behind could never be re-run.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left no column. Nothing is written to any row, so there is nothing a second
 *   run could double.
 * - **Data the new rules reject.** None, and none is moved. Both columns start
 *   null on every row. `preview` is null everywhere already - the capture box
 *   sent a title and nothing else - so there is no text in it to carry over,
 *   and the text existing Items *do* have is in `title`, where the row label
 *   still reads it (`itemLabel`). Backfilling `captured_message` from `title`
 *   would duplicate every existing Item's one text into two columns to no end.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop, in
 *   preview, in staging and in production alike. No seeding step differs.
 * - **The windows it can be interrupted in.** Two, and both are safe because
 *   this is additive. *Before it runs*, the code in front of it is the previous
 *   release, which names neither column. *After it runs, with that release
 *   promoted back*, its reads name a subset of the columns that exist, which
 *   SQLite is happy with. The reverse - a release naming a column that is gone -
 *   is what dropping `preview` would cause, which is why that got a release of
 *   its own (deployment, "Migrations and rollback"; `0014-drop-item-preview`
 *   below).
 */
const ITEM_TEXTS: Change = {
  name: '0009-item-texts',
  statements: [
    { sql: 'ALTER TABLE `items` ADD COLUMN `captured_message` text' },
    { sql: 'ALTER TABLE `items` ADD COLUMN `description` text' },
  ],
};

/**
 * Every workspace repainted in the new palette: near-black chrome over a light
 * sheet, in the workspace's own hue (artboard 2c of "Cockpit Shell
 * Explorations"). The tint is not touched - it is the colour a person already
 * recognises in the tabs, and it is the key every statement here matches on.
 *
 * **Why the rows have to be written rather than left to the client.** A
 * workspace stores all three surfaces resolved, so the palette is a picker
 * rather than a storage format - the reason is on the register migration that
 * added the columns, `migrations/0007_giant_shape.sql`, under "Why columns and
 * not a theme name". Named by file rather than by number because a bare `0007`
 * read here is `0007-item-completed-at`, which is a different history entirely.
 * That means a workspace made before this change carries the old pale surfaces
 * for good unless something writes them, and the chrome's text is a fixed light
 * set now - pale text on a pale bar is unreadable rather than merely wrong.
 *
 * **A workspace whose tint is in no theme is repainted too**, in the default
 * theme's three surfaces, which is the opposite of what `0005-workspace-bar`
 * decided for the same row. The reason the two differ is the reason above: back
 * then an unmatched workspace kept a bar that was merely the wrong hue, and now
 * it would keep a surface its own text cannot be read on. It still keeps its
 * tint, so the one thing about it a person recognises is unchanged.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Interrupted partway.** It cannot be. A change is applied atomically
 *   (up-to-date.ts): the statement and the record that it ran commit together,
 *   so a failure leaves every row exactly as it was and the change is retried
 *   whole next time somebody opens the account.
 * - **Run again.** Only an unfinished change runs again, and this one is an
 *   assignment keyed on the tint either way: a second run writes the same three
 *   values over the same rows.
 * - **Data the new rules reject.** None. There is no constraint on these
 *   columns and no shape to violate; the `ELSE` branch above is what covers the
 *   rows nothing else matches.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop, in
 *   preview, in staging and in production alike.
 * - **The windows it can be interrupted in.** One that matters, and it is not
 *   in the database: a browser holding a stored copy of the workspace from
 *   before the deploy paints the old pale chrome under the new light text until
 *   the read behind it lands, which offline is a while. The shell closes that
 *   itself by falling back to the theme a tint belongs to whenever the three
 *   surfaces it was handed are not a palette theme (pages/Layout.tsx), so this
 *   change is what makes the stored rows right rather than what makes the
 *   screen readable.
 */
const WORKSPACE_INK: Change = {
  name: '0010-workspace-ink',
  statements: [
    {
      // One statement rather than eight, unlike `0005-workspace-bar`, because
      // three columns move together here and eight statements would be
      // twenty-four assignments in a shape that has to stay in step by eye.
      sql: `UPDATE workspaces SET
              header = CASE color
                WHEN '#6f62b5' THEN '#18152b'
                WHEN '#3a72c8' THEN '#151e2b'
                WHEN '#c06a45' THEN '#2b1c15'
                WHEN '#3f8f78' THEN '#152b24'
                WHEN '#a8548c' THEN '#2b1523'
                WHEN '#b58a2f' THEN '#2b2415'
                WHEN '#4f8fa8' THEN '#15252b'
                WHEN '#7d8f3f' THEN '#262b15'
                ELSE '#18152b'
              END,
              bar = CASE color
                WHEN '#6f62b5' THEN '#211d37'
                WHEN '#3a72c8' THEN '#1d2737'
                WHEN '#c06a45' THEN '#37251d'
                WHEN '#3f8f78' THEN '#1d372f'
                WHEN '#a8548c' THEN '#371d2e'
                WHEN '#b58a2f' THEN '#372f1d'
                WHEN '#4f8fa8' THEN '#1d3037'
                WHEN '#7d8f3f' THEN '#31371d'
                ELSE '#211d37'
              END,
              ground = CASE color
                WHEN '#6f62b5' THEN '#edebf7'
                WHEN '#3a72c8' THEN '#ebf0f7'
                WHEN '#c06a45' THEN '#f7efeb'
                WHEN '#3f8f78' THEN '#ebf7f3'
                WHEN '#a8548c' THEN '#f7ebf3'
                WHEN '#b58a2f' THEN '#f7f3eb'
                WHEN '#4f8fa8' THEN '#ebf4f7'
                WHEN '#7d8f3f' THEN '#f4f7eb'
                ELSE '#edebf7'
              END`,
    },
  ],
};

/**
 * Layouts get a name, and it becomes the thing they are picked by ("Pick the
 * layout you are on, by name").
 *
 * A layout used to be identified by the width it was made at, and the app drew
 * whichever one was closest to the screen in front of you. Nobody could tell
 * which they were on, so this gives every layout a name, and the ones that
 * already exist get the label the app was already showing them under.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Interrupted partway.** It cannot be. A change is applied atomically
 *   (up-to-date.ts): its statements and the record that they ran commit
 *   together, so the two `ALTER TABLE`s, the backfill and the index either all
 *   happen or none do. That is the whole reason they are one change rather
 *   than the add-then-backfill pair the register needs (migrations/0007 and
 *   0008), where nothing wraps the files.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left nothing behind. Both `UPDATE`s are guarded on the empty string all
 *   the same, so neither would rewrite a name somebody has since chosen.
 * - **Data the new rules reject.** Two layouts of one dashboard made at the
 *   same width - which nothing stopped - would take the same name and fail the
 *   unique index, taking the whole change and the account's first request with
 *   it. The backfill numbers them instead, so the second becomes `1440 px (2)`.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop, in
 *   preview, in staging and in production alike. Nothing seeds layouts, so
 *   preview has none until somebody arranges a dashboard.
 * - **The windows it can be interrupted in.** One, and it is the deploy rather
 *   than the database: for the seconds both versions of the Worker are serving,
 *   old code can still create a layout and knows nothing of these columns, so
 *   its insert takes the `''` default. Following `0005-workspace-bar`, that
 *   collides with *another* unnamed layout on the same dashboard rather than
 *   escaping the index - the second such create in that window is refused, and
 *   a refusal during a deploy is recoverable where a duplicate name is not.
 *   Layouts are only created by arranging a dashboard for the first time, so
 *   the window is narrower than that one's. A row it does leave behind keeps
 *   its empty name, and is drawn as the width it was made for
 *   (apps/web/src/panels/arrangement.ts) rather than as a blank entry.
 */
const LAYOUT_NAMES: Change = {
  name: '0011-layout-names',
  statements: [
    { sql: `ALTER TABLE layouts ADD name text DEFAULT '' NOT NULL` },
    { sql: `ALTER TABLE layouts ADD folded_name text DEFAULT '' NOT NULL` },
    {
      // The label every layout was already listed under, so nothing a person
      // recognises changes on the day this lands. Numbered within the width
      // rather than globally: `1440 px` and `1440 px (2)` say the two are the
      // same size and different arrangements, which is what they are.
      //
      // `ROW_NUMBER` rather than a correlated count, because the ordering has
      // to be stable across the two writers below and a count would have to be
      // written twice. `created_at, id` and not `created_at` alone: two layouts
      // made in the same millisecond would otherwise tie and could take the
      // same number.
      sql: `UPDATE layouts AS l
              SET name = CAST(l.screen_width AS TEXT) || ' px'
                || CASE WHEN d.rn = 1 THEN '' ELSE ' (' || d.rn || ')' END
              FROM (
                SELECT id, ROW_NUMBER() OVER (
                  PARTITION BY tenant_id, dashboard_id, screen_width
                  ORDER BY created_at, id
                ) AS rn
                FROM layouts
              ) AS d
              WHERE l.id = d.id AND l.name = ''`,
    },
    {
      // Folded from the name just written rather than computed a second time,
      // which is what `0005-workspace-bar` does and for the same reason: two
      // expressions that have to agree are one expression too many. `lower()`
      // is enough for what the statement above can produce - digits, a space
      // and ASCII letters - though it is not case folding in general, which is
      // why `foldName` exists in the application (src/domain/names.ts).
      sql: `UPDATE layouts SET folded_name = lower(name) WHERE folded_name = ''`,
    },
    {
      // Not partial on a tombstone, unlike the other three name indexes: a
      // layout is deleted for real rather than tombstoned, so there is no dead
      // row to exclude.
      sql: `CREATE UNIQUE INDEX IF NOT EXISTS layouts_dashboard_folded_name
              ON layouts (tenant_id, dashboard_id, folded_name)`,
    },
  ],
};

/**
 * A dashboard's arrangement becomes a list of rows ("Rows of panels, not a grid
 * that wraps").
 *
 * Panels used to flow left to right and wrap at twelve columns, so which of
 * them shared a line was decided by CSS at the moment of drawing and written
 * down nowhere. Rows write it down: a row holds the panels across it, they
 * divide its width in proportion to their spans, and they share its height.
 *
 * **The conversion replays the wrap, and that is the whole of why it is not one
 * row per panel.** Which panels shared a line is something a person arranged -
 * three across, then two - and in the old shape it exists only as a consequence
 * of the widths and the order. Flattening would leave every dashboard a single
 * column; replaying keeps every arrangement looking as it did.
 *
 * **The table is rebuilt rather than altered**, which is not a preference:
 * SQLite refuses `DROP COLUMN` for a column named in a CHECK, and both of the
 * columns going are. So the new shape is created beside the old one, filled,
 * and swapped in. It is safe here for the reason 0002 said it was not for
 * `items`: nothing references `panel_placements`, so there is no child under
 * RESTRICT to make the drop refuse.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Interrupted partway.** It cannot be. A change is applied atomically
 *   (up-to-date.ts), so the new table, the conversion, the swap and the scratch
 *   table's removal commit together or not at all. That matters more here than
 *   in any change before it: half of this one is a table that exists under two
 *   names.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left nothing behind - including the scratch table, which is why it needs no
 *   `IF NOT EXISTS`.
 * - **Rows the new rules reject.** None. The spans are the widths already
 *   stored and are read as proportions, so nothing is rescaled; a row of six
 *   narrow panels converts to a row of six rather than being split, because
 *   four across is what the gestures refuse and not what the table does
 *   (`cellInputSchema`).
 * - **What each environment does.** The same thing: an account converts inside
 *   the first request that opens it, on a laptop, in preview, in staging and in
 *   production alike. Nothing seeds layouts.
 * - **The windows it can be interrupted in.** One, and it is the deploy rather
 *   than the database: for the seconds both versions of the Worker are serving,
 *   old code can still save an arrangement and writes `column_span` and
 *   `row_span`, which are gone. Its command fails whole and says so - a refusal
 *   during a deploy is recoverable, where a layout half in each shape would not
 *   be - and it cannot leave half an arrangement behind, because every
 *   placement of a save is written in one transaction.
 */
const PANEL_ROWS: Change = {
  name: '0013-panel-rows',
  statements: [
    {
      // The numbers are written out rather than interpolated from the shared
      // constants, for the reason `0005-panels` gives: a change that has
      // shipped may never be edited, so a constant that later moves would
      // rewrite this statement for the accounts that have not applied it yet.
      //
      // Which is what makes *lowering* `MIN_ROW_HEIGHT` a change of its own
      // rather than an edit here: every store converted by this one keeps the
      // CHECK below, so a floor the contract has dropped to would be refused by
      // the database with a constraint error instead of a sentence. Raising it
      // needs nothing - the old CHECK is merely looser than the new contract.
      sql: `CREATE TABLE \`layout_rows\` (
	\`tenant_id\` text NOT NULL,
	\`layout_id\` text NOT NULL,
	\`row_index\` integer NOT NULL,
	\`height\` integer,
	PRIMARY KEY (\`layout_id\`, \`row_index\`),
	FOREIGN KEY (\`layout_id\`) REFERENCES \`layouts\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "layout_rows_row_index_is_an_order" CHECK(row_index >= 0),
	CONSTRAINT "layout_rows_height_is_a_height" CHECK(height IS NULL OR height BETWEEN 160 AND 720)
) STRICT`,
    },
    {
      sql: 'CREATE INDEX `layout_rows_tenant_layout` ON `layout_rows` (`tenant_id`,`layout_id`)',
    },
    {
      /*
       * Where the wrap is worked out, once. A scratch table rather than the
       * same recursive query written twice - the rows and their heights both
       * come out of it, and two copies of a walk this fiddly are two things
       * that have to agree.
       */
      sql: `CREATE TABLE \`panel_rows_conversion\` (
	\`tenant_id\` text NOT NULL,
	\`layout_id\` text NOT NULL,
	\`panel_id\` text NOT NULL,
	\`row_index\` integer NOT NULL,
	\`position\` integer NOT NULL,
	\`span\` integer NOT NULL,
	\`row_span\` integer NOT NULL
) STRICT`,
    },
    {
      /*
       * The wrap, replayed: a running total of the widths in the order the
       * panels were drawn, and a panel whose width would take that total past
       * the twelve-column grid starts a new row.
       *
       * **Recursive because wrapping is sequential.** Dividing the cumulative
       * width by twelve would be wrong wherever a panel did not fit - it moved
       * wholly to the next line rather than being cut, so where each row ends
       * depends on where the one before it ended.
       *
       * `ordered` numbers each layout's placements from one so the walk has a
       * "next" to join on, and it is a CTE of its own because SQLite forbids
       * window functions inside the recursive half. Ties on `position` break on
       * `panel_id`, so a layout that somehow holds two panels at one position
       * converts the same way twice rather than differently.
       *
       * `position` comes out as the place *within* the row, which is what it
       * means from here on.
       */
      sql: `WITH RECURSIVE ordered AS (
              SELECT tenant_id, layout_id, panel_id, column_span, row_span,
                     ROW_NUMBER() OVER (PARTITION BY layout_id ORDER BY position, panel_id) AS n
              FROM panel_placements
            ),
            walk AS (
              SELECT tenant_id, layout_id, panel_id, n, column_span, row_span,
                     0 AS row_index, 0 AS at, column_span AS used
              FROM ordered WHERE n = 1
              UNION ALL
              SELECT o.tenant_id, o.layout_id, o.panel_id, o.n, o.column_span, o.row_span,
                     CASE WHEN w.used + o.column_span > 12 THEN w.row_index + 1 ELSE w.row_index END,
                     CASE WHEN w.used + o.column_span > 12 THEN 0 ELSE w.at + 1 END,
                     CASE WHEN w.used + o.column_span > 12 THEN o.column_span ELSE w.used + o.column_span END
              FROM ordered o
              JOIN walk w ON o.layout_id = w.layout_id AND o.n = w.n + 1
            )
            INSERT INTO panel_rows_conversion
              (tenant_id, layout_id, panel_id, row_index, position, span, row_span)
            SELECT tenant_id, layout_id, panel_id, row_index, at, column_span, row_span FROM walk`,
    },
    {
      /*
       * Every row the walk found, at the height of the tallest panel in it, so
       * nothing on screen changes size on the day this lands: eighty pixels a
       * grid row and four between them, which is what the board drew
       * (components/PanelCard.tsx). Clamped to what a row may now be set to,
       * since two grid rows measured 164 and the floor is 160.
       */
      sql: `INSERT INTO layout_rows (tenant_id, layout_id, row_index, height)
            SELECT tenant_id, layout_id, row_index,
                   CASE
                     WHEN MAX(row_span) * 84 - 4 < 160 THEN 160
                     WHEN MAX(row_span) * 84 - 4 > 720 THEN 720
                     ELSE MAX(row_span) * 84 - 4
                   END
            FROM panel_rows_conversion
            GROUP BY tenant_id, layout_id, row_index`,
    },
    {
      sql: `CREATE TABLE \`panel_placements_new\` (
	\`tenant_id\` text NOT NULL,
	\`layout_id\` text NOT NULL,
	\`panel_id\` text NOT NULL,
	\`row_index\` integer NOT NULL,
	\`position\` integer NOT NULL,
	\`span\` integer NOT NULL,
	PRIMARY KEY (\`layout_id\`, \`panel_id\`),
	FOREIGN KEY (\`layout_id\`) REFERENCES \`layouts\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`panel_id\`) REFERENCES \`panels\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "panel_placements_span_fits_the_grid" CHECK(span BETWEEN 1 AND 12),
	CONSTRAINT "panel_placements_position_is_an_order" CHECK(position >= 0),
	CONSTRAINT "panel_placements_row_index_is_an_order" CHECK(row_index >= 0)
) STRICT`,
    },
    {
      sql: `INSERT INTO panel_placements_new
              (tenant_id, layout_id, panel_id, row_index, position, span)
            SELECT tenant_id, layout_id, panel_id, row_index, position, span
            FROM panel_rows_conversion`,
    },
    { sql: 'DROP TABLE `panel_placements`' },
    { sql: 'ALTER TABLE `panel_placements_new` RENAME TO `panel_placements`' },
    {
      sql: 'CREATE INDEX `panel_placements_tenant_layout` ON `panel_placements` (`tenant_id`,`layout_id`)',
    },
    { sql: 'DROP TABLE `panel_rows_conversion`' },
  ],
};

/**
 * The two types every account starts with become *Task* and *Note* ("Call the
 * two standard types Task and Note", issue 194).
 *
 * **Two updates and nothing else**, because a type's name is data an account
 * owns rather than an enum the code reads: `item_types` is a table, `type_id`
 * points at it, and nothing anywhere names either word. So the rename keeps the
 * rows - their ids, colours, positions, created times and every Item pointing
 * at them - and only the label changes.
 *
 * **`folded_name` moves with the display name**, which is what gives the old
 * name back: *Action* is free to create afterwards and *Task* is refused as a
 * duplicate, exactly as `rename_item_type` leaves things.
 *
 * **Matched by id and nothing else.** The two ids are derived from the
 * account's, the way `0008-item-types` wrote them, so this renames the rows
 * that change shipped whatever they currently say - including one somebody has
 * renamed by hand, and including one they have deleted, whose name is not shown
 * anywhere.
 *
 * Its failure modes, per the scoping skill. The answer to most of them is that
 * a name here is data and not code, so the change is safe in both directions:
 *
 * - **If it stops halfway:** it cannot. A change's statements and the record
 *   that they ran commit in one `transactionSync` (store.ts), so a failure
 *   leaves both names as they were and the change is retried whole next time
 *   somebody opens the account.
 * - **The second time it runs:** it does not, having been recorded; and if the
 *   first attempt failed it starts from untouched names. Idempotent anyway -
 *   it sets a literal on a row named by its primary key.
 * - **Rows that already break the new rule:** an account holding a live type it
 *   named *Task* or *Note* itself. `item_types_tenant_live_folded_name` refuses
 *   the update and the change fails, taking the account's first request with
 *   it. That is the chosen outcome rather than `UPDATE OR IGNORE`, which would
 *   leave the store and the code quietly disagreeing about what the standard
 *   types are called; it is recoverable by rolling the release back, which
 *   never runs this change, renaming the colliding type on the types page and
 *   rolling forward.
 * - **What is in each environment:** the same thing everywhere. No environment
 *   seeds an account's own data and none can (deployment, "Bootstrap runbook"),
 *   so the only stores holding these two rows are ones a person has opened.
 * - **The windows it can be interrupted in.** *Before it runs*: the account is
 *   untouched and the previous release reads *Action* and *Thought*, which is
 *   what it has always shown. *After it runs, with the previous release
 *   promoted back*: that release reads the same two rows under new names and
 *   shows them, because no code names either word. Nothing is lost by rolling
 *   back and nothing has to be repaired by rolling forward.
 */
function standardTypes(accountId: string): Change {
  return {
    name: '0012-standard-types',
    statements: [
      {
        sql: `UPDATE item_types SET name = 'Task', folded_name = 'task' WHERE id = ?`,
        params: [taskTypeId(accountId)],
      },
      {
        sql: `UPDATE item_types SET name = 'Note', folded_name = 'note' WHERE id = ?`,
        params: [noteTypeId(accountId)],
      },
    ],
  };
}

/**
 * The text an Item used to carry beside its title, taken away now that its
 * title, the message it was captured from and its description are three columns
 * of their own ("Drop the preview column, once nothing reads it", issue 161).
 *
 * **The one destructive change in the list, and the reason it is a release
 * later than the one that stopped using the column.** `0009-item-texts` left
 * `preview` where it was; `itemColumns` (repo.ts) names every column it reads,
 * so a release that dropped it while any deployed release still named it would
 * fail every Item read outright. Expand-then-contract, and this is the contract
 * half (deployment, "Migrations and rollback").
 *
 * **SQLite will drop this particular column.** `ALTER TABLE ... DROP COLUMN`
 * (3.35+, and D1 runs 3.37+) refuses one carried by an index, a primary key or
 * a CHECK, and `preview` is in none: `items_tenant_workspace_status` names
 * three other columns and every CHECK on `items` names another column. So the
 * table is altered rather than rebuilt, which for `items` would mean copying
 * out `associations` and `panel_items`, which point at it under RESTRICT.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Interrupted partway.** It cannot be. A change's statements and the record
 *   that they ran commit in one `transactionSync` (store.ts), so a failure
 *   leaves the column and no record, and the whole change is retried next time
 *   somebody opens the account. That transaction is load-bearing rather than a
 *   nicety here, exactly as for the changes that add a column: SQLite has no
 *   `DROP COLUMN IF EXISTS`, so a drop recorded without having run could never
 *   be re-run over.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left the column alone. A re-run over a store that somehow no longer had it
 *   fails loudly with `no such column`, which is the outcome to want: it says
 *   the ledger and the schema disagree.
 * - **Rows the new rule rejects.** None, and nothing is lost that was not
 *   already null. `preview` was only ever written from a `body` field on
 *   `capture_item` that no front door sent - "Edit an item's title and
 *   description on a form of its own" (issue 159) replaced it with `message`,
 *   which goes to `captured_message` - and `seed.sql` creates no items. That is
 *   a claim read off the code rather than off the data, so the count is taken
 *   over production's accounts before this is promoted (deployment, "Migrations
 *   and rollback"); rows that exist are somebody's text and need a decision,
 *   not a drop.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop, in
 *   staging and in production alike. No seeding step differs.
 * - **The windows it can be interrupted in.** One that matters, and it is the
 *   deploy rather than the database. *Before it runs*: the account is untouched
 *   and every deployed release reads a subset of the columns it has. *After it
 *   runs, with a release older than `0009-item-texts` promoted back*: that
 *   code's `itemColumns` names `preview` and every Item read fails. Which is
 *   what makes the rollback floor real - a promotion back past "Edit an item's
 *   title and description on a form of its own" (issue 159) is not recoverable
 *   by promotion, and needs a restore (deployment, "Migrations and rollback").
 * - **A backup taken before this.** Restored intact: `restore.ts` replays the
 *   changes the backup recorded, so `items` is recreated with `preview` and the
 *   rows go back in as they were. The store then applies this change the next
 *   time it is opened, which is the same thing it does to every account.
 */
const DROP_ITEM_PREVIEW: Change = {
  name: '0014-drop-item-preview',
  statements: [{ sql: 'ALTER TABLE `items` DROP COLUMN `preview`' }],
};

/**
 * What a panel is made of, the text one of text holds, and whether that text is
 * read rather than written in ("Put a panel of text on a dashboard, and write
 * in it", issue 250).
 *
 * **Three columns, each with the default that is what every panel already
 * was**, which is the whole of why this is additive: a panel written before
 * this, and a panel written by the old Worker during the deploy, both read as a
 * panel of items holding nothing and open to be written in - which is what
 * makes "nothing a person recognises changes on the day this lands" true.
 *
 * **The CHECKs come with the columns rather than in a rebuild.** SQLite refuses
 * to add a CHECK to a table that already has children (architecture, "A CHECK
 * cannot be added to a table that already has children") - `panels` has three -
 * but `ALTER TABLE ... ADD COLUMN` carries its own, and it is only ever asked
 * about rows written afterwards. Every row already there holds the default,
 * which satisfies both.
 *
 * Its failure modes, per the scoping skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): three `ADD COLUMN`s, and not one statement that writes to a
 *   row.
 * - **If it stops halfway:** it cannot be left half applied. A change's
 *   statements and the record that they ran commit in one `transactionSync`
 *   (store.ts), so a failure leaves nothing of itself behind and it is retried
 *   whole.
 * - **The second time it runs:** it does not, having been recorded. `ADD
 *   COLUMN` is not idempotent on its own - a second run would fail on the
 *   duplicate name - and the record is what stops it, exactly as it is for
 *   every other change here.
 * - **Rows that already break the new rule:** there can be none. Every panel
 *   takes the defaults and every default satisfies its CHECK.
 * - **What is in each environment:** every panel gains three columns and none
 *   is rewritten, so what production and staging show the morning after is what
 *   they showed the night before.
 */
const TEXT_PANELS: Change = {
  name: '0016-text-panels',
  statements: [
    {
      sql: `ALTER TABLE \`panels\` ADD COLUMN \`kind\` text DEFAULT 'items' NOT NULL CHECK (kind IN ('items', 'text'))`,
    },
    { sql: `ALTER TABLE \`panels\` ADD COLUMN \`body\` text DEFAULT '' NOT NULL` },
    {
      sql: 'ALTER TABLE `panels` ADD COLUMN `read_only` integer DEFAULT 0 NOT NULL CHECK (read_only IN (0, 1))',
    },
  ],
};

/**
 * Whether a panel of text's words are drawn as the characters that were typed
 * or as what they mean ("Format what a panel says, without making every
 * dashboard pay for an editor", issue 251).
 *
 * **One column, defaulting to what every panel of text already was.** Nothing
 * is rewritten and nothing changes on screen the day this lands: a panel drawn
 * as characters yesterday is drawn as characters tomorrow, until somebody asks
 * otherwise from its own menu.
 *
 * Its failure modes, per the scoping skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): one `ADD COLUMN`, and no statement that writes to a row.
 * - **If it stops halfway:** it cannot. One statement, and a change's
 *   statements and the record that they ran commit in one `transactionSync`
 *   (store.ts).
 * - **The second time it runs:** it does not, having been recorded - which is
 *   what an `ADD COLUMN` needs, being no more idempotent here than in
 *   `0016-text-panels`.
 * - **Rows that already break the new rule:** there can be none. Every panel
 *   takes the default and the default satisfies the CHECK.
 * - **What is in each environment:** every panel gains a column and none is
 *   rewritten.
 */
const PANEL_TEXT_FORMAT: Change = {
  name: '0017-panel-text-format',
  statements: [
    {
      sql: `ALTER TABLE \`panels\` ADD COLUMN \`format\` text DEFAULT 'plain' NOT NULL CHECK (format IN ('plain', 'rich'))`,
    },
  ],
};

/**
 * What a captured message would be if it were a title: one line, trimmed, and
 * cut to the 200 characters `itemTitleSchema` allows. The same rule as
 * `textsFromCapture` in packages/shared/src/domain/item.ts, written twice
 * because SQLite has no regular expressions and this one runs where that one
 * cannot be called - and read against it whenever either moves.
 *
 * **A run of them is one space, not one space each.** `\r\n` and a blank line
 * are the everyday runs, and replacing each character on its own put two spaces
 * in the middle of a backfilled title where a fresh capture of the same note
 * puts one - a mismatch written permanently into the rows this touches. So the
 * breaks become a token first, runs of the token collapse, and the token
 * becomes the space. Twenty halvings, which reaches one from any run a stored
 * message could hold: `capture_item` caps it at 60,000 characters and 2^20 is
 * past a million.
 *
 * **The token is `char(1)`, which is safe by being unsafe.** It is a control
 * character, so a message holding one is a message `textsFromCapture` would
 * also have turned into a space - being mistaken for a token is the behaviour
 * to want rather than a collision to avoid.
 *
 * The two still differ in two ways, both harmless. `replace` names the line
 * breaks and the tab rather than the whole `\p{Cc}` class, so an exotic control
 * character survives here and becomes a space there; a title holding one
 * renders oddly rather than breaking, the read model being permissive on
 * purpose (`itemSchema`). And SQLite counts characters where the cap counts
 * UTF-16 units, so a title of 200 emoji is stored longer than the cap; also
 * permissive on the way out, and never split in half, which is the failure that
 * would matter.
 */
const AS_A_TITLE = (() => {
  const token = 'char(1)';
  const breaks = ['char(10)', 'char(13)', 'char(9)', 'char(8232)', 'char(8233)'];
  let text = breaks.reduce((so_far, mark) => `replace(${so_far}, ${mark}, ${token})`, 'captured_message');
  for (let halving = 0; halving < 20; halving += 1) {
    text = `replace(${text}, ${token} || ${token}, ${token})`;
  }
  return `substr(trim(replace(${text}, ${token}, ' ')), 1, 200)`;
})();

/**
 * A title for every Item captured before capture wrote one.
 *
 * Nothing reads the captured message as a label any more (`itemLabel`), so
 * without this every Item captured before today would read *Untitled*. The
 * naming rule this repeats in SQL, and why an Item has both texts, are on
 * `textsFromCapture` in packages/shared/src/domain/item.ts.
 *
 * **The whole message goes to the description where it did not fit the title**,
 * so the 201st character onwards is not left only in a text nobody can edit.
 * Written first, because the second statement is what stops it matching.
 *
 * **`updated_at` is deliberately not touched.** It is what every handler
 * measures staleness by (`isStale`), so bumping it would refuse changes made on
 * a device between its last read and this - and nothing a person did happened
 * here anyway.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Interrupted partway.** It cannot be. A change's statements and the record
 *   that they ran commit in one `transactionSync` (store.ts), so a failure
 *   leaves neither write and the whole change is retried next time somebody
 *   opens the account.
 * - **Run again.** Only an unfinished change runs again, and it is idempotent
 *   regardless: after it, no row matches `trim(title) = ''` any more except one
 *   whose captured message is nothing but blanks, which both statements leave
 *   as they found it.
 * - **Rows the new rule rejects.** None is refused and none is dropped. A row
 *   that already has a title keeps it, exactly as it is - a person's own name
 *   for something is never overwritten by what was captured. A row that already
 *   has a description keeps that too, which is why the first statement asks for
 *   `description IS NULL`: an Item captured before this and then written about
 *   would otherwise lose what was written.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop, in
 *   staging and in production alike. No seeding step differs.
 * - **The windows it can be interrupted in.** Three. *Before it runs*: nothing
 *   is touched, and the release in front of it still reads the captured message
 *   as a label, so the Items look exactly as they did. *After it runs, with the
 *   previous release promoted back*: that release prefers the title over the
 *   captured message (`itemLabel`), so it shows the titles this wrote - the same
 *   text, cut at 200 rather than at 150. Neither needs repairing.
 *
 *   *Capturing while that older release is running* does. It writes an empty
 *   title, this change is recorded as applied so it never runs again
 *   (`bringUpToDate`), and rolling forward leaves those Items reading
 *   *Untitled* - their text intact under *What was captured*, and their name
 *   gone. **So this puts a floor under promotion the way a contract half does**
 *   (deployment, "Migrations and rollback"), and a softer one: the repair is
 *   another change carrying these same two statements rather than a restore,
 *   since both are idempotent and would find exactly the rows that window made.
 * - **A backup taken before this.** Restored intact: `restore.ts` replays the
 *   changes the backup recorded and puts the rows back as they were, and the
 *   store then applies this the next time it is opened.
 */
const TITLE_FROM_CAPTURED_MESSAGE: Change = {
  name: '0018-title-from-captured-message',
  statements: [
    {
      sql: `UPDATE items
               SET description = captured_message
             WHERE trim(title) = ''
               AND captured_message IS NOT NULL
               AND description IS NULL
               AND ${AS_A_TITLE} <> captured_message`,
    },
    {
      sql: `UPDATE items
               SET title = ${AS_A_TITLE}
             WHERE trim(title) = ''
               AND captured_message IS NOT NULL`,
    },
  ],
};

/**
 * The account gains a list of screen sizes, and a layout gains a place to say
 * which one it is for ("Give the account a list of screen sizes, before
 * anything reads it", issue 262).
 *
 * **The expand half, and nothing else.** No command writes either, and nothing
 * drawn on screen reads them, so every account ends this change with an empty
 * list and every layout keeping NULL. That is what lets "Draw a dashboard
 * against the screen sizes its account has" (issue 263) be a change of
 * behaviour rather than of shape, and the contract half a release later again
 * drop the `name`, `folded_name` and `screen_width` a layout no longer needs.
 *
 * **`screen_size_id` is nullable and carries no CHECK.** Nullable because
 * every layout that exists predates it and nothing backfills one - which size
 * an old layout was for is a question "Draw a dashboard against the screen sizes its account has" (issue 263) answers by not
 * drawing it. No
 * CHECK because the foreign key is the constraint that matters and a width
 * bound belongs on the size, not on the pointer to it.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Interrupted partway.** It cannot be. A change's statements and the record
 *   that they ran commit in one `transactionSync` (store.ts), so the table, the
 *   column and the indexes arrive together or not at all.
 * - **Run again.** Only an unfinished change runs again, and an unfinished one
 *   left neither the table nor the column - which is why neither needs `IF NOT
 *   EXISTS`, and why a re-run over a store that somehow had them would fail
 *   loudly rather than quietly agreeing.
 * - **Rows the new rules reject.** None, and none is possible: the table is new
 *   and the column is nullable, so every row that was legal stays legal.
 * - **What each environment does.** The same thing: an account applies its
 *   outstanding changes inside the first request that opens it, on a laptop, in
 *   staging and in production alike. `seed.sql` creates no layouts and no sizes.
 * - **The windows it can be interrupted in.** None that matter. The column set
 *   only grows, so every deployed release - before this and after it - reads a
 *   subset of the columns present, and a release promoted back over it reads
 *   the store it always did.
 */
const SCREEN_SIZES: Change = {
  name: '0019-screen-sizes',
  statements: [
    {
      // The numbers are written out rather than interpolated from the shared
      // constants, for the reason `0005-panels` gives: a change that has
      // shipped may never be edited, so a constant that later moves would
      // rewrite this statement for the accounts that have not applied it yet.
      sql: `CREATE TABLE \`screen_sizes\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`name\` text NOT NULL,
	\`folded_name\` text NOT NULL,
	\`width\` integer NOT NULL,
	\`created_at\` text NOT NULL,
	CONSTRAINT "screen_sizes_width_is_a_width" CHECK(width BETWEEN 1 AND 100000),
	CONSTRAINT "screen_sizes_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10)))
) STRICT`,
    },
    {
      sql: 'CREATE UNIQUE INDEX `screen_sizes_folded_name` ON `screen_sizes` (`tenant_id`,`folded_name`)',
    },
    {
      // The action spelled out, like every other foreign key here: SQLite's
      // default is NO ACTION, which is not what `schema.ts` declares, and
      // nothing in the constraints test compares the two - it reads the target
      // table and not the action.
      sql: 'ALTER TABLE `layouts` ADD COLUMN `screen_size_id` text REFERENCES `screen_sizes`(`id`) ON UPDATE no action ON DELETE restrict',
    },
  ],
};

/**
 * A layout's own `name`, `folded_name` and `screen_width` come off, and
 * `screen_size_id` stops being nullable - the contract half of "Draw a
 * dashboard against the screen sizes its account has" (issue 263), promised in
 * `SCREEN_SIZES` above and built once nothing reads them any more ("Take the
 * width and the name off a layout, now that its size carries them", issue 264).
 *
 * **`layouts` is dropped and rebuilt rather than altered**, and that is forced
 * rather than chosen: SQLite refuses `DROP COLUMN` for a column named in a
 * CHECK, and `screen_width` is in one, so the only way to remove it is to build
 * the table again - and a Durable Object's SQLite refuses to drop a table that
 * rows elsewhere still point at under RESTRICT, `PRAGMA foreign_keys = OFF`
 * accepted and ignored.
 *
 * **`layout_rows` and `panel_placements` are copied out before either is
 * touched, and refilled once `layouts` exists again** - deployed data is real
 * (CLAUDE.md), and a plain empty-then-rebuild would take every arrangement
 * with it rather than only the ones the new rule actually rejects, which is
 * the shape of the incident behind pull request 69. Neither table's own
 * columns change, so the copy is a bare snapshot; the refill excludes only the
 * rows naming a Layout that did not survive the rebuild.
 *
 * The failure-mode questions the `scoping` skill asks of a change that cannot
 * put state back:
 *
 * - **Interrupted partway.** It cannot be, and it matters more here than in any
 *   change so far: mid-change a table exists under two names, or not at all.
 *   A change's statements and the record that they ran commit in one
 *   `transactionSync` (store.ts).
 * - **Run again.** Only an unfinished change re-runs, and an unfinished one
 *   left nothing behind - including any scratch table, which is why none needs
 *   `IF NOT EXISTS`.
 * - **Rows the new rule rejects.** A Layout with `screen_size_id IS NULL` -
 *   written by an older Worker during the previous release's deploy window,
 *   and every row that predates it - is not carried into the rebuilt table,
 *   and its rows and placements are excluded from the refill with it. Every
 *   Layout that already names a real screen size, and everything it arranges,
 *   survives untouched. **Counted over production before promoting rather
 *   than assumed** - that is the question pull request 69 got wrong.
 * - **What is actually in each environment.** The same conversion on first
 *   open. `seed.sql` creates no Layouts.
 * - **The windows it can be interrupted in.** *Before it runs*: every deployed
 *   release reads a subset of the columns present. *After it runs, with a
 *   release older than "Draw a dashboard against the screen sizes its account
 *   has" promoted back*: that code's `listLayoutsInWorkspace` selects `name`
 *   and every Workspace read fails. **The rollback floor is that issue** -
 *   going back past it needs a restore, not a promotion.
 * - **A backup taken before this.** Restored intact: `restore.ts` replays the
 *   changes the backup recorded, so the tables come back in their old shape and
 *   the store applies this one the next time it is opened.
 */
const DROP_LAYOUT_NAME_AND_WIDTH: Change = {
  name: '0020-drop-layout-name-and-width',
  statements: [
    // A bare snapshot of each, taken before either is touched - neither
    // table's own columns change, so what comes back out is exactly what went
    // in, minus what the WHERE below excludes.
    { sql: 'CREATE TABLE `panel_placements_scratch` AS SELECT * FROM `panel_placements`' },
    { sql: 'CREATE TABLE `layout_rows_scratch` AS SELECT * FROM `layout_rows`' },
    // Emptied, which is what lets `layouts` be dropped under RESTRICT - see
    // the class comment. Refilled from the scratch copies once it exists
    // again, below.
    { sql: 'DELETE FROM `panel_placements`' },
    { sql: 'DELETE FROM `layout_rows`' },
    {
      sql: `CREATE TABLE \`layouts_new\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`tenant_id\` text NOT NULL,
	\`dashboard_id\` text NOT NULL,
	\`screen_size_id\` text NOT NULL,
	\`created_at\` text NOT NULL,
	FOREIGN KEY (\`dashboard_id\`) REFERENCES \`dashboards\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (\`screen_size_id\`) REFERENCES \`screen_sizes\`(\`id\`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "layouts_created_at_is_timestamp" CHECK(created_at IS NULL OR (datetime(created_at) IS NOT NULL AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z' AND length(created_at) >= 20 AND date(created_at) = substr(created_at, 1, 10)))
) STRICT`,
    },
    {
      // Only a Layout the new rule can actually represent - see "Rows the new
      // rule rejects" above.
      sql: `INSERT INTO layouts_new (id, tenant_id, dashboard_id, screen_size_id, created_at)
            SELECT id, tenant_id, dashboard_id, screen_size_id, created_at
            FROM layouts
            WHERE screen_size_id IS NOT NULL`,
    },
    { sql: 'DROP TABLE `layouts`' },
    { sql: 'ALTER TABLE `layouts_new` RENAME TO `layouts`' },
    {
      sql: 'CREATE INDEX `layouts_tenant_dashboard` ON `layouts` (`tenant_id`,`dashboard_id`)',
    },
    {
      // Excludes only a row naming a Layout that did not survive the rebuild
      // above - every other row comes back exactly as it went out.
      sql: `INSERT INTO panel_placements
            SELECT * FROM panel_placements_scratch
            WHERE layout_id IN (SELECT id FROM layouts)`,
    },
    {
      sql: `INSERT INTO layout_rows
            SELECT * FROM layout_rows_scratch
            WHERE layout_id IN (SELECT id FROM layouts)`,
    },
    { sql: 'DROP TABLE `panel_placements_scratch`' },
    { sql: 'DROP TABLE `layout_rows_scratch`' },
  ],
};

/** The workspace an account nobody has opened is given, its dashboard, and its panel. */
const FIRST_WORKSPACE_ID = 'ws-1';
const FIRST_DASHBOARD_ID = `${FIRST_WORKSPACE_ID}-dashboard-1`;
/**
 * A literal rather than a derived id, unlike the two above, because five
 * commands take a `panelId` as a uuid: a derived one would leave this panel
 * unable to be renamed, deleted or filed into. The same literal in every
 * account is no more a collision than `ws-1` is - each account is its own store.
 */
const FIRST_PANEL_ID = '01920000-0000-7000-8000-000000000001';

/**
 * What an account nobody has opened starts with: one workspace, its dashboard,
 * and that dashboard's panel, all three wearing the numbered names that are how
 * the app marks what it handed you and nobody has named yet.
 *
 * **It replaces `0002-starting-workspaces`**, which gave every account Work,
 * Atlas Copco and Personal - a development fixture that reached users, one of
 * them a stranger's customer, and three names most people would have to delete
 * before they could start. That entry's own comment said it was waiting for an
 * onboarding flow to replace it; this is that replacement.
 *
 * **Removed from the list rather than edited in place.** An account that
 * already ran it keeps its three workspaces and is never revisited, which is
 * the intent: what somebody already has is theirs. Editing `0002` would not
 * have worked anyway - it runs before `0003-dashboards` and `0005-panels`
 * create their tables, so it has nowhere to put the two rows below.
 *
 * **Last in the list, and guarded, because it is not really a schema change.**
 * Every account that is ever opened runs it once, so the guard is what decides
 * whether it does anything: a store with a workspace already - the three, or
 * any made since - gets nothing at all, and only one with none gets the set.
 * **Deleted ones count**, because they are tombstones rather than gone: an
 * account that deleted every workspace is offered the screen that makes one
 * (pages/FirstWorkspacePage.tsx) rather than being handed another.
 *
 * **Each statement is guarded on the row it would write**, not merely on its
 * parent existing. Guarding the dashboard on "the workspace is there" was
 * written first and is wrong in one real case: a *restored* account replays the
 * changes its backup recorded and then takes this one, holding both `ws-1` and
 * its dashboard already - so the insert collided on the dashboards index and
 * left the account not up to date. Found by
 * tests/integration/accounts/restore.test.ts rather than by reading.
 *
 * Its failure modes, per the scoping skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): these are inserts, into a store that holds no workspaces.
 * - **If it stops halfway:** it cannot. A change's statements and the record
 *   that they ran commit in one `transactionSync` (store.ts), so a failure
 *   leaves nothing of itself behind and it is retried whole.
 * - **The second time it runs:** it does not, having been recorded. Idempotent
 *   regardless - every insert is guarded on the row it would duplicate.
 * - **Rows that already break the new rule:** an account holding workspaces,
 *   which is every account that existed before this. They are skipped, never
 *   refused and never dropped: this is bootstrap data for a store with none,
 *   not a rule being enforced on rows that already exist.
 * - **What is in each environment:** only accounts nobody has opened change,
 *   and no row anywhere is rewritten.
 */
function firstWorkspace(accountId: string): Change {
  return {
    name: '0015-first-workspace',
    statements: [
      {
        // The tint, bar, ground and header of the palette's first theme
        // (`WORKSPACE_THEMES`), written out rather than left to the column
        // defaults, so the workspace wears a set that belongs together.
        // **The names are bound, not written into the statement.** They are
        // compile-time constants rather than anything a person types, so this
        // is not about injection - it is that a name with an apostrophe in it
        // would reshape the SQL, and nothing about editing a name should make
        // somebody think about quoting.
        sql: `INSERT INTO workspaces (id, tenant_id, name, folded_name, color, bar, ground, header, position, created_at)
                SELECT '${FIRST_WORKSPACE_ID}', ?, ?, ?, '#6f62b5', '#211d37', '#edebf7', '#18152b', 0, '2026-09-07T00:00:00.000Z'
                WHERE NOT EXISTS (SELECT 1 FROM workspaces WHERE tenant_id = ?)`,
        params: [accountId, FIRST_WORKSPACE_NAME, foldName(FIRST_WORKSPACE_NAME), accountId],
      },
      {
        // Its id is the workspace's own plus a suffix, which is what
        // `firstDashboardId` in packages/shared/src/domain/starting.ts does - the same rule in
        // both places, so a workspace's first dashboard has one id whether this
        // made it or `create_workspace` did.
        sql: `INSERT INTO dashboards (id, tenant_id, workspace_id, name, folded_name, created_at)
                SELECT '${FIRST_DASHBOARD_ID}', ?, '${FIRST_WORKSPACE_ID}', ?, ?, '2026-09-07T00:00:00.000Z'
                WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = '${FIRST_WORKSPACE_ID}' AND tenant_id = ?)
                  AND NOT EXISTS (SELECT 1 FROM dashboards WHERE id = '${FIRST_DASHBOARD_ID}' AND tenant_id = ?)`,
        params: [
          accountId,
          FIRST_DASHBOARD_NAME,
          foldName(FIRST_DASHBOARD_NAME),
          accountId,
          accountId,
        ],
      },
      {
        sql: `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, created_at)
                SELECT '${FIRST_PANEL_ID}', ?, '${FIRST_DASHBOARD_ID}', ?, ?, '2026-09-07T00:00:00.000Z'
                WHERE EXISTS (SELECT 1 FROM dashboards WHERE id = '${FIRST_DASHBOARD_ID}' AND tenant_id = ?)
                  AND NOT EXISTS (SELECT 1 FROM panels WHERE id = '${FIRST_PANEL_ID}' AND tenant_id = ?)`,
        params: [accountId, FIRST_PANEL_NAME, foldName(FIRST_PANEL_NAME), accountId, accountId],
      },
    ],
  };
}

/**
 * What an account nobody has used arrives with to explain Cockpit ("Give a new
 * account a Getting started panel and an Inbox item that explain Cockpit",
 * issue 769): a Panel called *Getting started* on *Dashboard 1*, before
 * *Panel 1*, holding the steps of getting-started-data.ts as open Tasks in
 * order, and one Task in the Inbox. The words are in that file. Since
 * `0145-guides-settled-for-existing`, an account made later holds the guide
 * only inside its first bring-up, marked deleted before anybody sees it.
 *
 * **Guarded on the account being exactly as `0015-first-workspace` made it**:
 * the store's only Workspace, Dashboard and Panel are *Workspace 1*,
 * *Dashboard 1* and *Panel 1* under their own ids and names and none deleted,
 * it holds no Item at all - a dismissed one included - and no action has ever
 * been recorded (`commands`), so a Panel renamed and renamed back still counts
 * as used. Anything else, however small, is somebody's account and gets
 * nothing. Counted over every row rather than this account's alone, so a store
 * holding anything unexpected is left alone too. **The guest account is skipped
 * by name**, as `guestDemoSeed` decides by it: it applies this with no
 * statements, so its demonstration is exactly as before.
 *
 * **Only the Panel's statement asks that question.** It cannot be asked again
 * once the Panel is in - the store then holds two Panels - so every Item and
 * filing after it is guarded on the guide's own Panel existing instead, the
 * way `guestDemoSeed` guards a row on the one it hangs off. That Panel's id is
 * fresh, so it exists only if this run wrote it, and the guide lands whole or
 * not at all.
 *
 * **Fresh random ids**, uuids of the kind every Panel and Item command takes,
 * so the guide can be renamed, ticked off, filed and deleted like anything
 * else. Built afresh each time the list is, which is harmless: only the run
 * that applies this change writes them, and nothing refers to them afterwards.
 *
 * **Placed before *Panel 1* by being dated a second before it.** A Dashboard
 * nobody has arranged draws its Panels in the order they were made, a phone
 * included (`stackedOnPhone`, apps/web/src/panels/arrangement.ts), so the date
 * is what puts *Getting started* first on every screen; writing a Layout would
 * have done it on a desk alone. *Panel 1*'s own row is untouched.
 *
 * **Written as Items, never through capture**: no captured message, so nothing
 * proposes a title, a description or a Panel for them, and nothing appears
 * under *What Cockpit changed*.
 *
 * Its failure modes, per the scoping skill:
 *
 * - **Nothing is deleted, re-seeded, wiped or restored** (CLAUDE.md, "Deployed
 *   data is real"): inserts only, into accounts nobody has used.
 * - **If it stops halfway:** it cannot. A change's statements and the record
 *   that they ran commit in one `transactionSync` (store.ts), so a failure
 *   leaves no Panel and no Task, and the whole change is retried.
 * - **The second time it runs:** it does not, having been recorded. A retry
 *   after a failure starts from an untouched account.
 * - **Rows that already break the new rule:** every account anybody has used,
 *   skipped and never changed - this is bootstrap data, not a rule.
 * - **What is in each environment:** staging and production hold used
 *   accounts, all skipped; only an account nobody has used changes, an
 *   account opened before this release and never used among them.
 * - **A backup restored:** its replay writes a guide only to empty it with
 *   every other row, so the account ends with the guide the backup held, or -
 *   from a backup taken before this change - gets one from the bring-up-to-date
 *   that follows, if its rows are untouched.
 * - **The windows it can be interrupted in.** *Between the first workspace's
 *   change and this one*: an account is not served until every change has
 *   run. *After it, with the previous release promoted back*: the guide is an
 *   ordinary Panel and ordinary Items that release reads.
 */
function gettingStarted(accountId: string): Change {
  const name = '0056-getting-started';
  if (accountId === GUEST_ACCOUNT_NAME) return { name, statements: [] };

  const panelId = crypto.randomUUID();
  // **Dated an hour back, not now.** A change to an Item is applied only when
  // the browser's clock says it is newer than the Item (`isStale`,
  // domain/items.ts), so a guide dated by the server's clock would silently
  // refuse the first ticks of a browser running behind it. An hour is far past
  // ordinary drift and still under the day an Item's row starts showing how
  // long it has waited (`waitedSince`, apps/web/src/waited.ts).
  const now = new Date(Date.now() - GUIDE_DATED_BEFORE_MS).toISOString();
  const taskType = taskTypeId(accountId);
  const statements: Statement[] = [
    {
      sql: `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, created_at)
              SELECT ?, ?, '${FIRST_DASHBOARD_ID}', ?, ?, '2026-09-06T23:59:59.000Z'
              WHERE (SELECT count(*) FROM workspaces) = 1
                AND EXISTS (SELECT 1 FROM workspaces
                            WHERE id = '${FIRST_WORKSPACE_ID}' AND tenant_id = ? AND name = ?
                              AND deleted_at IS NULL)
                AND (SELECT count(*) FROM dashboards) = 1
                AND EXISTS (SELECT 1 FROM dashboards
                            WHERE id = '${FIRST_DASHBOARD_ID}' AND tenant_id = ?
                              AND workspace_id = '${FIRST_WORKSPACE_ID}' AND name = ?
                              AND deleted_at IS NULL)
                AND (SELECT count(*) FROM panels) = 1
                AND EXISTS (SELECT 1 FROM panels
                            WHERE id = '${FIRST_PANEL_ID}' AND tenant_id = ?
                              AND dashboard_id = '${FIRST_DASHBOARD_ID}' AND name = ?
                              AND deleted_at IS NULL)
                AND NOT EXISTS (SELECT 1 FROM items)
                AND NOT EXISTS (SELECT 1 FROM commands)`,
      params: [
        panelId,
        accountId,
        GETTING_STARTED_PANEL_NAME,
        foldName(GETTING_STARTED_PANEL_NAME),
        accountId,
        FIRST_WORKSPACE_NAME,
        accountId,
        FIRST_DASHBOARD_NAME,
        accountId,
        FIRST_PANEL_NAME,
      ],
    },
  ];

  const writeTask = (task: GuideTask): string => {
    const itemId = crypto.randomUUID();
    statements.push({
      sql: `INSERT INTO items (id, tenant_id, workspace_id, workspace_decided, captured_message, source,
                               title, description, type_id, status, created_at, updated_at)
              SELECT ?, ?, '${FIRST_WORKSPACE_ID}', 1, NULL, 'internal', ?, ?, ?, ?, ?, ?
              WHERE EXISTS (SELECT 1 FROM panels WHERE id = ? AND tenant_id = ?)`,
      params: [
        itemId,
        accountId,
        task.title,
        task.description,
        taskType,
        DEAD_STATUS_VALUE,
        now,
        now,
        panelId,
        accountId,
      ],
    });
    return itemId;
  };

  GETTING_STARTED_TASKS.forEach((task, position) => {
    const itemId = writeTask(task);
    statements.push({
      sql: `INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at)
              SELECT ?, ?, ?, ?, ?
              WHERE EXISTS (SELECT 1 FROM items WHERE id = ? AND tenant_id = ?)`,
      params: [accountId, panelId, itemId, position, now, itemId, accountId],
    });
  });
  writeTask(INBOX_TASK);

  return { name, statements };
}

/** How long before it is written the guide is dated, for the reason `gettingStarted` gives. */
const GUIDE_DATED_BEFORE_MS = 60 * 60 * 1000;

/**
 * Who counts as new, decided once ("Getting started: nothing remembers which
 * tours an account has finished…", issue 2190), here rather than by editing
 * `0056`, since a shipped change is never edited. An
 * account nobody has used has the written guide of `0056-getting-started`
 * marked deleted, its Panel and Tasks and the Inbox Task, the way deleting
 * them by hand marks them, and gets no row in `account_guides`, so the tour
 * starts there. Every other account gets a *core, existing* row, so nothing
 * starts, and keeps its guide, used or not. **The guest account is skipped by
 * name**, as `gettingStarted` skips it: it applies this with no statements, so
 * its demonstration is exactly as before. An account made after this release
 * applies `0056` and then this, in one bring-up, so it holds the guide only
 * inside those transactions, where nobody sees it.
 *
 * **Unused means both**: no action ever recorded (`commands` is empty, and
 * every change a person makes, connecting a source included, records one), and
 * the guide exactly as some release seeded it: one live *Getting started*
 * Panel on *Dashboard 1* dated as `0056` dates it beside *Panel 1* and no other
 * Panel; its nine Tasks filed there in order and nowhere else, and one Task in
 * the Inbox, each open, never deleted, never captured, worded as that release
 * wrote it (`GETTING_STARTED_TASKS` and `INBOX_TASK`, or an earlier wording in
 * `EARLIER_STEPS` and `EARLIER_INBOX_TASKS`), and no other Item. Counted over
 * every row rather than this account's alone, as `0056` counts, so a store
 * holding anything unexpected is read as used.
 *
 * **Decided by the first statement, read by the rest.** The first writes the
 * *existing* row unless the account is unused; the two after it mark the guide
 * deleted only where that row is absent, since the question cannot be asked
 * again once a Task is marked. The Tasks go before their Panel, which is how
 * they are found.
 *
 * **Dated an hour back**, for the reason `gettingStarted` gives: a Task put
 * back by a browser whose clock runs behind would otherwise be refused as
 * older than the deletion.
 *
 * Its failure modes, per the `engineering-plan` skill:
 *
 * - **If it stops halfway:** it cannot. Its statements and the record that it
 *   ran commit in one transaction, so a failure leaves the guide as it was and
 *   no row written, and the whole change runs again on the next open.
 * - **The second time it runs:** it does not, having been recorded; a retry
 *   after a failure starts from the account as it was.
 * - **Rows that already break the rule:** an account whose guide was renamed,
 *   ticked, filed or deleted, or that recorded any command, is used: it gets
 *   the *existing* row and its guide is never touched. An untouched account
 *   whose seeded rows do not match what the seed wrote exactly is treated as
 *   used too, rather than having part of a guide marked deleted.
 * - **What is in each environment:** staging and production hold used
 *   accounts, all left with their guides; only accounts opened and never used
 *   change, and only by marking rows deleted. Run
 *   `pnpm backup:export --env production` before it reaches production.
 * - **Where it can be interrupted:** before its transaction (nothing changed,
 *   retried on the next open) and inside it (rolled back whole); nothing runs
 *   outside it, and the store applies changes before answering anything.
 */
function guidesSettledForExisting(accountId: string): Change {
  const name = '0145-guides-settled-for-existing';
  if (accountId === GUEST_ACCOUNT_NAME) return { name, statements: [] };

  const now = new Date(Date.now() - GUIDE_DATED_BEFORE_MS).toISOString();
  const taskType = taskTypeId(accountId);

  // Every wording ever seeded, by where it stood: a step's place on the Panel, or -1 for the Inbox Task.
  const wordings: { position: number; title: string; description: string }[] = [
    ...GETTING_STARTED_TASKS.map((task, position) => ({ position, ...task })),
    ...EARLIER_STEPS,
    ...[INBOX_TASK, ...EARLIER_INBOX_TASKS].map((task) => ({ position: -1, ...task })),
  ];
  const seeded = {
    sql: `WITH seeded(position, title, description) AS (VALUES ${wordings
      .map((wording) => `(${wording.position}, ?, ?)`)
      .join(', ')})`,
    params: wordings.flatMap((wording) => [wording.title, wording.description]),
  };
  // The guide's Panel, as `0056` wrote it, on `panels` aliased `alias`.
  const guidePanel = (alias: string) => ({
    sql: `${alias}.tenant_id = ? AND ${alias}.dashboard_id = '${FIRST_DASHBOARD_ID}' AND ${alias}.name = ?
          AND ${alias}.folded_name = ? AND ${alias}.created_at = '2026-09-06T23:59:59.000Z' AND ${alias}.deleted_at IS NULL`,
    params: [accountId, GETTING_STARTED_PANEL_NAME, foldName(GETTING_STARTED_PANEL_NAME)],
  });
  // One of the guide's Tasks as `0056` wrote it, on `items` aliased `alias`, its words left to `seeded`.
  const guideTask = (alias: string) => ({
    sql: `${alias}.tenant_id = ? AND ${alias}.workspace_id = '${FIRST_WORKSPACE_ID}' AND ${alias}.workspace_decided = 1
          AND ${alias}.captured_message IS NULL AND ${alias}.source = 'internal' AND ${alias}.source_connector IS NULL
          AND ${alias}.type_id = ? AND ${alias}.completed_at IS NULL AND ${alias}.deleted_at IS NULL`,
    params: [accountId, taskType],
  });
  const panel = guidePanel('p');
  const filed = guideTask('i');
  const inInbox = guideTask('i');
  const unused = {
    sql: `NOT EXISTS (SELECT 1 FROM commands)
          AND (SELECT count(*) FROM panels) = 2
          AND (SELECT count(*) FROM panels p WHERE ${panel.sql}) = 1
          AND (SELECT count(*) FROM items) = ${GETTING_STARTED_TASKS.length + 1}
          AND (SELECT count(*) FROM panel_items) = ${GETTING_STARTED_TASKS.length}
          AND (SELECT count(DISTINCT pi.position) FROM panel_items pi
                 JOIN panels p ON p.id = pi.panel_id AND ${panel.sql}
                 JOIN items i ON i.id = pi.item_id AND ${filed.sql}
                 JOIN seeded s ON s.position = pi.position AND s.title = i.title AND s.description = i.description
              ) = ${GETTING_STARTED_TASKS.length}
          AND (SELECT count(*) FROM items i
                 JOIN seeded s ON s.position = -1 AND s.title = i.title AND s.description = i.description
                WHERE ${inInbox.sql} AND NOT EXISTS (SELECT 1 FROM panel_items pi WHERE pi.item_id = i.id)) = 1`,
    params: [...panel.params, ...panel.params, ...filed.params, ...inInbox.params],
  };
  const noRowYet = `NOT EXISTS (SELECT 1 FROM account_guides WHERE tenant_id = ? AND name = '${CORE_GUIDE}')`;
  const markedPanel = guidePanel('p');
  const markedTask = guideTask('i');

  return {
    name,
    // 1 where the account is read as unused and its guide is marked deleted, so a deploy's log says how many were.
    // Every account made after the release logs it too, having been given the guide inside its own bring-up.
    reports: {
      message: 'marked the written Getting started guide deleted in an account nobody has used, so the tour starts there',
      counts: {
        guideMarkedDeleted: {
          sql: `${seeded.sql} SELECT CASE WHEN (${unused.sql}) THEN 1 ELSE 0 END AS n`,
          params: [...seeded.params, ...unused.params],
        },
      },
    },
    statements: [
      {
        sql: `${seeded.sql}
              INSERT INTO account_guides (tenant_id, name, settled_at, how)
              SELECT ?, '${CORE_GUIDE}', ?, 'existing' WHERE NOT (${unused.sql})`,
        params: [...seeded.params, accountId, now, ...unused.params],
      },
      {
        // The Tasks: the nine on the guide's Panel and the one Task in the Inbox, which is then every Item there is.
        sql: `UPDATE items SET deleted_at = ?, updated_at = ?
               WHERE tenant_id = ? AND deleted_at IS NULL AND ${noRowYet}
                 AND (id IN (SELECT pi.item_id FROM panel_items pi JOIN panels p ON p.id = pi.panel_id AND ${markedPanel.sql})
                      OR id IN (SELECT i.id FROM items i
                                 WHERE ${markedTask.sql} AND NOT EXISTS (SELECT 1 FROM panel_items pi WHERE pi.item_id = i.id)))`,
        params: [now, now, accountId, accountId, ...markedPanel.params, ...markedTask.params],
      },
      {
        sql: `UPDATE panels SET deleted_at = ?
               WHERE id IN (SELECT p.id FROM panels p WHERE ${markedPanel.sql}) AND ${noRowYet}`,
        params: [now, ...markedPanel.params, accountId],
      },
    ],
  };
}

/**
 * A new account starts with no Panel at all, and the core tour has the person
 * make the first one ("Getting started: a new account opens on an empty Panel 1
 * it did not make…", issue 2206). Here rather than by editing `0015`, since a
 * shipped change is never edited: an account made after this release applies
 * `0015` and then this in one bring-up, so it holds *Panel 1* only inside it,
 * and an account opened before and never used loses it on its next open.
 *
 * **Marks `0015`'s *Panel 1* deleted where all four hold**: no action ever
 * recorded (`commands` is empty, as `0145` reads it), no *core* row in
 * `account_guides` (so `0145` read the account as unused too, and took its
 * written guide, which names *Panel 1*), the Panel still called *Panel 1*, and
 * nothing ever filed on it (no `panel_items` row, a dismissed Item's included). Only that one row, found by its literal id on *Workspace
 * 1*'s *Dashboard 1*, so a *Panel 1* that `create_workspace` or `add_dashboard`
 * gave a later Workspace or Dashboard is never considered; those are commands
 * anyway. **The guest account is skipped by name**, as `0145` skips it.
 *
 * **Logs one line per account whose *Panel 1* is still there**: 1 under
 * `panelOneMarkedDeleted` where it went, or 1 under each reason it was kept, so
 * a deploy's log counts both. An account with no live *Panel 1* logs nothing.
 * Every account made after the release logs `panelOneMarkedDeleted` too, having
 * been given *Panel 1* inside its own bring-up, as `0145` logs for its guide.
 *
 * Its failure modes, per the `engineering-plan` skill:
 *
 * - **If it stops halfway:** it cannot. One guarded write on one row, and the
 *   record that it ran, commit in one transaction.
 * - **The second time it runs:** it does not, having been recorded; a retry
 *   after a failed open finds the same answer, since a failed open records no
 *   command.
 * - **Rows that already break the rule:** a *Panel 1* renamed, filed on, or in
 *   an account that recorded any command or settled its core guide is kept,
 *   and the log says which.
 * - **What is in each environment:** staging and production hold used
 *   accounts, all kept; only accounts nobody has used change, and only by
 *   marking one row deleted. Run `pnpm backup:export --env production` before
 *   it reaches production.
 * - **Where it can be interrupted:** before its transaction (nothing changed)
 *   and inside it (rolled back whole); the store applies changes before it
 *   serves the request that opened it, so no command lands in between, and a
 *   tab still drawing *Panel 1* has a filing onto it refused like any filing
 *   onto a deleted Panel.
 * - **If the previous release is promoted back:** nothing puts *Panel 1* back.
 *   Its tour has no second-Panel step, so a new account part-way through it
 *   is asked at *One thing, two places* to pick a *Panel 1* it does not hold,
 *   and leaves by *Skip tour*.
 */
function firstPanelGoneWhereUnused(accountId: string): Change {
  const name = '0146-first-panel-gone-where-unused';
  if (accountId === GUEST_ACCOUNT_NAME) return { name, statements: [] };

  const live = `EXISTS (SELECT 1 FROM panels WHERE id = '${FIRST_PANEL_ID}' AND tenant_id = ?
                         AND dashboard_id = '${FIRST_DASHBOARD_ID}' AND deleted_at IS NULL)`;
  const commandRecorded = 'EXISTS (SELECT 1 FROM commands)';
  const renamed = `EXISTS (SELECT 1 FROM panels WHERE id = '${FIRST_PANEL_ID}' AND name <> ?)`;
  const filedOn = `EXISTS (SELECT 1 FROM panel_items WHERE panel_id = '${FIRST_PANEL_ID}')`;
  // `0145`'s own verdict: any core row means it read the account as used, and kept its written guide, which names Panel 1.
  const guideSettled = `EXISTS (SELECT 1 FROM account_guides WHERE name = '${CORE_GUIDE}')`;
  const answer = (condition: string, params: unknown[]): Statement => ({
    sql: `SELECT CASE WHEN ${live} AND ${condition} THEN 1 ELSE 0 END AS n`,
    params: [accountId, ...params],
  });

  return {
    name,
    reports: {
      message: 'marked Panel 1 deleted in an account nobody has used, or kept it for the reason counted',
      counts: {
        panelOneMarkedDeleted: answer(`NOT ${commandRecorded} AND NOT ${guideSettled} AND NOT ${renamed} AND NOT ${filedOn}`, [FIRST_PANEL_NAME]),
        keptCommandRecorded: answer(commandRecorded, []),
        keptGuideSettled: answer(guideSettled, []),
        keptRenamed: answer(renamed, [FIRST_PANEL_NAME]),
        keptFiledOn: answer(filedOn, []),
      },
    },
    statements: [
      {
        sql: `UPDATE panels SET deleted_at = ?
               WHERE id = '${FIRST_PANEL_ID}' AND tenant_id = ? AND dashboard_id = '${FIRST_DASHBOARD_ID}'
                 AND deleted_at IS NULL AND name = ? AND NOT ${commandRecorded} AND NOT ${guideSettled} AND NOT ${filedOn}`,
        params: [new Date().toISOString(), accountId, FIRST_PANEL_NAME],
      },
    ],
  };
}

/**
 * An Item's own schedule ("Recurring items: there is no way to make an Item
 * repeat from the Item itself", issue 2234): `items.repeat_frequency`,
 * `repeat_anchor_on` and `repeat_time_zone`; `schema.ts` says what each
 * carries. Expand only.
 *
 * - **Nothing is deleted, re-seeded, wiped or restored**: three `ADD COLUMN`s,
 *   each nullable with no default, and no statement that reads or writes a row.
 *   Every Item reads as not repeating, which is what each did. The recurring
 *   items made in the Recurring items window are carried onto their Items by a
 *   later change, not this one.
 * - **Rows the new rules reject:** none; every row holds NULL.
 * - **If it stops halfway, or runs twice:** the statements and the record that
 *   they ran commit in one transaction, so a failure leaves no column and the
 *   change is retried whole; once recorded it never runs again.
 * - **Each environment:** staging and production keep every Item as it is.
 * - **Rolled back after it has run:** an older release never names the columns,
 *   so a schedule set is not read, no next Item is made for it, and the Items
 *   already made stay as ordinary Items; the columns wait for the release to
 *   return.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so this one applies the next time the account is opened.
 */
const ITEM_REPEAT: Change = {
  name: '0147-item-repeat',
  statements: [
    { sql: 'ALTER TABLE `items` ADD COLUMN `repeat_frequency` text' },
    { sql: 'ALTER TABLE `items` ADD COLUMN `repeat_anchor_on` text' },
    { sql: 'ALTER TABLE `items` ADD COLUMN `repeat_time_zone` text' },
  ],
};

/**
 * Each recurring item made in the Recurring items window becomes a schedule on
 * its open Item ("Recurring items: ones made in the Recurring items window do
 * not follow the new chip: carry each onto its open Item, and remove the
 * window, its commands and the daily bring-back", issue 2236). Expand only.
 *
 * For each running recurring item (a `series` row with no `stopped_at`) that
 * has an open copy (an Item naming it by `series_id`, neither finished nor
 * dismissed, in a Workspace still there or in every Inbox, as the old alarm
 * judged a copy open), that Item gets the schedule: `repeat_frequency` from its
 * `frequency`, `repeat_time_zone` from its `time_zone`, and as
 * `repeat_anchor_on` the Item's own due date, or the recurring item's
 * `next_on` where the Item has no due date. Where a recurring item has more
 * than one open copy, only the latest made gets it, so finishing makes one next
 * Item and never two. **It writes those three columns on Items that hold no
 * schedule, and nothing else**: not `updated_at`, not a `series`,
 * `series_panels` or `series_id` value. The old rows stay exactly as they
 * were, for an older release to read.
 *
 * Its failure modes, from the issue:
 *
 * - **Stops halfway:** the change is one transaction with its own record, so
 *   every recurring item of the account is carried over or none is, and an
 *   unrecorded change runs again at the next opening.
 * - **Runs twice:** it sets a schedule only on an Item that has none and writes
 *   nothing else, so a second run finds nothing to do.
 * - **Rows that break the rule:** a running recurring item with no open copy,
 *   or with a frequency outside the five an Item can hold, is left alone,
 *   counted and logged (`leavesAlone`), never stopped or blanked, so the count
 *   says how many ended this way. A stopped one is left alone.
 * - **Each environment:** staging holds recurring items made since they
 *   shipped. Production held none on 23 Oct 2026 by the product owner's word,
 *   not checked since: before promoting, run
 *   `pnpm backup:export --env production` and count the running rows in it.
 * - **Interruption points:** before it runs, nothing reads the new columns,
 *   since the store applies its changes before any read or alarm. During, the
 *   transaction lands whole or not at all. After, the old rows are never read
 *   again.
 * - **Rolled back after it has run:** the older release reads the old rows,
 *   which are untouched, and brings copies back by its alarm again, holding
 *   back while a copy carrying `series_id` is open. Schedules made on the chip
 *   since are plain Items to it. An Item the older release makes has no
 *   schedule once the newer one is back: so a rollback past this release is a
 *   decision, not a routine promotion.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so the carry-over applies at the next opening.
 */
function recurringItemsOntoTheirItems(accountId: string): Change {
  const running = (alias: string) => `${alias}.tenant_id = ? AND ${alias}.stopped_at IS NULL`;
  // Written out rather than read from `REPEAT_FREQUENCIES`, so this change says the same thing whatever a later release adds.
  const carriedAs = (alias: string) => `${alias}.frequency IN ('daily', 'weekly', 'monthly', 'quarterly', 'yearly')`;
  // Open as the old alarm judged it: neither finished nor dismissed, and in a Workspace still there, or in every Inbox.
  // A copy left in a Workspace deleted since can no longer be finished, so it is not the one to carry the schedule.
  const open = (alias: string) =>
    `${alias}.completed_at IS NULL AND ${alias}.deleted_at IS NULL
     AND (${alias}.workspace_decided = 0
          OR EXISTS (SELECT 1 FROM workspaces w WHERE w.id = ${alias}.workspace_id AND w.tenant_id = ${alias}.tenant_id AND w.deleted_at IS NULL))`;
  // The latest made of a recurring item's open copies, as `i`: no open copy of it was made after.
  const latestOpen = `NOT EXISTS (SELECT 1 FROM items later
                                   WHERE later.series_id = i.series_id AND later.tenant_id = i.tenant_id AND ${open('later')}
                                     AND (later.created_at > i.created_at OR (later.created_at = i.created_at AND later.id > i.id)))`;
  const carried = `SELECT i.id FROM items i JOIN series s ON s.id = i.series_id AND ${running('s')} AND ${carriedAs('s')}
                    WHERE i.tenant_id = ? AND ${open('i')} AND i.repeat_frequency IS NULL AND ${latestOpen}`;
  const ofItsSeries = (column: string) => `(SELECT s.${column} FROM series s WHERE s.id = items.series_id)`;

  return {
    name: '0148-recurring-items-onto-their-items',
    leavesAlone: {
      count: {
        sql: `SELECT count(*) AS n FROM series s
               WHERE ${running('s')}
                 AND (NOT ${carriedAs('s')}
                      OR NOT EXISTS (SELECT 1 FROM items i WHERE i.series_id = s.id AND i.tenant_id = s.tenant_id AND ${open('i')}))`,
        params: [accountId],
      },
      because: 'running recurring items with no open Item, or a frequency outside the five, were left as they are, and repeat no more',
    },
    reports: {
      message: 'carried running recurring items onto their open Items as schedules',
      counts: { itemsGivenASchedule: { sql: `SELECT count(*) AS n FROM (${carried})`, params: [accountId, accountId] } },
    },
    statements: [
      {
        sql: `UPDATE items
                 SET repeat_frequency = ${ofItsSeries('frequency')},
                     repeat_anchor_on = COALESCE(due_date, ${ofItsSeries('next_on')}),
                     repeat_time_zone = ${ofItsSeries('time_zone')}
               WHERE id IN (${carried})`,
        params: [accountId, accountId],
      },
    ],
  };
}

/**
 * The account's Email to Cockpit table is dropped ("Email to Cockpit removal:
 * two address tables stay in the register and every account store after the
 * feature is gone", issue 2266), the contract half of `0098-account-email-address`.
 * Nothing has read or written it since "Email to Cockpit removal: remove it
 * all, leaving its two tables unused" (issue 2265).
 *
 * Its failure modes, from the issue:
 *
 * - **Stops halfway:** it cannot. One statement, committed with the record that
 *   it ran in the account's own transaction (store.ts), so an account has the
 *   table gone and the record, or neither, and the next open retries.
 * - **Runs twice:** it does not, having been recorded; and the drop is
 *   `IF EXISTS`, so meeting it again finishes and drops nothing further.
 * - **Rows already there:** counted from a production `pnpm backup:export`
 *   before the drop and named on the pull request: every account's table was
 *   empty. A backup keeps any row there was.
 * - **Environments:** staging and production both hold real data. The release
 *   before never names this table, so a rollback to it meets nothing missing.
 * - **Interruption points:** each account's table is dropped the first time the
 *   account is opened after the deploy; until then it sits there unread.
 * - **A backup restored from before it:** the restore replays the recorded
 *   changes, so the table comes back with its rows and this drop runs again the
 *   next time the account is opened.
 */
const DROP_ACCOUNT_EMAIL_ADDRESS: Change = {
  name: '0149-drop-account-email-address',
  statements: [{ sql: 'DROP TABLE IF EXISTS `account_email_address`' }],
};

/**
 * The contract half of `0148-recurring-items-onto-their-items` ("Recurring
 * items: the old recurring tables and the Item's link to them are stored but no
 * longer read: drop them from every account's store", issue 2237): the tables
 * `series_panels` and `series`, and `items.series_id`, which no code has read
 * or written since. Nothing on screen changes.
 *
 * **In this order** because `items.series_id` and `series_panels.series_id`
 * point at `series` under RESTRICT, so `series` can only go once nothing names
 * it. **A plain column drop, not a table rebuild**: SQLite refuses to drop a
 * column carried by an index, a key, a table-level foreign key or a CHECK, and
 * `series_id` is none of these: `0092-series` added it bare, with a REFERENCES
 * clause of its own, which goes with the column.
 *
 * - **Rows that predate it:** every `series` and `series_panels` row is deleted
 *   with its table, and every Item's `series_id` with the column. A running
 *   recurring item that `0148-recurring-items-onto-their-items` could not carry
 *   (no open Item, or a frequency outside the five) goes too, as the parent
 *   issue decided; its count is read from production's backup before
 *   promoting. Every Item keeps every other column, its schedule included.
 * - **If it stops halfway:** the three drops and the record that they ran
 *   commit in one transaction (store.ts), so an account has both tables and
 *   the column, or none of them, and an unrecorded change runs whole at the
 *   next opening.
 * - **Runs twice:** it is recorded once applied, so it does not; and each drop
 *   does nothing where its table or column is already gone (`IF EXISTS`, and
 *   `dropColumn`, which checks first).
 * - **Each environment:** staging and production drop on their next open, and
 *   the guest's nightly rebuild replays it; a laptop on its next `pnpm dev`.
 *   `pnpm backup:export --env production` runs before promoting.
 * - **Interruption points:** before it, the release already reads neither
 *   table nor the column (`placement-then.ts` places an old copy by its
 *   current filings). During, whole or not at all. After, they are gone.
 * - **Rolled back after it has run:** the rollback floor is the release before
 *   this one ("Recurring items: nothing reads or copies the old recurring link
 *   any more…", pull request 2268), which reads none of the three and stays
 *   promotable after it. A release from before that one selects the
 *   column on every Item read and fails, so going back past it takes a
 *   restore.
 * - **A backup restored from before it:** the restore replays the changes the
 *   backup recorded, so its tables and column come back with its rows, and this
 *   drop runs again as the restore brings the account up to date.
 */
const OLD_RECURRING_ITEMS_DROPPED: Change = {
  name: '0150-old-recurring-items-dropped',
  statements: [
    { sql: 'DROP TABLE IF EXISTS `series_panels`' },
    { dropColumn: { table: 'items', column: 'series_id' } },
    { sql: 'DROP TABLE IF EXISTS `series`' },
  ],
};

/**
 * The ids the demonstration's Layouts, Panels, Items and Associations carry.
 *
 * **Real uuids rather than readable strings**, for the reason `FIRST_PANEL_ID`
 * above is one: `save_layout` takes a `layoutId` as `z.uuid()`, five Panel
 * commands and every Item and Association command take
 * theirs the same way, so a seeded row with a readable id would be a row nobody
 * could rearrange, rename, file or delete. Workspaces and Dashboards are named
 * in no such schema, so those keep ids you can read in a query.
 *
 * Counted rather than random: the whole dataset has to come out the same every
 * time it is applied.
 */
const demoId = (prefix: string, nth: number) =>
  `${prefix}-0000-7000-8000-${String(nth).padStart(12, '0')}`;
const DEMO_PANEL = '0a000000';
const DEMO_ITEM = '0b000000';
const DEMO_ASSOCIATION = '0c000000';
const DEMO_LAYOUT = '0d000000';
const DEMO_CONNECTION = '0e000000';
const DEMO_RUN = '10000000';
const DEMO_STAGE_LIST = '11000000';
const DEMO_STAGE = '12000000';
const DEMO_BOX = '13000000';
const DEMO_CARD = '14000000';
const DEMO_LINK = '15000000';
const DEMO_ATTACHMENT = '17000000';

/** A readable, stable id for the things whose ids are not uuids: `Day to day` -> `day-to-day`. */
function demoSlug(name: string): string {
  return foldName(name)
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

/**
 * What the demonstration has to be true of before it can be turned into rows,
 * checked once so that a future edit to guest-seed-data.ts fails loudly instead
 * of failing the guest account.
 *
 * Every one of these is a live constraint somewhere below, and every one of
 * them takes the *whole* change with it if it is broken - the statements commit
 * in one transaction, so a single refused insert leaves the guest account
 * unopenable rather than one Panel short. A thrown error here is a red test and
 * a cold start that says what is wrong; the same mistake unchecked is a 500 to
 * whoever presses "Continue as guest".
 *
 * Exported so each refusal can be asked for directly: the data it guards is
 * correct, which leaves nothing else that could make it say no.
 */
export function checkedGuestDemo(demo: readonly SeedWorkspace[]): readonly SeedWorkspace[] {
  const wrong = (why: string): never => {
    throw new Error(`the guest demonstration data cannot be seeded: ${why}`);
  };
  const workspaceIds = new Set<string>();
  const dashboardIds = new Set<string>();
  for (const workspace of demo) {
    const slug = demoSlug(workspace.name);
    /** The links drawn so far in this Workspace, by the two Items and the kind, whichever way round. */
    const linked = new Set<string>();
    // Two names folding to one slug would be two Workspaces racing for one id:
    // the second insert is guarded on the id, so it would silently not happen.
    if (!slug) wrong(`the workspace "${workspace.name}" leaves no id behind`);
    if (workspaceIds.has(slug)) wrong(`two workspaces share the id "${slug}"`);
    workspaceIds.add(slug);
    // An Inbox Item's suggestion is a foreign key to a Panel, found by name
    // across every Dashboard of its Workspace - so the name has to find
    // exactly one, and one that takes Items.
    const filedItems = workspace.dashboards.flatMap((dashboard) =>
      dashboard.rows.flatMap((row) => row.panels.flatMap(itemsFiledOn)),
    );
    const items: (SeedItem | SeedChildItem)[] = [
      ...workspace.inbox,
      ...filedItems.flatMap((item) => [item, ...(item.inside ?? [])]),
    ];
    // "One flow per Item: existing children hold stages…" (issue 1996): a child has no stage. The type leaves `stage` off a child, so this is a
    // cast or a plain-JavaScript edit, which the rows would quietly drop rather than show.
    for (const parent of filedItems) {
      for (const child of parent.inside ?? []) {
        if ('stage' in child && child.stage !== undefined) wrong(`"${child.title}" is inside "${parent.title}", and an Item inside another has no stage`);
      }
    }
    for (const item of items) {
      checkTheItem(item, wrong);
    }
    for (const item of workspace.inbox) {
      if (item.stage !== undefined) wrong(`"${item.title}" is in the Inbox, which has no stages`);
      // Items inside an Item and a story are written for an Item filed on a Panel only.
      if (item.inside !== undefined || item.story !== undefined) {
        wrong(`"${item.title}" is in the Inbox, which holds nothing inside an Item and no story`);
      }
      if (!item.suggest) continue;
      const named = workspace.dashboards
        .flatMap((dashboard) => dashboard.rows.flatMap((row) => row.panels))
        .filter((panel) => foldName(panel.name) === foldName(item.suggest!.panel));
      if (named.length !== 1 || isFilter(named[0]!) || isWhiteboard(named[0]!)) {
        wrong(
          `"${item.title}" suggests "${item.suggest.panel}", which is not one Panel of items in "${workspace.name}"`,
        );
      }
    }
    for (const dashboard of workspace.dashboards) {
      const under = `${slug}-${demoSlug(dashboard.name)}`;
      if (dashboardIds.has(under)) wrong(`two dashboards share the id "${under}"`);
      dashboardIds.add(under);
      // `panels_dashboard_live_folded_name` is unique, and it is the live
      // index rather than a guard this change could write around.
      const panelNames = new Set<string>();
      for (const row of dashboard.rows) {
        // A row of none divides by zero and a row of more than `MOST_ACROSS`
        // is narrower than a Panel is meant to be read at - and past twelve,
        // `panel_placements_span_fits_the_grid` refuses the span outright.
        if (row.panels.length < 1 || row.panels.length > MOST_ACROSS) {
          wrong(
            `a row of "${dashboard.name}" holds ${row.panels.length} panels, and a row holds 1 to ${MOST_ACROSS}`,
          );
        }
        // `layout_rows_height_is_a_height` refuses anything but a whole number in range, and takes the whole change with it.
        if (row.height !== undefined && !(Number.isInteger(row.height) && row.height >= MIN_ROW_HEIGHT && row.height <= MAX_ROW_HEIGHT)) {
          wrong(`a row of "${dashboard.name}" has the height ${row.height}, and a height is a whole number from ${MIN_ROW_HEIGHT} to ${MAX_ROW_HEIGHT}`);
        }
        for (const panel of row.panels) {
          const folded = foldName(panel.name);
          if (panelNames.has(folded)) {
            wrong(`"${dashboard.name}" has two panels called "${panel.name}"`);
          }
          panelNames.add(folded);
          if (!isFilter(panel) && !isWhiteboard(panel)) {
            checkTheStages(panel, wrong);
            checkTheSecondFilings(panel, workspace, demo, wrong);
          }
          if (isWhiteboard(panel)) checkTheWhiteboard(panel, workspace, demo, linked, wrong);
          // A Filter takes no stages ("One flow per Item: a child keeps a stage…", issue 1991); its type has none, so
          // this too is a cast the rows would drop.
          if (isFilter(panel) && 'stages' in panel && panel.stages !== undefined) wrong(`the Filter "${panel.name}" has stages, and a Filter takes none`);
          // A Filter the app cannot read draws as one with nothing chosen
          // (`panelFilterFrom`), one with no sets - or an empty set or row -
          // demonstrates nothing, a field twice in a row is read as its first,
          // and a `groupBy` it cannot read is quietly None - each a typo here
          // rather than a choice.
          if (isFilter(panel)) {
            const read = panelFilterSchema.safeParse(panel.filter);
            if (
              !read.success ||
              read.data.sets.length === 0 ||
              read.data.sets.some(
                (set) =>
                  set.length === 0 ||
                  set.some(
                    (row) => row.length === 0 || new Set(row.map((condition) => condition.field)).size !== row.length,
                  ),
              ) ||
              !filterGroupingSchema.safeParse(panel.filter.groupBy).success
            ) {
              wrong(`the Filter "${panel.name}" has no conditions the app can read`);
            }
          }
        }
      }
    }
  }
  return demo;
}

type Wrong = (why: string) => never;

/** The Items a whiteboard card or a link can name in a Workspace: those filed on one of its Panels of items, and those inside them. */
function itemsOnAPanel(workspace: SeedWorkspace): (SeedItem | SeedChildItem)[] {
  return workspace.dashboards
    .flatMap((dashboard) => dashboard.rows.flatMap((row) => row.panels.flatMap(itemsFiledOn)))
    .flatMap((item) => [item, ...(item.inside ?? [])]);
}

/**
 * What one seeded Item says that the rows could not hold or the app could not
 * read: a wait or a finish on the wrong side of when it was made, a story with
 * nothing to tell, a heading with nothing to say, a picture that does not ship.
 */
function checkTheItem(item: SeedItem | SeedChildItem, wrong: Wrong): void {
  const whole = (value: number, least: number, most: number) =>
    Number.isInteger(value) && value >= least && value <= most;
  const full = item as SeedItem;
  if (item.waiting && !whole(item.waiting.days, 1, 365)) wrong(`"${item.title}" waits ${item.waiting.days} days, and a wait is 1 to 365 whole days`);
  if (item.waiting && item.due !== undefined) wrong(`"${item.title}" is waiting, and the wait gives its due date`);
  if (item.finished !== undefined && !whole(item.finished, 1, 365)) wrong(`"${item.title}" was finished ${item.finished} days ago, and that is 1 to 365 whole days`);
  if (item.finished !== undefined && item.sent) wrong(`"${item.title}" is finished and sent to Claude, which would leave a run open on a Done Item`);
  if (item.finished !== undefined && item.waiting) wrong(`"${item.title}" is finished, and a finished Item is not waiting`);
  if (item.finished !== undefined && item.started !== undefined && item.finished > item.started) {
    wrong(`"${item.title}" was finished before it was started`);
  }
  // Only finishing makes the next Item, so a repeating Item seeded Done would never be followed by one.
  if (full.repeats !== undefined && item.finished !== undefined) wrong(`"${item.title}" repeats and is finished, so no next Item would ever follow it`);
  if (full.story !== undefined && (full.inside ?? []).length === 0) wrong(`"${item.title}" has a story and holds no Item to tell it of`);
  if (full.story !== undefined && item.description !== undefined) wrong(`"${item.title}" has a story and a description, and the story is its description`);
  for (const section of item.sections ?? []) {
    if (!section.heading.trim() || /[\r\n]/u.test(section.heading)) wrong(`"${item.title}" has a section with no one-line heading`);
  }
  if (item.image && !GUEST_DEMO_IMAGE_NAMES.includes(item.image.file)) wrong(`"${item.title}" has the picture "${item.image.file}", which does not ship`);
  if (item.image) {
    const name = attachmentFilenameSchema.safeParse(item.image.filename);
    if (!name.success || name.data !== item.image.filename) wrong(`"${item.title}" has a picture whose file name the app would not keep as it is`);
  }
}

/** A Panel's stages, and every started Item that names one: a name its Panel does not have is a typo here, not a stage nobody can see. */
function checkTheStages(panel: { name: string; items: readonly (SeedItem | SeedAlsoOn)[]; stages?: readonly string[] }, wrong: Wrong): void {
  const stages = panel.stages ?? [];
  const folded = stages.map((name) => foldName(name));
  if (panel.stages !== undefined && (stages.length === 0 || stages.length > STAGES_AT_MOST)) {
    wrong(`"${panel.name}" has ${stages.length} stages, and a board has 1 to ${STAGES_AT_MOST}`);
  }
  if (stages.some((name) => !stageNameSchema.safeParse(name).success || stageNameSchema.parse(name) !== name) || new Set(folded).size !== folded.length) {
    wrong(`the stages of "${panel.name}" are not each a name the app reads (one line, trimmed, up to 40 characters), and different from the others`);
  }
  for (const item of panel.items) {
    if (isAlsoOn(item) || item.stage === undefined) continue;
    if (item.started === undefined) wrong(`"${item.title}" is in the stage "${item.stage}" and is not started`);
    if (!stages.includes(item.stage)) {
      wrong(`"${item.title}" is in the stage "${item.stage}", which "${panel.name}" does not have`);
    }
  }
}

/**
 * The rows of a Panel that show an Item written on another Panel: each names
 * exactly one Item of this Workspace filed on a Panel (not one inside another
 * Item, not one of the other Workspace, not a title two Items share), not one
 * already on this Panel, and is named once here. Only a Panel without stages
 * shows one, since an Item follows one stage list at most ("One flow per Item",
 * issue 1989). The Item is written before the second filing, whatever the order
 * of the Panels.
 */
function checkTheSecondFilings(panel: SeedPanel, workspace: SeedWorkspace, demo: readonly SeedWorkspace[], wrong: Wrong): void {
  const named = new Set<string>();
  const written = itemsOnAPanel(workspace);
  const onThis = new Set(itemsFiledOn(panel).map((item) => item.title));
  for (const title of titlesAlsoOn(panel)) {
    const held = written.filter((item) => item.title === title).length;
    const topLevel = workspace.dashboards
      .flatMap((dashboard) => dashboard.rows.flatMap((row) => row.panels.flatMap(itemsFiledOn)))
      .filter((item) => item.title === title).length;
    if (held === 0 && demo.some((other) => other !== workspace && itemsOnAPanel(other).some((item) => item.title === title))) {
      wrong(`"${panel.name}" shows "${title}", an Item of another Workspace, and not of "${workspace.name}"`);
    }
    if (held === 0) wrong(`"${panel.name}" shows "${title}", which names no Item written on a Panel of "${workspace.name}"`);
    if (held > 1) wrong(`"${panel.name}" shows "${title}", a title two Items of "${workspace.name}" share`);
    if (topLevel === 0) wrong(`"${panel.name}" shows "${title}", which is inside another Item and filed on no Panel`);
    if (onThis.has(title)) wrong(`"${panel.name}" shows "${title}" and also writes it`);
    if (named.has(title)) wrong(`"${panel.name}" shows "${title}" twice`);
    named.add(title);
  }
  if (named.size > 0 && 'stages' in panel && panel.stages !== undefined) {
    wrong(`"${panel.name}" has stages, and shows an Item written on another Panel; only a Panel without stages can`);
  }
}

/**
 * A whiteboard's rows: every box a drawn one and named once, every card an Item
 * that is on a Panel of its Workspace (a card exists only for one, and an Item
 * of the Inbox is never on a whiteboard) and placed once, in a box that is
 * there, and every link between two different Items of one Workspace.
 */
function checkTheWhiteboard(panel: SeedWhiteboardPanel, workspace: SeedWorkspace, demo: readonly SeedWorkspace[], linked: Set<string>, wrong: Wrong): void {
  const { boxes, cards, links = [] } = panel.whiteboard;
  const labels = new Set<string>();
  for (const box of boxes) {
    const label = boxLabelSchema.safeParse(box.label);
    if (!label.success || !label.data || label.data !== box.label || labels.has(foldName(box.label))) {
      wrong(`"${panel.name}" has a box whose label the app cannot read, or two called "${box.label}"`);
    }
    labels.add(foldName(box.label));
    if (box.colour !== undefined && !swatchSchema.safeParse(box.colour).success) wrong(`the box "${box.label}" of "${panel.name}" has a colour the app does not offer`);
    if (!boardCoordinateSchema.safeParse(box.x).success || !boardCoordinateSchema.safeParse(box.y).success || !boxSizeSchema.safeParse(box.w).success || !boxSizeSchema.safeParse(box.h).success) {
      wrong(`the box "${box.label}" of "${panel.name}" has no size or place the app can draw`);
    }
  }
  const holding = (of: SeedWorkspace, title: string) => itemsOnAPanel(of).filter((item) => item.title === title).length;
  const placed = new Set<string>();
  for (const card of cards) {
    const held = holding(workspace, card.item);
    if (held === 0) wrong(`the card for "${card.item}" on "${panel.name}" names an Item that is not on any Panel of "${workspace.name}"`);
    if (held > 1) wrong(`the card for "${card.item}" on "${panel.name}" names a title that two Items of "${workspace.name}" share`);
    if (placed.has(card.item)) wrong(`"${card.item}" has two cards on "${panel.name}"`);
    placed.add(card.item);
    if (card.box !== undefined && !labels.has(foldName(card.box))) wrong(`the card for "${card.item}" is in the box "${card.box}", which "${panel.name}" does not have`);
    if (!boardCoordinateSchema.safeParse(card.x).success || !boardCoordinateSchema.safeParse(card.y).success) wrong(`the card for "${card.item}" on "${panel.name}" has no place the app can draw`);
  }
  for (const link of links) {
    if (!LINE_KIND_ROLES.includes(link.kind)) wrong(`the link from "${link.from}" to "${link.to}" is of a kind no Workspace has`);
    if (link.from === link.to) wrong(`"${link.from}" is linked to itself`);
    const pair = `${[link.from, link.to].sort().join('\u0000')}\u0000${link.kind}`;
    if (linked.has(pair)) wrong(`"${link.from}" and "${link.to}" are linked twice by one kind in "${workspace.name}"`);
    linked.add(pair);
    for (const end of [link.from, link.to]) {
      const held = holding(workspace, end);
      if (held === 1) continue;
      const elsewhere = demo.some((other) => other !== workspace && holding(other, end) > 0);
      if (held === 0 && elsewhere) wrong(`the link from "${link.from}" to "${link.to}" joins Items of two Workspaces: "${end}" is not in "${workspace.name}"`);
      if (held === 0) wrong(`the link from "${link.from}" to "${link.to}" names "${end}", which is not on any Panel of "${workspace.name}"`);
      wrong(`the link from "${link.from}" to "${link.to}" names "${end}", a title two Items of "${workspace.name}" share`);
    }
    if (link.label !== undefined) {
      const label = lineLabelSchema.safeParse(link.label);
      if (!label.success || !label.data || label.data !== link.label) wrong(`the link from "${link.from}" to "${link.to}" has a label the app cannot read, or would store differently`);
    }
    // A board draws a link between its own cards, so one with an end that has none here shows nothing.
    for (const end of [link.from, link.to]) {
      if (!placed.has(end)) wrong(`the link from "${link.from}" to "${link.to}" is on "${panel.name}", which has no card for "${end}"`);
    }
  }
}

/** The description an Item is written with: its story where it has one, then each section as a level-two heading. */
function descriptionOf(item: Pick<SeedItem, 'description' | 'story' | 'sections'>): string | null {
  const parts = [item.story ?? item.description, ...(item.sections ?? []).map((one) => `## ${one.heading}\n\n${one.body}`)];
  return parts.filter((part): part is string => part !== undefined).join('\n\n') || null;
}

/** Every Association one seeded Item carries, its Dashboard's Project included where it has one. */
function demoAssociations(
  item: SeedItem | SeedChildItem,
  dashboard?: SeedDashboard,
): { kind: AssociationKind; label: string }[] {
  return [
    ...(dashboard?.project ? [{ kind: 'project' as const, label: dashboard.project }] : []),
    ...(item.people ?? []).map((label) => ({ kind: 'person' as const, label })),
    ...(item.topics ?? []).map((label) => ({ kind: 'topic' as const, label })),
  ];
}

/**
 * Flags every statement of the seed `replayTolerant`, so a restore replaying the
 * seed over a backup from before a column or table it writes (`restoreFrom`,
 * store.ts) skips each where it cannot run instead of failing the whole
 * restore: SQLite refuses an unknown column or table when it prepares a
 * statement, which `OR IGNORE` cannot help. A backup records every change it had
 * applied, this one included, and the restore replays the current statements of
 * each, so any column the seed writes that the backup's shape lacks is reached.
 * Nothing is lost: the replay's rows are emptied straight after (`restoreFrom`
 * runs `deleteAllRows` before writing the backup's own), and an account brought
 * up to date any other way applies every statement or fails.
 */
const replayTolerant = (statement: Statement): Statement => ({ ...statement, replayTolerant: true });

/** The change that writes the guest demonstration, by the name the ledger keeps it under. */
export const GUEST_DEMO_SEED = '0026-guest-demo-seed';

function guestDemoSeed(accountId: string): Change {
  const name = GUEST_DEMO_SEED;
  if (accountId !== GUEST_ACCOUNT_NAME) return { name, statements: [] };
  return { name, statements: theDemoToday().statements };
}

/** One of the pictures the demo ships, as `resetGuest` copies it into storage once the rows are written. */
export interface GuestDemoFile {
  /** Where the file goes in the attachment bucket, as its row's `r2_key` says. */
  readonly key: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
  /** Where its small copy goes (`thumbnailR2Key`), and what that holds. */
  readonly thumbnailKey: string;
  readonly thumbnail: Uint8Array;
}

/** What the demonstration comes to for a day: the statements that write its rows, and the files those rows name. */
export interface GuestDemoPlan {
  readonly statements: readonly Statement[];
  readonly files: readonly GuestDemoFile[];
}

/**
 * The plan for today, built once per isolate per day.
 *
 * `accountChanges` is called on every read an account serves, so without this
 * the demonstration's five hundred statements were rebuilt for every request
 * the guest account answered, long after the change itself had been recorded
 * as applied. Building them once a day is also what makes `checkedGuestDemo`
 * free enough to run always - and the day, not once, because an isolate that
 * lives past midnight would otherwise write yesterday's dates.
 */
function theDemoToday(): GuestDemoPlan {
  const day = new Date().toISOString().slice(0, 10);
  if (seeded?.day !== day) seeded = { day, plan: guestDemoPlan(GUEST_ACCOUNT_NAME, day) };
  return seeded.plan;
}

/**
 * The files the guest demo ships, which `resetGuest` copies into the guest's
 * attachment storage after its transaction ("Guest demo: the seed can't hold
 * whiteboards, stages, nesting, waits, finished or repeating Items, sections or
 * attachments", issue 1972). Asked of the same plan the rows come from, so a
 * key can only be one the rows name.
 */
export function guestDemoFiles(): readonly GuestDemoFile[] {
  return theDemoToday().files;
}

let seeded: { readonly day: string; readonly plan: GuestDemoPlan } | undefined;

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long before the day it is written a seeded wait for a reply began, in whole days: the day before, at noon. */
const WAITING_FOR_DAYS = 1;

/**
 * How long before the day it is written the nth seeded Item was made, in hours:
 * between two and forty days for a filed one and under four for one still in
 * the Inbox, counted rather than random so the dataset comes out the same each
 * time. Never after it was started, nor after the date it is overdue for.
 */
function demoAgeInHours(item: Pick<SeedItem, 'started' | 'due' | 'finished' | 'waiting'>, nth: number, inInbox: boolean): number {
  const days = inInbox ? (nth * 3) % 4 : 2 + ((nth * 7) % 38);
  // A finish or a wait, like a start, happens after the Item was made.
  const floor =
    Math.max(item.started ?? -1, -(item.due ?? 0), item.finished ?? -1, item.waiting ? WAITING_FOR_DAYS : -1) + 1;
  return Math.max(days, floor) * 24 + 1 + ((nth * 5) % 11);
}

export function guestDemoStatements(accountId: string, day: string, demo?: readonly SeedWorkspace[]): readonly Statement[] {
  return guestDemoPlan(accountId, day, demo).statements;
}

/**
 * The statements and files for a demonstration written on `day`. `shipped` is
 * the demonstration unless a test hands in another: the rows a capability needs
 * are asked of a dataset that holds it, so asking never changes what a guest
 * opens on.
 */
export function guestDemoPlan(accountId: string, day: string, shipped: readonly SeedWorkspace[] = GUEST_DEMO): GuestDemoPlan {
  const demo = checkedGuestDemo(shipped);
  const midnight = Date.parse(`${day}T00:00:00.000Z`);
  const dateIn = (days: number) => new Date(midnight + days * DAY_MS).toISOString().slice(0, 10);
  const hoursBefore = (hours: number) => new Date(midnight - hours * 60 * 60 * 1000).toISOString();
  // The Workspaces, Dashboards and Panels predate every Item on them.
  const at = hoursBefore(60 * 24);
  const taskType = taskTypeId(accountId);
  const noteType = noteTypeId(accountId);
  const statements: Statement[] = [];
  // The starter *Workspace 1* `0015-first-workspace` gave the account is gone: the demonstration is two Workspaces
  // ("Guest demo: 94 Items over three Workspaces land on a list of errands: cut to 40 over two and land on the cutover
  // storyline", issue 1974). Tombstoned the way `delete_workspace` does it. Guarded by its id and name only: the
  // reset rebuilds the store before this runs, so nothing a guest made can be in it yet.
  statements.push({
    sql: `UPDATE workspaces SET deleted_at = ? WHERE id = '${FIRST_WORKSPACE_ID}' AND tenant_id = ? AND folded_name = ? AND deleted_at IS NULL`,
    params: [at, accountId, foldName(FIRST_WORKSPACE_NAME)],
  });

  let layoutsSoFar = 0;
  let panelsSoFar = 0;
  let itemsSoFar = 0;
  let associationsSoFar = 0;
  let connectionsSoFar = 0;
  let runsSoFar = 0;
  let stageListsSoFar = 0;
  let stagesSoFar = 0;
  let boxesSoFar = 0;
  let cardsSoFar = 0;
  let linksSoFar = 0;
  let attachmentsSoFar = 0;
  const files: GuestDemoFile[] = [];
  /** Every Item a whiteboard card or link can name - one on a Panel, or inside one - by its Workspace and title. */
  const itemIds = new Map<string, string>();
  const idOf = (workspaceId: string, title: string) => itemIds.get(`${workspaceId}\u0000${title}`)!;
  /** When each Item of `itemIds` was made, for the second filing of one. */
  const madeAtOf = new Map<string, string>();

  demo.forEach((workspace, index) => {
    const workspaceId = `guest-ws-${demoSlug(workspace.name)}`;
    /** Every Panel of items in this Workspace by folded name, for the Inbox's suggestions. */
    const panelIds = new Map<string, string>();
    /** The whiteboards of this Workspace, written once every Item they name is. */
    const whiteboards: { panelId: string; panel: SeedWhiteboardPanel }[] = [];
    /** The rows that show an Item written on another Panel, filed once every Item of this Workspace is written. */
    const secondFilings: { panelId: string; title: string; position: number }[] = [];
    statements.push({
      sql: `INSERT INTO workspaces (id, tenant_id, name, folded_name, color, position, created_at)
              SELECT ?, ?, ?, ?, ?, ?, ?
              WHERE NOT EXISTS (SELECT 1 FROM workspaces WHERE tenant_id = ? AND folded_name = ? AND deleted_at IS NULL)`,
      params: [
        workspaceId,
        accountId,
        workspace.name,
        foldName(workspace.name),
        workspace.tint,
        // *Before* the `Workspace 1` that `0015-first-workspace` gives every
        // account, which holds 0, and before anything a guest has made for
        // themselves, which is 1 upwards: a guest lands on the first tab
        // (`somewhereThatWorks`, apps/web/src/router.tsx) and landing on the
        // empty starter with the demonstration behind it is the whole thing
        // this change exists to stop. Counting down from minus the dataset's
        // size keeps these three in the order they are written in. The column
        // carries no uniqueness and no floor, and `created_at` breaks any tie,
        // so the tabs come back in one stable order regardless.
        index - demo.length,
        at,
        accountId,
        foldName(workspace.name),
      ],
    });

    // Gmail and Teams, connected (`GUEST_DEMO_CONNECTIONS`). Guarded on the
    // Workspace being this change's own row, so a guest's Workspace that took
    // the name first gets none; and on the row, so a second run adds nothing.
    for (const connection of GUEST_DEMO_CONNECTIONS) {
      connectionsSoFar += 1;
      const connectionId = demoId(DEMO_CONNECTION, connectionsSoFar);
      statements.push({
        sql: `INSERT INTO connector_accounts (id, tenant_id, workspace_id, connector_id, external_account_key, display_name,
                                              encrypted_credential, credential_nonce, connected_at, updated_at, last_tested_at)
                SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND tenant_id = ?)
                  AND NOT EXISTS (SELECT 1 FROM connector_accounts WHERE id = ?)`,
        params: [
          connectionId,
          accountId,
          workspaceId,
          connection.connectorId,
          connection.externalAccountKey,
          connection.displayName,
          GUEST_DEMO_PLACEHOLDER_CREDENTIAL,
          GUEST_DEMO_PLACEHOLDER_CREDENTIAL,
          at,
          at,
          // Never "last checked" for Gmail, which nothing checks; Teams reads
          // "last worked" a few hours ago, like a connection in use.
          connection.connectorId === 'gmail' ? null : hoursBefore(3),
          workspaceId,
          accountId,
          connectionId,
        ],
      });
    }

    for (const dashboard of workspace.dashboards) {
      const under = `${demoSlug(workspace.name)}-${demoSlug(dashboard.name)}`;
      const dashboardId = `guest-db-${under}`;
      layoutsSoFar += 1;
      const layoutId = demoId(DEMO_LAYOUT, layoutsSoFar);
      statements.push({
        sql: `INSERT INTO dashboards (id, tenant_id, workspace_id, name, folded_name, created_at)
                SELECT ?, ?, ?, ?, ?, ?
                WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND tenant_id = ?)
                  AND NOT EXISTS (SELECT 1 FROM dashboards WHERE id = ?)`,
        params: [
          dashboardId,
          accountId,
          workspaceId,
          dashboard.name,
          foldName(dashboard.name),
          at,
          workspaceId,
          accountId,
          dashboardId,
        ],
      });
      statements.push({
        sql: `INSERT INTO layouts (id, tenant_id, dashboard_id, created_at)
                SELECT ?, ?, ?, ?
                WHERE EXISTS (SELECT 1 FROM dashboards WHERE id = ? AND tenant_id = ?)
                  AND NOT EXISTS (SELECT 1 FROM layouts WHERE id = ? OR dashboard_id = ?)`,
        params: [layoutId, accountId, dashboardId, at, dashboardId, accountId, layoutId, dashboardId],
      });

      dashboard.rows.forEach((row, rowIndex) => {
        statements.push({
          // A null height is "as tall as what is in it"; a row gives one only
          // where it holds a whiteboard (`SeedRow`).
          sql: `INSERT INTO layout_rows (tenant_id, layout_id, row_index, height)
                  SELECT ?, ?, ?, ?
                  WHERE EXISTS (SELECT 1 FROM layouts WHERE id = ? AND tenant_id = ?)
                    AND NOT EXISTS (SELECT 1 FROM layout_rows WHERE layout_id = ? AND row_index = ?)`,
          params: [accountId, layoutId, rowIndex, row.height ?? null, layoutId, accountId, layoutId, rowIndex],
        });

        // The cells of a row divide it in proportion to their spans, so an
        // equal share each is the grid over however many Panels are on it.
        // Clamped as well as checked (`checkedGuestDemo`), because a span
        // outside 1..12 is refused by `panel_placements_span_fits_the_grid`
        // and would take the whole change - and with it guest sign-in.
        const span = Math.min(
          GRID_COLUMNS,
          Math.max(1, Math.floor(GRID_COLUMNS / row.panels.length)),
        );

        row.panels.forEach((panel, position) => {
          panelsSoFar += 1;
          const panelId = demoId(DEMO_PANEL, panelsSoFar);
          if (!isFilter(panel) && !isWhiteboard(panel)) panelIds.set(foldName(panel.name), panelId);
          // A Panel shown as a board: a stage list of its own in this Workspace, which the Panel points at below.
          const stages = new Map<string, string>();
          let stageListId: string | null = null;
          if (!isFilter(panel) && !isWhiteboard(panel) && panel.stages) {
            stageListsSoFar += 1;
            stageListId = demoId(DEMO_STAGE_LIST, stageListsSoFar);
            for (const name of panel.stages) {
              stagesSoFar += 1;
              stages.set(name, demoId(DEMO_STAGE, stagesSoFar));
            }
            statements.push({
              sql: `INSERT INTO stage_lists (id, tenant_id, workspace_id, stages, endings, created_at, updated_at)
                      SELECT ?, ?, ?, ?, '[]', ?, ?
                      WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND tenant_id = ?)
                        AND NOT EXISTS (SELECT 1 FROM stage_lists WHERE id = ?)`,
              params: [
                stageListId,
                accountId,
                workspaceId,
                JSON.stringify([...stages].map(([name, id]) => ({ id, name }))),
                at,
                at,
                workspaceId,
                accountId,
                stageListId,
              ],
            });
          }
          statements.push({
            // Written as `items`, and a Filter given its kind just below: a
            // restore replays this over a backup's own shape, which before
            // `0122-panels-without-kind-rules` refuses kind `filter`.
            sql: `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, kind, filter_conditions, created_at)
                    SELECT ?, ?, ?, ?, ?, ?, ?, ?
                    WHERE EXISTS (SELECT 1 FROM dashboards WHERE id = ? AND tenant_id = ?)
                      AND NOT EXISTS (SELECT 1 FROM panels WHERE id = ?)`,
            params: [
              panelId,
              accountId,
              dashboardId,
              panel.name,
              foldName(panel.name),
              'items',
              isFilter(panel) ? JSON.stringify(panelFilterSchema.parse(panel.filter)) : null,
              at,
              dashboardId,
              accountId,
              panelId,
            ],
          });
          // `OR IGNORE` leaves it `items` where the table's rule refuses `filter`:
          // only in a restore's replay, which empties these rows straight after.
          if (isFilter(panel)) {
            statements.push({
              sql: `UPDATE OR IGNORE panels SET kind = 'filter' WHERE id = ? AND tenant_id = ? AND filter_conditions IS NOT NULL`,
              params: [panelId, accountId],
            });
          }
          // A whiteboard is made as an `items` Panel and given its kind straight after, as a Filter is: the Panel's own insert stays as an older shape reads it.
          if (isWhiteboard(panel)) {
            statements.push({
              sql: `UPDATE OR IGNORE panels SET kind = 'whiteboard' WHERE id = ? AND tenant_id = ?`,
              params: [panelId, accountId],
            });
            whiteboards.push({ panelId, panel });
          }
          if (stageListId !== null) {
            statements.push({
              sql: `UPDATE panels SET stage_list_id = ?, view = 'board' WHERE id = ? AND tenant_id = ?`,
              params: [stageListId, panelId, accountId],
            });
          }
          statements.push({
            sql: `INSERT INTO panel_placements (tenant_id, layout_id, panel_id, row_index, position, span)
                    SELECT ?, ?, ?, ?, ?, ?
                    WHERE EXISTS (SELECT 1 FROM layouts WHERE id = ? AND tenant_id = ?)
                      AND EXISTS (SELECT 1 FROM panels WHERE id = ? AND tenant_id = ?)
                      AND NOT EXISTS (SELECT 1 FROM panel_placements WHERE layout_id = ? AND panel_id = ?)`,
            params: [
              accountId,
              layoutId,
              panelId,
              rowIndex,
              position,
              span,
              layoutId,
              accountId,
              panelId,
              accountId,
              layoutId,
              panelId,
            ],
          });

          if (isFilter(panel) || isWhiteboard(panel)) return;
          panel.items.forEach((item, filedAt) => {
            if (isAlsoOn(item)) {
              secondFilings.push({ panelId, title: item.also, position: filedAt });
              return;
            }
            const { itemId, madeAt } = writeItem(item, workspaceId, dashboard, undefined, { panelId, stages });
            madeAtOf.set(itemId, madeAt);
            fileOn(panelId, itemId, filedAt, madeAt);
            // The Items inside it, in order, each written like any other and
            // filed on no Panel: what holds them is this row.
            (item.inside ?? []).forEach((child, position) => {
              const inside = writeItem(child, workspaceId, dashboard);
              statements.push({
                sql: `INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at)
                        SELECT ?, ?, ?, ?, ?
                        WHERE EXISTS (SELECT 1 FROM items WHERE id = ? AND tenant_id = ?)
                          AND EXISTS (SELECT 1 FROM items WHERE id = ? AND tenant_id = ?)
                          AND NOT EXISTS (SELECT 1 FROM item_children WHERE parent_id = ? AND child_id = ?)`,
                // Put inside a minute after the later of the two was made, a minute later for each place down, so the
                // order by when each went in (`itemChildrenHeldBy`) is the order seeded.
                params: [accountId, itemId, inside.itemId, position, new Date(Math.max(Date.parse(madeAt), Date.parse(inside.madeAt)) + (position + 1) * 60_000).toISOString(), itemId, accountId, inside.itemId, accountId, itemId, inside.itemId],
              });
            });
          });
        });
      });
    }

    // After every Dashboard, so an Item is written before a row on another Panel shows it.
    for (const { panelId, title, position } of secondFilings) {
      const itemId = idOf(workspaceId, title);
      fileOn(panelId, itemId, position, madeAtOf.get(itemId)!);
    }

    writeTheWhiteboards(workspaceId, whiteboards);

    // After every Dashboard, because a suggestion is a foreign key to a Panel
    // on any of them; `checkedGuestDemo` has made sure the name finds one.
    for (const item of workspace.inbox) {
      const panelId = item.suggest ? panelIds.get(foldName(item.suggest.panel)) : undefined;
      writeItem(item, workspaceId, undefined, {
        suggestion: panelId && item.suggest ? { panelId, why: item.suggest.why } : null,
      });
    }
  });

  return { statements: statements.map(replayTolerant), files };

  /** One Item's row on a Panel, guarded on both existing and on not being there yet. */
  function fileOn(panelId: string, itemId: string, position: number, createdAt: string): void {
    statements.push({
      sql: `INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at)
              SELECT ?, ?, ?, ?, ?
              WHERE EXISTS (SELECT 1 FROM panels WHERE id = ? AND tenant_id = ?)
                AND EXISTS (SELECT 1 FROM items WHERE id = ? AND tenant_id = ?)
                AND NOT EXISTS (SELECT 1 FROM panel_items WHERE panel_id = ? AND item_id = ?)`,
      params: [accountId, panelId, itemId, position, createdAt, panelId, accountId, itemId, accountId, panelId, itemId],
    });
  }

  /**
   * The boxes, cards and links of a Workspace's whiteboards, after every Item
   * they name: a card is a foreign key to its Item, its box and its Panel, and a
   * link to both Items and to its kind. Placed a little before midnight, after
   * every Item was made. *Leads to* and *Related* are written for a Workspace
   * with a link, as the first link a person makes there writes them
   * (`writeFixedKinds`, links.ts), and each statement is guarded on what it
   * hangs off, so a Panel skipped by its own guard takes its board with it.
   */
  function writeTheWhiteboards(
    workspaceId: string,
    boards: readonly { panelId: string; panel: SeedWhiteboardPanel }[],
  ): void {
    const placedAt = hoursBefore(2);
    if (boards.some((board) => (board.panel.whiteboard.links ?? []).length > 0)) {
      LINE_KIND_ROLES.forEach((role: (typeof LINE_KIND_ROLES)[number], position: number) => {
        const kind = FIXED_LINE_KINDS[role];
        const kindId = fixedLineKindId(workspaceId, role);
        statements.push({
          sql: `INSERT INTO line_kinds (id, tenant_id, workspace_id, name, folded_name, style, colour, arrow, role, position, created_at)
                  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                  WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND tenant_id = ?)
                    AND NOT EXISTS (SELECT 1 FROM line_kinds WHERE id = ?)`,
          params: [kindId, accountId, workspaceId, kind.name, foldName(kind.name), kind.style, kind.colour, kind.arrow ? 1 : 0, role, position, placedAt, workspaceId, accountId, kindId],
        });
      });
    }
    for (const { panelId, panel } of boards) {
      const { boxes, cards, links = [] } = panel.whiteboard;
      const boxIds = new Map<string, string>();
      for (const box of boxes) {
        boxesSoFar += 1;
        const boxId = demoId(DEMO_BOX, boxesSoFar);
        boxIds.set(foldName(box.label), boxId);
        statements.push({
          sql: `INSERT INTO board_boxes (id, tenant_id, panel_id, parent_box_id, label, colour, x, y, w, h, collapsed, created_at)
                  SELECT ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 0, ?
                  WHERE EXISTS (SELECT 1 FROM panels WHERE id = ? AND tenant_id = ?)
                    AND NOT EXISTS (SELECT 1 FROM board_boxes WHERE id = ?)`,
          params: [boxId, accountId, panelId, box.label, box.colour ?? null, box.x, box.y, box.w, box.h, placedAt, panelId, accountId, boxId],
        });
      }
      for (const card of cards) {
        cardsSoFar += 1;
        const cardId = demoId(DEMO_CARD, cardsSoFar);
        const itemId = idOf(workspaceId, card.item);
        statements.push({
          sql: `INSERT INTO board_cards (id, tenant_id, panel_id, item_id, box_id, x, y, created_at)
                  SELECT ?, ?, ?, ?, ?, ?, ?, ?
                  WHERE EXISTS (SELECT 1 FROM panels WHERE id = ? AND tenant_id = ?)
                    AND EXISTS (SELECT 1 FROM items WHERE id = ? AND tenant_id = ?)
                    AND NOT EXISTS (SELECT 1 FROM board_cards WHERE id = ?)`,
          params: [
            cardId,
            accountId,
            panelId,
            itemId,
            card.box === undefined ? null : boxIds.get(foldName(card.box))!,
            card.x,
            card.y,
            placedAt,
            panelId,
            accountId,
            itemId,
            accountId,
            cardId,
          ],
        });
      }
      for (const link of links) {
        linksSoFar += 1;
        const linkId = demoId(DEMO_LINK, linksSoFar);
        const [from, to] = [idOf(workspaceId, link.from), idOf(workspaceId, link.to)];
        const kindId = fixedLineKindId(workspaceId, link.kind);
        statements.push({
          sql: `INSERT INTO item_links (id, tenant_id, workspace_id, from_item_id, to_item_id, kind_id, label, created_at)
                  SELECT ?, ?, ?, ?, ?, ?, ?, ?
                  WHERE EXISTS (SELECT 1 FROM items WHERE id = ? AND tenant_id = ?)
                    AND EXISTS (SELECT 1 FROM items WHERE id = ? AND tenant_id = ?)
                    AND EXISTS (SELECT 1 FROM line_kinds WHERE id = ?)
                    AND NOT EXISTS (SELECT 1 FROM item_links WHERE id = ?)`,
          params: [linkId, accountId, workspaceId, from, to, kindId, link.label ?? null, placedAt, from, accountId, to, accountId, kindId, linkId],
        });
      }
    }
  }

  /**
   * One Item and its Associations - filed or not is the caller's business.
   *
   * `source` is `internal` for an Item with no `via`, because it was captured
   * inside Cockpit rather than synced from anywhere (one that came from Gmail or
   * Teams is stored the way `asStored` does, with its sender and demo address), and `status` carries `DEAD_STATUS_VALUE`
   * (schema.ts) because the column is NOT NULL with a CHECK and nothing reads
   * it. `focus_horizon` is left alone: it is dead too, and what this
   * demonstrates in its place is a due date and a priority, which are live.
   * The suggested Panel is read back by a subquery, so a Panel skipped by a
   * guard leaves the suggestion empty - its reason with it - rather than
   * failing its foreign key. `inbox` is present for an Item filed on no Panel.
   */
  function writeItem(
    item: (SeedItem & Partial<SeedInboxItem>) | SeedChildItem,
    workspaceId: string,
    dashboard: SeedDashboard | undefined,
    inbox?: { suggestion: { panelId: string; why: string } | null },
    filed?: { panelId: string; stages: ReadonlyMap<string, string> },
  ): { itemId: string; madeAt: string } {
    const suggestion = inbox?.suggestion ?? null;
    const whole = item as SeedItem & Partial<SeedInboxItem>;
    itemsSoFar += 1;
    const itemId = demoId(DEMO_ITEM, itemsSoFar);
    if (inbox === undefined) itemIds.set(`${workspaceId}\u0000${item.title}`, itemId);
    const madeAt = hoursBefore(demoAgeInHours(item, itemsSoFar, inbox !== undefined));
    // Before midnight, like `madeAt`: the nightly reset runs early in the
    // day, and a start later than it would be a start in the future.
    // `internal`, naming the connector it came from where it came from one (`asStored`).
    const stored = { source: 'internal', sourceConnector: item.via?.source ?? null };
    // Noon of the day it was started, except on the day before, where noon of the day itself would be later than the reset.
    const startedAt = item.started === undefined ? null : item.started === 0 ? hoursBefore(2) : hoursBefore(item.started * 24 - 12);
    // A wait gives its due date, counted from the day it started (`applyWaitForReply`): the day before this one.
    const dueOn = item.waiting ? dateIn(item.waiting.days - WAITING_FOR_DAYS) : item.due === undefined ? null : dateIn(item.due);
    statements.push({
      sql: `INSERT INTO items (id, tenant_id, workspace_id, workspace_decided, captured_message, source, source_connector,
                               source_link, sender, source_timestamp, title,
                               description, type_id, priority, due_date, started_at,
                               filing_suggestions, status, created_at, updated_at)
              SELECT ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                     (SELECT json_array(json_object('kind', 'panel', 'panelId', id, 'category', NULL, 'reason', ?, 'sureness', 'sure'))
                        FROM panels WHERE id = ? AND tenant_id = ?), 'to_process', ?, ?
              WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND tenant_id = ?)
                AND NOT EXISTS (SELECT 1 FROM items WHERE id = ?)`,
      params: [
        itemId,
        accountId,
        workspaceId,
        whole.anyWorkspace ? 0 : 1,
        stored.source,
        stored.sourceConnector,
        item.via ? demoAddress(item.via.source) : null,
        item.via?.sender ?? null,
        item.via ? madeAt : null,
        item.title,
        descriptionOf(whole),
        item.note ? noteType : taskType,
        item.priority ?? null,
        dueOn,
        startedAt,
        suggestion?.why ?? null,
        suggestion?.panelId ?? null,
        accountId,
        madeAt,
        madeAt,
        workspaceId,
        accountId,
        itemId,
      ],
    });

    if (item.sent) {
      runsSoFar += 1;
      const runId = demoId(DEMO_RUN, runsSoFar);
      // Sent a little before the Item was last touched, so it never predates
      // the Item and never falls after midnight. A Run Claude has reported on
      // names its session, a demo address the app opens as its own page; one
      // only sent has none yet. No Agent: a sent Run names none.
      const startedAt = hoursBefore(runsSoFar + 1);
      const session = item.sent.stage === 'sent' ? null : demoAddress('session', runId);
      statements.push({
        sql: `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, session_url, started_at,
                                      destination, folder, stage, result_url, note)
                SELECT ?, ?, ?, ?, '', 'working', ?, ?, ?, ?, ?, ?, ?
                WHERE EXISTS (SELECT 1 FROM items WHERE id = ? AND tenant_id = ?)
                  AND NOT EXISTS (SELECT 1 FROM agent_runs WHERE id = ?)
                  AND NOT EXISTS (SELECT 1 FROM agent_runs WHERE item_id = ? AND ended_at IS NULL)`,
        params: [
          runId,
          accountId,
          workspaceId,
          itemId,
          session,
          startedAt,
          item.sent.to,
          item.sent.folder ?? null,
          item.sent.stage,
          item.sent.stage === 'ready' ? session : null,
          item.sent.note ?? null,
          itemId,
          accountId,
          runId,
          itemId,
        ],
      });
    }

    // What the Item has that its insert leaves to the columns' defaults: each
    // `UPDATE` is guarded by the row it names, so an Item a guard skipped is
    // not written to, and the insert's own parameters stay where they were.
    const set: string[] = [];
    const setTo: unknown[] = [];
    const change = (column: string, value: unknown) => {
      set.push(`${column} = ?`);
      setTo.push(value);
    };

    if (whole.repeats) {
      // The Item's own schedule, as the ↻ Repeats chip sets it: counted from its due date, or the day it is written.
      change('repeat_frequency', whole.repeats.frequency);
      change('repeat_anchor_on', dueOn ?? dateIn(0));
      change('repeat_time_zone', 'UTC');
    }

    if (item.image) {
      attachmentsSoFar += 1;
      const attachmentId = demoId(DEMO_ATTACHMENT, attachmentsSoFar);
      const picture = GUEST_DEMO_IMAGES[item.image.file];
      const key = attachmentR2Key(accountId, itemId, attachmentId);
      files.push({ key, contentType: picture.contentType, bytes: picture.file, thumbnailKey: thumbnailR2Key(key), thumbnail: picture.thumbnail });
      statements.push({
        sql: `INSERT INTO attachments (id, tenant_id, item_id, r2_key, filename, size, content_type, created_at)
                SELECT ?, ?, ?, ?, ?, ?, ?, ?
                WHERE EXISTS (SELECT 1 FROM items WHERE id = ? AND tenant_id = ?)
                  AND NOT EXISTS (SELECT 1 FROM attachments WHERE id = ?)`,
        params: [attachmentId, accountId, itemId, key, item.image.filename, picture.file.byteLength, picture.contentType, madeAt, itemId, accountId, attachmentId],
      });
      change('thumbnail_attachment_id', attachmentId);
    }

    // Noon of the day it was finished, `finished` days before the day it is written.
    if (item.finished !== undefined) change('completed_at', hoursBefore(item.finished * 24 - 12));
    if (item.waiting) {
      // Waiting since the day before at noon, and the due date the wait gave is the person's own.
      const since = hoursBefore(WAITING_FOR_DAYS * 24 - 12);
      change('waiting_since', since);
      change('due_date_set_at', since);
      change('due_date_chosen_at', since);
    }
    if (whole.stage !== undefined && filed) change('stage_id', filed.stages.get(whole.stage));
    if (whole.inside?.length) {
      change('children_count', whole.inside.length);
      change('children_done', whole.inside.filter((child) => child.finished !== undefined).length);
    }
    if (set.length > 0) {
      statements.push({
        sql: `UPDATE items SET ${set.join(', ')} WHERE id = ? AND tenant_id = ?`,
        params: [...setTo, itemId, accountId],
      });
    }

    for (const association of demoAssociations(item, dashboard)) {
      associationsSoFar += 1;
      const associationId = demoId(DEMO_ASSOCIATION, associationsSoFar);
      statements.push({
        sql: `INSERT INTO associations (id, tenant_id, item_id, kind, label, created_at)
                SELECT ?, ?, ?, ?, ?, ?
                WHERE EXISTS (SELECT 1 FROM items WHERE id = ? AND tenant_id = ?)
                  AND NOT EXISTS (SELECT 1 FROM associations WHERE id = ?)`,
        params: [
          associationId,
          accountId,
          itemId,
          association.kind,
          association.label,
          madeAt,
          itemId,
          accountId,
          associationId,
        ],
      });
    }
    return { itemId, madeAt };
  }
}
