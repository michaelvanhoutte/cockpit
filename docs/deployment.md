# Deployment, Environments, and Branching

How Cockpit runs on Cloudflare, how a change reaches each environment, and the commands a person types. "Hosting, CI/CD, and observability" in [architecture.md](architecture.md) says why the platform is Cloudflare.

## 1. The branch model

`main` is the only long-lived branch. Every other branch is short-lived, checked on its pull request, and deployed nowhere.

| When | What happens |
|---|---|
| a pull request is pushed | CI checks it; nothing is deployed |
| a pull request merges into `main` | CI's full run starts on that commit |
| that run passes | staging deploys the commit |
| that run fails | staging keeps what it has; the *Deploy staging* run's summary says so |
| somebody runs *Promote to production* | production gets the chosen commit |

- **`main` takes only squash merges**, so one commit is one piece of work.
- **Merging never deploys production**, because it would then be the first place a cron run or a queued job meets real data.
- **A deploy runs no test; it refuses a commit that has not passed them.** `scripts/lib/deployable.mjs` holds the rules:

  | | Staging | Production |
  |---|---|---|
  | its own full run on `main` passed | required | required |
  | it ran on staging and its health check answered | not asked | required |
  | older than what is deployed | refused | allowed: this is a rollback |
  | no `sha` given | the newest commit that passed | the one staging runs now |

- **A merge with no full run of its own cannot be deployed.** A newer merge replaced its run while it waited; deploy that newer commit, which contains it.
- **Deploy through the workflows, not with Wrangler from a computer.** They record what each environment runs, and the next deploy decides from that record. A deploy from a computer is not on it.
- **An urgent fix takes the same path**: a branch, a pull request, a promotion. There is no hotfix branch.
- **Production runs behind `main` on purpose.** The last promotion's summary names its commit; `git log <that commit>..main` lists what is not live yet.

## 2. The environments

| | Production | Staging |
|---|---|---|
| Deployed by | *Promote to production*, by hand | every commit on `main` that passed CI |
| Address | `cockpit.conselit.be` | `cockpit-staging.vanhoutte-michael.workers.dev` |
| Worker and database | `cockpit` | `cockpit-staging` |

Cron runs and queued jobs run in both. Staging exists to run them against old, growing data before production does. Anybody who knows either address can reach it; Cockpit's own sign-in is the only barrier.

The Wrangler environment `local` is never deployed. It is what `pnpm dev` and the browser tests run, without Workers AI, which cannot run locally.

### What may touch the data

Production and staging hold real data. **Never delete, re-seed, wipe or restore over either.** Staging's old rows are the only proof that a migration still reads what is already there.

- **Production:** run `pnpm backup:export --env production` before anything that writes to it.
- **Staging:** an update (a merge, a store change, a command that rewrites rows) needs no backup.

| What may still remove data | Described in, or why |
|---|---|
| a recovery | "Migrations and rollback" |
| browser tests deleting Workspaces they made themselves on staging; agreed, not built | "Deferred, with reasons" |
| an admin deleting a person, which deletes that person's account | *Users* in Platform settings; by design |
| the guest account's nightly reset, on production | "Migrations and rollback" |
| sign-in rows, which come and go as people sign in and out | not somebody's work |

### Limits and costs

All of it, the Harness Monitor included, is on one Cloudflare account on Workers Paid ($5 a month). Keep one run of the Worker inside:

- 10,000 subrequests, counting calls to Cloudflare's own services.
- 1,000 D1 queries.
- 30 seconds of CPU time for a request (configurable up to 5 minutes) or a cron run, 15 minutes for a schedule an hour or more apart.

Use past an allowance below is billed, not refused.

| Service | Included | Past it | What spends it |
|---|---|---|---|
| Queues | 1 million operations a month | $0.40 a million | each Gmail or Outlook connection's checks: about 26,000 a month |
| KV | 1 million writes a month | $5 a million | connected apps: signing in, renewing, noting a capture or a read |
| Durable Objects | 1 million requests and 400,000 GB-s a month | $0.15 a million requests, $12.50 a million GB-s | each account's store |
| D1 | 25 billion rows read and 50 million written a month | $0.001 a million read, $1 a million written | three databases, 10 GB at most each |
| Workers AI | 10,000 neurons a day | $0.011 per 1,000 | reading what notes mean, transcription |

### Publishing

GitHub Pages holds the architecture page, and a redirect from each old report address to the Harness Monitor. `publish.yml` writes both, and needs the repository variable `HARNESS_MONITOR_URL` for the redirects. The reports themselves are pages of the Monitor; add `?format=json` to read one as data.

### The Harness Monitor

A separate Worker and D1 database, both named `harness-monitor`, in `apps/harness-monitor`. Its [readme](../apps/harness-monitor/README.md) says what it does, and "The Harness Monitor" in [architecture.md](architecture.md) why it is separate. Its pages are public; everything that writes needs a key.

**Deploying.** A merge to `main` that touches it deploys it (`deploy-harness-monitor.yml`): tests, migrations, then the Worker. There is no staging, and rows from cloud sessions exist nowhere else. So migrations are expand-then-contract, and D1's point-in-time restore is the way back.

**Setting it up**, once:

1. In `apps/harness-monitor`, run `pnpm exec wrangler d1 create harness-monitor` and note the id.
2. Set the repository variable `HARNESS_MONITOR_DATABASE_ID` to that id. Without it the workflow deploys nothing and says so.
3. Run the workflow *Deploy Harness Monitor* by hand.
4. Put the secrets on the Worker, in `apps/harness-monitor`, with `pnpm exec wrangler secret put <name>`:

   | Secret | Value | Without it |
   |---|---|---|
   | `HARNESS_WRITE_KEY` | a long random value; keep a copy for step 5 | every write is refused |
   | `GITHUB_TOKEN` | a fine-grained token for this repository only, read-only on *Pull requests*, *Issues* and *Metadata*; renew it before it expires | branches are not linked to pull requests |
   | `USAGE_READ_TOKEN` | the value production holds ("Secrets and access") | Cockpit's Claude calls are not copied |

