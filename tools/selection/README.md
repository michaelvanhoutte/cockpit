# Test selection

Answers whether CI picks the right tests for each pull request: did a test it skipped later fail on `main`, and what keeps forcing a full run. It reads the record each `Test` and `E2E (F3)` job uploads, across merged pull requests.

Today only the browser tests (E2E) are selected. The `Test` job runs every test on every pull request.

The Harness Monitor draws the page at `/selection`. Add `?format=json` for the same view as JSON. The `Selection` job of [`nightly.yml`](../../.github/workflows/nightly.yml) sends the figures every night. Run that workflow by hand for a missed night.

## Running it

```bash
pnpm selection                        # from the repository root; writes tools/selection/out/model.json
cd tools/selection
node src/cli.js --windows 1,7         # other windows than 7 and 14 days
node src/cli.js --max-pulls 40        # read fewer pull requests (default 150)
node src/cli.js --help
```

It needs a GitHub token: `GITHUB_TOKEN`, `GH_TOKEN` or a signed-in `gh`. A pull request costs about twelve requests.

## Sending and backfilling

Sending needs `HARNESS_MONITOR_URL` and `HARNESS_WRITE_KEY`.

```bash
node src/cli.js --send                                     # since the newest merge the Monitor holds, less two days
node src/cli.js --send --from 2026-07-25 --to 2026-07-28   # that window, and no model file
```

To backfill, run the *Selection backfill* workflow by hand on `main`, with `from` up to 90 days ago. It stops at 70 pull requests, fails and names the day it reached. Run it again with that day as `to` until it passes. Sending a window twice stores each pull request once.

## What the figures mean

### A pull request is one of

| Status | Means |
|---|---|
| `ran` | the job uploaded its record |
| `docs-only` | no record, because the change was documentation only and the tests were skipped |
| `no-record` | no record and no such reason: it expired or was never uploaded |

A `no-record` pull request is in no figure, because nobody can tell what it ran. E2E has a status of its own.

### A miss

**A miss is a test file that failed on `main`'s run of a merge, and that the pull request's own last run did not run.** Each side is read from its own record, never guessed.

- A pull request that ran the file, or the file's whole package, has no miss, whatever the result.
- For a `docs-only` pull request every failure on `main` is a miss, tagged `docs only`.
- A browser file may run only some product areas, or only an area's basic test. The failed test then counts as run only if its area ran in full, or it is that basic test on a desktop.
- A miss is not always a real break: it can be a flaky test. Settle that with the Monitor's prompt.

### A forced full run

A pull request counts once per rule and path that forced it to run everything, even when that rule forced several packages. `forcedFullRules` adds these up per rule, for E2E.

### Tests selected most often

A file is measured only against pull requests where its package was being selected. Runs where the whole package ran are counted apart.

### No data is never zero

A window with no pull requests, or where nothing was selected, reads "none".

## The bars and the alarm

A bar judges a figure over the last 14 days. It reads `crossed`, `within`, or `unread` when there are fewer than 20 merged pull requests or no figure.

| Bar | Crossed when |
|---|---|
| E2E forced to run every spec | 25% or more of the pull requests that ran E2E |
| Misses | more than 1 pull request in 50 has a miss, and at least 2 do; `docs-only` misses are left out |

Change the numbers in `BARS` in `src/model.js`. They are sent to the Monitor, so it judges by the same ones.

Each night the job files an issue labelled `selection-alarm` for a crossed bar, or updates the open one. It never closes one: a person does. To see what a night would do without changing anything:

```bash
node src/alarm-cli.js --model out/model.json --dry-run
```

## The code

- `src/github.js` reads GitHub, `src/model.js` computes, `src/monitor.js` sends, and `src/alarm.js` decides the alarms.
- **One pull request that cannot be read fails the whole run.** This tool looks for gaps, so a silent gap of its own would mislead.
- The Monitor counts from its stored rows, so its figures can differ a little from `model.json`. "The Harness Monitor" in [the architecture](../../docs/architecture.md) says what is stored.

`pnpm --filter @cockpit/selection test` runs the tests, with no network and no token.
