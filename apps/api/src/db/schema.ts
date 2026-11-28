import { check, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import type { Role } from '@cockpit/shared';

/**
 * The register, in D1: which accounts exist, who the users are, which of them
 * are currently signed in, and which account a source's own name for somebody
 * points at - and nothing else. An account's own data - its workspaces,
 * dashboards, items, associations and change log - lives in that account's
 * store (src/accounts/schema.ts), never here.
 *
 * Every table here is the register precisely because it answers a question
 * asked *before* any account is known: which people can sign in, whether this
 * cookie belongs to one of them, which account that person owns, and whose a
 * pushed message is ("Save a Teams message to Cockpit", issue 486). There is
 * nowhere else to ask them, and the split is then enforced by the platform
 * rather than by discipline - a Worker cannot join D1 to a Durable Object at
 * all.
 *
 * The split is the account storage decision
 * ([account-storage-options.md](../../../../docs/account-storage-options.md)):
 * the register is global, queried before any account is known, and small, so it
 * stays where a query can reach it without a name to address. The table is
 * still called `tenants`, and the column that carries an account's name through
 * every row of its store is still `tenant_id` - renaming them would be a
 * separate change, and the schema conventions the architecture records are
 * written in those words.
 *
 * The conventions the database enforces rather than trusting its callers to
 * ("The database is the second lock" in the architecture's schema
 * conventions) apply here as much as in a store: the table is STRICT, and a
 * CHECK holds `created_at` to an ISO-8601 instant. drizzle-kit cannot emit
 * STRICT, so every migration adds it by hand and
 * tests/integration/db/constraints.test.ts is the guard that a regenerated one
 * has not quietly dropped it.
 *
 * **D1 still has the four tables an account's data used to live in**, and this
 * file deliberately no longer describes them. Removing them is a *contract*
 * step and belongs to a later release, per "Migrations and rollback" in
 * docs/deployment.md: every deploy applies migrations before the new code goes
 * live, so dropping them in the same release would leave the old code reading
 * tables that are already gone, and promoting an earlier commit - the first and
 * cheapest way back - would leave it that way. Keeping them is also what makes
 * that rollback work at all, since the rows they hold are exactly what the old
 * code reads. `drizzle-kit generate` will emit the four `DROP TABLE`s the day
 * that release is taken; until then it is one command away and deliberately not
 * run.
 */
export const tenants = sqliteTable(
  'tenants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    createdAt: text('created_at').notNull(),
  },
  () => [
    check(
      'tenants_created_at_is_timestamp',
      sql.raw(
        `created_at IS NULL OR (datetime(created_at) IS NOT NULL` +
          ` AND substr(created_at, 11, 1) = 'T' AND substr(created_at, -1) = 'Z'` +
          ` AND length(created_at) >= 20` +
          ` AND date(created_at) = substr(created_at, 1, 10))`,
      ),
    ),
  ],
);

/**
 * The same "this column holds an ISO-8601 instant" CHECK the register's own
 * `created_at` carries, written once now that four more columns need it. The
 * SQL it emits is identical, so a regenerated migration is unchanged by it.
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
 * The people who use this Cockpit. One user owns one account, which is what
 * makes signing in as somebody else land you somewhere completely separate:
 * `account_id` is the only place that mapping exists, it is read by the gate
 * and by nothing else, and every account query downstream is already addressed
 * by that name.
 *
 * **`role` decides who can open the admin pages** ("See who can sign in, on a
 * page only an admin can open", issue 230), which is `auth/admin.ts` and is the
 * only thing that reads it. It was carried unenforced from "Sign in by picking
 * a name, each user in their own account" (issue 86) so that role logic would
 * not have to be retrofitted through every query later - the bet that turn
 * made, and the gate arrived without a migration behind it.
 *
 * **There is no secret on a user, and there will not be one.** Google-only and
 * passwordless means no password storage, no reset flow and no email
 * verification anywhere in the system (docs/architecture.md, "App login").
 * What identifies a person instead is the two columns below.
 *
 * **Both are optional, and what enforces them is a unique index rather than
 * NOT NULL** ("Record the Google account each user signs in with", issue 195).
 * Requiring them would mean rebuilding this table, which is the manoeuvre that
 * nearly emptied the register once ("Make the database enforce the schema
 * conventions, not just the callers", issue 69) - and a row with no address
 * needs no constraint to keep it out, because there is no address for a Google
 * account to match. Nothing reads either column yet; the sign-in that does is
 * "Sign in with Google, and retire the list of names" (issue 196).
 */
