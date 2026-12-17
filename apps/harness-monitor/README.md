# The Harness Monitor

Shows what building Cockpit costs and how long it takes: the tokens Claude Code spends, how long pull
requests take, which jobs are unstable, which tests exist and which were skipped, and what Cockpit's own
Claude calls cost. The pages explain themselves, so this file does not.

Why it is a separate service, and what it may read from Cockpit, is under "The Harness Monitor" in
[the architecture](../../docs/architecture.md). Its look is in [the design system](../../docs/design-system.md).

## Where the data comes from

| What | Who sends it | When |
|---|---|---|
| Claude Code's requests | the Stop hook, `scripts/report-usage.mjs` | after each turn of a session |
| Requests the hook missed | `pnpm harness:upload`, from a computer's own logs | by hand |
| `main`'s CI runs and attempts | [`tools/ci-stability`](../../tools/ci-stability/README.md) | after each finished CI run on `main` |
| Attempts on other branches | `tools/ci-stability` | every night |
| Merged pull requests' times and timelines | [`tools/cycle-time`](../../tools/cycle-time/README.md) | every night |
| What each pull request's tests selected | [`tools/selection`](../../tools/selection/README.md) | every night |
| The list of tests, for `main` and each open pull request | [`tools/test-explorer`](../../tools/test-explorer/README.md) | after CI finishes |

The Monitor fetches the rest itself, in jobs listed in `src/jobs.ts`:

| Job | What it does | When |
|---|---|---|
| `linking` | reads from GitHub which pull request, issue and engineer each branch belongs to | hourly |
| `prices` | fetches LiteLLM's public price list and prices the requests waiting for one | daily |
| `rebuild` | works out all totals again from the stored requests, and decides credit | daily, after `prices` |
| `claude-calls` | copies Cockpit's Claude calls from production | every 12 hours |

## Rules that are easy to break

### Counting requests

- **A request is counted once, by its request id.** One already stored is ignored, because the hook, an
  upload and a forked session can all send the same request.
- **Totals are added in the same batch as the rows, from the rows that batch really inserted.** Otherwise
  overlapping sends would count a request twice.
- **Pages read the totals, never the requests**, except one pull request's page and the CSV export.
- **The requests are the source and the totals are derived.** The nightly rebuild deletes every total and
  works it out again. Run it by hand after a change to the day rule or a new column in the totals.
- **Never delete a request.** Those from cloud sessions exist nowhere else.

### Cost

- **A request is priced once and keeps that cost**, whatever prices do later.
- **A request without a price is empty, never 0.** It stays out of every total in dollars, with a warning. `src/price-overrides.json` wins over LiteLLM for the models it names.
- **Cockpit's Claude calls keep the cost production gave them**, and are never added to Claude Code's.
- **Work on a branch with no pull request is credited to the one its session went on to build**: the branch
  of the next request in that session that has one, else of the last before it.
- **Credit reaches the issue, the engineer and the outcome, never the pull request**, whose
  own cost holds only its own branches. Work outside the process, or with no phase, gets no credit.
- **An issue's cost is counted under its parent**, so work split over several pull requests is one row.

### Time

- **Every day is a Belgian day, and every time shown is Belgian**, for every reader. Use `src/belgium.ts`
  for all dates. The CSV exports keep UTC.
- **Work a day out from the request's exact time, never from the day stored on its row.** Older rows hold a
  UTC day.

### What arrives from CI

- **The tool decides, the Monitor checks and stores.** How a pull request's time is split, whether a run
  passed and which tests were skipped come from the tool that sends them. Do not work them out again here.
- **The Monitor may count and compare stored rows**: totals, medians, verdicts, and whether a failure was
  flaky because a later attempt on the same commit passed.
- **A batch with one row of the wrong shape is refused whole**, and the answer names the row.
- **A re-send replaces what is stored under the same key, with everything beneath it**, so sending twice
  never doubles a row and a later verdict wins. The key is the run, the attempt, or the pull request.
- **So never re-send a pull request whose CI runs GitHub has dropped** (after 90 days). It would replace the
  stored rounds with fewer. Sending its timeline alone is safe.
- **What was not recorded is null, never 0.** Older rows lack the fields added since.
- **The tests are stored as documents, and only the latest is kept.** A new set is shown only once all its
  parts have arrived. A pull request's set is deleted when it merges or closes.
- **A pull request's own code never runs beside the write key.** Its tests are sent by a workflow on `main`
  that reads them as data.

### Cockpit's Claude calls

- **`src/claude-call-shape.ts` is the Monitor's own copy of the shape** in
  `packages/shared/src/api/claude-calls-feed.ts`, because the two share no code. Change both.
- **An unexpected field refuses the whole page, and the import stays stuck there.** So before Cockpit sends
  a new field, deploy a Monitor that takes calls with and without it.
- **A copy is kept for 12 months**, as in production. The rebuild deletes older ones.

### No user data

- **Everything stored here can be read by anyone.** Store no email address, conversation text, account or
  item. The people it names are GitHub logins, from public pull requests.
- **A refusal from the import names the field, never its value**, because the costs page shows it.

### Pages and jobs

- **Build the cache key from the page's own parsed choices, never from the address as typed.** Otherwise
  stray parameters let public traffic past the cache and into the database.
- **A job can run twice or overlap, and there is no lock.** Make each safe to repeat, and store its result
  and its new place in one batch, so that a failed run changes nothing.
- **Keep a run within 50 database queries and 50 outside calls.** Bind many rows as one JSON value instead
  of one statement per row.
- **Raise `SIZING_VERSION` in `src/linking.ts` when linking reads something new from a pull request.** The
  next run then reads them all again, once.

## The answers as JSON

`/stability`, `/cycle-time`, `/selection` and `/tests` answer JSON with `?format=json`. Scripts and skills
read them, so renaming a field breaks a reader.

- `/stability` and `/cycle-time` take `period` (`7d`, `30d`, `90d` or `all`). `/cycle-time` carries the test
  time against its limit, which the merge check reads.
- `/selection` takes the same, or `14d`, and `job` (`both`, `test` or `e2e`). It judges by the thresholds the
  last send carried.
- `/tests` takes `pr=<number>` for an open pull request's tests.

## Running, changing and deploying it

```bash
pnpm dev:harness                              # migrates the local database, starts it, prints the address and a local key
pnpm --filter @harness-monitor/worker test    # or name the test file you are changing
pnpm harness:run <job>                        # starts a job now
```

- **After a migration, write `database-schema.json` again.** `tests/integration/schema-file.test.ts` fails
  until you do, and names the command.
- **Every merge to `main` that touches this folder deploys it to production.** There is no staging, so
  migrations only add, and a later one removes.
- Setup, keys, backfills and starting jobs on production are in [deployment.md](../../docs/deployment.md),
  "The Harness Monitor".
