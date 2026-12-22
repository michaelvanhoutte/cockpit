# Cockpit: Unified Inbox & Dashboards

Cockpit collects what you have to follow up on and puts it on dashboards you arrange yourself. Capture a note, star an email in Gmail, flag one in Outlook or save a Microsoft Teams message, and it arrives as an Item.

Staging and production hold real data. Read [the warning](#deployed-data-is-real) before running a command with `--env`.

## Layout

| Folder | What it holds |
|---|---|
| `apps/api` | the Cloudflare Worker: the API, live updates, and the built web app, all on one address |
| `apps/web` | the web app (React, installable on a phone) |
| `apps/android-widget` | the Android home-screen widget (Kotlin, built by Gradle, outside the pnpm workspace) |
| `apps/harness-monitor` | a separate Worker with public pages on what building Cockpit costs: tokens, CI time, test results |
| `packages/shared` | the contract between the API and the web app: types, schemas, commands |
| `packages/connectors` | one package per connected app (`gmail`, `outlook`, `teams`), each built on `packages/connector-sdk` |
| `packages/linkedin-mail` | reads LinkedIn message emails for the mail connectors |
| `tools` | reports about the repository: architecture, cycle time, test selection, CI stability, tests |
| `scripts` | local start-up, backups, CI helpers |

## Run it

You need Node 24, at least 24.16: earlier ones crash on Windows, and Node 25 no longer ships corepack, which supplies pnpm.

```bash
corepack enable pnpm
pnpm install
pnpm dev
```

`pnpm dev` prepares the local database, starts everything and prints each address. Re-running it is safe, and Ctrl+C stops it all.

- **Open the address it prints for the web app.** The main checkout uses <http://localhost:5173>, and every git worktree gets ports of its own.
- **Run `pnpm install` again** in a new worktree and after a pull that adds a package. `'vitest' is not recognized` means you skipped it.
- **`pnpm dev:harness`** runs the Harness Monitor instead.
- **`pnpm dev --phone`** also serves the app over https to a phone on the same Wi-Fi. Everyone on that network can then sign in as any local account, so use a network you trust.

### Sign in locally

Choose *Continue with Google*. Locally this opens a stand-in for Google that `pnpm dev` runs, where you pick Michael (an admin) or Ada. Connecting Gmail or Outlook goes to the same stand-in, with a made-up mailbox; connect Gmail as `newsletters@example.com` to find made-up newsletters in it.

### Let Claude clean up captured notes (optional)

1. Copy `apps/api/.dev.vars.example` to `apps/api/.dev.vars`, which git ignores.
2. Fill in `ANTHROPIC_API_KEY`, and the `USAGE_RECORDING_TOKEN` the owner gives you. A key without that token counts as no key.
3. Restart `pnpm dev`. `/health` on the API's address says whether it worked, as `ai`.

Without a key everything else works, and a note keeps the title you typed.

### Resetting local data

An account's local store remembers schema changes by name. After switching branches the app can fail to open, with a line like this in the API log:

```
account tenant-default could not be brought up to date:
change 0005-workspace-bar failed: duplicate column name: bar
```

Stop `pnpm dev`, delete the local stores and start again. This loses what you captured locally, and you can still sign in.

```bash
rm -rf apps/api/.wrangler/state/v3/do
```

Never fix it by renaming the change in the code: every store that already recorded the current name would then fail the same way.

## Tests

The [testing skill](.claude/skills/testing/SKILL.md) is the test strategy. Read it before you add, move or review a test. While you work, run only the test files for your change; CI runs the rest on each push.

```bash
node scripts/local-changes.mjs   # prints the commands for your change
pnpm --filter @cockpit/web test tests/unit/components/PanelBoard.test.tsx
pnpm test:e2e tests/e2e/capture.test.ts
```

| Command | Runs |
|---|---|
| `pnpm test:fast` | the quick tests and the repository's own checks, without storage or a browser |
| `pnpm test` | every package's own tests, without a browser |
| `pnpm test:e2e` | the browser tests; add `--ui` to watch them, or `--project=phone` for one device |
| `pnpm test:all` | all of the above |
| `pnpm --filter @cockpit/api test:contract` | calls the real Claude API: costs money and needs the key above |

- Before the first browser test on a machine, run `pnpm exec playwright install chromium`.
- Tests start their own servers and databases. They never touch your running `pnpm dev` or its data.
- Passing tests do not prove a change works, so also start the app and use it.

## Deployed data is real

**Never delete, re-seed, wipe or restore over staging or production.** Production is the owner's work. Staging's old rows are the only proof that new code still reads data written by older versions.

| | Deployed by | Address |
|---|---|---|
| staging | every commit on `main` that passes CI | `cockpit-staging.vanhoutte-michael.workers.dev` |
| production | a person running *Promote to production* | `cockpit.conselit.be` |

- Run `pnpm backup:export --env production` before anything that writes to production.
- `pnpm backup:restore` replaces an account and never merges. Use it on `local` only, unless you are recovering lost data.
- Schema changes add first and remove in a later release, since old code briefly runs on the new schema.
- Anyone with a Google account can sign in to either, and gets their own account.

The exceptions, and how to roll back, are in "The environments" and "Migrations and rollback" in [docs/deployment.md](docs/deployment.md).

### Commands that read or write an environment

Copy `backup-tokens.example.json` to `backup-tokens.json`, which git ignores, and fill in each environment's token. For `local`, also copy `.dev.vars.example` as above and keep `pnpm dev` running.

| Command | What it does |
|---|---|
| `pnpm backup:export --env local --out ./backups/mine` | writes an environment to JSON files; add `--user <account>` for one account |
| `pnpm backup:restore --env local --from ./backups/mine` | puts a backup back; refuses an account that holds data unless you add `--force` |
| `pnpm usage:export --env production --days 30 --out ./usage/month.csv` | writes the paid API calls to a CSV file, user names included |
| `pnpm guest:reset --env production` | puts the shared guest account back to its demonstration now, not tonight |
| `pnpm duplicates:backfill --env local` | looks for duplicates among older notes; it never changes a note |
| `pnpm filings:score --user <account>` | scores the filing suggestion, locally only, on a restored backup; costs about 60 cents |
| `pnpm digest:start --user <address>` | starts the reading digest now for that person, locally only; add `--workspace <name>` for one |
| `pnpm digest:proof split <folder>`, then `compare <folder>` | compares Claude's picks with stories you rated by hand, on newsletters saved outside the repository; `--stand-in` spends nothing |

Their flags are in "Migrations and rollback" in [docs/deployment.md](docs/deployment.md), or, for the last three, in `scripts/score-filings.mjs`, `scripts/digest-start.mjs` and `scripts/digest-proof.mjs`.

## Development automation

- **CI** is [ci.yml](.github/workflows/ci.yml). It checks pull requests and `main`, so a branch with no pull request is checked by nothing. There are no git hooks, because a hook can be skipped and CI cannot.
- **The other workflows** are in [.github/workflows](.github/workflows); the comment at the top says what each does.
- **Secrets, variables and repository settings** are not in the code. "Secrets and access" and "Bootstrap runbook" in [docs/deployment.md](docs/deployment.md) list them. With one missing, some workflows still turn green while having done nothing.
- **Claude Code** reads [CLAUDE.md](CLAUDE.md), the skills in `.claude/skills`, and `/build <issue number>`, the way to start on an issue. Install the `mattpocock-skills` plugin once per machine, from `/plugin`.

On your own machine, sign in to `gh` (`gh auth login`) and commit with your own GitHub noreply email, or GitHub cannot link the commits to you.

`pnpm branches:tidy` deletes local branches whose pull request has merged. Add `--dry-run` to see the list first.

## Where to read further

| Question | Document |
|---|---|
| What is Cockpit for, and what is undecided? | [docs/functional-definition.md](docs/functional-definition.md) |
| What does each part of the product do? | [docs/product](docs/product), one file per area |
| How is it built, and why? | [docs/architecture.md](docs/architecture.md), and the [drawn version](https://michaelvanhoutte.github.io/cockpit/architecture/services-design.html) |
| How should it look? | [docs/design-system.md](docs/design-system.md) |
| Where does it run, and how does it get there? | [docs/deployment.md](docs/deployment.md) |
| How does a connector work? | the README in each folder of `packages/connectors` |

## Proofs of concept

`poc/` holds throwaway experiments, outside the workspace, so CI never runs them. Open the `index.html` of [prototype](poc/prototype), the original clickable mockup, or of [panel-layout](poc/panel-layout). The others have a readme:

- [slack-realtime](poc/slack-realtime/README.md): can Slack's search supply direct messages and mentions?
- [notion-inbox](poc/notion-inbox/README.md): a follow-up inbox for Notion.
- [rich-text-spike](poc/rich-text-spike/readme.md): rich text editors, measured.
- [explainer-video](poc/explainer-video/readme.md): ways to animate a video about Cockpit.
- [coverage-explorer](poc/coverage-explorer/README.md): a page showing what the tests cover.

Throwaway line to try the Reviews check.