export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** The account whose store holds this user's workspaces and items. */
    accountId: text('account_id')
      .notNull()
      .references(() => tenants.id),
    // Typed as the two roles there are, which the CHECK below already enforces:
    // the constraint is what makes it true and this is what lets the compiler
    // know, so a read of this column does not widen to `string` on its way into
    // the contract.
    role: text('role').$type<Role>().notNull(),
    /**
     * The address of the Google account this person signs in with, and how
     * the register recognises them the first time: an admin adds somebody by
     * it, and somebody who signs in unadded arrives with it.
     *
     * **An address is held as it is written, and the index that keeps two
     * people from sharing one compares it the same way.** So whatever comes to
     * write one - signing in, or adding a user from the command line - is what
     * has to settle on a single spelling before it gets here, since two rows
     * differing only in case would both be allowed in and only one of them
     * would ever be found.
     */
    email: text('email'),
    /**
     * What Google calls this person, learned the first time they sign in.
     *
     * It is kept *as well as* the address because the two answer different
     * questions: an address is how somebody is recognised the first time, and can be
     * changed or handed to a new owner, while this never changes and is never
     * reissued. So the address is how somebody is recognised the first time and
     * this is how they are recognised afterwards - which is what stops a
     * changed address locking a person out, and stops a reassigned one
     * inheriting their account.
     */
    googleSubject: text('google_subject'),
    /**
     * When somebody's access was taken away, or `NULL` for everybody who still
     * has it ("Take somebody's access away without taking their work", issue
     * 233).
     *
     * **Absent means enabled**, which is what lets the column arrive without a
     * backfill: every row that predates it has access, and a register that has
     * never disabled anybody is one where this is `NULL` throughout.
     *
     * **No CHECK on it, unlike every other time here.** Adding one to a table
     * that exists rebuilds it in SQLite, which is the manoeuvre that nearly
     * emptied the register once ("Make the database enforce the schema
     * conventions, not just the callers", issue 69) - and the same reason
     * `email` and `google_subject` arrived without constraints (migration
     * 0010). What is written here is one function's `toISOString()`, and what
     * is read is only whether it is there.
     */
    disabledAt: text('disabled_at'),
    /**
     * When this person last signed in, deliberately - a real round trip with
     * Google, or a press of "Continue as guest" - `NULL` for somebody who
     * never has ("Show when each person last signed in, on the admin page",
     * issue 342).
     *
     * **Written once, at `auth/register.ts`'s `startVisit`, and nowhere else.**
     * A session sliding its own expiry (`extendSession`) is not a fresh sign-in
     * and must not move it, which is the whole point of the column: the
     * register already knew *whether* somebody had signed in, from
     * `google_subject` being set, and what this adds is *when*.
     *
     * **No CHECK, for the reason `disabled_at` has none**: adding one to a table
     * that exists rebuilds it in SQLite, which is the manoeuvre that nearly
     * emptied the register once ("Make the database enforce the schema
     * conventions, not just the callers", issue 69).
     */
    lastSignedInAt: text('last_signed_in_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    check('users_role_is_known', sql.raw(`role IN ('user', 'admin')`)),
    check('users_created_at_is_timestamp', isTimestamp('created_at')),
    // Unique rather than merely indexed: two people sharing an address would be
    // an ambiguous sign-in, and two sharing a Google identity is the same
    // question asked the other way round. SQLite counts NULLs as distinct, so
    // any number of users can be waiting for one.
    //
    // They are created by a migration of their own, after the one that adds the
    // columns, because they are the only statements here that can fail on the
    // data they find - and a file that fails partway is re-run whole by the next
    // deploy, which `ALTER TABLE ADD COLUMN` cannot survive.
    uniqueIndex('users_email').on(table.email),
    uniqueIndex('users_google_subject').on(table.googleSubject),
  ],
);

/**
 * Which account and Workspace a source's own name for somebody points at
 * ("Save a Teams message to Cockpit", issue 486).
 *
 * **In the register because it is the question asked before any account is
 * known**, which is exactly what the tables above have in common: one
 * inbound address receives a saved message for every connected account at
 * once, and a Worker cannot join a Durable Object to anything. Without this,
 * matching a push would mean waking every account's store in turn.
 *
 * **A hint, never the authority.** The connection itself lives in the
 * account's own store, and a row here is confirmed against it before anything
 * is written - so a row left behind by a disconnect resolves to nothing rather
 * than to somebody's Workspace (`connectors/directory.ts`).
 *
 * It holds no credential, no display name and nothing a person wrote: the
 * source's own key, and where to go and ask.
 *
 * **A register backup does not carry it**, the same as a sign-in: what a
 * backup holds is which accounts and people exist (`registerContents`,
 * accounts/register.ts). So a restored environment lists its connections and
 * files nothing pushed to them until each is connected again - one press,
 * and the only way to lose nothing would be to rebuild this from every
 * account's store as it is restored.
 */
