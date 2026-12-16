# Cockpit — Unified Inbox & Dashboards

The production application for the Unified Inbox & Dashboards concept, built to the recorded decisions in [docs/architecture.md](docs/architecture.md) (the how), [docs/product/](docs/product/) (the what, by area) and [docs/functional-definition.md](docs/functional-definition.md) (its purpose, problems and open decisions), the [testing skill](.claude/skills/testing/SKILL.md) (the proof), and [docs/deployment.md](docs/deployment.md) (the where).

The showcase is this repository rather than a running instance. Both deployed environments are reachable by anyone who knows the URL, with Cockpit's own sign-in the only thing in the way — and it admits any Google account, giving one it has never seen an account of its own, so anybody with one who reaches the URL gets in. No connector has landed, so nothing arrives on its own, but **both hold real data from 7 September 2026** — put there by hand in production, accumulated by use in staging — and nothing re-seeds, wipes or restores over either: see "The environments" in [docs/deployment.md](docs/deployment.md).

## Layout

```
cockpit/
├── apps/
│   ├── web/           # React + Vite installed PWA (TanStack Router/Query, Tailwind, Radix)
│   └── api/           # the Worker: Hono HTTP API + SSE, D1 via Drizzle, and the built SPA
├── packages/
│   ├── shared/        # THE contract: domain types, Zod schemas, commands, API shapes
│   ├── connector-sdk/ # the connector SPI
│   ├── connectors/    # one package per source, importing only the SPI: teams/ today
│   └── config/        # shared tsconfig / prettier
├── tools/             # workspace packages that serve the build, not the product: the Test Explorer
├── docs/              # product docs by area, architecture, deployment, options docs
├── scripts/           # local dev startup, the browser tier's stack, branch tidying
├── .github/           # CI, CodeQL, the Claude workflow, the two deploy workflows, branch protection
├── .claude/           # project skills and Claude Code settings every session picks up
└── poc/               # proofs of concept (kept; they are part of the showcase)
```

One Worker per environment serves both the API and the SPA on one origin, so `apps/api` is the deployment and `apps/web/dist` is its static-asset payload.

Not yet in place, deliberately and in build order: the rest of the connectors ("Connectors: plugin-shaped, host-blind" in [docs/architecture.md](docs/architecture.md)) beyond saving a Teams message, and the task-creator merge.

## Environments

Trunk-based: `main` is the trunk, every other branch is gated by its pull request and deployed nowhere, staging gets each merge that passed CI, and **production is a deliberate promotion pinned to one commit**. The model and its arguments — including why branches get no environment — are in [docs/deployment.md](docs/deployment.md).

Nothing stands in front of either; `/health` additionally answers without a sign-in at all, so the deploy checks and the uptime monitor can reach it.

| | Deployed by | URL |
|---|---|---|
| production | the *Promote to production* action | `cockpit.conselit.be` |
| staging | every commit on `main` that passed CI | `cockpit-staging.vanhoutte-michael.workers.dev` |

## Run it

Prerequisites: Node 24, at least 24.16 (pnpm comes via corepack). Anything else
is refused by `pnpm install` rather than warned about.

```bash
corepack enable pnpm
pnpm install
pnpm dev
```

`pnpm dev` applies the local D1 migrations, seeds the database, builds `apps/web/dist` if it has never been built (Wrangler refuses to start without it), then runs the API, the web app and the stub issuer you sign in against together, output prefixed per process, printing each address as it starts. Ctrl+C stops them, and either half of the app exiting takes the other down rather than leaving half of it looking healthy. Every step is idempotent, so re-running is safe. `pnpm dev:api` and `pnpm dev:web` run one half alone, on the same ports. `pnpm dev --phone` also serves the app at this computer's network address, printed as `phone https://…`, for a phone on the same Wi-Fi: over https with a self-signed certificate the phone warns about once, since the API's OAuth issuer and the browser's microphone and clipboard refuse plain http anywhere but localhost; Windows asks once to let Node through its firewall, and `COCKPIT_DEV_PHONE_HOST` names the address where the one picked is wrong. It opens the local app, and its sign-in as any seeded account, to everyone on that network, so use it on a network you trust. Use `pnpm build` for a real production build.

