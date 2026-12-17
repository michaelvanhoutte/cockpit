# CI Stability

Answers whether `main` stays green, and which job is least reliable. It reads GitHub Actions and sends every run to the Harness Monitor, which keeps them past GitHub's 90 days.

The Monitor draws the page at `/stability`. Add `?format=json` for the same view as JSON.

| Job | Sends |
|---|---|
| `Stability` in [`main-after-ci.yml`](../../.github/workflows/main-after-ci.yml) | `main`'s runs, after each run of CI on `main` that was not cancelled |
| `Branch attempts` in [`nightly.yml`](../../.github/workflows/nightly.yml) | the attempts on every other branch, every night |

## Running it

```bash
pnpm stability                        # from the repository root; writes tools/ci-stability/out/model.json
cd tools/ci-stability
node src/cli.js --days 7              # read fewer days (default 30)
node src/cli.js --windows 1,7         # other windows than 7 and 30 days
node src/cli.js --help
```

It needs a GitHub token: `GITHUB_TOKEN`, `GH_TOKEN` or a signed-in `gh`. Without one GitHub allows 60 requests an hour, too few for a window.

## Sending and backfilling

Sending needs `HARNESS_MONITOR_URL` and `HARNESS_WRITE_KEY`. Sending a window twice stores each run once.

```bash
node src/cli.js --send                                     # main, from the newest run the Monitor holds, less two days
node src/cli.js --send --from 2026-07-25 --to 2026-08-24   # that window of main, and no model file
node src/cli.js --branches --send                          # every other branch
pnpm stability:backfill                                    # everything since 1 October, from your machine
pnpm stability:backfill --from 2026-10-12 --only branches  # carry on after a stop
```

- **For `main` alone**, run the *Stability backfill* workflow by hand. "The Harness Monitor" in [docs/deployment.md](../../docs/deployment.md) gives the steps and the hourly limits.
- **`pnpm stability:backfill` also recovers old test names.** Records of failed tests expire after 30 days, so it reads them from GitHub's annotations or the job's log.
- **A send that stops early fails** and names where to carry on.
- **A run first read after its pull request closed is stored with its branch alone**, since GitHub then no longer lists the pull request.

## What the numbers mean

- **A rate counts only runs that passed or failed.** Cancelled runs are counted apart: a newer push cancels many, and the slowest job most often, so counting them as failures would blame the wrong job.
- **The last run** is the newest one that passed or failed, so a cancelled run never hides a red one. It can be older than the window.
- **No data is never 0%.** A job with no finished run reads "no data".
- **Every percentage carries its counts.**
- **A workflow's rate is its own**, not the average of its jobs. Nine jobs passing and one failing is a failed run.
- **A red stretch runs from a failing run to the next passing one.** Failures in a row are one stretch. A cancelled run neither starts nor ends one.
- **Durations leave out cancelled jobs**, which were cut short. They are given as the median and the p90.
- **Shards are one job.** `E2E (F3) (1)` and its siblings count under `E2E (F3)`, the job that gathers them, with its verdict. The duration runs from the first shard's start to the last one's end, and is left out when a shard is missing or unfinished.
- **A step** is known by its name and which occurrence of that name it is, since step numbers move. Skipped and cancelled steps are left out.
- **A renamed job** becomes a second row, since the name is all GitHub gives.
- **A conclusion the tool does not know** is neither a pass nor a fail, and is named on the page.
- **An attempt** is one try of a run, so a re-run has several. A failed job in it names its failed tests where it kept a record, and otherwise only its failed step.
- **Dependabot's runs** are left out of the rates. Their attempts are stored as one workflow, `Dependabot`.

## What it does not answer

It does not say which *test* is unreliable. At job level, a failing test and a server that fell over look the same.

## The code

`src/github.js` reads GitHub, and its header works out the request cost. `src/model.js` computes, and `src/monitor.js` sends.

`pnpm --filter @cockpit/ci-stability test` runs the tests, with no network and no token.