export const connectorDirectory = sqliteTable(
  'connector_directory',
  {
    /** Which source - `teams` today (`@cockpit/shared`). */
    connectorId: text('connector_id').notNull(),
    /** Which account at that source, in the source's own terms (tenant and object id for Microsoft). */
    externalAccountKey: text('external_account_key').notNull(),
    accountId: text('account_id')
      .notNull()
      .references(() => tenants.id),
    workspaceId: text('workspace_id').notNull(),
    connectedAt: text('connected_at').notNull(),
  },
  (table) => [
    // One row per connection, matching the store's own uniqueness exactly
    // (`connector_accounts_one_per_account`), so connecting the same account
    // again refreshes this row the way it refreshes that one.
    primaryKey({
      columns: [table.connectorId, table.externalAccountKey, table.accountId, table.workspaceId],
    }),
    // What a push reads: every Workspace that has connected this account at
    // this source, most recently connected first.
    index('connector_directory_account_at_source').on(
      table.connectorId,
      table.externalAccountKey,
      table.connectedAt,
    ),
    check('connector_directory_connected_at_is_timestamp', isTimestamp('connected_at')),
  ],
);

/**
 * Which account an Email to Cockpit address belongs to ("Get an Email to
 * Cockpit address, and receive mail at it", issue 1466): the random part
 * before the `@`, and the account to ask.
 *
 * **In the register because a mail arrives naming only its address**, the
 * question `connector_directory` above answers for a push: nothing else can
 * say whose store to open.
 *
 * **A hint, never the authority.** The account's own store holds the address
 * (`account_email_address`), and a row here it does not confirm is treated as
 * an address nobody holds and swept (`email/register.ts`). So a row left by a
 * renewal or a turning off stopped halfway rejects mail rather than reaching
 * the account.
 *
 * **One row per random part, account-wide unique**, so two accounts can never
 * share one: a collision is refused as any duplicate is. `held_at` names the
 * row that was read, so a sweep never deletes one written since.
 *
 * **A register backup does not carry it**, as it carries no connection
 * (`connector_directory` above): a restored account has to make a new address.
 */
export const emailAddresses = sqliteTable(
  'email_addresses',
  {
    localPart: text('local_part').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => tenants.id),
    heldAt: text('held_at').notNull(),
  },
  (table) => [
    // What deleting somebody, and forgetting one account's address, reach by.
    index('email_addresses_account').on(table.accountId),
    check('email_addresses_held_at_is_timestamp', isTimestamp('held_at')),
  ],
);

/**
 * A sign-in that is still current: the cookie's value, whose it is, and when it
 * stops being believed.
 *
 * The row is the authority and the cookie is only a name for it, which is what
 * makes signing out final: the row goes, and the same cookie value afterwards
 * matches nothing. Expiry is stored rather than inferred from `created_at`
 * because it slides - every request that uses a sign-in pushes it out again -
 * so the column is the only thing that knows when it ends.
 *
 * **Nothing sweeps up expired rows, and that is a known gap rather than an
 * oversight.** A sign-in that runs out stops being believed the moment it is
 * next offered - the check is on `expires_at`, not on the row existing - so an
 * old row is dead weight and never a way in. What it costs is one small row per
 * sign-in, forever, in a register with two people in it. Deleting them belongs
 * to a scheduled job, and that is its own piece of work rather than a `DELETE`
 * smuggled into the request path.
 */
export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (table) => [
    index('sessions_user').on(table.userId),
    check('sessions_created_at_is_timestamp', isTimestamp('created_at')),
    check('sessions_expires_at_is_timestamp', isTimestamp('expires_at')),
  ],
);

