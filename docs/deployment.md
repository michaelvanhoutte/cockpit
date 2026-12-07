# Deployment, Environments, and Branching

How Cockpit runs on Cloudflare, which branch reaches which environment, and the
decisions behind both. Architecture §9 records *that* the platform is
Cloudflare and why; this document records *how*, and it is the runbook.

## 1. The branch model

**Decision: trunk-based, one long-lived branch.** `main` is the trunk;
everything else is a short-lived branch, gated by its pull request and
deployed nowhere (§4). **Merging deploys to staging; production is a separate,
deliberate promotion.**

```
  claude/swipe    ●───● ┐
  claude/panel  ●───●   │  gates run per pull request; nothing is deployed
                    ┌───┴───┐
  main ──●──────────●───────●───────●────────►  staging      (automatic; cron + queues run here)
                            │       │
                            └───────┴─ click Promote, pinned to one commit
                                       ↓
                                       production
```

| Trigger | Result |
|---|---|
| push to any branch | the gates run; nothing is deployed |
| merge PR into `main` | staging deploys automatically |
| run **Promote to production** | that commit deploys to production |

The rules:

- **`main` receives only squash-merged PRs**, so the trunk reads as one commit per unit of work.
- **Production is never deployed by merging.** It is a `workflow_dispatch` run of
  `.github/workflows/deploy-production.yml`, so shipping is an act rather than a side effect.
- **The promotion is pinned to a commit.** The workflow takes an optional `sha`
  (blank means current `main` HEAD), because `main` moves and deploying "main"
  would ship whatever landed between the soak and the click. It **refuses any sha
  that is not an ancestor of `main`**, so a commit that never passed CI cannot
  reach production by mistyping.
- **No hotfix branch, and no back-merge rule.** An urgent fix is an ordinary
  branch and an ordinary PR; promoting it is the same click. This is the clearest
  win over a two-branch model, which needs a `hotfix/*` path precisely because its
  long-lived branches can diverge.

### Why staging exists, and why it is not a branch

Staging classically solves multi-team integration, and Cockpit has one developer.
Since §4 it is also the first place a change runs deployed at all. It earns its
place for a narrower reason: **staging is the only environment besides production
where cron triggers and queue consumers run continuously against a database that
accumulates state.** Nothing else runs long enough to age an OAuth token into a
refresh, trip the dead-man's switch, or meet a migration applied to a table that
already has rows — precisely the failure modes architecture's "Observability"
calls hardest to detect.

**That argument justifies a staging *environment*, not a staging *branch*.** An
earlier draft gave staging its own long-lived `dev` branch, buying the soak at the
price of two branches to keep in sync, a promotion merge and a `hotfix/*` path
with a mandatory back-merge. Pointing staging at the trunk buys the same soak for
one branch, and the gate moves from "which branch is it on" to "has someone chosen
to ship it".

**Rejected: Git Flow.** Release branches coordinate a versioned artifact shipped
to people who install it; Cockpit is one continuously-deployed Worker.

**Rejected: `main` auto-deploying to production.** The simplest model, and the one
to fall back to if promotion becomes a rubber stamp. Rejected while the
background-jobs layer is young, because it would make production the first place a
cron trigger or queue consumer ever runs.

### Naming and commits

Branch names carry no mechanical meaning — the workflows trigger off the pull
request regardless of prefix — so `claude/<slug>` stays: the slug says what the
change is and the prefix records that it was agent-generated.

The changelog value people want from branch prefixes is taken in commit messages
instead: **Conventional Commits on the squash-merge message into `main`**. Writing
the message at merge time gives exactly one well-formed commit per feature, with
no commitlint hook to install and nothing for an agent to get wrong.

## 2. The environments

| | Deployed by | Worker | Database | Cron/Queues | URL |
|---|---|---|---|---|---|
| **production** | manual promotion | `cockpit` | `cockpit` | yes | `cockpit.vanhoutte-michael.workers.dev` |
| **staging** | every commit on `main` | `cockpit-staging` | `cockpit-staging` | yes | `cockpit-staging.vanhoutte-michael.workers.dev` |

