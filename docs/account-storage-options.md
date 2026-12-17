# Where an account's data lives

**Decided and built: one Durable Object per account.** The register of users, sessions and accounts stays in D1. How the code uses this is in [architecture.md](architecture.md), "One store per account, and `tenant_id` stays".

## The decision

| Option | Verdict | Reason |
|---|---|---|
| One D1 database shared by all accounts | Rejected | D1 runs one query at a time, so one person's mail sync would hold up everybody else. All accounts also share one 10 GB limit. |
| One D1 database per account | Rejected | A database is bound when the Worker is deployed, so a new account needs a deploy. A binding missing from `wrangler.jsonc` silently cuts an account off from its data. |
| **One Durable Object per account** | **Chosen** | It is reached by name and created on first use, so no account appears in configuration. |
| A separate Worker per account | Rejected | Made for running customers' own code. Every update would mean many deployments. |

**The price is that a schema change runs inside somebody's request**, the first time an account is opened after a deploy. No step before the deploy can apply it to every account.

## What was measured

On a development computer, recorded on 1 September 2026, so the sizes matter more than the exact figures:

| Schema change | Extra time for the first request |
|---|---|
| Adding a column, up to 20,000 Items | none |
| Rewriting a table of 2,000 Items | 6 ms |
| Rewriting a table of 20,000 Items | 90 ms |
| A migration that cannot apply | every account answers with an error; the data stays intact |

## What follows from it

- **A bad schema change breaks every account, one at a time as each is opened.** Separate stores do not protect against it, because the code is shared. `apps/api/tests/integration/accounts/aged-store.test.ts` checks this before a deploy, and `/health` after it.
- **Drizzle's own migrator hides the cause**, reporting only `Rollback`. `apps/api/src/accounts/up-to-date.ts` replaces it.
- **The time a change takes cannot be logged from inside the object**: a Worker's clock stands still while it computes. Measure it from outside.
- **The live-updates stream stays in the Worker.** An open connection keeps a Durable Object running and billed. Only WebSockets avoid that.
- **Cloudflare makes no preview addresses for a Worker with a Durable Object**; see [deployment.md](deployment.md).

## What would reverse it

- Schema changes turning out much slower on Cloudflare than on a computer, where storage is a local file.
- Accounts left unopened for months failing on a combination of changes. The test starts from every earlier version, but its rows are made up.
- A need to join the register with account data in one query, which this design makes impossible.