/**
 * One row per deliberate sign-in, a named user's or a guest's ("Record every
 * sign-in, with guest activity, for 12 months", issue 653): the history the
 * admin's Usage window reads, which `users.last_signed_in_at` cannot be since
 * it keeps only the latest.
 *
 * **Keyed by the sign-in's own session id**, which is what lets a guest's
 * counters be bumped by the request doing the action, naming nothing but the
 * session it arrived on. There is deliberately no foreign key to `sessions`:
 * a session ends at sign-out or expiry and the history outlives it.
 *
 * **A guest's row has no `user_id`.** Every guest is the same shared user, so
 * the id says nothing, and a row pointing at it would be deleted with nobody
 * and attributed to nobody; null is what marks the row a guest's, and it ages
 * out after 12 months instead. A named user's rows go when they are deleted.
 *
 * **`country` and `referrer_host` are display text, never trusted**: the
 * country is Cloudflare's own metadata and the referrer is client-supplied,
 * reduced to a host and length-capped before it is written. No address is kept.
 */
export const signIns = sqliteTable(
  'sign_ins',
  {
    sessionId: text('session_id').primaryKey(),
    userId: text('user_id').references(() => users.id),
    at: text('at').notNull(),
    country: text('country'),
    referrerHost: text('referrer_host'),
    itemsCaptured: integer('items_captured').notNull().default(0),
    dashboardsOpened: integer('dashboards_opened').notNull().default(0),
  },
  (table) => [
    // What the nightly purge and the Usage window's bounded read both range over.
    index('sign_ins_at').on(table.at),
    index('sign_ins_user').on(table.userId),
    check('sign_ins_at_is_timestamp', isTimestamp('at')),
  ],
);

/**
 * One row per attempt at a call to a provider that may cost money ("Record
 * every Claude call Cockpit makes, and keep the record for 12 months", issue
 * 917), written by the gateway (`src/gateway/`) once the attempt has settled.
 * Kept 12 months and removed by the nightly run, like `sign_ins`.
 *
 * **No foreign key to `users` or `tenants`, and nothing copied from them
 * but their ids.** A row outlives the user it names, so their spend can
 * still be counted. Those ids are made from the person's name
 * (`user-anna`), so a row keeps that slug for its 12 months, and is handed
 * on with the id to whoever is next added under the same name.
 *
 * **Never the prompt, the answer, or more of a key than its last 4
 * characters** - what the Console shows beside the workspace id.
 */
export const providerCalls = sqliteTable(
  'provider_calls',
  {
    id: integer('id').primaryKey(),
    /** When the attempt started. */
    at: text('at').notNull(),
    /** What was asked: `clean-up-a-note`, `suggest-a-filing`. */
    operation: text('operation').notNull(),
    /** The prompt file the call was built from, e.g. `clean-up-a-note.v11`. */
    promptVersion: text('prompt_version'),
    /** What started it: `captured-in-app`, `mcp`, `connector:teams`, `panel-settled`. */
    triggeredBy: text('triggered_by'),
    accountName: text('account_name'),
    userId: text('user_id'),
    itemId: text('item_id'),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    /** Whose money: `cockpit-anthropic-key`. */
    paidBy: text('paid_by').notNull(),
    /** Which of theirs: the Anthropic workspace id, where the key is scoped to one. */
    paidByAccount: text('paid_by_account'),
    /** The key's last 4 characters, as the Console shows them. */
    paidByKeyEnding: text('paid_by_key_ending'),
    outcome: text('outcome').$type<'ok' | 'error' | 'timed-out'>().notNull(),
    /** The provider's HTTP status, where it answered with one. */
    status: integer('status'),
    durationMs: integer('duration_ms').notNull(),
    tokensIn: integer('tokens_in'),
    cacheRead: integer('cache_read'),
    cacheWrite: integer('cache_write'),
    tokensOut: integer('tokens_out'),
    /**
     * Which system made the call: `production`, `staging`, `ci` or `local`. A
     * row written before there was one is production's own, which is what the
     * default says of it.
     */
    environment: text('environment').notNull().default('production'),
    /**
     * What the attempt cost in US dollars, from the price list deployed where
     * the row was written (`src/gateway/prices.ts`), and never recomputed.
     * Blank where there is no price or no token count - never 0 for "unknown".
     */
    costUsd: real('cost_usd'),
    /** The pull request a CI contract run made the call for. */
    pullRequest: integer('pull_request'),
    /** The GitHub Actions run a CI contract run made the call in. */
    runId: integer('run_id'),
    /** The branch checked out where a local call was made. */
    branch: text('branch'),
  },
  (table) => [
    // What the nightly purge and an export's period both range over.
    index('provider_calls_at').on(table.at),
    check('provider_calls_at_is_timestamp', isTimestamp('at')),
    check('provider_calls_outcome_is_known', sql`outcome IN ('ok', 'error', 'timed-out')`),
  ],
);