**In a git worktree the ports are different, and that is the point.** Several worktrees are often open at once and every one wants to run `pnpm dev`; nothing else about them collides, since each has its own database under `apps/api/.wrangler`, so only the ports had to move. A linked worktree gets its own set derived from its path (`scripts/lib/ports.mjs`), the same set every time, so a tab stays valid and the browser keeps the stored copy it painted from; the primary checkout keeps <http://localhost:8787> and <http://localhost:5173>, which is what the rest of this file names. The stub issuer you sign in against has a port of its own, and the browser tier's three move the same way, so two worktrees can run `pnpm test:e2e` at once. Read the addresses off the line `pnpm dev` prints, or pin them with `COCKPIT_DEV_WEB_PORT`, `COCKPIT_DEV_API_PORT` and `COCKPIT_DEV_ISSUER_PORT`.

The first screen is the logon page, and the way in is *Continue with Google*. Locally that goes to a **stub issuer this stack runs** rather than to Google — it prints its address beside the other two — where you pick one of the two people the seed creates and come back signed in. It is the real code flow either way, and no deployed environment has a stub: see "App login" in [docs/architecture.md](docs/architecture.md).

**It stays one command deliberately.** The testing skill requires the application to be started and the change actually exercised before anything is claimed to work, and four commands across two terminals is the friction that quietly turns "start the app" into "the tests passed".

**One optional thing, if you want a captured note cleaned up locally.** Copy `apps/api/.dev.vars.example` to `.dev.vars` — gitignored — and put an `ANTHROPIC_API_KEY` in it (and `ANTHROPIC_WORKSPACE_ID` beside it where the key is scoped to an organisation) and the `USAGE_RECORDING_TOKEN` the owner gives you: a key without it counts as no key, because each call's record is sent to production. Without them everything works and each note simply keeps the title you typed; `/health` says which of the two you are in, as `ai`. Wrangler reads that file at startup, so a change to it needs `pnpm dev` restarting.

`pnpm typecheck` and `pnpm test` run across all packages. Both assume the install matches `pnpm-lock.yaml`, which two ordinary things break: a fresh worktree has no `node_modules`, and a pull that adds a workspace package leaves yours incomplete. Run `pnpm install` after either.

Skip it and the first run fails for that reason rather than for anything you changed, which does not look like a missing install: a package whose dependencies were never linked reports its runner missing (`'vitest' is not recognized`), and the giveaway is the line above it — `Scope: 6 of 7 workspace projects` against a repository that now has seven.

### Resetting local data

A store records which schema changes it has applied **by name**, so one built on another branch can be out of step with the change list on this one — which switching worktrees is enough to do. The symptom is the app failing to open, with the API log naming the change:

```
account tenant-default could not be brought up to date:
change 0005-workspace-bar failed: duplicate column name: bar
```

Nothing is corrupt: the change was applied under a name the code no longer uses, so it runs a second time against a table that already has the column. Drop the account stores and let them rebuild — local data only, and `pnpm dev` recreates them on the next request.

```bash
rm -rf apps/api/.wrangler/state/v3/do
```

