# Cycle time

Answers how long a change spends being written against waiting on the harness, how many rounds of checks it takes, and which check holds each round up. It reads GitHub's pull requests and Actions, and the session record in each pull request's body.

The Harness Monitor draws the pages at `/cycle-time`. Add `?format=json` for the same view as JSON. This tool works out the figures and sends them; it draws nothing.

The `Cycle time` job of [`nightly.yml`](../../.github/workflows/nightly.yml) sends every night. Run that workflow by hand for a missed night.

## Running it

```bash
pnpm cycle-time                       # from the repository root; writes tools/cycle-time/out/model.json
cd tools/cycle-time
node src/cli.js --windows 1,7         # other windows than 7 and 14 days
node src/cli.js --max-pulls 40        # read fewer pull requests (default 120)
node src/cli.js --help
```

It needs a GitHub token: `GITHUB_TOKEN`, `GH_TOKEN` or a signed-in `gh`. Without one GitHub allows 60 requests an hour, too few for a window. A pull request costs about 7 to 8.

## Sending and backfilling

Sending needs `HARNESS_MONITOR_URL` and `HARNESS_WRITE_KEY`.

```bash
node src/cli.js --send                                       # since the newest merge the Monitor holds, less two days
node src/cli.js --send --from 2026-07-25 --to 2026-08-05     # that window, and no model file
node src/cli.js --send --from 2026-07-25 --timelines-only    # only the timelines of that window
```

To backfill, run the *Cycle time backfill* workflow by hand. "The Harness Monitor" in [docs/deployment.md](../../docs/deployment.md) says how to cover 90 days.

- **Sending a window twice is safe while GitHub still holds its runs**, since each pull request replaces its stored copy.
- **Never re-send a pull request whose first push is over 90 days old.** GitHub has dropped its early runs, so the stored rounds would be replaced by fewer. Use `--timelines-only`, which never replaces a pull request.
- **A send that stops early fails** and names the `--from` and `--to` that send the rest.

## Which pull requests count

- Pull requests merged into `main` or a `feature/*` branch. One closed without merging is in no figure.
- A merge of a `feature/*` branch into `main` is a **landing**: shown, but in no figure, because its parts were already counted.

## What the figures mean

A pull request is one line of time, cut into parts:

| Part | From | To |
|---|---|---|
| Before the first push | the session's start, or the first commit where none is recorded | the first push |
| A round | a push | the last check that ran finishing, or the next push if that is sooner |
| Fixing | the end of a round | the next push |
| Waiting to merge | the end of the last round | the merge |
| Away | a gap of over three hours | counted as neither fixing nor waiting |

### Rounds and checks

- **A push** is a commit that had checks run on it, at the earliest moment any check was seen. GitHub does not record when a push arrived. A commit no check ran on counts with the next push.
- **What held a round up**: each check is charged the time since the previous one finished, so checks running together count once.
- **A red round** has a check whose last verdict is a failure.
- **A fluke** is a check that failed and then passed on a re-run of the same commit. It does not make the round red. Its cost runs from the failure finishing to the pass finishing.
- **Shards are one check.** `E2E (F3) (1)` and its siblings count under `E2E (F3)`, the job that gathers them. Its queue is the longest wait of any shard.
- **Queue** is the time from a job being created to it starting. Waiting on another job through `needs:` is not queue.
- **Cancelled minutes** are runner minutes. `superseded` means a newer push caused the cancellation; `other` is the rest. The share is of all runner minutes, not of round time.
- **A conclusion the tool does not know** is neither a pass nor a fail, and is listed in `unrecognised`.

### What a failure names

A failed attempt names the step that failed. For `Test` and `E2E (F3)` it also names the test files, read from the record that job uploaded. A record that is missing, expired or ambiguous reads `not-recorded`, never as no failure.

### Local work

- **A local review** runs from its start mark to its end mark in the session record. Test runs and the browser pass are timed the same way.
- **Only the minutes before the first push, or between a round and the next push, count.** Minutes inside a round, after the last round or in a gap read as away do not.
- **Minutes two kinds share count once in a total.** Each kind's own figure keeps them all, so the kinds can add up to more than the total.
- **In `localParts`, a shared minute goes to the kind that ended last**, so its parts add up exactly.
- **Two reviews whose end marks are within a second of each other** were marked together, so their own lengths are not known.

### Coding against the harness

| Side | Is |
|---|---|
| Coding | the time before the first push and fixing, less local work |
| Harness | every round, plus local work |
| Neither | waiting to merge, and time away |

`balance` compares the two: a `ratio` above 1 means the harness took longer. It is `null` for a pull request with no session record or no round.

### Not recorded is never zero

- Time nobody wrote down is `null`. A pull request with no session record starts at its first commit and says so in `notes`.
- An empty window reads `null`.
- A list of failures is the exception: where nothing failed it is empty, never `null`.
- Every figure carries `count`, the items behind it, and `pulls`, the pull requests they came from. `pulls.withoutRecord` says how many had no session record.
- A read that stops early reports the period it reached. A pull request GitHub would not let it read is named in `coverage.failed` and left out.

## The code

`src/github.js` does the reading from GitHub, and its header works out the request cost. `src/model.js` computes, and `src/monitor.js` sends. The session record's format belongs to `scripts/lib/session-record.mjs`. "The Harness Monitor" in [the architecture](../../docs/architecture.md) says what is stored.

`pnpm --filter @cockpit/cycle-time test` runs the tests, with no network and no token.