5. Set the repository secret `HARNESS_WRITE_KEY` and the variable `HARNESS_MONITOR_URL` (the Worker's address, no path). Until both are set, CI sends nothing and says so without failing.

To replace the write key, change it on the Worker and everywhere the next table names.

**Where the usage hook finds the key.** The hook that reports each session's usage (`scripts/report-usage.mjs`) does nothing unless `HARNESS_WRITE_KEY` and `HARNESS_MONITOR_URL` are both set:

| Session | Where to set them |
|---|---|
| `@claude` in GitHub Actions | the repository secret and variable of step 5 |
| Cloud | the cloud environment's settings, the key as a secret |
| Desktop and terminal | user environment variables; then restart Claude Code |

If the project's hook does not run in the desktop app, add a user-level hook in `~/.claude/settings.json` that starts the project's script from the session's working directory.

**Jobs by hand.** `pnpm harness:run <job>` runs a scheduled job now and prints the outcome. It needs the same two variables, and each job is safe to repeat.

| Job | Run it by hand when |
|---|---|
| `linking` | `GITHUB_TOKEN` was just set |
| `linking --full` | a branch with a pull request still has no link, or `src/excluded-files.json` changed; afterwards run plain `linking` until it has caught up |
| `prices` | a model's missing price was added to `price-overrides.json` and deployed; requests already priced keep their price |
| `rebuild` | a deploy changed the day rule, or added a column or key to the totals |
| `claude-calls` | `USAGE_READ_TOKEN` was just set; repeat while it reports more to read |

After five minutes without an answer a job may still be running: read its last run on the costs page.

**Filling in the past.** CI sends new rows by itself. These send older ones, and sending a window twice stores each row once:

| What | How | Each run covers |
|---|---|---|
| a computer's past sessions | `pnpm harness:upload` there, before removing worktrees, whose phase marks go with them | all its logs |
| CI stability on `main` | workflow *Stability backfill* | about nine days |
| CI attempts on every branch | `pnpm stability:backfill` on your computer, with `gh` signed in | since 1 October |
| cycle time | workflow *Cycle time backfill* | about six days |
| test selection | workflow *Selection backfill* | about three days |

- **Run a workflow on `main` with `from` up to 90 days ago and `to` empty.** It fails at its budget and names the `to` day for the next run; repeat until it passes. GitHub keeps only 90 days of runs.
- **Leave an hour between runs, and before the nightly jobs.** Every workflow shares 1,000 GitHub requests an hour, and one backfill uses most of them.
- **Never send cycle time for a pull request first pushed over 90 days ago.** Its stored row is replaced by one without the rounds GitHub has dropped. Tick `timelines-only` instead, which replaces only the timeline.
- **Dump the database before `timelines-only` or `pnpm harness:upload --re-place`**, since both rewrite stored rows. Run it from the repository root: inside `apps/harness-monitor`, Wrangler would use the placeholder id in `wrangler.jsonc`.

  ```bash
  node apps/harness-monitor/node_modules/wrangler/bin/wrangler.js d1 export harness-monitor --remote --output <file>
  ```

- **Run `pnpm harness:run rebuild` after `--re-place`.** It files past requests that have no phase, and the totals do not follow by themselves.

**Locally**, `pnpm dev:harness` prints the address and a local write key. It never reads production.

**Slow pages.** Pages are cached only on a custom domain, since Cloudflare's Cache API does nothing on `workers.dev`. Until the Monitor has one, every view reads the database.

### The Android widget

`apps/android-widget` is the one part that is released rather than deployed: an installed app does not update from the server. Pushing a tag `widget-v1.2.3` on a commit of `main` builds the production app and publishes it as a GitHub Release (`widget-release.yml`). An engineer builds the staging one with `./gradlew assembleStagingDebug`.

- **The reads under `/apps` only gain fields.** A change that cannot be an addition gets a `v2` address. Release a widget that reads `v2`, and get it onto the phones, before `v1` starts answering `410`.
- **Moving production's address needs a new release**, and each phone signs in again, since the address is built into the app.
- **Mark any other GitHub Release as not the latest** (`gh release create --latest=false`). Settings' *Download* takes `cockpit-widget.apk` from the newest release of any kind.
- **Each phone costs about 6,000 KV writes a month**, so some 150 phones spend the allowance in "Limits and costs".
- **A lost signing key cannot be replaced.** Every phone would have to uninstall the widget and sign in again, because Android updates an app only with the same key.

**Making the key, once, by the owner:**

1. Run `keytool -genkeypair -v -keystore cockpit-widget-release.jks -alias cockpit-widget -keyalg RSA -keysize 4096 -validity 10000`.
2. Note the SHA-256 fingerprint: `keytool -list -v -keystore cockpit-widget-release.jks -alias cockpit-widget`.
3. Keep two offline copies of the file and its passwords, on more than one computer and never in this repository.
4. Encode it, in PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cockpit-widget-release.jks")) | Set-Clipboard`. Elsewhere: `base64 -w0 cockpit-widget-release.jks`.
5. Store four repository secrets: `WIDGET_KEYSTORE_BASE64` (the text from step 4), `WIDGET_KEYSTORE_PASSWORD`, `WIDGET_KEY_ALIAS` (`cockpit-widget`) and `WIDGET_KEY_PASSWORD`.
6. Cut the first release: `git tag widget-v1.0.0`, then `git push origin widget-v1.0.0`. The fingerprint in the run's summary must equal the one from step 2.
7. On the phone, press *Download* under Settings, *Android widget*, and install it. Later releases install over it.

## 3. One Worker serves the whole application

Each environment is one Worker: the API, live updates, queued jobs, cron runs and the built web app. One address means no CORS, and both halves always deploy together.

- **A new API path prefix goes in three lists**, or the app's own page answers it: `run_worker_first` in `apps/api/wrangler.jsonc`, and `navigateFallbackDenylist` and `server.proxy` in `apps/web/vite.config.ts`.
- **Never add `/cdn-cgi/` to `run_worker_first`.** Cloudflare answers it. It stays in `navigateFallbackDenylist`, since without it the service worker can stop a sign-in from finishing.
- **Run `pnpm build` before deploying the API or running `wrangler dev`**, since the Worker serves `apps/web/dist`.

## 4. No branch environments

**A branch gets no address of its own, on purpose.** Cloudflare makes no [preview URLs](https://developers.cloudflare.com/workers/configuration/previews/) for a Worker with a Durable Object, which Cockpit has. A Worker and database per branch would be more to maintain than it saves. So a failure only real Cloudflare shows appears on staging after the merge; fix it with an ordinary pull request.

What still holds for anyone who changes this or the configuration:

- **`wrangler versions upload` cannot carry a new Durable Object class** (error 10211), and neither can a gradual deployment. Use `wrangler deploy`, as both workflows do.
- **A successful `wrangler versions upload` does not mean a preview address exists.** Look for `Version Preview URL:` in its output.
- **Databases, queues, buckets, KV, Durable Object bindings, AI and `vars` are not inherited.** Give each environment its own, or staging writes to production's accounts.
- **`routes` and `workers_dev` are inherited.** Each environment states its own, or staging's deploy takes production's domain.
- **Always pass `--env` to a deploy.** Production is `--env=""`.

### Removing the infrastructure

The old `cockpit-preview` Worker and database hold only test data. Deleting them is optional, done by hand, and cannot be undone:

```bash
wrangler delete cockpit-preview
wrangler d1 delete cockpit-preview
```

## 5. Migrations and rollback

Each environment has two kinds of database, and they are brought up to date at different moments:

| | The register | An account's store |
|---|---|---|
| What it holds | who has an account (D1) | one account's work (a Durable Object each) |
| When a change is applied | by the deploy, just before the new code goes live | by the first request that opens the account after a deploy |
| Where changes are written | `apps/api/migrations/` | `apps/api/src/accounts/changes.ts` |
| If a change does not apply | the deploy stops | that account cannot be opened, and then the next |

`wrangler` below is the one in `apps/api`: run it there, as `pnpm exec wrangler`.

### Rules for a change to either

- **Expand, then contract, in separate releases.** Add a column, release code that uses it, and remove the old one in a later release. Old code runs on the new schema for seconds in every deploy, and for longer after a rollback.
- **Before promoting a contract step, look at the rows it removes.** Take `pnpm backup:export --env production` and count them there. "Nothing writes it" is a claim about the code; the rows are somebody's text.
- **Never edit or rename a store change that has shipped.** An edit never reaches accounts that already applied it. A rename runs the change a second time, and the account can then fail to open.
- **When a store change creates a table, add a row for it to the fixtures in `apps/api/tests/integration/accounts/aged-store.test.ts`.** That test is the only check before accounts meet the change; without the row, the next change is tested on an empty table.

### How far back a rollback can go

Promoting an earlier commit undoes no migration: old code then runs on the newer schema. Before promoting back, read the whole comment of every newer store change and register migration. They word the warning differently, so searching for "rollback floor" is not enough.

| Between the two commits is | What happens | Way out |
|---|---|---|
| only expand steps | the old code works | none needed |
| a contract step | code from before the release that stopped using the removed part fails on every read of it | promote a commit from that release or a later one. Only staying on the older code needs a restore |
| a one-time rewrite of rows (a backfill) | rows the old code writes meanwhile are never rewritten, since the change is recorded as done | a new change with the same statements, which must be safe to repeat |
| a new Durable Object class (a tag added to `migrations` in `apps/api/wrangler.jsonc`; the newest is `v2`, `ReplyRunner`) | Cloudflare refuses the deploy (10074), and the older Worker version (10210). The newer release keeps running and no account is touched | promote the commit that added the class, or a later one. For older code than that, revert the rest on `main` and keep the class, its bindings and its tag |

So rolling back past a backfill is a decision, not only a promotion.

### Rolling back

Use the first that fits:

1. **Promote the previous commit.** Run *Promote to production* with its `sha`. It is fast and touches no data. A commit that did not pass its own full run on `main`, or never ran on staging, is refused: name the nearest one that did.
2. **Redeploy the previous Worker version**, when you cannot tell which commit shipped: `wrangler versions list --env=""`, then `wrangler versions deploy <id> --env=""`. The deployment record does not show it.
3. **Revert the commit on `main`**, let staging deploy it, then promote. This is the slowest, and right when the change should leave `main` too.
4. **Recover data** with a backup or D1 Time Travel, only when data was lost. Both replace what is there now.

### Taking a backup

```bash
pnpm backup:export --env production --out ./backups/2026-09-06
pnpm backup:export --env production --out ./backups/anna --user tenant-anna
pnpm backup:export --env production --out ./backups --dated
pnpm backup:export --env production --out ./backups/latest --force
```

It writes the register and one file per account, and changes nothing in the environment. The files hold everybody's data: `backups/` is ignored by git, other folders in the checkout may not be.

| Flag | What it does |
|---|---|
| `--out` | the folder to write; it must be new or empty |
| `--user` | one account only, by its id |
| `--dated` | writes into a new folder inside `--out`, named after the environment and the time |
| `--force` | replaces an earlier backup in `--out`; refused where the folder holds anything else |

A folder ending in `.partial` or `.replaced` is left by a run that did not finish, and stops the next one. Look before removing it: it can be the only whole copy.

**What a backup does not hold:**

| Missing | After a restore |
|---|---|
| attached files (in R2); only their names are in it | files still in that bucket open; another environment's or a deleted user's are missing |
| sign-ins | everybody signs in again where the register was lost |
| the list that says where a saved Teams message goes | if it was lost, connect each Teams account again |
| connected apps | if they were lost, connect each app again |
| usage records | if they were lost, they are gone |

Mail and Teams sign-ins are in a backup, but sealed: they open only where `CONNECTOR_CREDENTIAL_KEY` is the same.

### Restoring a backup

```bash
pnpm backup:restore --env <environment> --from ./backups/2026-09-06 --user tenant-anna
```

**A restore replaces an account; it never merges.** Over production or staging it is a deletion, allowed only to put back an account that lost something.

1. **Export what is there now**, since the restore removes it.
2. **Run the restore.** It refuses an account that holds data unless you add `--force`. For production and staging it asks you to type the environment's name.
3. **If it stops partway, finish it straight away, one account at a time with `--user`.** Add `--force` only for an account it says went in: without `--user`, it replaces every account in the backup.

Why straight away: an account new to the environment has no owner yet, and somebody signing in for the first time under a matching name would be given it.

- The register only gains rows. Where it disagrees with the backup about who somebody is, it is left alone: settle that by hand. `--force` does not help there, and replaces the accounts again.
- A backup from a newer version than the one running is refused.

### D1 Time Travel

It takes the register back to any moment of the last 30 days, in place:

```bash
wrangler d1 time-travel restore cockpit --timestamp <iso8601>
```

- **It is a deletion**: everything written to the register since that moment is gone. Export first.
- **It does not touch accounts' stores, and makes no file.** An account made since then keeps its data but loses its owner. Put its register row back, from that export, before anybody signs in, or a newcomer with a matching name can be given it.

### Other commands on an environment

Each reads its token as "Tokens for the commands" below says.

**`pnpm guest:reset --env production`** puts the shared guest account back to its demonstration now, as the nightly run at 03:00 UTC does.

- It asks for no confirmation, because what guests write is promised to nobody.
- It can reach no other account. If it fails, the account is as it was.
- Files that guests attached are deleted afterwards. A failure there is only logged, so one can stay behind in R2.

**`pnpm usage:export --env production --days 30 --out ./usage/2026-10.csv`** writes one row for each paid call to an AI provider, and only reads.

- `--days` goes up to 365; records are kept for twelve months. `--out` must not exist yet.
- The file names users. Keep it in `usage/`, which git ignores.
- An empty cell means unknown, not zero: a token count the provider did not report, a call with no price, or the name of a deleted user.

**`pnpm duplicates:backfill --env production`** reads notes that were never compared, so older duplicates are flagged too. It writes what a note means and which notes repeat each other, never the note.

- Take a backup first on production. You confirm by typing the environment's name.
- Run it again to finish a run that stopped. A note already read is not read or paid for twice.
- Every note costs one Workers AI call. Use `--stop-after` and go on the next day to stay inside the daily allowance in "Limits and costs".
- The guest account is skipped unless you name it.

| Flag | What it does |
|---|---|
| `--user` | one account only |
| `--batch` | notes per request, 1 to 100 |
| `--stop-after` | stops after this many notes and says what is left |

## 6. Secrets and access

**Cockpit's own sign-in is the only thing in front of production and staging.** Anybody with a verified Google account gets in, and a new person gets an account of their own.

- **There is no Cloudflare Access in front, on purpose.** To put it back, read the diff of "Remove Cloudflare Access from staging and production" (pull request 139): setting it up has traps. Leave open every path `apps/api/src/auth/gate.ts` lets through, and `/mcp`, `/apps`, `/oauth/` and `/.well-known/oauth-*`, or connected apps stop working.
- **Before you take any such protection away, check which version the environment runs**, not what `main` contains. Production runs behind `main`, so the sign-in you rely on may not be there yet.

### The Worker's secrets

Secrets live in Cloudflare, never in the repository. Staging inherits none, so each is set per environment, in `apps/api`:

```bash
wrangler secret put <NAME> --env=""        # production
wrangler secret put <NAME> --env staging
```

Make one up with `openssl rand -base64 32` where the table says *invented*, different for every name.

| Secret | Where | What it is for | Without it, or when it changes |
|---|---|---|---|
| `GOOGLE_CLIENT_SECRET` | each, its own | signing in ("A Google OAuth client") | nobody can sign in |
| `BACKUP_TOKEN` | each, invented | the only lock on `/v1/operator/`, which hands out every account's data; must be long and random | backup, restore and the other commands are refused |
| `CONNECTOR_CREDENTIAL_KEY` | each, invented as 32 random bytes | seals the sign-ins of connected accounts, and the file links sent to agents | nothing can be connected. **Losing or changing it breaks every connection**; people connect again and lose no work |
| `ANTHROPIC_API_KEY` | each | every Claude call, such as cleaning up a captured note | notes stay as typed, with no error; `/health` says `ai: false` |
| `ANTHROPIC_WORKSPACE_ID` | beside that key | names the Anthropic workspace, for a key that belongs to a whole organisation; not itself secret | such a key gets `400 invalid_request_error`. Leave it unset for a key of one workspace |
| `USAGE_TOKEN_STAGING` | production, invented | accepts staging's records of Claude calls, and nothing else | staging's records are refused |
| `USAGE_TOKEN_LOCAL` | production, invented | the same, for developers' computers and contract runs by hand | theirs are refused |
| `USAGE_TOKEN_CI` | production, invented | the same, for the contract run in CI | CI's are refused |
| `USAGE_RECORDING_TOKEN` | staging and `apps/api/.dev.vars`, never production | the matching token above, under which Claude calls are reported | the Claude key counts as absent: no call is made |
| `USAGE_READ_TOKEN` | production, invented, and the same value on the Harness Monitor; staging optional | lets the Monitor read Claude calls, without users, and nothing else | the Monitor gets no new calls; after a change, until both sides match |
| `MS_CLIENT_ID`, `MS_CLIENT_SECRET` | each | connecting Outlook and Teams ("An Entra application"); the id is not itself secret | Outlook is not offered, and Teams cannot be connected |
| `MS_BOT_APP_ID` | each | proves a saved Teams message comes from Microsoft ("An Azure Bot"); not itself secret | Teams cannot be connected, and `/ingress/teams/` answers 404 |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` | each | connecting Gmail ("A Google Cloud project for Gmail") | Gmail is not offered |

The token a record arrives under is what says which environment it came from, so never share one between two.

### Settings that are not secret

They are in `apps/api/wrangler.jsonc`, with their reasons. Three can do damage:

- **Never set `OIDC_ISSUER` or `BOT_FRAMEWORK_METADATA_URL` on production or staging.** They tell Cockpit whom to believe about who somebody is. Only local development and the browser tests set them.
- **`GUEST_SIGN_IN` stays absent from staging**, which is how staging refuses guests. Wrangler warns about it on every staging deploy; leave it.

### Tokens for the commands

The commands under "Migrations and rollback" send an environment's `BACKUP_TOKEN`. Copy `backup-tokens.example.json` to `backup-tokens.json`, which git ignores, and fill in each environment's token and staging's subdomain. Then `--env` picks the right one.

`COCKPIT_BACKUP_TOKEN`, when set, wins over the file for every environment. Use it only where there is no file: left set, it sends one environment's token to another.

### GitHub's secrets and variables

Set them on the repository, with `gh secret set <NAME>` and `gh variable set <NAME>`.

| Secret | Used by | Without it |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | every deploy; the contract run, to call Workers AI. Its permissions are in "Bootstrap runbook" | nothing deploys, and the contract run fails |
| `CLOUDFLARE_ACCOUNT_ID` | the same | the same |
| `CLAUDE_CODE_OAUTH_TOKEN` | `claude.yml`, which answers `@claude`. `/install-github-app` in Claude Code stores it | `@claude` does nothing, and the run can still be green |
| `ANTHROPIC_API_KEY` | `contract.yml`, the only workflow that calls Claude with a key | the contract run fails |
| `ANTHROPIC_WORKSPACE_ID` | beside that key, as on the Worker | Claude answers 400, if the key belongs to an organisation |
| `USAGE_TOKEN_CI` | `contract.yml`, to report its Claude calls; the same value as production's | the contract run fails before its first call |
| `HARNESS_WRITE_KEY` | every job that sends to the Harness Monitor, and `@claude`'s usage report | those jobs send nothing and stay green |
| `WIDGET_KEYSTORE_BASE64` | `widget-release.yml`, the key that signs the widget ("The Android widget") | a widget release fails |
| `WIDGET_KEYSTORE_PASSWORD` | the same, to open that file | the same |
| `WIDGET_KEY_ALIAS` | the same, the key's name in it | the same |
| `WIDGET_KEY_PASSWORD` | the same, to use that key | the same |
| `GMAIL_CONTRACT_CLIENT_ID`, `GMAIL_CONTRACT_CLIENT_SECRET`, `GMAIL_CONTRACT_REFRESH_TOKEN` | `contract.yml`, to check Gmail itself. **Not set today** | that check is skipped and the run stays green |
| `OUTLOOK_CONTRACT_CLIENT_ID`, `OUTLOOK_CONTRACT_CLIENT_SECRET`, `OUTLOOK_CONTRACT_REFRESH_TOKEN` | `contract.yml`, to check Outlook itself. **Not set today** | that check is skipped and the run stays green |

| Variable | Used by | Without it |
|---|---|---|
| `CLOUDFLARE_WORKERS_SUBDOMAIN` | the check after a deploy of staging or the Harness Monitor | that check asks the wrong address and fails, though the deploy is live |
| `HARNESS_MONITOR_URL` | every job that sends to the Monitor; `publish.yml`, for the redirects | nothing is sent, no redirect is written, and the jobs stay green |
| `HARNESS_MONITOR_DATABASE_ID` | `deploy-harness-monitor.yml` | the Monitor is not deployed, and the run stays green |

### Security fixes for dependencies

`dependency-fixes.yml` opens one pull request a night (03:43 UTC, or by hand from the Actions tab) with every security fix it can apply to the app's lockfile, and keeps one issue, labelled `dependency-fixes`, listing each package it left out and why. It merges the pull request itself once CI is green. `poc/` is left out.

- **A fix goes in** at the lowest version that clears the package's alerts, with the same first number (for 0.x, the same second number too), released at least 3 days ago unless one of its alerts is critical.
- **A fix stays out** when only a new major version has it, its parent does not allow it, or Cockpit patches the package at one exact version (`wrangler`). A fix only too new waits, unlisted.
- **The job runs no package code.** It resolves versions into the lockfile (`pnpm install --lockfile-only --ignore-scripts`) and installs nothing.
- **When `Test`, `E2E (F3)` or `Checks` is red,** the job runs the failed part once more. Still red, it finds the package at fault on a draft that never merges, and opens the rest without it. That package is tried again after 7 days or with a newer fix.
- **The job does not start while `main` is red,** and a night stops after 8 rounds of CI, each waited for at most 25 minutes.
- **It merges as the App,** squash, at the commit CI, `Reviews` and `Engineer approval` passed, so staging gets it; production waits for a promotion. Only its own pull request of that night; a later push, an open conversation or a close by hand stops it.
- **If `main` moved,** it is brought in once and CI runs again; a second move or a conflict leaves the pull request for the next night. The issue says when a check or GitHub stopped the merge.
- **To see a night without writing anything**, run `node scripts/dependency-fixes.mjs --dry-run`, or the workflow with `dry_run`.

**Set up once, by hand,** before the first real run:

1. Create a GitHub App (Settings, Developer settings, GitHub Apps) with repository permissions *Contents* and *Pull requests*: read and write, and no webhook. Install it on this repository only. The workflow's own token cannot open the pull request, since GitHub starts no CI on what that token pushes.
2. Create the environment `dependency-fixes` (Settings, Environments) and limit its deployment branches to `main`, so a run from another branch cannot read the key.
3. In that environment, set the variable `DEPENDENCY_FIXES_APP_ID` to the App's id and the secret `DEPENDENCY_FIXES_APP_KEY` to a private key generated for it. The job makes its own token from them as it goes, since one lasts an hour.
4. Run the workflow once with `dry_run`, then once without. Check that CI starts on the pull request without a click, that it merges, that the job's log shows no install, and that the issue reads right.
5. **After the first night that merges by itself, switch off Dependabot's own pull requests.** Run `gh api -X DELETE repos/michaelvanhoutte/cockpit/automated-security-fixes`, then close its open ones (`gh pr list --author app/dependabot`, `gh pr close <number>`); the one for `poc/` stays and gets no newer one. Alerts stay on: `gh api repos/michaelvanhoutte/cockpit/vulnerability-alerts --silent && echo enabled`. To put Dependabot back, run the same call with `-X PUT`.

Until the id and key are set, a run says what is missing and stops.

### A Google OAuth client

One per environment, so a secret leaked from one signs nobody in to the other. It is free and needs no review by Google. In the Google Cloud console:

1. Make a project, or use the existing one.
2. Set up the consent screen: *External*, with a name and a support address.
3. Make an OAuth client of type *Web application*, with one redirect URI: `<APP_ORIGIN>/v1/sign-in/google/callback`. Google takes no wildcards. Add no `localhost`, since development uses a stand-in for Google.
4. Put the client id in `apps/api/wrangler.jsonc`, and the secret on the Worker as `GOOGLE_CLIENT_SECRET`.
5. Give the first admin a real address in each environment (staging is `cockpit-staging` with `--env staging`), before they sign in: `seed.sql` holds only placeholders, and signing in first makes them a new, ordinary user.

   ```bash
   wrangler d1 execute cockpit --remote --env="" \
     --command "UPDATE users SET email = 'you@gmail.com' WHERE id = 'user-michael'"
   ```

**If an environment has no admin left**, sign in, then make yourself one with `UPDATE users SET role = 'admin' WHERE email = '<yours>'`, run the same way. Check with a `SELECT`, since an `UPDATE` that matches no row reports no error.

### An Entra application

For connecting Outlook and Teams, one per environment. In the Microsoft Entra admin centre:

1. Register an application for *Accounts in any organizational directory and personal Microsoft accounts*, since people connect accounts of any organisation.
2. Add two redirect URIs of type *Web*: `<APP_ORIGIN>/v1/connections/teams/callback` and `<APP_ORIGIN>/v1/connections/outlook/callback`.
3. Add these delegated Microsoft Graph permissions:

   | Permission | For | An administrator must approve it |
   |---|---|---|
   | `openid`, `profile`, `email`, `offline_access` | who somebody is, and staying connected | no |
   | `Mail.ReadWrite` | Outlook: reading and changing their own mail | in some organisations |
   | `MailboxSettings.Read` | Outlook: the categories that name a Panel; without it only `Cockpit` is followed | in some organisations |
   | `Chat.Read` | Teams: pasted links to chats | in some organisations |
   | `ChannelMessage.Read.All` | Teams: pasted links to channel posts | always |

4. Make a client secret, and put `MS_CLIENT_ID` and `MS_CLIENT_SECRET` on the Worker.
5. Put `CONNECTOR_CREDENTIAL_KEY` there too, if the environment has none.

- **When a release asks for a new permission, add it here before that release is deployed.** People who connected earlier get it only by connecting again.
- **Teams still connects where an administrator approves nothing.** It asks again for less, down to only who somebody is.

### An Azure Bot

For *Save to Cockpit* on a Teams message. Both environments have one; their ids are in `packages/connectors/teams/teams-app/app-ids.json`. It is separate from the Entra application, because Teams sends such an action only to a real bot. "Setting it up" in the [Teams README](../packages/connectors/teams/README.md) explains the choices.

1. Make an Azure Bot, *single-tenant*, with its messaging endpoint at `<APP_ORIGIN>/ingress/teams/messages`.
2. Enable its *Microsoft Teams* channel.
3. Put its App ID on the Worker as `MS_BOT_APP_ID`, and in `app-ids.json`.
4. Publish the Teams app with the `teams-app-upload` skill. The organisation's Teams settings must allow uploading custom apps.

### A Google Cloud project for Gmail

One per environment. **Never use the sign-in client for this.** This one may change mail and is not verified by Google, so signing in would get Google's warning and its limit of 100 users. In the Google Cloud console:

1. Make a new project and enable the *Gmail API*.
2. Set up the consent screen: *External*, named `Cockpit`, with the scopes `openid`, `email` and `https://www.googleapis.com/auth/gmail.modify`. Gmail offers nothing narrower that can take a label off.
3. Under *Branding*, set the home page `<APP_ORIGIN>`, the privacy policy `<APP_ORIGIN>/privacy`, and the authorised domain: `conselit.be` for production, `vanhoutte-michael.workers.dev` for staging. Without a privacy policy you cannot publish.
4. Set *Publishing status* to *In production*, and do not submit for verification. In *Testing*, sign-ins lapse every week. Verification is a paid yearly assessment, needed only past 100 users ever.
5. Make an OAuth client of type *Web application*, with one redirect URI: `<APP_ORIGIN>/v1/connections/gmail/callback`.
6. Put `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` on the Worker, and `CONNECTOR_CREDENTIAL_KEY` if it has none.

**Update `apps/web/public/privacy.html` whenever what Cockpit does with Gmail changes**, since Google holds Cockpit to it.

**The contract test needs a mailbox of its own**, never a real person's, since it changes a label there and puts it back:

1. Make a Google account with a label `Cockpit` on at least one conversation that has a subject and some text.
2. Use an OAuth client that may ask for `gmail.modify`: production's Gmail client with the redirect URI `https://developers.google.com/oauthplayground` added, or a *Desktop app* client in the same project.
3. Sign in once as that account, with offline access, and keep the refresh token. Google's OAuth Playground, set to your own client, is the quickest way.
4. Store the three `GMAIL_CONTRACT_*` secrets on GitHub.

What the Outlook mailbox must hold is at the top of `packages/connectors/outlook/tests/contract/recorded-answers.test.ts`.

### `/health` answers without a sign-in

**Keep `/health` open to everyone.** The check after each deploy reads it, and breaks if something stands in front.

| Field | `true` means | `false` means |
|---|---|---|
| `ok` | `register` and `store` are both true | the deploy is marked failed |
| `register` | the register answers | no request can work |
| `store` | a test store, belonging to no account, opens and is up to date | usually a store change that does not apply |
| `ai` | there is a Claude key that may be used; not whether it is valid | captured notes are not cleaned up |
| `embeddings` | what a note means can be read | no duplicates are flagged |
| `transcription` | speech can be turned into text | Capture shows no microphone |

- **The last three never count towards `ok`**, since the app works without them. They are there because nothing else shows that they are missing.
- **The answer never says why**, because anybody can read it and the reason names tables. Look in the Worker's logs.
- **`"allowanceSpent":true`** means Cloudflare's free daily limit was reached, not a broken change. Workers Paid has no such stop.
- **Just after a deploy, `store` can be `false` for a moment**: the first request applies the changes. The deploy's check asks for up to a minute.

After changing anything in front of the app, check by hand, signed out. No test does this:

| Ask | Good | Wrong |
|---|---|---|
| `/v1/workspaces` | 401 | 302: something stands in front. 200 with data: the sign-in is missing |
| `/health` | 200 with the fields above | any page or redirect |

## 7. Bootstrap runbook

Follow this once, on a new Cloudflare account. Never run it against production or staging as they stand: both are set up and hold real data. The current account is `091e6e85f8268ee838089d6fed968585`, subdomain `vanhoutte-michael`. After this, the workflows in `.github/workflows/` migrate and deploy.

Run the commands from `apps/api`, each `wrangler` as `pnpm exec wrangler`, signed in with `wrangler login`.

1. **Create what each environment binds to.** A deploy that names a missing queue, bucket or namespace fails. Staging gets its own of everything, so it can never write to production's.

   ```bash
   wrangler d1 create cockpit
   wrangler d1 create cockpit-staging
   wrangler queues create cockpit-enrichment
   wrangler queues create cockpit-enrichment-staging
   wrangler r2 bucket create cockpit-attachments
   wrangler r2 bucket create cockpit-attachments-staging
   wrangler kv namespace create cockpit-oauth
   wrangler kv namespace create cockpit-oauth-staging
   ```

2. **Put the new account's values in `apps/api/wrangler.jsonc`**, for both environments: the database and KV ids the commands printed, `GOOGLE_CLIENT_ID` from "A Google OAuth client", and `routes`, `APP_ORIGIN` and `USAGE_RECORDING_URL` where the addresses change. None of these is a secret.

3. **Create the tables, then add the first users.**

   ```bash
   wrangler d1 migrations apply cockpit         --remote --env=""
   wrangler d1 migrations apply cockpit-staging --remote --env staging
   wrangler d1 execute cockpit         --remote --yes --env=""      --file=./seed.sql
   wrangler d1 execute cockpit-staging --remote --yes --env staging --file=./seed.sql
   ```

   `seed.sql` adds an admin and an ordinary user, because nobody can open the admin pages until somebody is an admin. The ordinary user is a fixture you may delete on a new environment. Everyone else is added in Platform settings.

4. **Give the admin their real Google address before anybody signs in**, with the last step of "A Google OAuth client". Signing in first makes you an ordinary user in a new empty account, and that row then holds your address. Do it for staging too. Check the result, since an `UPDATE` that matches no row reports no error:

   ```bash
   wrangler d1 execute cockpit --remote --env="" --command "SELECT id, role, email FROM users"
   ```

5. **Build, then deploy, production first**, because staging has a service binding to production's Worker.

   ```bash
   pnpm --dir ../.. build
   wrangler deploy --env=""
   wrangler deploy --env staging
   ```

6. **Set each environment's secrets**, from the table in "Secrets and access".

7. **Ask each environment's `/health`**, and read the answer under "Diagnosing a broken environment".

Two things to know afterwards:

- **An account's own data cannot be seeded.** It lives in a Durable Object that its first request creates, and `wrangler d1 execute` reaches only D1. What a new account starts with is a change in `apps/api/src/accounts/changes.ts`.
- **Losing a KV namespace disconnects every connected app and loses no work.** Each app is connected again by hand, so `pnpm backup:export` leaves KV out.

### Then, by hand

The steps below are settings on GitHub. Most need the repository owner's account: with too few rights, the branch protection address answers `404` and `security_and_analysis` reads `null`, so neither looks like a missing permission.

1. **Create a Cloudflare API token for CI** and store it as the repository secret `CLOUDFLARE_API_TOKEN`. The other repository secrets and variables are in "Secrets and access".

   | Scope | Permission | Used by |
   |---|---|---|
   | Account | Workers Scripts: Edit, D1: Edit, Account Settings: Read | deploys |
   | Account | Workers AI: Read | the contract run, which calls the models by address |
   | Zone `conselit.be` | Zone: Read, Workers Routes: Edit, DNS: Edit | a production deploy, to attach its domain |

   Without the zone permissions a promotion fails after the new version is already live, and its health check is skipped. Fix the token and promote again.

2. **Apply branch protection to `main`, after step 7,** then read back what GitHub enforces. Checking in a change to [the payload](../.github/branch-protection.json) does not apply it, and nothing reports a difference.

   ```bash
   gh api -X PUT repos/michaelvanhoutte/cockpit/branches/main/protection --input .github/branch-protection.json
   gh api repos/michaelvanhoutte/cockpit/branches/main/protection --jq '.required_status_checks.contexts'
   ```

   The section "Changing a required check" below says in which order to change it.

3. **Allow auto-merge, only after step 2.** Branch protection is what holds a pull request with an unresolved review thread; without it GitHub would merge on green checks alone. Use `-F`, since `-f` sends the text `"true"`.

   ```bash
   gh api -X PATCH repos/michaelvanhoutte/cockpit -F allow_auto_merge=true
   ```

4. **Turn on the security settings.** Secret scanning and its push protection are free on a public repository, under Settings, Advanced Security. The two for Dependabot are commands; the second goes off after the first night that merges by itself:

   ```bash
   gh api -X PUT repos/michaelvanhoutte/cockpit/vulnerability-alerts      # Dependabot alerts
   gh api -X PUT repos/michaelvanhoutte/cockpit/automated-security-fixes  # Dependabot security updates
   ```

   Read them back with two calls, because Dependabot alerts is missing from the first answer even when it is on:

   ```bash
   gh api repos/michaelvanhoutte/cockpit --jq '.security_and_analysis'
   gh api repos/michaelvanhoutte/cockpit/vulnerability-alerts --silent && echo enabled || echo disabled
   ```

   Add no `.github/dependabot.yml`: routine version updates are off on purpose, since each would cost a full CI run.

5. **Switch on GitHub Pages**: Settings, Pages, Source: **GitHub Actions**. Until then the `Publish` jobs of `main-after-ci.yml` and `nightly.yml` fail.

6. **Set up the Harness Monitor and the Android widget's release key**, each under its own heading in "The environments".

7. **Set up the checks that judge a pull request by `main`'s rules.** GitHub blocks their trigger on a public repository until a policy allows it, and makes a missing environment without a reviewer:

   ```bash
   gh api -X POST -H "X-GitHub-Api-Version: 2026-03-10" repos/michaelvanhoutte/cockpit/actions/policies --input .github/actions-policy.json
   gh api -X PUT repos/michaelvanhoutte/cockpit/environments/engineer-approval --input .github/engineer-approval.json
   ```

   Leave `prevent_self_review` off: the engineer approves their own pull requests.

### Changing a required check

GitHub matches a required check by its exact name and does not know whether anything reports under it. A name nothing reports under never turns red: it waits for ever and blocks every pull request. A job that is skipped counts as passed.

| Change | Order |
|---|---|
| Add a check | Merge the workflow, read the name off a real run, add it to the payload, apply it. An open pull request gets the check at its next push |
| Rename a check | Take the old name out and apply, merge the rename, then add the new name as above |
| Remove a check | Take it out of the payload and apply, then merge the workflow change |

After each, confirm on the next pull request that every required check reports. `Test` and `E2E (F3)` are each one job that answers for several runners; never require a single runner, such as `Test (1)`.

These settings in the payload look like mistakes and are not:

| Setting | Why |
|---|---|
| `required_approving_review_count: 0` | GitHub does not let you approve your own pull request, so requiring one locks out a lone developer |
| `strict: false` | `true` would ask for an update of every branch each time `main` moves; two merges that clash reach staging, not production |
| `enforce_admins: true` | Claude merges with the owner's login, which could otherwise merge past every check |
| `required_linear_history: true` | Enforces the squash merge of "The branch model" |

**In an emergency, such as a check on `main` that fails every pull request,** the owner opens the rules, merges and closes them at once. The last command has to print `true`:

```bash
gh api -X DELETE repos/michaelvanhoutte/cockpit/branches/main/protection/enforce_admins
gh pr merge <number> --squash --admin
gh api -X POST repos/michaelvanhoutte/cockpit/branches/main/protection/enforce_admins --jq .enabled
```

**The rules stop a mistake, not somebody working around them.** Whoever has the owner's login can open them, and a pull request can add a job with a required check's name. What `Reviews` and `Engineer approval` miss is in "Checking a change" in [architecture.md](architecture.md).

### Commit attribution

Commit with an address GitHub can link to your account, or the commit shows no author. The `noreply` form also keeps a real address out of a public repository:

```bash
git config --global user.email "43439790+michaelvanhoutte@users.noreply.github.com"
```

## 8. Deferred, with reasons

| Not done | Why, and what stands in for it |
|---|---|
| Browser tests against a deployed environment | Needs an account of the tests' own, so they never touch real data. `E2E_BASE_URL` already points them at an address |
| One CI job per kind of fast test | `Test` splits tests by runner instead, so a test in the wrong place does not show as a job |
| Tests across services | There is one service to test; the `testing` skill says when they start |
| Sentry, and a watchdog for a connector that stopped syncing | Nothing reports either failure; "Observability" in [architecture.md](architecture.md) has the design |
| An external uptime check on `/health` | Nothing watches `/health` between deploys; "Observability" again has the design |

**The browser tests may create and delete rows in staging once they run there**, in Workspaces of their own that nobody works in. That is the only deletion in a deployed environment agreed for tests.

**Until then, look at staging by hand before promoting a change to either of these**, because no test covers them:

- which addresses reach the Worker and which get the start page (`run_worker_first` in `apps/api/wrangler.jsonc`)
- which page visits the service worker answers from its own copy (`navigateFallbackDenylist` in `apps/web/vite.config.ts`)

## 9. Diagnosing a broken environment

For when a deployed environment shows something wrong and you do not know yet whether it is the deployment, the data or your browser.

### First question: is it the deployment, or is it me?

Ask `/health`, which needs no sign-in. Production's is `https://cockpit.conselit.be/health`.

```bash
curl -i https://cockpit-staging.vanhoutte-michael.workers.dev/health
```

| Answer | Meaning | Go to |
|---|---|---|
| `200`, `"ok":true` | The deployment is fine | "In the browser" |
| the same, with `"ai":false` | No `ANTHROPIC_API_KEY` is set. Capture works, but no captured note is cleaned up | "Secrets and access" |
| the same, with `"embeddings":false` or `"transcription":false` | The Workers AI binding is missing: no duplicate is flagged, or no mic is shown | `ai` in `apps/api/wrangler.jsonc` |
| `"store":false`, `"allowanceSpent":true` | The account is no longer on Workers Paid and the day's free Durable Objects allowance is spent. It returns at 00:00 UTC; until then account data answers `503` | the plan, in the Cloudflare dashboard |
| `"register":true`, `"store":false` | An account's store would not open, most often because an update to it does not apply | "At the deployment" |
| `"register":false` | D1 did not answer, or a registered account has the health check's own name. Only the logs say which | "At the deployment" |
| `200` with any other body, or a redirect | Something in front of the Worker answered | "`/health` answers without a sign-in" |
| `5xx`, nothing, or a TLS error | The Worker fails or cannot be reached | "At the deployment" |

Ask again for a minute after a deploy: the first request brings the store up to date and can answer `"store":false` once.

### In the browser: read the shape of the message first

Cockpit usually names the failure itself. Where you see a raw error, in the console for instance:

| What you see | What it means |
|---|---|
| `TypeError: Failed to fetch` | No answer reached the page: no connection, or a redirect the browser refused. It cannot tell you which, so ask `/health` |
| `... failed: 401` | This browser is not signed in |
| `... failed: 403` | Cockpit refused this person: an admin page opened by somebody who is not an admin, or the guest account connecting a source or an app |
| `... failed: 500` | The Worker answered and failed. Read its logs |
| `... failed: 410`, or a `ZodError` | This tab runs an older version than the server. Reload |

Then open DevTools, in this order:

1. **Network**, with *Preserve log* on. `401` on every `/v1/*` call is a sign-in that ran out. A redirect on those calls means something was put in front of the deployment.
2. **Application, Cookies.** If `cockpit_session` is missing or expired, sign in again.
3. **Application, Service Workers.** The service worker serves the page from its own copy, so a signed-out browser can still show the app. Tick *Bypass for network* to see what the server answers.

**If the app stopped updating without an error**, look in Network for `/v1/events` requested again and again, the gap doubling from 3 seconds up to a minute. Something keeps refusing it, and the browser does not say why.

### At the deployment

```bash
gh run list --workflow=deploy-staging.yml --limit 5     # production: deploy-production.yml
pnpm --filter @cockpit/api exec wrangler tail --env staging     # production: --env=""
```

A green staging run may have deployed nothing, because CI on `main` was red. The run's summary says which commit staging runs.

If the new version is the problem, "Migrations and rollback" lists the ways back, in order of preference.