The same thing happens once, harmlessly, on the release that gave the local
stacks a Wrangler environment of their own ("Flag a captured note that says what
another one already said", issue 407): an account's store is kept under the
Worker's name, which is now `cockpit-local`, so the first `pnpm dev` after it
opens an account that starts as a new one. The register is untouched — you are
still the same person, with the same sign-in — and the old directory beside it
can be deleted.

Never fix it by renaming the change back to what the store recorded; that trades one stale ledger for another.

### Taking a backup, and putting one back

**Once, before the first one:** copy `backup-tokens.example.json` to `backup-tokens.json` — gitignored — and put each environment's own `BACKUP_TOKEN` in it. After that, naming the environment is the whole of what you do: nothing to set, nothing to switch between a staging backup and a production one. What those tokens are and how long they have to be is in [docs/deployment.md](docs/deployment.md) under "Secrets and access".

This writes an environment to local JSON — the register, and each account's own store in a file of its own:

```bash
pnpm backup:export --env production --out ./backups/2026-09-06
pnpm backup:export --env local --out ./backups/mine --user tenant-default
pnpm backup:export --env production --out ./backups --dated
pnpm backup:export --env production --out ./backups/latest --force
```

`--out` has to be new or empty. `--dated` writes into a new `<env>-<UTC time>` folder inside it instead; `--force` replaces an earlier backup there, and refuses a folder holding anything else.

Taking a backup changes nothing about the environment it reads, deliberately — including not bringing any account up to date.

The usage records of paid provider calls (who spent what, on which operation) go to a CSV for Excel with the same token:

```bash
pnpm usage:export --env production --days 30 --out ./usage/2026-10.csv
```

Putting one back is the same shape, and is the half that destroys something:

```bash
pnpm backup:restore --env local --from ./backups/2026-09-06
pnpm backup:restore --env local --from ./backups/mine --user tenant-default --force
```

**A restore replaces an account; it never merges into one**, and what that costs you — when it refuses, what has to be typed before a deployed environment is written to, and what is true if a run stops partway — is in [docs/deployment.md](docs/deployment.md), under "Migrations and rollback". Read it before pointing this at anything but `local`: both deployed environments hold real data, so a restore into either replaces something that has no other copy.

The shared guest account goes back to its demonstration every night; this does it now, for a demo that cannot wait:

```bash
pnpm guest:reset --env production
```

Duplicate flagging only ever sees notes captured since it shipped; this reads the ones that were already in the Inbox, so a duplicate can be caught among those too:

```bash
pnpm duplicates:backfill --env local
pnpm duplicates:backfill --env production --user tenant-anna --stop-after 500
```

**It never writes to a note itself** — only what a note means and which notes repeat each other — so a run that stops has done part of the work and destroyed none of it, and running it again finishes the rest at no cost for what was already read. What that costs you, the flags, and how it is paced across days is in [docs/deployment.md](docs/deployment.md), under "Migrations and rollback". Read it before pointing this at anything but `local`.

How often the filing suggestion is right is not known until it is scored. This replays the suggestion this checkout holds on an account's last first filings out of the Inbox, each as of the day it was filed (Panels, headings and Item texts are read as they are now), and scores the answers against where each note sits now. Run it against the local Worker (`pnpm dev`) holding a restored production backup; the Worker refuses staging and production, and nothing is written to the account:

```bash
pnpm filings:score --user tenant-anna
pnpm filings:score --user tenant-anna --count 250
```

It makes one model call a note on the key the local Worker holds (about sixty cents for the default 100, at most 500), prints hit rates, every miss and how often the suggestion was taken, and keeps the report in `filing-score-reports/` (gitignored, since it holds note texts). A few points between two runs of 100 is noise.

### Tidying up branches

```bash
pnpm branches:tidy        # --dry-run to see the plan without deleting
```

Deletes the local branches left behind by merged PRs, prunes worktree metadata for directories that no longer exist, and lists (without deleting) branches that were never pushed.

It keys on the upstream being gone rather than on `git branch --merged`, because squash-merging makes `--merged` permanently answer "no": a branch's commits never reach the trunk, only a new commit carrying their content. GitHub deletes the remote branch when a PR merges, so an orphaned local branch is a merged one. Branches never pushed have no such signal, so the script reports them for you to judge.

## Tests

Read the [testing skill](.claude/skills/testing/SKILL.md), the one place the test strategy is written down, before adding, moving or reviewing a test. The short version: pick the lowest level that can prove a behaviour, and never claim something works from green tests alone. While you work, run only the test files for what you change, by name; `node scripts/local-changes.mjs` prints the commands, and CI runs everything else on each push.

```bash
# the test files you changed, by name, as local-changes.mjs prints them
pnpm --filter @cockpit/web test tests/unit/components/Panel.test.tsx
pnpm test:node scripts/lib/writing-rules.test.mjs

# everything, as CI would: every fast tier, then the browser tier
pnpm test:all

# just the fast tiers — unit + frontend component tests, no browser, no servers
pnpm test:fast

# every package's own tests — unit, integration and frontend — but no browser
pnpm test

# the browser tier alone
pnpm test:e2e

# the scripts that start the app and the test stack, the post-deploy
# health check, the diff classifier, and the writing rules over
# every Markdown file; no install needed
pnpm test:scripts

# the lint layer: the rules over the repository, then the config over text
pnpm lint && pnpm test:lint

# the contract tier: the real Claude API, the real prompt, real money.
# In neither of the two above. Bare, it makes one call per Claude prompt and runs
# the free suites; a prompt's behaviour suite runs only when named, and is the
# one to run before pushing a change to that prompt.
# Needs a key, from the environment or apps/api/.dev.vars.
pnpm --filter @cockpit/api test:contract
pnpm --filter @cockpit/api test:contract clean-up-a-note
```

One-time, on a machine that has never run the browser tier: `pnpm exec playwright install chromium`. It is the only setup step `pnpm install` does not cover, and without it `pnpm test:e2e` fails immediately telling you to run exactly that.

One package at a time:

```bash
pnpm --filter @cockpit/shared test:unit       # domain types, schemas, ids — no real dependencies
pnpm --filter @cockpit/api test:unit          # domain logic — no real dependencies
pnpm --filter @cockpit/api test:integration   # command handling against stores of its own, not in test:fast (.claude/skills/testing/SKILL.md, "Running the tiers")
pnpm --filter @cockpit/api test:simulation    # every API test on Cloudflare's simulation, as after a merge; minutes rather than seconds
pnpm --filter @cockpit/web test:f-unit        # component logic, API client mocked at the boundary
pnpm test:e2e --project=phone                 # the browser tests on one device instead of both
pnpm test:e2e tests/e2e/capture.test.ts       # one browser test file
```

For a live-reloading loop, run vitest directly instead of the `run`-only package script (`pnpm --filter @cockpit/web exec vitest`); the browser tier's equivalent is `pnpm test:e2e --ui`.

**Nothing has to be running first, and nothing you have running will be disturbed.** Every tier brings its own world:

- `apps/api`'s tests run on Node, where `apps/api/tests/node` stands in for what Cloudflare provides, over SQLite. Each test file starts with a fresh register and fresh accounts, gone when the run ends. There is one store per account name rather than one per test, so the cases that touch it empty it themselves (`tests/integration/seed.ts`).
- The browser tier starts a **second copy of the whole application** — its own Wrangler, its own Vite, its own state directory, on two more ports of this checkout's own (:8887 and :5273 in the primary checkout, derived in a worktree) — and throws the storage away afterwards. Your `pnpm dev` keeps running untouched. It also starts a throwaway Harness Monitor on a port of its own (`e2eHarnessMonitor` in `scripts/lib/ports.mjs`), seeded by its tests.

That storage is rebuilt before every run, so a run can never be made to pass or fail by something you did in the browser yesterday. The **register** is rebuilt by copying a template (about 220KB, 5ms) rather than by running migrations and the seed (about seven seconds, nearly all process startup); the template is rebuilt only when a migration or `seed.sql` changes, keyed by their contents, so there is no stale-template failure to remember. **Each account's own store** is not in that template — a Durable Object cannot be written from outside — so each run starts them empty and the first request that opens one creates it and gives it the workspace, dashboard and panel an account starts with. A whole run costs about 7 seconds warm, 18 the first time.

What that does *not* buy is isolation between tests inside one run: all specs share the one stack, so each creates what it needs and asserts on its own rows rather than on counts. Real per-test isolation arrives with workspace creation.

`pnpm dev` is still the other required step: manually exercising a change the browser tier does not cover.

## Development automation

Two different things get called "our automation": what is **checked into this repository**, which every clone and every agent gets with no setup, and what has to be **configured once** on GitHub or on your machine. A missing piece of the second kind usually shows up as a workflow that is green while nothing happened.

### Checked in — GitHub Actions

| Workflow | Fires on | What it does |
|---|---|---|
| [CI](.github/workflows/ci.yml) | push to `main`, and pull requests to `main` | Six checks, so a failure still names itself: `Checks` runs first — checkout, the classifier, then Scripts, Concepts, Typecheck, Lint and Build as its own steps rather than six separate jobs each billing a runner start-up ("Run the six small CI jobs as one, so a push stops paying six runner start-ups", issue 378) — the four `Test` runners (each taking its share of every package's tests, the API's on Node on a pull request and on Cloudflare's simulation on `main`) and the four `E2E (F3)` shards start beside it rather than after it, each classifying the diff itself ("Run the E2E (F3) job as four shards under one required check, starting alongside Checks", issue 1279), `Test Explorer` waits on `Test` and `Checks`, and on `main` only, `Red run summary` waits on every other job and, where one failed, names the pull requests merged since the last green run and what failed in the run's summary. A run on `main` is never cancelled by a newer one, and a pull request's is: the one run that waits is replaced by the newest, so merges that land meanwhile are tested together in the next. `Tests snapshot`, `Stability` and `Publish` are no part of this run: [`main-after-ci.yml`](.github/workflows/main-after-ci.yml) starts them when CI completes on a push to `main`, so a report that cannot be sent or published turns that workflow red and not `main`'s CI. `Checks`, `Test` and `E2E (F3)` are the three contexts the branch-protection payload lists; `Checks`'s Concepts step checks the test-explorer registry, `Test Explorer` works out what the Harness Monitor draws from the tests and gates nothing, and `Tests snapshot` and `Stability` send it; `Publish` puts the architecture page and the redirects from the old report addresses on [GitHub Pages](https://michaelvanhoutte.github.io/cockpit/architecture/services-design.html) from `main` only. `Checks`'s classifier step gates nothing of its own — it classifies the diff (`scripts/lib/what-changed.mjs`, taken from the base commit so a branch cannot rule on its own), and `Checks`'s own Typecheck, Lint, lint-config and Build/bundle-budget steps skip on a diff confined to `docs/` (but not `docs/architecture.yml`, which the import and paid-call checks read), `.claude/` and root-level Markdown, the same way `Test` and each `E2E (F3)` shard do, running the same classifier action themselves, with the jobs still reporting green ("Skip the mechanical checks on a pull request that touches nothing they cover", issue 345); `Test Explorer` then skips too, on the answer `Test` publishes. `Lint` runs [`eslint.config.mjs`](eslint.config.mjs) over the repository and then the tests that hold its `files` globs — the three rules being the React Hooks pair, no focused test reaching `main`, and the dependency limits of tests with nothing real as restricted imports. `E2E (F3)` is four shard jobs, `E2E (F3) (1)` to `(4)`, each installing Chromium and running its share of the browser tests against its own copy of the isolated local stack you get locally, keeping failure traces as an artifact; a fan-in job named `E2E (F3)` merges their selection records and is the required check, red where any shard was. A shard also goes red when its tests run past the tier's time budget (`e2eShardBudget` in `tools/test-explorer/concepts.json`, beside the per-area browser test ceilings). `Scripts` runs the unit tests for `scripts/lib/`, because a silent change in the test stack's guards would let a run start against a database it did not create, and one in the diff classifier would let a change skip the checks it needed. `pull_request` — which tests the merge result, what actually lands — is the only event that checks an open branch, so a branch with no open pull request is checked by nothing; [`/build`](.claude/commands/build.md)'s own process already runs typecheck, lint, the tests and — where CLAUDE.md's Tests table calls for one — a browser pass by hand throughout a unit of work, and opens the pull request only once that is already done. |
| [CodeQL](.github/workflows/codeql.yml) | push to `main`, and a weekly schedule — never a pull request | Two legs: `javascript-typescript` over the application sources, and `actions` over the workflow files — where this repository's own risk sits, since its workflows run Claude against an OAuth token and check out pull request branches. Both read the sources directly (`build-mode: none`). None of its three contexts (the two legs, plus `CodeQL` itself, posted by GitHub Advanced Security when an analysis uploads results) is a required status check any more: "Decide whether CodeQL earns its run on every pull request push, or moves to main and a schedule" (issue 379) moved it off the pull-request gate on cost — 40 runs sampled found no CodeQL alert had ever held a pull request, against roughly 4 of a push's 39 billed minutes. An alert now surfaces within a week of merging rather than before (deployment.md, "Bootstrap runbook"). |
| [Claude Code](.github/workflows/claude.yml) | `@claude` in an issue, comment or review | Hands that comment to Claude with read access to the repository and CI results. |
| [Contract](.github/workflows/contract.yml) | a pull request that touches the AI layer, weekly, and on demand | The one place CI talks to the real Claude API: `apps/api/tests/contract/`, asking each prompt once and checking the answer parses into its result, about five calls. The behaviours each prompt was written to get (the language it answers in, and that it invents nothing the note did not carry) are a suite per prompt that runs only when named, by hand, because it costs about a hundred calls and a model's answer differs every time; a failure is the prompt and the model having drifted apart, and it is fixed rather than re-run. Needs `ANTHROPIC_API_KEY` (and `ANTHROPIC_WORKSPACE_ID`) as repository secrets — the suite goes red rather than skipping without them, a skipped tier reading green from outside. |
| [Deploy staging](.github/workflows/deploy-staging.yml) | a finished CI run on `main`, plus by hand with an optional commit SHA | Deploys the commit that passed, running no test: build, migrate, deploy, then assert `/health`. After a red CI run it deploys nothing and says so in its summary. Never re-seeded and never wiped: the accumulated data is real, and old rows are what prove a migration still reads them. |
| [Promote to production](.github/workflows/deploy-production.yml) | manual only, with an optional commit SHA | Refuses any commit that did not pass CI's full run on `main` or did not run on staging; blank takes the one staging runs now. Then builds, migrates, deploys, and verifies `/health`, running no test. |

The three workflows that need a toolchain — CI and the two deploys — share [`.github/actions/setup`](.github/actions/setup/action.yml), so the pnpm version, the Node version and the frozen-lockfile install are declared once.


### Checked in — agent configuration

| What | Where | Effect |
|---|---|---|
| Project instructions | [CLAUDE.md](CLAUDE.md) | Loaded into every session: how to run it, how to write, when to scope, the two testing rules that get skipped most, when a pull request is opened as a draft and marked ready, and what answering a review requires. |
| `/build` command | [.claude/commands/build.md](.claude/commands/build.md) | The entry point for issue work: confirm the issue is live, scope it, build, test, prove it runs, review, ship — sequencing CLAUDE.md and its skills rather than restating them. |
| `scoping` skill | [.claude/skills/scoping/](.claude/skills/scoping/SKILL.md) | Decide whether the work has to be seen first, sharpen it into the whole, unsliced piece of work, and file it as one ticket. Run by product or engineer. |
| `engineering-plan` skill | [.claude/skills/engineering-plan/](.claude/skills/engineering-plan/SKILL.md) | Trace each action's request path, settle stores, sync or async, which service and the failure modes of irreversible state; then, once the design is agreed, cut the ticket into vertical slices with a model and statement list each, and finish it or split it into children under a parent. Run by the engineer after scoping. |
| `testing` skill | [.claude/skills/testing/](.claude/skills/testing/SKILL.md) | The test strategy: the binding rules with their reasons, and reference files for browser tests, third parties and the Android widget. |
| `github-issue` skill | [.claude/skills/github-issue/](.claude/skills/github-issue/SKILL.md) | The issue body template, its length rules, and the `gh` publishing step. |
| Enabled plugin | [.claude/settings.json](.claude/settings.json) | Records that `mattpocock-skills` should be on. The plugin itself is installed per machine. |

Skills trigger themselves from their descriptions, which is the point of them living in the repository rather than in one person's setup.

### Checked in — local commands

| Command | What it does |
|---|---|
| `pnpm dev` | Migrates, seeds, builds `dist` if it has never been built, then runs both halves and the stub issuer. |
| `pnpm branches:tidy` | Reaps the local branches and worktree metadata that squash-merging leaves behind. |
| `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build` | The same four gates CI runs, so a red pipeline is reproducible locally. `pnpm lint` is the small rule set in [`eslint.config.mjs`](eslint.config.mjs); `pnpm test:fast` runs its tests along with the fast tiers. |
| `scripts/health-check.mjs` | The post-deploy assertion against `/health`. It asks until the deployment says it is well or a minute is up, because the first request after a deploy is the one that brings an account store up to date. |
| [.vscode/launch.json](.vscode/launch.json) | Debug the SPA in Chrome, attach to the Worker's inspector on `:9229`, or both. |

**There are no git hooks in this repository, on purpose.** The gate is CI: it cannot be skipped with `--no-verify`, and it runs on the machine that decides. When you want to be interrupted locally is a personal preference, so it belongs in the machine-local list below.

### Set up once on the GitHub repository (not in the code)

This lives in repository settings, so a fresh fork gets none of it. The reasoning is in [docs/deployment.md](docs/deployment.md) under *Secrets and access* and *Bootstrap runbook*.

| Kind | Name | Needed by |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | both deploy workflows |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | both deploy workflows |
| Secret | `CLAUDE_CODE_OAUTH_TOKEN` | all three Claude workflows |
| Secret | `ANTHROPIC_API_KEY` | the contract run |
| Secret | `ANTHROPIC_WORKSPACE_ID` | the same, where the key is scoped to an organisation rather than a workspace |
| Secret | `USAGE_TOKEN_CI` | the contract run, which records each Claude call in production under it |
| Variable | `CLOUDFLARE_WORKERS_SUBDOMAIN` | the deploy URLs and the health checks |

- **Branch protection on `main`**, whose payload *is* checked in — [.github/branch-protection.json](.github/branch-protection.json) — but which the owner still has to apply, because configuration nobody can review or restore is not really configuration:

  ```bash
  gh api -X PUT repos/michaelvanhoutte/cockpit/branches/main/protection --input .github/branch-protection.json
  ```

  Because applying it is a separate act, **the payload and the live setting drift** and nothing fails when they disagree — the file listed eight required checks from 2026-08-31 while `main` enforced four, and it took until 2026-09-09 to be applied. Read the live one whenever the answer matters: `gh api repos/michaelvanhoutte/cockpit/branches/main/protection --jq '.required_status_checks.contexts'`.
- **The GitHub-native security controls.** Secret scanning and push protection were already on; Dependabot alerts and security updates were turned on by two `gh api` calls. Routine dependency bumps are deliberately off and the code-scanning failure threshold is deliberately left at its default. Commands and dates are in the bootstrap runbook.
- **Automatically delete head branches.** `pnpm branches:tidy` keys on a local branch's upstream being `[gone]`, so it is only trustworthy while that setting is on.
- **The Claude GitHub App**, installed on the repository, plus the OAuth token above — usually via `/install-github-app` from an interactive session.
- The `staging` and `production` **GitHub environments**, for deployment history and somewhere to hang a required reviewer later.

### Set up on your own machine (recommended, none of it in the code)

- **Node 24, at least 24.16, with corepack** (`corepack enable pnpm`), so the pnpm version comes from `package.json`. The .16 is a Windows-only stack buffer overrun in Node's TCP code, which killed the browser suite's dev server mid-run on v24.15.0 ("Node crashes in its own socket code", issue 207) and was fixed in that release. The 24 is corepack, which Node stopped distributing in v25 — a later line would take `corepack enable` and the `packageManager` field with it.
- **`gh`, authenticated** (`gh auth login`) — the `github-issue` skill, the branch-protection command, and pull requests all need it.
- **Commit attribution.** Commits authored with an address GitHub cannot link are orphaned, and this repository has history in exactly that state. Use **your own** noreply address, shown under Settings → Emails, rather than the owner's in `docs/deployment.md`:

  ```bash
  git config --global user.email "<id>+<username>@users.noreply.github.com"
  ```

  It links commits correctly, keeps an address out of a public repository, and is bound to the GitHub account rather than to a mail provider.
- **The Claude Code plugin this project enables.** `.claude/settings.json` records that `mattpocock-skills` should be on; the marketplace and plugin install per machine, from `/plugin`.
- **Worktrees.** Claude Code sessions work in `.claude/worktrees/<name>`, which is gitignored. A fresh worktree has no `node_modules`, so `pnpm install` there first, and `pnpm branches:tidy` afterwards.
- **`wrangler` authentication**, only for owner-level work: the bootstrap, `wrangler secret put`, a version rollback, or D1 Time Travel. Day-to-day development never needs it.
- **A pre-push hook, if you want one.** Not in the repository, but nothing stops you: point `core.hooksPath` at your own directory and run `pnpm test:fast`. Keep it to the fast tiers — a hook slow enough to be worth skipping gets skipped.

## Proofs of concept

- [poc/prototype](poc/prototype/) — the original clickable HTML/CSS/JS mockup this app is converted from. Open `index.html` directly; no build step. Kept until the app covers everything it demonstrates.
- [poc/slack-realtime](poc/slack-realtime/README.md) — whether Slack's Real-time Search API can supply the DMs and @mentions the follow-up inbox needs.
- [poc/notion-inbox](poc/notion-inbox/README.md) — the Notion follow-up inbox POC behind [docs/notion-integration-options.md](docs/notion-integration-options.md).
- [poc/coverage-explorer](poc/coverage-explorer/README.md) — derives a per-node test coverage model and renders it as an explorer, behind [docs/coverage-reporting-options.md](docs/coverage-reporting-options.md). Outside the workspace, so it never runs in CI.