There is no third environment for the application; branches are deployed nowhere,
per "No branch environments" (§4). A Wrangler environment named `local` does
exist in `apps/api/wrangler.jsonc` and is deployed nowhere either: it is what
`pnpm dev` and the browser suite run, and its only difference is that it has no
Workers AI binding — which has no local simulator, so a local run that declared
one would need a Cloudflare account to start at all ("Flag a captured note that
says what another one already said", issue 407).
A third *GitHub* environment, `github-pages`, does exist beside these two and holds no
part of the app: it is where CI publishes the architecture page, whose front page is
`/architecture/services-design.html` (`tools/architecture/README.md`), and a redirect at each address the harness reports
had there. Those reports (cycle time, test selection, tests and CI stability) are
pages of the Harness Monitor, drawn from the rows CI sends it ("The Harness Monitor"
below). Every date on the architecture page is the Belgian day in Belgian
format, *22 Oct 2026*, whoever reads it, written by one module
(`scripts/lib/belgian-time.mjs`), except its cron schedules, which stay UTC as
Cloudflare runs them; the model file beside it stays ISO UTC.

**Publishing.** `publish.yml`, called from `ci.yml`'s `Publish` job on every merge and from
`nightly.yml`'s own after the architecture page is drawn, deploys the newest
architecture page and writes each redirect, built from the repository variable
`HARNESS_MONITOR_URL` with the query and hash kept:

| Old address | Redirects to |
|---|---|
| `/` | the Monitor's `/tests` |
| `/cycle-time/` and `/lead-time/` | `/cycle-time` |
| `/selection/` | `/selection` |
| `/stability/` | `/stability` |

A JSON file cannot redirect, so the old `model.json` addresses (`/cycle-time/`,
`/lead-time/`, `/selection/` and `/stability/` each with `model.json`) answer 404.
Whatever read one reads the Monitor's page at the same address with `?format=json`
instead (`/cycle-time`, `/selection`, `/stability`). The shapes
differ from the old models': `harness-cost-review` names the fields it reads. Only
`/architecture/model.json` stays on Pages, where the next architecture run reads it
for its *What changed* section. Without the variable no redirect is written and
the run says so.

**Both are reachable by anyone who knows the URL**, with Cockpit's own sign-in the
only thing in the way — see "Secrets and access" for what that is worth today. The
showcase is still this repository rather than either instance.

**Both hold real data from 7 September 2026, and neither is re-seeded, wiped or
restored over.** Production is the work itself. Staging accumulates old rows on
purpose, and those rows are the only proof that a migration — and the code either
side of it — still reads what is already there, which is what
expand-then-contract in "Migrations and rollback" exists to keep true. Take a
`pnpm backup:export --env production` before anything that writes to production.
Staging needs no backup before an update (a merge, a store change, a command that
rewrites rows), since a lost staging row costs a test fixture, not anyone's work;
nothing may still delete, wipe or restore over it. This is about the
work: three things may still remove *that*, and each is named where it is
argued — a recovery, in "Migrations and rollback", the F3 suite deleting its
own, under "Deferred, with reasons", and an admin deleting somebody, which takes
that person's account with them by design (the functional definition's "Admin
pages"; "Delete a user, and the account they owned with them", issue 234).
Sign-in rows are not in it and never were: they come and go as people use the
product, deleted by signing out, by taking somebody's access away ("Take
somebody's access away without taking their work", issue 233) and by deleting
them, and one is re-made by signing in. **Nor is the guest account**, which the
product puts back to its demonstration every night ("Reset the guest account to
its seeded state", issue 356) — argued beside `pnpm guest:reset`, in "Migrations
and rollback".

Production therefore **lags `main` by design**. `git log <promoted-sha>..main`
answers "what is merged but not live"; the promotion run's summary records which
commit shipped.

**Every environment, the Harness Monitor's included, is on one Cloudflare account
on Workers Paid ($5/month).** Size a run against its per-invocation ceilings:
**10,000 subrequests**, calls out and calls to Cloudflare's own services alike,
**1,000 D1 queries**, and 30 seconds of CPU time for a request (configurable to 5
minutes) or a cron run, 15 minutes for a schedule an hour or more apart.
Usage past an included allowance is billed rather than refused, so no allowance
stops the app; these are what grow the bill:

| Service | Included | Past it | What spends it |
|---|---|---|---|
| Queues | 1,000,000 operations a month | $0.40 a million | both environments; a message costs three (write, read, delete), so each pulled connection's checks spend about 26,000 a month, a Gmail connection not yet reconnected included, and some three dozen spend the million alone |
| KV | 1,000,000 writes a month | $5 a million | only connected apps: registering an app, the consent page, trading a code and every refresh each write to `OAUTH_KV`, and so does noting when an app last read a Panel, at most once in ten minutes per app |
| Durable Objects | 1,000,000 requests and 400,000 GB-s a month | $0.15 a million requests, $12.50 a million GB-s | each account's store |
| D1 | 25 billion rows read and 50 million written a month | $0.001 a million read, $1 a million written | three databases, Cockpit's two and the Harness Monitor's, each allowed 10 GB |
| Workers AI | 10,000 neurons a day | $0.011 per 1,000 | embeddings and transcription |

### The Harness Monitor

A second, separate service: Worker `harness-monitor` with its own D1 database `harness-monitor`, in `apps/harness-monitor`. It shares no code or binding with Cockpit ("The Harness Monitor" in the architecture document says why), and only one secret value, `USAGE_READ_TOKEN`, below. It is on Cockpit's Cloudflare account, so the plan and ceilings above are its too.

| | Deployed by | Worker | Database | Cron | URL |
|---|---|---|---|---|---|
| **production** | every merge to `main` touching `apps/harness-monitor` (`deploy-harness-monitor.yml`) | `harness-monitor` | `harness-monitor` | hourly: branch linking; daily, 03:10 UTC: fetch the price list and price waiting rows; 03:20 UTC: rebuild the daily totals; 00:30 and 12:30 UTC: copy Cockpit's Claude calls from production (separate invocations, each sized to 50 queries) | `harness-monitor.<subdomain>.workers.dev` |

- **No staging.** Migrations are expand-then-contract like Cockpit's; D1's point-in-time restore is the backstop, since rows from cloud sessions exist nowhere else. The workflow applies migrations, then deploys.
- **The costs, pull request, Claude calls, CI stability, cycle time and test selection pages, and the tests' answer, are cached at the edge** for `PAGE_CACHE_SECONDS` (`wrangler.jsonc`, 300) **only once a custom domain or route is attached**, because Cloudflare's Cache API does nothing on `workers.dev`. Until then every view reads D1: the costs pages from the totals alone, the CI stability page from every stored run or attempt in the period, the cycle time page from every stored pull request in it, and test selection's pages and JSON answer from its stored pull requests and, for what ran more than needed, cycle time's check rows. A cached request costs no database read, and a new report shows within that time. Local runs and tests set it to 0.
- **The costs table opens in each grouping's own order** (pull requests and issues newest first, categories in pipeline order, days newest first), and `sort=total` puts it dearest first; engineers are always by total. The sort is part of the page's address, so the cache keeps each order as its own page.
- **Reading the pages is public; writing rows, re-placing them and starting jobs need the write key**, the Worker secret `HARNESS_WRITE_KEY`, sent as `Authorization: Bearer <key>`. Unset, every write is refused. Rotate it with `wrangler secret put HARNESS_WRITE_KEY` and update each holder of it.
- **Prices come from LiteLLM's public file** (`raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json`, no secret), fetched by the daily cron. To correct or add a model before LiteLLM does, edit `apps/harness-monitor/src/price-overrides.json` (USD per million tokens; it wins over LiteLLM for the models it names). The page shows what the last price run did, or why its fetch failed.
- **Files left out of a pull request's size** (lockfiles, snapshots, generated files) are the patterns in `apps/harness-monitor/src/excluded-files.json`, written as in `.gitignore`. A change to the list reaches a pull request when linking next reads it; `pnpm harness:run linking --full` reads them all.
- **Branch linking needs a GitHub token**, the Worker secret `GITHUB_TOKEN`. Without it the hourly job records "Skipped" as its last run on the page. Make it as a **fine-grained personal access token** owned by the repository owner, with *Only select repositories* set to this repository, and these repository permissions, all read-only: *Pull requests*, *Issues*, *Metadata*. Nothing else; it can then read but never write. Put it on the Worker with `pnpm exec wrangler secret put GITHUB_TOKEN` (in `apps/harness-monitor`), and renew it before it expires: an expired token fails every run and the page shows the error beside the time of the last run. The repository is read from `GITHUB_REPOSITORY` in `wrangler.jsonc`.
- **Copying Cockpit's Claude calls needs `USAGE_READ_TOKEN` on the Worker**, the same value Cockpit's production holds (its row in "Secrets and access" below): `pnpm exec wrangler secret put USAGE_READ_TOKEN` in `apps/harness-monitor`. Production's address is `COCKPIT_URL` in `wrangler.jsonc`. Without either, the 12-hourly job records "Skipped" as its last run on the page.
- **Locally**, `pnpm dev:harness` (or `pnpm --filter @harness-monitor/worker dev`) applies the local migrations and runs the Worker on this checkout's own port (`harnessMonitor` in `scripts/lib/ports.mjs`), printing the address and a local-only write key. It sets no GitHub token, so linking reports itself skipped, and points `COCKPIT_URL` at this checkout's own API, never production; the import skips without `USAGE_READ_TOKEN` in `apps/harness-monitor/.dev.vars`, and fails until `apps/api/.dev.vars` holds the same value. Fire any job on that address with `pnpm harness:run`.
- **Start a job now with `pnpm harness:run <linking [--full]|prices|rebuild|claude-calls>`**, with `HARNESS_MONITOR_URL` and `HARNESS_WRITE_KEY` set as for the hook. Use it after putting a token or a price override on the Worker, or to find out why a scheduled run did nothing: it runs the schedule's own code on the live Worker, prints what it did or the error it met, and exits non-zero on failure. `prices` starts again until a run prices nothing more (one run is capped), then starts `rebuild` once, since the page's dollars follow the rebuilt totals; a failed run stops the command without rebuilding. `linking`, `rebuild` and `claude-calls` run once; run `claude-calls` again while it reports more to read, as a first import catching up on production's record will. The page shows the run within a few minutes where it is cached (`PAGE_CACHE_SECONDS`), at once otherwise. A command that times out after five minutes may still be running: read its last run on the page.
- **After a deploy that changes the day rule, or whose migration adds a column to the totals or a key they are credited by, run the rebuild once by hand**: `pnpm harness:run rebuild`, or `curl -X POST -H "Authorization: Bearer $HARNESS_WRITE_KEY" "$HARNESS_MONITOR_URL/v1/jobs/rebuild"`. Daily totals, session starts and the pages' days are Belgian days derived from each request's exact time, and the rebuild recomputes every total from the request rows; the nightly one would too, within a day. Until it runs, a changed day rule leaves the totals already stored under the UTC days the previous rule gave, beside new ones, an added column reads zero on every day stored before it, and nothing is credited to a pull request's issue and engineer until it has. It is safe to run again, or after a run that failed, and never touches the request rows; it does drop the copies of Cockpit's Claude calls made more than 12 months ago, as every nightly rebuild does.
- **Re-link from the first pull request with `pnpm harness:run linking --full`** when a branch that has a pull request still has no link after linking caught up. It restarts linking's progress from the first pull request and rewrites links, which all come from GitHub; it never touches the usage rows. If it reports more to read, run `pnpm harness:run linking` without `--full` until it catches up, since `--full` again would start over. Linking with no stored place, or one GitHub no longer accepts, reads from the first pull request by itself and needs no `--full`.
- **The database id lives in a repository variable**, `HARNESS_MONITOR_DATABASE_ID`, which the workflow writes into `wrangler.jsonc` for the run. Until it is set the workflow reports a notice and deploys nothing, so merging this before the bootstrap below fails nothing.

**Bootstrap, once, by a person** (the workflow cannot: it needs the database to exist). The Cloudflare token and account id are the repository secrets Cockpit's workflows already use.

```bash
cd apps/harness-monitor
pnpm exec wrangler d1 create harness-monitor        # note the returned database_id
pnpm exec wrangler secret put HARNESS_WRITE_KEY     # needs the Worker to exist: run `deploy` first if it refuses
```

1. Create the database and note its id.
2. Set the repository variable `HARNESS_MONITOR_DATABASE_ID` to that id (it is not a secret).
3. Run the workflow *Deploy Harness Monitor* by hand once; it migrates and deploys.
4. Put `HARNESS_WRITE_KEY` on the Worker with a long random value, and keep a copy for the hook and the history upload that will send with it.
5. Open `https://harness-monitor.<subdomain>.workers.dev/`: it says there is nothing in the period.

**Where the usage hook finds the key.** The Stop hook in `.claude/settings.json` (`scripts/report-usage.mjs`) reads two environment variables and does nothing unless both are set: `HARNESS_WRITE_KEY` (the key from step 4) and `HARNESS_MONITOR_URL` (the Worker's address, no path). Set them in each place a session runs:

| Where | How |
|---|---|
| `@claude` runs in Actions | secret `HARNESS_WRITE_KEY` and variable `HARNESS_MONITOR_URL` on the repository; `claude.yml` passes both |
| Cloud sessions | the key as an environment secret and the address as an environment variable, in the cloud environment's settings |
| Desktop and terminal sessions | both as user environment variables, then restart Claude Code. If a desktop session shows project hooks do not fire there, register a one-time launcher: a user-level hook in `~/.claude/settings.json` that reads the session's working directory from the hook's stdin and runs the project's script from there, since the desktop app ignores project hooks |

The hook never sends conversation text, and a request it could not send goes again on the next turn.

**Uploading past sessions.** Run `pnpm harness:upload` on each desktop machine, once after its hook is set up, to send the requests the hook never saw in that machine's local logs for this repository. It needs the same two variables, and prints how many requests it sent, how many the monitor already had, and how many log lines it could not read. Re-running it is safe: a stored request is ignored. Run it before removing worktrees, since a branch whose worktree is gone has lost its marks, and its requests are then placed only by the process step their session was in. Cloud sessions' logs are deleted with their containers, so the hook is the only way those reach the monitor. `pnpm harness:upload --re-place` instead places each stored local Unphased request from 21 Sep on again by the hook's current rule, where that rule puts it in Scoping & planning, After push, Process review or Outside the process, sending only request ids and phases; cloud sessions' rows, and requests the rule puts in any other phase, stay Unphased. Dump the database first, from the repository root so wrangler finds the database by name rather than by `wrangler.jsonc`'s placeholder id (`node apps/harness-monitor/node_modules/wrangler/bin/wrangler.js d1 export harness-monitor --remote --output <file>`), since it rewrites stored rows, and run `pnpm harness:run rebuild` after it, since the costs page reads totals it leaves stale. It is safe to re-run: only a row still Unphased changes.

**CI stability's runs and the attempts on every branch, cycle time's pull requests, test selection's pull requests, `main`'s tests and each open pull request's tests reach the Monitor from CI.** Set the repository secret `HARNESS_WRITE_KEY` (the key from step 4) and the repository variable `HARNESS_MONITOR_URL` (the Worker's address, no path) first; until both are set, each job below records a notice and sends nothing, and fails nothing. Besides the `@claude` runs above, only these jobs hold them, all on `main`'s own code and never a pull request's:

| Job | Sends |
|---|---|
| `Stability` in `ci.yml`, on every merge to `main` | each run, job and step from the newest run the Monitor holds less two days, and each attempt of those runs with its failed jobs' tests from the newest attempt it holds less two days, or the last 30 days of either when it holds none |
| *Stability backfill* (`stability-backfill.yml`), by hand | the runs and attempts of the window it is given |
| `Branch attempts` in `nightly.yml`, every night | each attempt of every run on a branch other than `main`'s (a pull request's run, or a push to another branch), from the newest of those the Monitor holds less two days, or the last 30 days when it holds none: its verdict, branch and pull request, and for a failed one its failed jobs and their tests. It fails, naming where it stopped, when the run budget (800 runs) or a refused request stops it |
| `Tests snapshot` in `ci.yml`, on every merge to `main` that `Test Explorer` runs on | the model `Test Explorer` built, as the tree, each area's source lines and the switch that shows them, or nothing when the Monitor already shows this commit's or a newer one's |
| *Pull request tests* (`pr-tests.yml`), when CI finishes on a pull request from a branch of this repository | the model that run's `Test Explorer` built, as `Tests snapshot` sends it, filed under the pull request number GitHub gives the run; nothing for a fork, a run that is not the pull request's latest push, or one with no model. It alone holds the key for a pull request's tests, and reads the artifact as data, never running the pull request's code |
| `Cycle time` in `nightly.yml`, every night | each pull request merged since the newest merge the Monitor holds less two days, or the last 14 days when it holds none, with its rounds, their checks and its timeline |
| *Cycle time backfill* (`cycle-time-backfill.yml`), by hand | the pull requests merged in the window it is given, or with `timelines-only` their timelines alone |
| `Selection` in `nightly.yml`, every night | each pull request merged since the newest merge the Monitor holds less two days, or the last 14 days when it holds none, with what its Test and E2E jobs selected and the chain that picked each file, its misses, and the bars' thresholds |
| *Selection backfill* (`selection-backfill.yml`), by hand | the pull requests merged in the window it is given |

**Backfill CI stability once the secret and variable are set**: in the Actions tab, run *Stability backfill* on `main` with `from` 90 days ago and `to` empty. It reads newest first and stops at the run budget, 800 runs or about nine days of `main`, failing and naming the `to` day it reached; run it again with the same `from` and that `to` until it passes. A merge before its first run fails the `Stability` job's send the same way, naming a backfill, since its 30 days are more than the budget reads. Leave an hour between runs, and between a run and a merge, since each spends about 800 requests of the hourly allowance of 1,000 that every workflow shares, as the `Stability` job does. Newest first keeps the Monitor's newest run today's, so no merge in between reads further back than its own page. GitHub keeps 90 days of runs, so each day of waiting loses one. Sending a window again stores each run once.

**Backfill every branch's CI attempts since 1 October once, from your machine, after `Branch attempts` has run once** (so the key and address are known to work): with `HARNESS_MONITOR_URL` and `HARNESS_WRITE_KEY` set to production's in your shell and `gh` signed in (or `GH_TOKEN` set), run `pnpm stability:backfill`. It sends `main`'s runs and attempts a week at a time, then every other branch's attempts a day at a time, oldest first, as the two jobs above send them, and where a failed job has no record of its tests it reads them from GitHub's annotations or its job log, which no job does. October takes about 2,700 of your token's 5,000 hourly requests and about ten minutes, so run it with the hour's allowance unspent. A stop (a spent allowance, a refused batch) names where to carry on, `pnpm stability:backfill --from <day> --only <main|branches>`; running it again, or a window twice, stores each attempt once. A branch attempt is stored with the pull request GitHub still lists for its run, which is none once the pull request has closed, so most of October's carry their branch alone.

**Backfill cycle time once the secret and variable are set**: run *Cycle time backfill* on `main` with `from` 90 days ago and `to` empty, the same way. It reads the pull requests newest first and stops at its pull budget, 120 pull requests or about six days of merges, failing and naming the `to` day it reached; run it again with the same `from` and that `to` until it passes. Each run spends about 900 requests of the hourly allowance, so leave an hour between runs and before a night's `Cycle time` job. Sending a window again stores each pull request once, with whatever a later look found: a fluke, a record added to its body. Never send a pull request again once its first push is older than the 90 days of runs GitHub keeps, on the day that run of the backfill starts: its stored row is replaced without the rounds GitHub no longer keeps, and with its writing and local time worked out without them.

**Give stored pull requests their timelines with `timelines-only`**, which is safe at any age: it sends each pull request's timeline alone, stored beside the pull request the Monitor holds, and never replaces the pull request, its rounds or its checks. Dump the Monitor's database first, as for `--re-place` above, then run *Cycle time backfill* on `main` with `from` 90 days ago, `to` empty and `timelines-only` ticked, re-running with the `--from` and `--to` it names until it passes, an hour apart as above. A round whose job list GitHub no longer holds is stored with no lanes, unless lanes are already stored for it, which it keeps. A run the hourly allowance cut short of the job lists fails, saying so; run the same window again once it resets. A timeline for a pull request the Monitor does not hold, or whose rounds differ from the stored ones, is refused and named while every other is stored, and the run fails; running it again refuses it again, so send its pull request first, or leave it with whatever timeline it already has.

**Backfill test selection once the secret and variable are set**: run *Selection backfill* on `main` with `from` 90 days ago and `to` empty, the same way. It stops at its pull budget, 70 pull requests or about three days of merges, since each pull request costs about twelve requests; run it again with the same `from` and the `to` day it names until it passes. Leave an hour between runs and before a night's `Selection` job. A 90-day backfill writes about 600,000 file rows in all (a pull request that ran a package whole stores every file of it). Sending a window again stores each pull request once, with a miss found since.

### The Android widget

`apps/android-widget` is the one part of Cockpit that is **released, not deployed**. The Worker and the web app update from the origin: a deploy reaches every open tab. An installed Android app cannot, so the widget is **the one versioned artefact**, an APK on a GitHub Release, cut by pushing a tag `widget-v1.2.3` (`widget-release.yml`), installed by hand and replaced only by installing the next. A release carries the production build alone; the staging build (separate application ID, its own origin and its own return address) is made by an engineer with `./gradlew assembleStagingDebug` in `apps/android-widget`.

- **What a release may change.** The reads under `/apps` only gain fields and the widget ignores the ones it does not know, so a new Cockpit never needs a new widget. A change that cannot be additive gets a `v2` address, and retiring `v1` answers `410` with "the app needs a newer version", which the widget shows as *Update Cockpit widget*, opening the release page. Nothing else checks for an update, so **release a widget that reads `v2` and let the owner's phone have it before `v1` is retired.**
- **`OAUTH_KV` is the limit if many phones install it.** Every widget on a phone shares one sign-in whose access token lasts an hour, so a phone renews about 24 times a day, and each renewal writes to `OAUTH_KV` where Claude's connection already spends the monthly allowance in "The environments". Noting that an app last read a Panel adds at most 144 writes a day (one in ten minutes). A phone therefore costs the order of 200 writes a day, some 6,000 a month: fine for a handful of phones, and a couple of hundred would spend the million. Past it the writes are billed, not refused.
- **The signing key is the owner's, made once, and cannot be replaced.** Android installs an update only over an app signed with the same key, so **a lost key means every phone uninstalls the widget, and signs in again, before a differently signed one will install.** The workflow only reads it, from four repository secrets.

**Making the key, once, by the owner.**

1. Make it: `keytool -genkeypair -v -keystore cockpit-widget-release.jks -alias cockpit-widget -keyalg RSA -keysize 4096 -validity 10000`. It asks for a keystore password and a key password (the same one is fine) and a name for the certificate.
2. Note the SHA-256 fingerprint it prints, or print it again with `keytool -list -v -keystore cockpit-widget-release.jks -alias cockpit-widget`.
3. **Keep two offline copies** of `cockpit-widget-release.jks` and of both passwords, somewhere that is not this repository and not only on one computer. Never commit it: `.gitignore` refuses `*.jks`.
4. Encode it: in PowerShell `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cockpit-widget-release.jks")) | Set-Clipboard`, elsewhere `base64 -w0 cockpit-widget-release.jks`.
5. Store the four repository secrets (Settings › Secrets and variables › Actions, or `gh secret set <name>`): `WIDGET_KEYSTORE_BASE64` (the text from step 4), `WIDGET_KEYSTORE_PASSWORD`, `WIDGET_KEY_ALIAS` (`cockpit-widget`) and `WIDGET_KEY_PASSWORD`.
6. Cut the first release: `git tag widget-v1.0.0` then `git push origin widget-v1.0.0`. The run's summary prints the fingerprint of the key that signed the APK: **it must equal the one noted in step 2.** The release appears on the repository's Releases page; the tests run first, so a release that fails them is not cut.
7. On the phone, open that page, download the APK and install it (Android asks once to allow installs from the browser). A later release installs over this one and keeps the sign-in.

## 3. One Worker serves the whole application

Not Pages plus a separate API Worker. One Worker per environment serves the Hono
API, the SSE stream, the queue consumers, the cron triggers and the built SPA, via
[Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/).
One deploy, one origin, no CORS, and no split-brain about which half of the app a
request belongs to. It is also the current Cloudflare answer: Pages is being
absorbed into Workers.

The routing rule lives in `apps/api/wrangler.jsonc`:

- `run_worker_first` sends the application's own prefixes to the Worker: `/v1/*`, `/health` and `/ingress/*`, plus what an MCP client or a connected app reaches — `/mcp`, `/mcp/*`, `/apps`, `/apps/*`, `/oauth/*` and `/.well-known/oauth-*` ("Connect Claude to Cockpit, and capture an item from it", issue 599; "Read a Panel from an app allowed only to read, and open Capture from its address", issue 1445), and `/share-target`, which only a share the service worker did not take reaches ("Share photos, files and links into Cockpit from Android's share sheet", issue 789).
- Everything else is served from `apps/web/dist` **before the Worker runs**, so a cold page load bills no Worker invocation.
- `not_found_handling: "single-page-application"` returns `index.html` for unmatched paths, so client-side routes deep-link.

The service worker refuses to intercept the same prefixes
(`navigateFallbackDenylist` in `apps/web/vite.config.ts`), and Vite's dev proxy
forwards them (`server.proxy` there): **for this application's own prefixes the
three lists must be kept in sync.**

**They are not the same list, and the difference is load-bearing.** The denylist
also carries `/cdn-cgi/`, which must never appear in `run_worker_first`: it is Cloudflare's,
answered at the edge before assets or the Worker see it. Leaving it out of the
denylist once stopped a sign-in finishing at all — the cached shell answered a
navigation to a URL that was never ours to serve, so the request never left the
browser.

Because `assets.directory` points at `../web/dist`, the web app must be built
before the API is deployed or run with `wrangler dev`. `pnpm build` first.

## 4. No branch environments

**Removed, deliberately.** A branch used to get its own URL on every push. It
cannot any more, and rebuilding the capability costs more than it is worth. Both
halves are argued below, because "we deleted the preview environment" reads as
neglect a year later.

Gone: `deploy-preview.yml`, the `cockpit-preview` Wrangler environment,
`scripts/branch-alias.sh` and the CI step that asserted it. What replaces it is
nothing — a pull request runs the gates in `ci.yml` and deploys nowhere.

### Why it could not stay

Cloudflare does not generate version preview URLs for a Worker that implements a
Durable Object, and since "Account data moves into a per-account store" (issue 84)
this one does. Mechanism and symptoms below.

### Why nothing replaced it

| | Click through before merge | Cost |
|---|---|---|
| Keep the job as a rehearsal, no URL | no | a workflow that deploys nothing anyone can see |
| A Worker per branch, every push | yes | a Worker and a database created and reaped per branch, on every push |
| A Worker per branch, on request | yes | the same lifecycle, when asked |
| **Remove it** | no | no rehearsal against real Cloudflare before merge |

The two that keep the capability cost a per-branch Worker and database to create
and reap, which is a workflow to maintain for a green check nobody looks at.
Between the two that give it up, the rehearsal is the smaller loss and the larger
residue. Removing it leaves nothing to explain.

**One reason has since gone.** These options used to founder on something sharper
than lifecycle — a branch Worker could not be gated cheaply, because Access on a
`workers.dev` URL is per Worker and `.workers.dev` supports no wildcard
subdomains, so the account-level policy covering preview URLs reached nothing. No
environment is gated any more (see "Secrets and access"), so that cost is zero and
only the lifecycle argument above is still standing. It is still enough, and it is
worth knowing which leg was kicked away if this is ever reopened.

### What it costs, stated plainly

**Nothing is deployed anywhere until a branch merges.** A migration or
configuration that fails only against the real platform now surfaces on
**staging, after the merge**: `main` is briefly a commit whose staging deploy is
red, and the fix is an ordinary branch and an ordinary pull request.

That is not hypothetical — the Durable Object migration error below was caught
before merge by exactly the step this section removes. The trade is accepted with
that example in view: one deploy-time surprise per platform limitation, against a
workflow, a Worker and a database maintained permanently.

**What still gates a branch:** `ci.yml` on every pull request — typecheck, the
lint layer, the fast test tiers, the browser tier against its own local stack,
the build, the script tests and the concept registry. Nothing about *code*
correctness moved.

### Removing the infrastructure

The repository no longer references them, but the `cockpit-preview` Worker and D1
database still exist on Cloudflare. Deleting them is **one-time and
irreversible**, done by hand because nothing here should be able to delete
infrastructure on its own:

```bash
wrangler delete cockpit-preview
wrangler d1 delete cockpit-preview
```

Neither holds anything but `seed.sql` fixtures, and leaving them costs nothing but
a stale dashboard row, so this is cleanup rather than a requirement.

### Preview URLs and Durable Objects are mutually exclusive

**Measured, then confirmed against Cloudflare's
[preview URLs page](https://developers.cloudflare.com/workers/configuration/previews/):**

> Preview URLs are not generated for Workers that implement a Durable Object,
> including Containers and Sandbox Workers.

**How it presents is the dangerous part.** `wrangler versions upload` still
succeeds, so the Preview check passes — it asserts that the upload happened, not
that anything is reachable. The workflow then *constructs* the alias URL from the
alias it passed rather than reading one back from Wrangler, and comments it on the
pull request. So a pull request carries a green check and a URL that looks right
and answers with a placeholder. The tell in the log is that Wrangler prints no
`Version Preview URL:` line at all.

### A Durable Object class cannot be introduced by a preview

**Measured, not inferred**, on the first preview deploy that carried one:

```
Version upload failed. You attempted to upload a version of a Worker that
includes a Durable Object migration, but migrations must be fully applied via
a non-versioned deployment. [code: 10211]
```

Previews use `wrangler versions upload`, and Cloudflare will not apply a Durable
Object migration through it. Staging and production are unaffected: both run
`wrangler deploy`, which applies migrations as part of the deploy.

So a **new** Durable Object class had to reach the preview Worker once by hand,
**from the branch that introduces the class** — the command deploys the working
tree you are standing in, and a tree without the class introduces nothing:

```bash
# from the repository root of that branch's checkout or worktree
pnpm --filter @cockpit/api exec wrangler deploy --env <that Worker's environment>
```

`pnpm ... exec` because `wrangler` is a devDependency of `apps/api`; it also needs
`apps/web/dist` to exist, so `pnpm build` first if it is missing.

**Written as history, not as an instruction:** §4 removed the environment this was
run against, and nothing uploads a version any more. It is kept because the rule
outlives its cause — a Durable Object migration cannot travel by version upload,
and the next thing that uploads one will meet it, whether that is a returning
preview or a gradual deployment.

The same held for account data, more sharply: every preview version ran under the
one preview Worker, sharing its Durable Object namespace and therefore the *same*
account store, so a branch adding a change to `apps/api/src/accounts/changes.ts`
applied it to the store every other branch was reading. That part does not come
back with a returning branch environment: a Worker per branch has its own Durable
Object namespace, so such a change would reach nothing but that branch's own store.

**What is genuinely given up:** two branch environments with incompatible
migrations to the *register* will collide, because a migration applied by one is
immediately visible to every other. There is no mitigation, only a detection
story — deploying applies migrations first, so the branch that breaks is the
branch that notices. If this bites, the recorded escalation is per-branch
databases, which the account's plan allows.

### The footgun this configuration exists to defuse

**Preview versions inherit the top-level bindings by default, which means a
preview reads and writes the production database unless something stops it** — a
real and [documented gap](https://github.com/cloudflare/cloudflare-docs/issues/23377)
people hit after migrating from Pages.

What stops it here: `d1_databases` is a **non-inheritable** Wrangler config key,
so each `[env.*]` block declares its own database, and every deploy command passes
`--env` explicitly rather than relying on `CLOUDFLARE_ENV`. Production uses
`--env=""`, which targets the top-level environment explicitly; Wrangler warns on
a bare `deploy` once any environment exists, precisely to stop an accidental
production ship.

`assets` and `observability` *are* inheritable, so environments do not repeat
them. `queues` is **not**, which is why each environment names its own queue -
`cockpit-enrichment` and `cockpit-enrichment-staging` - since a shared name
would have staging consuming production's messages and writing to production's
accounts.

Verified rather than assumed: a marker row inserted into the preview database
appeared on the preview URL of the day and on neither staging nor production.

## 5. Migrations and rollback

**This section is about the register.** An account's own store is brought up to
date lazily, by the first request that opens it after a deploy, because nothing
can reach a Durable Object before one exists. Two consequences for any change to
`apps/api/src/accounts/changes.ts`: a change that will not apply takes down every
account, one at a time as each is opened, so the deploy-time gate D1 gives for
free is not there; and **a change that has shipped must never be edited**, because
accounts that already applied it will not apply it again.

The gate that replaces the deploy-time one is
`apps/api/tests/integration/accounts/aged-store.test.ts`: it brings a store no
account owns up to every point in the list, fills it with rows, and applies the
rest. A test rather than a workflow step, because `pnpm test` already runs before
both deploys, so a red one already stops the deploy. **An update that creates a
table needs a row adding to that file's fixtures in the same change**, or the next
update meets an empty table and the gate quietly goes back to proving what opening
a new account already proves.

Every deploy applies migrations **before** the new code goes live, so new code
never meets an old schema. The inverse window is real and unavoidable: for the
seconds between the migration and the deploy, the **old** code runs against the
**new** schema.

**Therefore migrations must be expand-then-contract, never destructive in a single
release.** Add a column, deploy code that writes both, remove the old one in a
later release. A migration that drops or renames a column in the same release as
the code change will fail requests during that window.

Promotion interacts with this in one direction. Promoting a commit several ahead
applies every pending migration in order, which is fine. **Promoting an earlier
commit does not un-apply anything**, so a rollback by promotion runs old code
against a newer schema — exactly the case expand-contract makes safe and
destructive migrations make fatal.

**Every contract half puts a floor under how far back promotion can go**, and
the floor is the release that stopped using what was removed. `preview` was
dropped from `items` by `0014-drop-item-preview` ("Drop the preview column, once
nothing reads it", issue 161); every release from "Edit an item's title and
description on a form of its own" (issue 159) onwards reads a subset of the
columns an account has, and anything older names `preview` and fails every Item
read. Promoting back past the floor is recovered by a restore rather than by
another promotion. **A contract half is also promoted only after the data has
been read rather than reasoned about** — for that one,
`SELECT COUNT(*) FROM items WHERE preview IS NOT NULL` over the accounts in a
production `pnpm backup:export`, because "nothing writes it" is a claim about
code and the rows are somebody's text.

**A one-shot backfill puts a softer floor under promotion, and it is easy to
miss** — the rows already there are fine in both directions, and the rows made
*while the older release runs* are not. `0018-title-from-captured-message` gives
a title to every Item captured before capture wrote one; an account records it
as applied and never runs it again, so an Item captured after a rollback by
promotion keeps the empty title that release still writes, and reads *Untitled*
once the newer one is back. The repair is another change carrying the same
statements rather than a restore, both being idempotent — but it is a repair,
so a rollback past a backfill is a decision to make rather than a promotion to
run.

Rollback, in order of preference:

1. **Re-promote the previous commit.** Run *Promote to production* with the previous `sha`. Fast, touches no data, safe because of expand-contract.
2. **Redeploy the previous Worker version** without git: `wrangler versions list` then `wrangler versions deploy <id>`. Use when the commit that shipped is not obvious.
3. **Revert the commit** on `main`, let staging pick it up, then promote. The slowest, and right when the bad change should also leave the trunk.
4. **D1 Time Travel** for the register — 30 days of point-in-time recovery, in place: `wrangler d1 time-travel restore cockpit --timestamp <iso8601>`. It covers the register only, D1 being the only thing it speaks to, and it cannot produce a file or move one environment into another. **It is itself a deletion**: everything written to the register since that timestamp is gone, and the account stores it does not speak to carry on holding rows that now point at people the register no longer has. Export first. **`pnpm backup:export` is the other half** and does both, across the register and every account's store ("Take a backup of an environment, or of one user", issue 208):

```bash
pnpm backup:export --env production --out ./backups/2026-09-06
pnpm backup:export --env production --out ./backups/anna --user tenant-anna
pnpm backup:export --env production --out ./backups --dated
pnpm backup:export --env production --out ./backups/latest --force
```

`--out` has to be new or empty. `--dated` writes into a new `<env>-<UTC time>` folder inside it (`<env>-<user>-<UTC time>` with `--user`), so one folder holds every environment's backups, sorted by environment and then date. `--force` replaces an earlier backup there, and refuses a folder holding anything else; the earlier one is set aside as `<out>.replaced` and removed only once the new one is in place. A leftover `<out>.partial` or `<out>.replaced` is a run that did not finish, and refuses the next run until it is looked at.

Each reads that environment's own `BACKUP_TOKEN` from `backup-tokens.json`, along with the subdomain the address is built from — see "Secrets and access" below.

And `pnpm backup:restore` puts one back, an environment or one user at a time:

```bash
pnpm backup:restore --env staging --from ./backups/2026-09-06 --force
```

**It replaces an account rather than merging into one**, so an account already holding data is refused without `--force`, and any target but `local` has to be confirmed by typing its name. **`--force` against a deployed environment is a deletion**, both of them holding real data since 7 September 2026: it is for putting an account back that lost something, never for making a restore go through, and what it is about to replace is exported first. Accounts are written before the register, so a user never exists pointing at a store that has not arrived, and a run that stops partway names the accounts that went in. **Since "Sign in with any Google account, so a recruiter doesn't need to be added first" (issue 343), a store with no register row can be claimed**: somebody signing in for the first time under a name that derives its id is given it, data and all. So re-run a restore that stopped straight away, and after a Time Travel rollback put back the register rows of accounts made since the timestamp before anybody signs in. A backup taken from a version newer than the one running is refused rather than half-applied.

And `pnpm guest:reset` puts the shared guest account back to its demonstration now, rather than at the nightly 03:00 UTC run that does the same thing — for a demo due before then:

```bash
pnpm guest:reset --env production
```

**It can reach the guest account and nothing else**: it names no account, it refuses where the guest's id belongs to a real person — somebody added under the name "Guest" before adding stopped handing it out — and a store holding any other account's rows refuses before anything is dropped. **The rows are one transaction, so one that fails leaves the account as it was.** What is left over is R2 ("Attach a file to an item", issue 441): the guest's attached files are deleted best-effort, awaited after that transaction commits rather than inside it, since R2 cannot be part of a Durable Object's own transaction — a failure there is logged and swallowed rather than reported, so a reset can succeed with the rows fully reset while a rare R2 object from that day is left behind. It asks for no confirmation, unlike a restore, because what it removes is promised to nobody; an environment with no guest account — staging — answers that it has none.

And `pnpm usage:export` writes one environment's usage records — every paid provider call Cockpit made, one row per attempt — from the last N days to a CSV for Excel ("Export a period's usage records as CSV with pnpm usage:export", issue 918):

```bash
pnpm usage:export --env production --days 30 --out ./usage/2026-10.csv
```

`--days` is 1 to 365, the records being kept for twelve months. `--out` has to be a file that does not exist, and is refused rather than written over. It reads that environment's own `BACKUP_TOKEN` from `backup-tokens.json` like `pnpm backup:export`, and only reads: nothing is written to the environment. A token count the provider does not report, and a cost with no price, are empty cells rather than 0, and a user who has since been deleted is their id with an empty name, as is the user of every record another environment sent. The file names users: `usage/` is gitignored, and anywhere else in the checkout is not.

And `pnpm duplicates:backfill` reads the notes that were already in the Inbox when duplicate flagging shipped, so that a duplicate can be caught among them rather than only among notes captured since ("Give every item already there a vector", issue 409):

```bash
pnpm duplicates:backfill --env production
pnpm duplicates:backfill --env production --user tenant-anna --batch 50 --stop-after 500
```

| Flag | What it does |
|---|---|
| `--env` | which environment to read in; required, and anything but `local` is confirmed by typing its name |
| `--user` | one account rather than every registered one |
| `--batch` | how many notes one request reads, 1 to 100, 25 by default |
| `--stop-after` | stop once this many notes have been read, and say what is left |

**It never writes to a note itself**, only to what a note means and which notes repeat each other — `pnpm backup:export` first on production, the same as any other command that writes to it. A note that already has a reading is not read again, so re-running costs nothing for what was done and is how a run that stopped is finished — and a note with nothing written on it is counted and named rather than passed over. A note's own pairs are recomputed each time it is read, not merely appended to, so a reading taken under a since-retired model can lose a pair a person could see before; nothing here deletes a *note*. It skips the guest account, which is reset nightly, so naming it explicitly with `--user` is the only way to spend a reading there. **A command rather than a change to the store**, because a change that has shipped may never be edited and this has to stay re-runnable.

**Pacing it is the operator's, and `--stop-after` is the lever.** A reading is one Workers AI call per note, and a few thousand notes in one sitting can pass the day's included neurons, past which Workers AI is billed ("The environments"); nothing schedules this, so to stay inside them, stop and run it again tomorrow, which picks up exactly where it left off. Left alone it reads everything in one go — the deliberate choice while an account holds hundreds of notes rather than thousands, and the counts it prints are what say when that stops being true.

## 6. Secrets and access

Secrets live in the platform, never in the repository. Per environment, because
they are non-inheritable:

```bash
wrangler secret put <NAME>                 # production
wrangler secret put <NAME> --env staging
```

| Secret | What it is for |
|---|---|
| `BACKUP_TOKEN` | the only thing in front of the operator routes under `/v1/operator/`, which hand back every account's data. **You invent it** — nothing issues it — and put one in **both** environments, since they are not inheritable; an environment without one refuses those routes rather than opening them. **A deployed one has to be long and random** (`openssl rand -base64 32`): it is the whole of the authentication in front of every account's data, so how hard it is to guess is the only thing standing there. Anything will do locally, as long as it is the same string the commands send — see below for where they read it from. |
| `ANTHROPIC_API_KEY` | what Cockpit reads a captured note with ("Clean up a captured note into a clear title and a fuller message", issue 296). Issued in the Anthropic Console; the application's own credential rather than anybody's, so it has no settings screen. **An environment without one works** — every capture succeeds and the Item keeps the title capture wrote — which is exactly why `/health` reports whether it is set: without that, a deployment nobody put a key in enriches nothing for months with every check green, the failure `CLAUDE_CODE_OAUTH_TOKEN` below already records. |
| `USAGE_TOKEN_STAGING`, `USAGE_TOKEN_CI`, `USAGE_TOKEN_LOCAL` | **Production alone.** What each other environment sends the record of its Claude calls to production under ("Record staging's and local Claude calls in production, under a token per environment", issue 1458): staging's Worker, a contract run in CI and a laptop's `pnpm dev`. **Which token arrived is what says which environment the record is**, and each opens `/v1/usage-records` and nothing else, so a leaked one can only add records of its own environment until it is rotated, and rotating one revokes that environment alone. **Invent three, distinct from each other and from `BACKUP_TOKEN`** (`openssl rand -base64 32`); one left unset refuses that environment's records. Staging's and the local one are what those environments hold as `USAGE_RECORDING_TOKEN` below; CI's is the `USAGE_TOKEN_CI` secret in GitHub (CI's secrets, below). **A contract run by hand sends under the local token**, as a laptop's `pnpm dev` does, so its rows read as local with the branch. |
| `USAGE_READ_TOKEN` | What the Harness Monitor reads Cockpit's Claude calls under ("Let the Harness Monitor read Cockpit's Claude calls, without users, under a token of its own", issue 1481): `GET /v1/usage-records?after=<row number>` answers a page of calls paid by Cockpit's Anthropic key, oldest first, with only the columns the Monitor's page shows. **It opens that route and nothing else**: `BACKUP_TOKEN` and the recording tokens are refused there, and unset, the route answers `503` to everyone. **Set it as a Worker secret on Cockpit's production and staging** (`wrangler secret put USAGE_READ_TOKEN`, and again with `--env staging`) **and on the Harness Monitor** under the same name, whose 12-hourly import reads the route with it ("Copy Cockpit's Claude calls into the Harness Monitor every 12 hours, and drop them after 12 months", issue 1482). The Monitor reads production's, so staging's value can differ. **Invent it, distinct from every token above** (`openssl rand -base64 32`). **Rotating it means updating both sides**: until the Monitor holds the new value its imports are refused, and the next run after catches up. A leaked one shows only what the public page shows. |
| `USAGE_RECORDING_TOKEN` | **Staging, and a local `.dev.vars`; never production**, which writes its own records. The same string as production's `USAGE_TOKEN_STAGING` (staging, `wrangler secret put USAGE_RECORDING_TOKEN --env staging`) or `USAGE_TOKEN_LOCAL` (a laptop, in `apps/api/.dev.vars`; the owner hands it over). **Without it a Claude key counts as no key** outside production: a captured note stays as typed and `/health` reports `ai: false`, so nothing is spent that leaves no record, and a contract run is red before its first call. The contract run reads it from the environment or `apps/api/.dev.vars`, and sends over HTTPS to production's address unless `USAGE_RECORDING_URL` is set in the environment. **Staging sends through its `PRODUCTION` binding**, not over that address. |
| `MS_CLIENT_ID`, `MS_CLIENT_SECRET` | the Entra application a Workspace connects its Teams account and its Outlook mailbox through ("Connect a Microsoft Teams source account", issue 485; "Connect Outlook from Settings, wherever the Microsoft client is set", issue 1048) — see "An Entra application" below for what to register. **The client id is a secret here only for want of a registration**: nothing has been registered yet, so a placeholder in `wrangler.jsonc` would be configuration nobody chose; it moves beside `GOOGLE_CLIENT_ID` the day one exists. An environment with neither refuses Connect and works in every other way. **Connecting Teams also needs `MS_BOT_APP_ID`**: the connector is only registered where it is set, and an unregistered source is not found by the connect route. |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` | the Google OAuth client a Workspace connects a Gmail account through ("Connect a Gmail account to a workspace, and disconnect it", issue 724) — see "A Google Cloud project for Gmail" below. **Its own client, never the sign-in one**, because it asks to change mail and is published unverified. An environment with neither does not offer Gmail at all and works in every other way. |
| `MS_BOT_APP_ID` | the Azure Bot resource whose calls this Cockpit believes — the audience of every Bot Framework token a saved Teams message arrives with ("Save a Teams message to Cockpit", issue 486), and see "An Azure Bot" below. An environment without it has no `/ingress/teams/` address at all, which is a 404 rather than a route that refuses everything. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID` | the Twilio account, its auth token and the Verify service that texts a code to a phone being connected ("Connect a phone in Settings by confirming a code texted to it", issue 1335) — see "Twilio" below. **Production alone**: staging has no Twilio and offers no *Text messages*, and `pnpm dev` and the browser suite stand in for Verify with the stub issuer (`TWILIO_VERIFY_ORIGIN`), which approves the code `123456` and texts nothing. |
| `TWILIO_NUMBER` | the Cockpit number a connected phone texts, in international format (`+32…`). **Not a secret**, and put in the secret store beside the others for want of a number bought yet, as `MS_CLIENT_ID` is: it moves to `wrangler.jsonc` the day one exists. **The connector is registered only where all four are set**; an environment without one has no *Text messages* entry and no `/ingress/twilio/` address, a 404 rather than a route that refuses everything. |
| `CONNECTOR_CREDENTIAL_KEY` | what a connected source account's credential is sealed with — 32 random bytes, base64 (`openssl rand -base64 32`), one per environment, invented the way `BACKUP_TOKEN` is. An environment without one stores no credential at all rather than storing one in the clear, which is the point of it. **Losing or rotating it makes every stored credential unreadable**: nobody loses work, and everybody holding a connection disconnects and connects again. The links to an Item's files an agent is sent are sealed under a key derived from it, so rotating it also stops those, which last an hour anyway. |
| `ANTHROPIC_WORKSPACE_ID` | which Anthropic workspace the key belongs to, sent as the `anthropic-workspace-id` header. **Needed when the key is scoped to the organisation rather than to one workspace**, which answers `400 invalid_request_error` without it — a failure that surfaces as a broken integration rather than as a credential's scope, and cost a round trip to diagnose once. Not a secret, and it is put in the secret store anyway rather than in `wrangler.jsonc`: it is half of a credential and means nothing without the other half, so the two are set by one command and read from one place. Leave it unset for a workspace-scoped key; the header is only sent when there is one. Beware the word collision — Anthropic's *workspace* is a billing grouping and has nothing to do with Cockpit's Workspaces. |

**The backup commands need that same value to send, and they read it from `backup-tokens.json` in the checkout** — gitignored, in the shape `backup-tokens.example.json` shows, holding one token per environment and the workers.dev subdomain a deployed address is built from. So `pnpm backup:export --env production` is the whole command: naming the environment picks its token, and staging and production can be backed up one after the other with nothing set in between.

**A file rather than a variable, because the variable is the wrong shape for the job.** There are three environments and one `COCKPIT_BACKUP_TOKEN`, so every run would either set it or inherit whatever the last run left — and the failure that produces is the worst one available: the right command against the wrong environment's token. The arrangement is the one `.dev.vars` already uses for the Worker's own secrets, a local file git never sees beside an example that git does.

`COCKPIT_BACKUP_TOKEN` still wins where it is set, which is what CI wants: one environment, one token, nothing on disk. Passed inline it is out of *argv*, which anybody on the box can read, and not out of your shell history, which records the line as typed — your own user and root can still read it from `ps eww` or `/proc/<pid>/environ`.

CI needs, in GitHub:

| Kind | Name | Value |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | scoped token, created in the Cloudflare dashboard — deploys with it, and the contract run reads what a note means with it, which is why Workers AI: Read is among its scopes |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | `091e6e85f8268ee838089d6fed968585` — the account the same run reaches that model in |
| Secret | `CLAUDE_CODE_OAUTH_TOKEN` | stored by `/install-github-app`, run once from an interactive Claude Code session |
| Secret | `ANTHROPIC_API_KEY` | the same key as above, for the contract run (`.github/workflows/contract.yml`), which is the only place CI talks to a real model |
| Secret | `ANTHROPIC_WORKSPACE_ID` | beside it, for the same reason it is set on the Worker |
| Secret | `USAGE_TOKEN_CI` | the same string as production's `USAGE_TOKEN_CI`, which the contract run sends the record of each Claude call under ("Record every Claude call a contract run makes, as CI or local", issue 1459), passed to the run as `USAGE_RECORDING_TOKEN`. A key without it is a red run before any call, and the rows it makes read as CI with the run and, on a pull request, its number |
| Variable | `CLOUDFLARE_WORKERS_SUBDOMAIN` | `vanhoutte-michael` |

`CLAUDE_CODE_OAUTH_TOKEN` deploys nothing — it is what the review and `@claude`
workflows authenticate with — and it is listed here because a missing secret
presents as a workflow that goes green having done nothing. The readme's
*Development automation* section has the rest.

**Cockpit's own sign-in is all there is in front of either environment**, and
since "Sign in with any Google account, so a recruiter doesn't need to be added
first" (issue 343) it admits any verified Google account, giving one the
register has never seen an account of its own - so both environments are open
to anybody who has one. Each environment has a Google client of its own, so a
secret that leaks from one cannot sign anybody in to the other.

| Kind | Name | Where |
|---|---|---|
| Variable | `GOOGLE_CLIENT_ID` | `apps/api/wrangler.jsonc`, per environment — not a secret |
| Variable | `APP_ORIGIN` | same; must match a registered redirect URI exactly |
| Variable | `GUEST_SIGN_IN` | same, production's block only — see below |
| Variable | `ENVIRONMENT` | same: `production` in production's block and `staging` in staging's. **A Worker with none is local**, which is `pnpm dev`'s; it decides whether a Claude call is recorded in this database or sent to production |
| Binding | `PRODUCTION` | same, staging's block only: a service binding to production's Worker (`cockpit`), which staging's records go through, since Cloudflare refuses a same-account fetch of production's `workers.dev` address ("Send staging's usage records to production through a service binding, since its workers.dev address refuses them", issue 1618). Renaming production's Worker renames it here |
| Variable | `USAGE_RECORDING_URL` | same, staging's block only: production's address, which names the route of each record (staging sends it through `PRODUCTION`). `pnpm dev` reads production's from `APP_ORIGIN` and hands it over, and `USAGE_RECORDING_URL` in the shell that starts it points a local Worker at another one |
| Variable | `WEB_ANALYTICS_URL` | same, production's block only; empty until a person enables Cloudflare Web Analytics for the app and pastes its dashboard address, and an empty value shows no link in Usage |
| Variable | `EMAIL_DOMAIN` | same, per environment, each its own domain; absent until the one-time setup in "Email to Cockpit" below is done, and absent means the environment receives no mail |
| Secret | `GOOGLE_CLIENT_SECRET` | `wrangler secret put`, per environment |

**`GUEST_SIGN_IN` is set on production and deliberately absent from staging**
("Sign in as a guest, without a password", issue 354), which is what makes
staging refuse the guest route: one built SPA is served by both environments, so
the control is on the logon page either way and only the Worker can tell them
apart. Wrangler warns on a staging deploy that a top-level var is missing from
`env.staging.vars`; here that is the configuration, not an oversight.

**`OIDC_ISSUER` is deliberately unset on both**, which means Google for signing
in and for connecting Gmail, and Microsoft for connecting a Teams account
(`apps/api/src/auth/issuer.ts` picks a fallback per flow). Only local
development and the browser suite set it, at the stub issuer they run
(`scripts/lib/stub-issuer.mjs`), which stands in for all three — one issuer to
start, so they drive the same flows without a bypass existing in the deployed
application. Setting it on a deployed environment would point sign-in *and*
connecting at whatever it named: treat it as a secret that happens not to be one.

### A Google OAuth client

Creating one is a person's job and costs nothing: a Google Cloud project needs
no billing account, and `openid email profile` are not sensitive scopes, so no
verification review stands between this and a working sign-in. Per environment,
in the Google Cloud console:

1. **A project**, or the existing one.
2. **The consent screen** — external, with the application name and support
   address. Nothing else is asked for.
3. **An OAuth client**, type *Web application*, with exactly one authorised
   redirect URI: `<APP_ORIGIN>/v1/sign-in/google/callback`. **No `localhost`
   URI**, deliberately: development signs in against the stub issuer, and every
   worktree has ports of its own that would each need registering.
4. **The client id into `wrangler.jsonc`** for that environment, and the secret
   into the platform:

```bash
wrangler secret put GOOGLE_CLIENT_SECRET                 # production
wrangler secret put GOOGLE_CLIENT_SECRET --env staging
```

5. **A real address on each user in that environment's register**, since
   `seed.sql` seeds placeholders that no Google account can hold (it is a public
   repository). This is also the way back if a cutover locks everybody out:

```bash
wrangler d1 execute cockpit --remote \
  --command "UPDATE users SET email = 'you@gmail.com' WHERE id = 'user-michael'"
```

**This is a recorded reversal, and it went both ways.** Both environments used to
be gated with Cloudflare Access, production included, which was itself a
correction of an earlier draft that left production open on the reasoning that
production is the showcase — backwards, since **the showcase is this repository**
rather than a running instance. Access came off on 2026-09-02 ("Remove Cloudflare
Access from staging and production", issue 123), deliberately ahead of the trigger
the architecture had recorded for it: OAuth login shipping. What made that
acceptable *then* is that production held `seed.sql` fixtures rather than real
mail, so the exposure was a demonstration instance rather than somebody's inbox.
**The gap closed on the other side, and before the data arrived**: Google
sign-in was promoted on 2026-09-06 and real data went in from 7 September 2026,
so what stands in front of a deployed environment is the application's own
identity model rather than a perimeter around one.

Every Access application was deleted, the two that gated previews included. There
is nothing left to re-enable, only to rebuild.

**Check what an environment is *running* before taking a perimeter off it, not
what `main` contains.** Production was 28 commits behind when Access came off, and
the sign-in work had landed inside that gap — so for a few minutes production was
not a name picker anybody could click past, it was an API with no gate compiled
into it at all, answering `/v1/workspaces` to anyone. Promoting it closed that.
"Production therefore lags `main` by design" is two sections up; this is the cost
of that lag meeting a change that assumes the lag away.

**Putting a perimeter back is a dashboard job, and its recipe left with this
file.** It was exact and fiddly — one application, two path-scoped destinations,
a Bypass policy, and three traps that each cost a wrong turn — and it now exists
only in the diff that removed it: "Remove Cloudflare Access from staging and
production" (pull request 139). Read it there rather than rediscovering it.

### An Entra application

**Not yet registered anywhere**, which is why `MS_CLIENT_ID` is in the secret
table above rather than in `wrangler.jsonc`: until one exists, a deployed
environment connects nothing and says so in the window ("Connect a Microsoft
Teams source account", issue 485), and offers no Outlook either. What registering one takes, per environment,
in the Microsoft Entra admin centre:

1. **An app registration**, *Accounts in any organizational directory and
   personal Microsoft accounts* — multi-tenant, because whose Microsoft account
   somebody connects is theirs to choose, and it is what makes the `common`
   endpoint the one to ask.
2. **Two redirect URIs**, type *Web*: `<APP_ORIGIN>/v1/connections/teams/callback`
   and `<APP_ORIGIN>/v1/connections/outlook/callback` ("Connect Outlook from
   Settings, wherever the Microsoft client is set", issue 1048). One address per
   connector for every Workspace, for the reason the Google client has one:
   which Workspace asked is carried in a cookie, not in the address.
3. **Delegated `openid`, `profile` and `email` for who somebody is; delegated
   `Chat.Read`, `ChannelMessage.Read.All` and `offline_access` for Teams
   to read chats and channel posts** ("Read pasted Teams links: connecting
   Teams asks for no read permission", issue 1754); **and delegated
   `Mail.ReadWrite` for Outlook**, which reads and changes the signed-in
   person's own mail and is where a tenant may ask an administrator to approve
   Cockpit first, **and delegated `MailboxSettings.Read` for Outlook**, which
   reads the category list that says which categories name a Panel. **Add it
   to the Entra app registration** (API permissions, Microsoft Graph, delegated)
   before this release reaches an environment: Outlook asks for it beside
   `Mail.ReadWrite`, wanted and not required, so a connection made without it
   follows `Cockpit` alone until it is connected again. `ChannelMessage.Read.All` always needs an administrator's
   approval, and `Chat.Read` may. Teams asks for all three, then `Chat.Read`
   and `offline_access`, then none, each time Microsoft says an administrator
   must approve, so a tenant that approves nothing still connects. Teams never
   asks for `Mail.ReadWrite` or `MailboxSettings.Read`, and Outlook asks for them alongside the identity
   scopes and `offline_access`, so the grants are asked separately. Outlook is only offered where this client is set.
4. **A client secret**, and both values into the platform:

```bash
wrangler secret put MS_CLIENT_ID                 # production
wrangler secret put MS_CLIENT_SECRET
wrangler secret put MS_CLIENT_ID --env staging
wrangler secret put MS_CLIENT_SECRET --env staging
```

5. **A sealing key beside them**, per environment:

```bash
wrangler secret put CONNECTOR_CREDENTIAL_KEY     # openssl rand -base64 32
```

**Nothing reads or writes an Outlook mailbox until somebody connects one there**,
and nothing can until this application is registered. The only write is the flag
or the `Cockpit` category on a message, taken off or put back as its Item is
closed or reopened. Disconnecting forgets the sign-in; Microsoft offers no
revoke for one application, so the person removes Cockpit at Microsoft to end
the grant. Each connection is checked through the generic host about every five
minutes, at most 45 calls out a run (`OUTLOOK_CALLS_PER_RUN`).

### An Azure Bot

**Also not registered anywhere yet**, and it is a second registration rather
than more scopes on the one above: a message extension's *action* command needs
a real bot behind it, the bot-less form supporting search commands only ("Save a
Teams message to Cockpit", issue 486;
`packages/connectors/teams/README.md` for the protocol's own quirks). Per
environment:

1. **An Azure Bot resource** with a Microsoft App ID, **single-tenant** (why:
   `packages/connectors/teams/README.md`, "Setting it up"), whose **messaging
   endpoint** is `<APP_ORIGIN>/ingress/teams/messages` and whose **Microsoft
   Teams channel** is enabled.
2. **Its App ID into the platform**, which is what makes the address exist:

```bash
wrangler secret put MS_BOT_APP_ID                # production
wrangler secret put MS_BOT_APP_ID --env staging
```

3. **The Teams app itself**, from `packages/connectors/teams/teams-app/`:
   `node scripts/teams-package.mjs <staging|production>` builds its package
   from the App ID in `app-ids.json` and the origin in `apps/api/wrangler.jsonc`,
   and the `teams-app-upload` skill uploads it in the Teams admin center. The
   tenant's custom-app-upload policy has to allow that — an admin toggle, not a
   licence. What a changed manifest needs afterwards, and what is and is not
   known about where the action is offered, is in
   `packages/connectors/teams/README.md`.

Saving a message needs no Graph scope and no consent prompt: what is saved
arrives in the call itself.

### Twilio

**Production alone.** Steps 1 to 3 are what connecting a phone needs ("Connect a phone in Settings by confirming a code texted to it", issue 1335). **Nothing is texted until somebody asks for a code in Settings**, and each code is a text Cockpit pays for, so the steps that limit where one can go come before the secrets. In the Twilio console:

1. **A Verify service**, under *Verify* › *Services*: the *SMS* channel, a name people recognise on the text (`Cockpit`), and *Fraud Guard* on. Verify holds the code, its ten-minute expiry and its limit on wrong attempts, so Cockpit keeps none of them.
2. **SMS geographic permissions limited to Belgium**, under *Messaging* › *Settings* › *Geo permissions*: only *Belgium* ticked. Cockpit already refuses any number but a Belgian mobile and counts five codes an hour per account; this is the third guard, and the one that still holds if the first two are bypassed.
3. **The service and account into the platform**, production only:

```bash
wrangler secret put TWILIO_ACCOUNT_SID
wrangler secret put TWILIO_AUTH_TOKEN
wrangler secret put TWILIO_VERIFY_SERVICE_SID
```

   `CONNECTOR_CREDENTIAL_KEY` has to be set as well (the last step of "An Entra application" above), since a connection is stored sealed under it. `TWILIO_NUMBER` waits for the number to be bought; the connector is not registered, and *Text messages* not offered, until all four are set.

**Receiving texts** ("Text the Cockpit number and the note lands in the Inbox", issue 1336). The Belgian *Mobile-Business* regulatory bundle on the Twilio account has to be approved before a number can be bought; it blocks nothing in the build or the suites.

4. **Buy a Belgian mobile number** under *Phone Numbers* › *Buy a number*, with the SMS capability, on that approved bundle.
5. **Point it at Cockpit**: on the number, under *Messaging Configuration*, *A message comes in* is a *Webhook*, method `HTTP POST`, to

   ```
   <APP_ORIGIN>/ingress/twilio/sms#rc=3&rp=ct,rt,5xx
   ```

   The part after `#` is Twilio's retry override: it retries three times on a connection or read timeout and on a 5xx, so a text arriving while Cockpit is down is not lost, and `MessageSid` makes a retry one Item. **It is unchecked for incoming messages**, which Twilio documents for webhooks in general: on the first live number, send a text while the Worker is failing and see it delivered again. Without the override a text arriving during an outage is lost and shows only as error 11200 in Twilio's log. Twilio signs the address without the part after `#`, which is also unchecked against a real signed request: if every text is refused with 403 on the first live number, that is the first thing to compare.
6. **Set `TWILIO_NUMBER`** (international format, `+32…`) as in the table above; the connector is registered once all four settings are set, and from then on Settings offers *Text messages* and the address answers.

Cockpit never texts back, so nothing else is configured on the number. A text from a number nobody connected, and any request Twilio did not sign, is dropped; only the signature (`TWILIO_AUTH_TOKEN`) vouches for a request.

**Rotating the auth token** replaces the key every text is checked with, so the order matters: **set the new `TWILIO_AUTH_TOKEN` secret first, then promote the new token in Twilio** (*Account* › *API keys & tokens*, *Auth tokens*: create the secondary token, set the secret to it, promote it). Promoted before the secret is set, every text fails its signature check with 403 in between, and a text arriving then is retried only if the override above works. The same token is Verify's credential for codes, so connecting a phone fails in the same window.

### Email to Cockpit

**Not set up in either environment, and parked**: no environment has a domain that can take it, so mail reaches Cockpit through the Outlook connection instead ("Outlook capture: a mail you Cc or Bcc to your Cockpit alias arrives To do: make it wait for a reply, restart the wait on a chasing mail, and cut quoted history", issue 1760). The address of "Get an Email to Cockpit address, and receive mail at it" (issue 1466) stays built and hidden until `EMAIL_DOMAIN` is set. **Each environment needs a whole domain of its own** on the Cloudflare account, because Cloudflare allows neither alternative:

- **A domain whose mail goes elsewhere** (Exchange, Google Workspace, a forward): turning on Email Routing fails with error 2008, "Non-Cloudflare MX records exist", since its MX records must be Cloudflare's.
- **A subdomain of a shared domain**: a catch-all rule works only on the domain's own name, and a subdomain takes rules for exact addresses only, while every account's address is random.

Done once per environment, by the owner, before the address is offered there:

1. **Add the domain to the Cloudflare account** as a zone, its nameservers moved to Cloudflare, or use one already there that receives no other mail.
2. **Turn on Email Routing for it** (*Compute* › *Email Service* › *Email Routing*, *Onboard Domain*). Cloudflare adds the MX, SPF and DKIM records.
3. **Route its catch-all to the environment's Worker**: under *Routing rules*, *Catch-all address*, the action *Send to a Worker*, `cockpit` for production and `cockpit-staging` for staging. Every address on the domain then reaches the Worker's email event, which rejects any address no account holds.
4. **Set `EMAIL_DOMAIN`** to the domain in that environment's `vars` in `apps/api/wrangler.jsonc` (the table above), production's in the top-level block and staging's in `env.staging`, in a pull request that deploys as any other. From then on Settings › Connections draws *Your account* and *Get an address* there. Not a secret.

**The authenticity spike**, on staging once steps 1 to 4 are done there, before capture from the address is built: get an address in Settings, then send it real mail from a Gmail and an Outlook account. Each arrives in the Worker's log as `mail to an Email to Cockpit address arrived and was dropped`, with the authentication results Email Routing handed over and the name of every header. Then `wrangler secret put EMAIL_EVENT_THROWS --env staging` with the value `true`, which makes the event throw after logging, send one more and record what reaches the sender (a bounce, a retry, nothing) and what Email Routing's own activity log says; then `wrangler secret delete EMAIL_EVENT_THROWS --env staging`. A secret rather than a variable, so a deploy in between does not drop it. Post both findings on the issue that builds that capture.

**Locally**, `pnpm dev` sets `EMAIL_DOMAIN` to `mail.cockpit.localhost`, which nothing routes to. Hand the email event a mail with `POST /cdn-cgi/local/email?from=<sender>&to=<address>` on the API's port, the raw message as the body.

### A Google Cloud project for Gmail

**A project and OAuth client of Gmail's own, per environment**, never the
sign-in client: this one asks to change mail and is published unverified, which
would tie signing in to Google's warning and its 100-user cap ("Connect a Gmail
account to a workspace, and disconnect it", issue 724). In the Google Cloud
console:

1. **A new project**, with the **Gmail API** enabled.
2. **The OAuth consent screen** (*Google Auth Platform*): audience *External*,
   the app name `Cockpit`, and the one scope
   `https://www.googleapis.com/auth/gmail.modify` beside `openid` and `email`.
   Gmail offers nothing narrower that can take a label off, so touching only the
   `Cockpit` label is Cockpit's own rule. Under *Branding*, the home page
   `<APP_ORIGIN>`, the privacy policy `<APP_ORIGIN>/privacy`, and the authorised
   domain `vanhoutte-michael.workers.dev`, because *Publish app* stays disabled
   without a privacy policy. That page is `apps/web/public/privacy.html`, served
   before the sign-in gate; change it whenever what Cockpit does with Gmail
   changes.
3. **Publish it, unverified**: *Publishing status* to *In production*, without
   submitting for verification. Anyone can then connect after clicking through
   Google's warning once, the sign-in does not lapse weekly as it does in
   *Testing*, and Google caps the app at 100 users ever; verification, an annual
   paid assessment, is only needed past that.
4. **An OAuth client**, type *Web application*, with one authorised redirect URI:
   `<APP_ORIGIN>/v1/connections/gmail/callback`.
5. **Its id and secret into the platform**, and `CONNECTOR_CREDENTIAL_KEY`
   where the environment has none yet (the last step of "An Entra application"
   above), since the sign-in is stored sealed under it:

```bash
wrangler secret put GMAIL_CLIENT_ID              # production
wrangler secret put GMAIL_CLIENT_SECRET
wrangler secret put GMAIL_CLIENT_ID --env staging
wrangler secret put GMAIL_CLIENT_SECRET --env staging
```

**Nothing reads or writes a mailbox until somebody connects one there**, and
the only write is the `Cockpit` label, taken off or put back as its Item is
closed or reopened. Disconnecting
forgets the sign-in and revokes it at Google, unless another Workspace of the
account still holds the mailbox, since Google revokes the whole grant; a revoke
Google does not answer is logged and never keeps the connection.

**Each Gmail connection is checked through the generic host**, queued by its
account's alarm every five minutes and ten seconds apart while a newly
connected mailbox is still being brought in ("Switch Gmail onto the generic
host, and take it out of the core", issue 944): about 288 queued checks per
connection a day, and at most 41 outbound calls per run
(`CALLS_PER_RUN` and one discovery read). Nothing needs configuring;
the nightly cron re-arms any alarm that was lost. **A Gmail connection made
before that release reads as needing a reconnect**, once, and Reconnect on its
row is the remedy; nothing it stored is migrated or deleted.

**The Gmail contract test needs a mailbox of its own**, never anybody's
real one (`packages/connectors/gmail/tests/contract/`; it skips without these):

1. A Google account for testing, with a label called `Cockpit` and at least
   one conversation carrying it that has a subject and some text. Each run
   takes the label off one of them and puts it back.
2. An OAuth client allowed `gmail.modify` - production's Gmail client will do,
   with `https://developers.google.com/oauthplayground` added as a redirect URI,
   or a *Desktop app* client in the same project.
3. One sign-in as that account, asking `gmail.modify` with offline access (the
   OAuth Playground, set to use your own client, is the quickest), and its
   refresh token kept.
4. The three as repository secrets for `.github/workflows/contract.yml`:

```bash
gh secret set GMAIL_CONTRACT_CLIENT_ID
gh secret set GMAIL_CONTRACT_CLIENT_SECRET
gh secret set GMAIL_CONTRACT_REFRESH_TOKEN
```

**Once these are set, the shared guest account can connect a Teams account
too** — every concurrent guest sees it and can disconnect it, the same as
anything else the guest account holds (`docs/product/glossary.md`, "Guest").

### `/health` answers without a sign-in

Two things depend on reaching `/health` unauthenticated and both break silently
without it: the post-deploy assertion in the deploy workflows, and the external
uptime check, deliberately the only observability layer not running on the app's
own code. It is outside Cockpit's own gate (`PATHS_OUTSIDE_THE_GATE` in
`apps/api/src/auth/gate.ts`), and anything ever put in front of the deployment
has to be told to leave it alone.

`/health` returns `{"ok":true,"register":true,"store":true,"ai":true,"embeddings":true,"transcription":true}`
and nothing else, so it discloses only whether each half answered — never *why*
one did not, since the reason an update will not apply names tables and columns
and this endpoint answers anyone. That reason goes to the logs. The one exception is `"allowanceSpent":true`, added
while a Workers Free daily Durable Objects allowance is spent, which Workers Paid
bills past instead: it names a limit rather than a table, and it is what keeps that
failure from reading as an update that will not apply.

**`ai` is reported and is deliberately not part of `ok`.** It says whether this
environment has an `ANTHROPIC_API_KEY` — never what it is, and nothing about it
being valid, which would mean spending a model call on every probe. An
environment without one works: every capture succeeds and the Item keeps the
title capture wrote. What it cannot otherwise do is *say* that it will never
clean a note up, which is the failure recorded for `CLAUDE_CODE_OAUTH_TOKEN` in
"Secrets and access". Folding it into `ok` would instead make local development
and the browser suite — which have no key and need none — report an unhealthy
deployment and stop the e2e stack from ever starting.

**`embeddings` says the same of a different capability, and is outside `ok` for
the same reason.** It is whether this environment can read what a note *means*,
and so whether it can flag one saying what another one already said ("Flag a
captured note that says what another one already said", issue 407). Separate
from `ai` because the two are separately configured — one is the `AI` binding,
the other the Claude key — and an environment can have either, both or neither.

**`transcription` is the same again for turning a recording into words**
("Dictate in Write with Whisper", issue 1041): whether there is an `AI` binding
(or the stand-in the two local stacks use) and so whether Capture draws a mic.
Unlike the rest, the app reads this one; it is outside `ok` for the same reason.

`store` is checked against a store belonging to no account, addressed by a name
the same request confirms is absent from the register. An unauthenticated endpoint
must not open somebody's data to decide whether a deploy was safe, and this one
structurally cannot: it never goes through `openAccount`.

**The first request after a deploy is the one that does the work**, because that
is when the store applies outstanding changes, so `/health` can legitimately
answer `store: false` for a moment and be well immediately after (observed on the
deploy of a762ff1: unwell ten seconds after, healthy on every ask afterwards). The
post-deploy check therefore asks until the deployment says it is well or a minute
is up, and reports how many attempts it took; a redirect or a page that is not
ours is not waited on, since asking again cannot move whatever is standing in the
way. Whether that first-touch failure is a race or something to fix is unsettled —
the attempt count in the deploy log is the evidence.

**Verified 2026-09-03**, from outside, signed in to nothing:

| | `/` | `/v1/workspaces` | `/health` |
|---|---|---|---|
| production | 200, Cockpit's logon page | 401 `{"error":"sign in to continue"}` | 200 `{"ok":true,"register":true,"store":true}` |
| staging | 200, Cockpit's logon page | 401 `{"error":"sign in to continue"}` | 200 `{"ok":true,"register":true,"store":true}` |

Those two bodies are what was seen on that date and are one field short of what
the endpoint answers now: `ai` arrived with "Clean up a captured note into a
clear title and a fuller message" (issue 296) and is described above. The rows
are left as observed rather than edited, because a dated observation somebody
retouches is worth nothing.

`/v1/users` is not among these any more. It went with the list of names ("Sign in
with Google, and retire the list of names", issue 196) and now answers 410, so a
browser still holding a build that asks for it learns it is behind and fetches the
newer one instead of failing (`RETIRED_PATHS` in `apps/api/src/auth/gate.ts`).
That landed after the verification above and is unchecked from outside.

No automated tier asserts any of this — nothing runs against a deployment yet
("Run the F3 suite against a deployed environment, as its own account", issue 64)
— so it is a check made by hand and dated, to be remade whenever what stands in
front of the app changes. Two failures it is worth knowing the shape of: a `302`
in the first two columns means something is gating the app again, and a `200`
carrying data in the second means the deployment predates the gate, which is what
the previous section's warning is about.

### A constraint to know before auth lands

**This used to be a problem and §4 dissolved it.** Preview URLs cannot run on a
custom domain, so per-branch hostnames would have stayed on `workers.dev`
permanently — and **Google requires exact redirect URIs with no wildcards**, which
per-branch hostnames cannot each be registered for. With no per-branch hostnames
there is nothing to register beyond production and staging, whose URLs are fixed.
The cost comes back if branch environments ever return on a custom domain.

## 7. Bootstrap runbook

**Already executed on 2026-08-13**, against Cloudflare account
`091e6e85f8268ee838089d6fed968585`, subdomain `vanhoutte-michael`. Recorded so it
can be redone on a new account, not as pending work. Everything after this is
automatic via `.github/workflows/`.

`wrangler` below is the workspace's own (`apps/api`'s devDependency), so either
prefix each line with `pnpm --filter @cockpit/api exec` or run them where a global
one is installed.

```bash
# 1. two databases
wrangler d1 create cockpit
wrangler d1 create cockpit-staging
# put the returned ids into apps/api/wrangler.jsonc (they are not secrets)

# 1b. two queues, one per environment, because `queues` is not inheritable.
# Named in wrangler.jsonc already, and a deploy naming a queue that does not
# exist fails - so this comes before step 3.
wrangler queues create cockpit-enrichment
wrangler queues create cockpit-enrichment-staging

# 2. schema and bootstrap data, per environment
pnpm build                                  # assets must exist before deploy
cd apps/api
wrangler d1 migrations apply cockpit          --remote --env=""
wrangler d1 migrations apply cockpit-staging  --remote --env staging
wrangler d1 execute cockpit         --remote --yes --env=""      --file=./seed.sql
wrangler d1 execute cockpit-staging --remote --yes --env staging --file=./seed.sql

# 3. the two Workers.
wrangler deploy --env=""
wrangler deploy --env staging
```

**Not yet executed: two R2 buckets, for "Attach a file to an item" (issue 441).**
Unlike everything above, this step has not been run against the real account -
`apps/api/wrangler.jsonc` names both buckets already, and a deploy naming a
bucket that does not exist fails, the same as it would for a queue (see this
file's own comment above `queues` there). Run before the next deploy that
carries this change:

```bash
wrangler r2 bucket create cockpit-attachments
wrangler r2 bucket create cockpit-attachments-staging
```

**Two KV namespaces, for "Connect Claude to Cockpit, and capture an item from
it" (issue 599).** They hold what the OAuth library keeps for connected apps
(`OAUTH_KV`), and `apps/api/wrangler.jsonc` names each by the id it printed.
Already run against the real account; repeat only for a new account, writing the
printed ids there:

```bash
wrangler kv namespace create cockpit-oauth
wrangler kv namespace create cockpit-oauth-staging
```

Nothing in either is an account's work: losing one disconnects every app, and
each is connected again from the app. So neither is in `pnpm backup:export`.

Production is seeded here as a **one-time bootstrap**, not as part of the deploy
workflow: `seed.sql` puts the accounts *and the people who own them* in the
register — two accounts and the two people who own them, one an admin and one
not, which is what lets a fresh environment prove both answers. **Only the admin
row is load-bearing now.** Everybody after them is added in Platform settings ("Add
a user on the admin page, so a second person no longer needs SQL", issue 231)
and made an admin there too ("Rename a user, and make somebody an admin", issue
232), and this step stays exactly as long as the chicken and egg does: nobody
can open that page until somebody is an admin. It is also the only way back from
a register holding no admin at all, which is why the page refuses to make the
last one ordinary. **Seeding comes before the deploy for a second reason** since
"Sign in with any Google account, so a recruiter doesn't need to be added first"
(issue 343): a sign-in that reached the Worker first would take the admin's
address as an ordinary user, and the seed's `INSERT OR IGNORE` would then add
nothing. The second seeded person is a fixture
rather than a real colleague, and an environment that does not want one can
delete the row before anybody signs in as them. **Neither environment is seeded again
afterwards**: a bootstrap is not a deploy step, and since 7 September 2026 both
hold real data, so the runbook above is for a *new* Cloudflare account and
nothing else. `seed.sql` is `INSERT OR IGNORE` throughout, so re-running it would
add nothing rather than replace anything — that is a property of the file, not a
licence to point it at a live environment.

**An environment bootstrapped before "Sign in by picking a name, each user in
their own account" (issue 86) has an empty `users` table**, since that is the
migration the table arrived in, and nobody there is an admin until somebody is
put in it. Production hit this on 2026-09-06 while Google sign-in was promoted:
it held `tenant-default` and no people at all. **Look before assuming a person is
there**, because the way this presents is misleading — an `UPDATE` that matches
no row changes nothing and says nothing, and since issue 343 the sign-in it was
supposed to fix does not fail either: it lands you, ordinary, in a new empty
account, whose row then holds your address so the insert below adds nothing.
Put the row in before signing in.

```bash
wrangler d1 execute cockpit --remote --command "SELECT id, email FROM users"
wrangler d1 execute cockpit --remote --command "INSERT OR IGNORE INTO users (id, name, account_id, role, email, created_at) VALUES ('user-michael', 'Michael', 'tenant-default', 'admin', 'you@gmail.com', '2026-08-12T00:00:00.000Z')"
```

`INSERT OR IGNORE`, so it is safe to run twice, and the account it names is the
one that environment already has — the workspaces and items in it are untouched.

**No sign-ins are seeded**, and `seed.sql` has no column for a secret to put in
one: signing in is a Google account, and what the seed carries is a placeholder
address that no Google account can hold. Giving each person in a deployed
environment their real address is a step of its own — see "A Google OAuth
client" — and until it is taken, nobody there can sign in.

**There is no seed step for an account's own data, and there cannot be.** Its
workspaces, dashboards, panels, layouts, items and associations live in a Durable
Object created by the first request that opens it, and `wrangler d1 execute` speaks only to D1. So
the workspace an account starts with — with its dashboard and that dashboard's
panel — is a change of its own instead (`apps/api/src/accounts/changes.ts`),
applied inside whichever request opens the account first, and only where the
store holds no workspace already.

Then, by hand (no API, or deliberately not automated):

1. **A scoped API token** for CI (Workers Scripts: Edit, D1: Edit, Account
   Settings: Read, Workers AI: Read), stored as the `CLOUDFLARE_API_TOKEN`
   GitHub secret. The last scope is the contract run's, not a deploy's:
   it calls the model that reads what a note means by its own address, a tier
   with no Worker having no binding to reach it through ("Flag a captured note
   that says what another one already said", issue 407).
2. **Branch protection** on `main`. The payload lives in
   [.github/branch-protection.json](../.github/branch-protection.json) rather than
   only in a dashboard, because configuration nobody can review or restore is not
   really configuration:

   ```
   gh api -X PUT repos/michaelvanhoutte/cockpit/branches/main/protection --input .github/branch-protection.json
   ```

   Reading the settings, since the JSON cannot carry comments:

   - **`required_approving_review_count: 0`** — require a PR, but zero approvals.
     GitHub forbids approving your own PR, so requiring one locks a
     single-developer repository out of its own trunk.
   - **`strict: false`** — do *not* require branches to be up to date before
     merging. It would force an "Update branch" click every time `main` moves, and
     the semantic conflict it guards against is exactly what staging catches; a
     bad merge reaches staging, never production.
   - **`contexts`** — five names: three of `ci.yml`'s seven checks (`Checks`, which
     carries the classifier and the fast mechanical checks as steps since "Run
     the six small CI jobs as one, so a push stops paying six runner
     start-ups" (issue 378), `Test` and `E2E (F3)`, the fan-in job over the four
     shards `E2E (F3) (1)` to `(4)`, which are never named here: "Run the E2E (F3) job
     as four shards under one required check, starting alongside Checks" (issue 1279)
     leaves this payload as it was), and the two Claude
     reviews, matched exactly. CodeQL held three more of these — the matrix
     legs `CodeQL (javascript-typescript)` and `CodeQL (actions)`, which said
     only that the analysis *ran*, and `CodeQL` itself, posted by GitHub
     Advanced Security to say it was clean — until "Decide whether CodeQL earns its run on every pull request push, or moves to main and a schedule" (issue 379)
     removed all three: 40 runs sampled on 10 to 12 September 2026 found every
     leg concluding success and no CodeQL alert ever holding a pull request,
     against roughly 4 of a push's 39 billed minutes paid to the two legs every
     time. CodeQL now analyses `main` on merge and on a weekly schedule instead
     (codeql.yml carries the measurement and the current reasoning); an alert
     surfaces within a week of merging rather than before a pull request can
     merge.

     The four CI jobs left out of the five work out what the Harness Monitor draws,
     send it, or publish the architecture page: Test Explorer and Stability
     deliberately do not gate; Tests snapshot, which sends `main`'s tests to the
     Monitor, and Publish *could not*
     gate anything if they were listed — their `if:` skips them on every pull
     request, and a skipped job reports as passing.

     **Every name in this list is read off a real run**, never predicted, and
     that ordering is the point. GitHub matches these strings with no idea
     whether anything reports under them, and a name nothing reports under
     does not go red: it sits at *Expected — waiting for status to be
     reported*, indefinitely. So when a check is added, renamed or removed the
     order is always: for an addition or a rename, merge the workflow, let it
     run, read the name off that run, apply this payload, then confirm on the
     next pull request that all of it reports; for a removal, apply the
     payload first, since a name still required after its workflow stops
     triggering on pull requests is the same stuck-at-*Expected* failure
     arrived at from the other direction. Neither "Run the six small CI jobs as
     one, so a push stops paying six runner start-ups" (issue 378), which folded
     `Typecheck`, `Lint`, `Build` and `Scripts` into `Checks`, nor issue 379
     above applied the payload before its workflow change landed: both changed
     the checked-in file and left the live setting alone, and the paragraph
     below has what that cost. Only the pull request that gets the ordering
     wrong can show a context stuck at *Expected*, and by then it is holding the
     trunk.

     **The payload is what this file says; it is not what GitHub is enforcing.**
     Checking one in does not apply it, and the two drift silently. `E2E (F3)`
     entered the payload on 2026-08-29 and CodeQL's three on 2026-08-31, and
     `main` went on enforcing four until 2026-09-09 — eleven days in which the
     browser tier reported on every pull request without gating any of them,
     measured twice in that window and applied only by "Require the checks the
     payload already lists, so a red browser tier cannot merge" (issue 276).

     It recurred on 2026-09-12, larger and in the direction that holds the
     trunk: the two changes above each landed their workflow edit without the
     live update. `main` went on requiring eight contexts — `Typecheck`,
     `Test`, `Build`, `Scripts`, `E2E (F3)` and CodeQL's three — of which only
     `Test` and `E2E (F3)` still report, while `Checks` and the two reviews were
     required by nobody. (`Lint` folded into `Checks` alongside the other three
     but had never been a required context, so it cost nothing.) Every pull
     request read `BLOCKED` whatever its checks did; "Record how Cockpit learns
     the way you write" (pull request 396) was merged with `--admin` a day
     later, and "Confirm the live branch-protection payload dropped CodeQL's
     three contexts, and cover codeql.yml's trigger with a test" (issue 386)
     applied the payload by hand. The reviews' absence was a third and older
     drift: "Require the two Claude reviews, once it is known what a required
     review would break" (issue 310) added them to the payload hours
     after issue 276's application on 2026-09-09, so they too were required for
     the first time on 2026-09-13. So read the live setting whenever the answer
     matters:

     ```bash
     gh api repos/michaelvanhoutte/cockpit/branches/main/protection --jq '.required_status_checks.contexts'
     ```

     **`claude-review` and `Security review` left this list with the workflows that
     reported them**, for "Remove the remote code and security reviews". The numbers
     behind it, sampled over September: $3.03 a run across 51 code reviews and $0.51
     across 16 security reviews, the latter having reached a verdict of NONE on 31 of
     31 pull requests, and the two together under 1% of the account's weekly token
     use. The saving was small, so what decided it was that the local passes Review
     findings' table asks for now answer for a change on their own. Restoring either
     means putting its workflow file and its context back in the same change: a
     required context no workflow reports blocks every pull request permanently.

   - **`required_linear_history: true`** — makes §1's squash-merge rule mechanical
     rather than remembered.
   - **`enforce_admins: false`** — keeps an admin escape hatch for emergencies,
     safe for the same reason `strict: false` is.
   - **`required_conversation_resolution: true`** — added for "Let GitHub merge a
     finished pull request, instead of a session waiting to click it" (issue 312),
     alongside the repository's own `allow_auto_merge` (not part of this payload;
     it lives on the repository resource, set by `gh api -X PATCH
     repos/michaelvanhoutte/cockpit -F allow_auto_merge=true` — `-F`, not `-f`:
     the latter sends the value as a JSON string rather than a boolean). Together
     they let a session mark a pull request ready, arm auto-merge, and stop —
     GitHub merges it once the required checks are green and every review thread
     is resolved, whether or not anyone is watching. `required_conversation_resolution`
     is applied first: `allow_auto_merge` alone is the unsafe half, since it would
     let GitHub merge on green checks with an open, unresolved review thread.

   *Requires the repository **owner** account.* A collaborator with `push` cannot
   do this, and the branch-protection API answers `404` rather than `403` when the
   caller lacks admin, which reads as "wrong URL".

3. **The GitHub-native security controls.** Checked 2026-08-31, **secret scanning**
   and **secret scanning push protection** were already on, both free on a public
   repository, and between them they catch a committed credential before it is
   pushed rather than after.

   Two more were turned on by "Scan every pull request with CodeQL, and let
   Dependabot report vulnerable dependencies" (issue 28). Neither has a file to
   check in, so they are recorded as the commands that set them:

   ```bash
   gh api -X PUT repos/michaelvanhoutte/cockpit/vulnerability-alerts      # Dependabot alerts
   gh api -X PUT repos/michaelvanhoutte/cockpit/automated-security-fixes  # Dependabot security updates
   ```

   Reading them back takes two calls, because three of the four live on the
   repository resource and **Dependabot alerts is not one of them** — its key is
   simply absent from `security_and_analysis`, which reads exactly like "off":

   ```bash
   # secret scanning, push protection, Dependabot security updates
   gh api repos/michaelvanhoutte/cockpit --jq '.security_and_analysis'
   # Dependabot alerts: 204 when on, 404 when off, no body either way
   gh api repos/michaelvanhoutte/cockpit/vulnerability-alerts --silent && echo enabled || echo disabled
   ```

   `security_and_analysis` is only populated for a caller with admin — a non-admin
   gets `null`, which reads as "everything is off" the same way the
   branch-protection `404` reads as "wrong URL".

   **Routine dependency version updates are deliberately off.** They would need a
   `.github/dependabot.yml`, and a pull request for every dependency that falls
   behind is a steady stream, each dragging a full CI run and a Claude review
   behind it. Security updates are the ones worth that.

   **The code-scanning check-failure threshold stays at its default**, which fails
   a pull request on alerts of error, critical or high severity — what issue 28
   asked for, so the default is a decision rather than something nobody looked at.
   It is a dashboard setting with no API to read it back from.

4. **GitHub Pages**, at Settings → Pages → Source: **GitHub Actions**. `publish.yml`
   deploys the architecture page (`tools/architecture/README.md`) and the redirects
   from the old report addresses there from `main` — called from both `ci.yml`'s
   `Publish` job on every merge and `nightly.yml`'s own `Publish` job, so a nightly
   run goes live the same night rather than waiting on the next merge
   ("Publish nightly's reports the same night, and make a manual run go live
   too", issue 563). Until this is set, both callers fail, which puts `main` red
   on every commit. Not automated: `configure-pages`'s `enablement` input refuses
   `GITHUB_TOKEN` and wants a stored personal access token, which buys one
   settings click at the price of a long-lived credential.

### Commit attribution

Commits must be authored with an email GitHub can link to the account, or they are
orphaned: no profile link, no contribution graph, no author. This repository has
history in exactly that state, from a `user.email` that was a bare username with
no `@`. The fix:

```
git config --global user.email "43439790+michaelvanhoutte@users.noreply.github.com"
```

The `users.noreply.github.com` form links commits correctly, keeps a real address
out of a public repository, and is bound to the GitHub account rather than to any
mail provider.

## 8. Deferred, with reasons

- **Per-tier CI jobs.** Architecture wants the fast tiers split one job per tier
  so a misplaced test is visible; the split lands with the tiers.
- **L3 on merge, and the contract runs**: they land with the suites they
  would run. F3 no longer waits — the browser tier runs as its own `E2E (F3)` check, four shards under one fan-in,
  on every pull request and on `main`, against its own isolated local stack.
- **F3 against a deployed environment.** The suite already takes `E2E_BASE_URL`,
  so pointing it at one is configuration rather than code — and with nothing
  standing in front of a deployment there is no credential to arrange either. What
  is missing is keeping test data out of real data: the only candidate is staging,
  which accumulates state on purpose, so a suite asserting what is on screen would
  be running against whatever is there. That is "Run the F3 suite against a
  deployed environment, as its own account" (issue 64). **The suite creating and
  deleting rows in staging is agreed**, on the one condition that they are its
  own: workspaces nobody works in, so what somebody is testing by hand beside it
  is never what the suite just deleted. It is the only deletion in a deployed
  environment that is not a recovery. Until then the local stack is what F3 drives,
  which leaves the Worker's asset routing, and which navigations the service
  worker answers, proven by nothing but a manual look. The worker's update
  lifecycle is the exception: `tests/e2e/updating.test.ts` drives it against the
  production build behind a server of its own, which copies three of
  Cloudflare's behaviours (the start page for an unknown navigation,
  `/index.html` redirected to `/`, a deploy removing the old files) and is not
  Cloudflare.
- **Bundle-size gate:** the budget needs recording as a number before it can be enforced as one.
- **Sentry, the connector watchdog, and the external uptime check:** they land
  with the code they observe. `/health` already reports whether the register and
  an account store can both be reached, and the production deploy asserts it.
- **~~Preview alias cleanup.~~** Gone with the previews (§4). What remains is a
  one-time tidy: the `cockpit-preview` Worker and database still exist on
  Cloudflare, and "Removing the infrastructure" has the two commands.

## 9. Diagnosing a broken environment

For the moment before you know what is wrong: a deployed environment is showing
something bad and it is not yet clear whether the deployment is broken, the
database is unreachable, or this browser simply needs to sign in again. It is a
procedure rather than a rationale, because nobody reads a decision's argument
while staring at a broken page.

### First question: is it the deployment, or is it me?

One command settles it, and it is why `/health` answers without a sign-in:

```bash
curl -i https://cockpit-staging.vanhoutte-michael.workers.dev/health
```

| Answer | Meaning | Go to |
|---|---|---|
| `200 {"ok":true,...}` | Worker up, register answering, an account store openable. The deployment is fine. | *In the browser*, below |
| `200 {"ok":true,...,"ai":false}` | The deployment is fine and will never clean up a captured note: no `ANTHROPIC_API_KEY` is set on it. Not an outage — every capture works and keeps the title it was typed with. | *Secrets and access* |
| `200 {"ok":false,"register":true,"store":false,"allowanceSpent":true}` | A Workers Free daily Durable Objects allowance is spent, so nothing can say whether the update applies. Workers Paid bills past its allowances instead, so the account is no longer on it; the allowance clears at 00:00 UTC. Every API request that reaches an account's data answers `503` while it lasts. | The account's plan in the Cloudflare dashboard |
| `200 {"ok":false,"register":true,"store":false}` | A store would not open — most often an update that will not apply. | *At the deployment*, below |
| `200 {"ok":false,"register":false,...}` | Either D1 did not answer, **or** somebody registered an account under the health check's own name, which makes it refuse to run rather than open their data. Two faults with one shape, so read the logs — the reason is never in the body. | *At the deployment*, below |
| `200` with any other body | Something answered in front of the Worker rather than the Worker itself | *In the browser* |
| `301`/`302` | Something is redirecting `/health` away, which nothing in this application does | *`/health` answers without a sign-in* |
| `5xx` | The Worker is up and failing | *At the deployment*, below |
| Nothing, or a TLS error | Not reachable at all | *At the deployment*, below |

### In the browser: read the shape of the message first

Cockpit names its own failures (`apps/web/src/components/LoadFailure.tsx`), so
usually the screen has done this triage for you. When you are looking at a raw
error instead, the wording identifies the class before you open anything:

| What you see | What it means | What it rules out |
|---|---|---|
| `TypeError: Failed to fetch` | The request never completed | Not a Worker error. The Worker was never reached, or its answer was a redirect the browser refused to follow |
| `... failed: 500` | The Worker answered, and failed | Not a sign-in or connectivity problem |
| `... failed: 401` | Cockpit's own gate answered: this browser is not signed in | Not a Worker problem |
| `... failed: 403` | Something refused the request, and it was not Cockpit — nothing here answers `403` | Not a sign-in problem |
| A `ZodError` | The API and this build of the SPA disagree on shape | Not a sign-in problem; it is version skew, and a reload fixes it |

`Failed to fetch` is ambiguous by design: the browser will not tell a page whether
a cross-origin redirect happened. That is why the app asks `/health` before naming
a reason, and why you should too.

Then, in DevTools, in this order:

1. **Network**, with *Preserve log* ticked. Every `/v1/*` call answering `401` is
   a sign-in that has run out, and the app should be saying so; a redirect to
   anywhere else means something has been put in front of the deployment.
2. **Application → Cookies**, for the environment's origin. `cockpit_session`
   absent or expired is the whole story.
3. **Application → Service Workers**, which explains the confusing part: why a
   signed-out browser shows a *rendered app* rather than the logon page. The
   service worker answers navigations from its own precache, so the document never
   touches the network; only the `/v1/*` calls do. Tick *Bypass for network* to
   see what the server would really have said.

### At the deployment

```bash
gh run list --workflow=deploy-staging.yml --limit 5
```

Then the Worker's own logs — `observability.logs` is enabled in
`apps/api/wrangler.jsonc`, so this streams real requests as they arrive:

```bash
pnpm --filter @cockpit/api exec wrangler tail --env staging
```

If the deploy is the problem rather than the code, *Migrations and rollback* has
the four ways back, in preference order.

### What this does not cover

The push stream (`apps/web/src/api/useServerEvents.ts`) fails the same way and now
recovers, but *quietly* — `EventSource` cannot report why it stopped, so there is
nothing to show a person and nothing said when the replacement succeeds. If you
are chasing "it stopped updating", look in the Network tab for repeated
`/v1/events` requests spaced 3s, 6s, 12s apart, which is the client backing off
against something that keeps refusing it.
