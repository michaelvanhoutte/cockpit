# Test selection

Answers, without reading the artifacts of one hundred runs by hand: **is test
selection working.** Reads what every Test job selected and why — the record
["Record what CI's Test job selected, and why, on every run"](../../scripts/lib/test-record.mjs)
writes and uploads on each run — across merged pull requests, and draws one
model, and sends it to the Harness Monitor, which draws the page: whether a skipped test later
failed on `main`, which paths keep forcing a full run, which tests are selected on nearly every pull
request, and each pull request's own selection in full — for the E2E job's specs beside the Test job's test
files. Keeps no state — the record already
lives in every run's own artifact; this only reads it across many.

## Reading it without running it

On the Harness Monitor, at `/selection` (`?format=json` answers the same view as JSON). The `Selection`
job of [`.github/workflows/nightly.yml`](../../.github/workflows/nightly.yml) works the model out and sends
it once a night, for the request-cost reason the [cycle-time tool](../cycle-time/README.md) gives for its own
nightly job; a dispatch of that workflow by hand covers a missed night. Each alarm issue it files links the
Monitor's `/selection` page. [deployment.md](../../docs/deployment.md), "The environments", says where the
Monitor is and what became of the old `/selection/` address on GitHub Pages and its `model.json`.

## Running it

```bash
pnpm selection            # from the repo root — writes tools/selection/out/model.json
```

```bash
cd tools/selection
node src/cli.js                       # over the last 14 days
node src/cli.js --windows 1,7         # different windows for "Is selection working?"
node src/cli.js --max-pulls 40        # stop at 40 merged pull requests
node src/cli.js --repo owner/name     # a different repository
node src/cli.js --model somewhere/model.json   # writes the model there instead of out/model.json
node src/cli.js --help
```

`resolveToken` in `src/cli.js` reads `GITHUB_TOKEN`, then `GH_TOKEN`, then falls back to
`gh auth token` for a machine that already has `gh` signed in. Run it with none of those and
GitHub caps the unauthenticated caller at 60 requests an hour, which a window's worth of pull
requests will exhaust before it finishes.

## Where the rows go

The same nightly `Selection` job also **sends each merged pull request to the Harness Monitor**
(`--send`), which keeps them so a period can reach past the 14 days the model shows. What is sent, how
it is stored and what the page at `<monitor>/selection` and its JSON (`?format=json&period=14d&job=both`) answer are in
[the architecture](../../docs/architecture.md), "The Harness Monitor". The bars' thresholds (`BAR_DEFS`
in `src/model.js`) travel with the rows, so the Monitor's verdicts are judged against the numbers this
tool owns. Its figures are counted from the stored rows over any period, so they can differ from
`model.json`'s (a test that did not exist yet counts as skippable there).

It reads from the newest merge the Monitor holds (`GET /v1/selection`) less two days, or the last
`--days` when it holds none. Until the secret `HARNESS_WRITE_KEY` and the variable `HARNESS_MONITOR_URL`
are set, and off `main`, the job records a notice and sends nothing
(["The Harness Monitor"](../../docs/deployment.md)).

```bash
HARNESS_MONITOR_URL=… HARNESS_WRITE_KEY=… node src/cli.js --send                       # the night's send, and the model
HARNESS_MONITOR_URL=… HARNESS_WRITE_KEY=… node src/cli.js --send --from 2026-07-25 --to 2026-07-28
                                                                                         # the backfill: that window only, no model
```

**Backfill** the 90 days GitHub still holds with the *Selection backfill* workflow
(`.github/workflows/selection-backfill.yml`), run by hand on `main` with `from` 90 days ago. A read costs
about twelve requests a pull request, so it stops at 70 pull requests, fails and names the `--to` day it
reached; run it again with that `to` until it passes. Sending a window twice stores each pull request once.

## What the model says

**A pull request is one of three things**: `ran` (its Test job uploaded a
record — the ordinary case), `docs-only` (no record, and its diff is
documentation only, so ci.yml's own gate never started the Test job) or
`no-record` (no record and no such excuse — the artifact expired past its
retention, or the job failed to upload one). Only a `no-record` pull request
is left out of the figures below in both directions: there is no way to tell
what it would have done.

- **A miss is a test file that failed on `main`'s run of a merge, where the
  merged pull request's own last run did not run it** — read from the record
  each side's own Test job wrote, never a second guess at what should have
  run. A pull request explains a miss by having run the file (whatever the
  outcome) or by having run its whole package in full; a `docs-only` pull
  request explains none of `main`'s failures, so every one is a miss for it,
  tagged `docs only`. A browser file that ran only some of its areas, or only an
  area's basic test, explains a failed test only where that test's area ran in
  full or it is that basic test on a desktop; the failed test names in the record
  say which, and without them a file that ran only basic tests is a miss.
- **What forced a full run** counts a pull request once per distinct rule and
  path, even where several of its packages were forced by the same one — a
  lockfile change forces every package identically, and that is one reason,
  not many.
- **Tests selected most often** counts a pull request toward a file's
  denominator only where the file's own package ran in `changed` mode at all
  — the pull requests that had the *opportunity* to select it — apart from
  the pull requests that ran it because their package was full, tracked on
  the side. Ties in the most common import chain keep whichever was seen
  first; the issue that scoped this report calls that "either is correct".
- **E2E is read the same way, from its own record**
  ([`scripts/lib/e2e-record.mjs`](../../scripts/lib/e2e-record.mjs), the `e2e-selection-record`
  artifact of the same run, which the `E2E (F3)` fan-in uploads after merging its four shards' own
  `e2e-selection-record-1` to `-4`, so this report meets one record per run). It has the Test record's shape — the whole browser tier as one package,
  each spec file one of its files — so misses, forced-full rows and the per-pull-request table read
  it with the functions they read the Test record with. A spec was selected because a changed file
  belongs to the product area whose browser tests it holds, or ran only the basic test of an area, which is what
  its row says in place of an import chain. A pull request whose run has no E2E record (merged before E2E recorded anything, or the
  artifact expired) is `no record` for E2E and counted in neither direction there. An E2E miss sits in
  the misses table with level `e2e`; E2E's forced-full rules get their own rows, marked E2E, since one
  path can force both jobs.
- **Bars** (`bars` in the model, numbers in `BARS` in `src/model.js`) give each headline figure a verdict
  on the 14-day window: `crossed`, `within`, or `unread` where the window holds fewer than 20 merged pull
  requests or cannot give the figure. The bars: a job forced to run everything on 25% or more of the pull
  requests that ran it (Test and E2E apart), and misses: more than 1 pull request in 50 with a miss, and at
  least 2 (`BARS.misses`), leaving out a miss on a pull request that changed only documents. Nothing counts
  which misses are real breaks: settle that with the Monitor's prompt. The 7-day column shows its figures uncoloured. Each bar has
  an `alarmIssue`: the number of its open alarm issue, read before the model is built, so an alarm filed
  tonight is linked from tomorrow's page on the Monitor.
- **The alarm** is the nightly job's last step (`src/alarm-cli.js`, after the send, so a refused write
  makes the job red and costs the send nothing). It decides from the night's own model, never from the
  Monitor, and each issue links the Monitor's `/selection` page, from `HARNESS_MONITOR_URL`. `src/alarm.js` decides, over the model and the repository's
  `selection-alarm` issues, and `src/issues.js` makes the calls. Each alarm carries its bar's marker in its
  body.

  | Bar | Open alarm | Does |
  |---|---|---|
  | crossed | none | files one, linking the newest closed one for the bar |
  | crossed | one | replaces its body with the night's figures, keeping when it first crossed |
  | crossed | several | edits the newest; the older ones get one comment naming it |
  | within | one | one comment saying so, until the bar crosses again; the issue stays open |
  | unread | any | nothing |

  It closes and reopens nothing: a person closes an alarm. An open alarm of a bar the model no longer carries
  (the retired most-selected bar) is left alone: no comment, no edit. `node src/alarm-cli.js --model out/model.json
  --dry-run` prints what a night would do and changes nothing.
- **`forcedFullRules`** is a row per rule above its paths, over the same window, counting a pull request once
  per rule and reading each rule's total against the forced-full bar, counting only the pull requests it left
  running everything (a rule that forced one package of several shows its count but reads `within`). The
  advice each alarm gives for a rule lives in `src/advice.js`; a rule it lacks gets a neutral line.
- **"Is selection working?" is per window (7 and 14 days by default) and says
  "none" rather than inventing a number**: a window with no pull requests, or
  where selection never ran at all, reads "none" for the figures that would
  otherwise be a zero nobody earned.

## How a run goes

```
collect(repo)  →  buildModel(...)  →  out/model.json
  (src/github.js)   (src/model.js)     monitorRows(...)  →  the Harness Monitor, with --send
```

`github.js` is the only file that does I/O against GitHub and `model.js` the only one that
computes (`monitorRows` and `monitorBars` cut the rows the Monitor stores, `src/monitor.js` only
asks and posts). `src/zip.js` is just enough of
the zip format to read the one file (`record.json`) out of the archive
GitHub's artifact download endpoint hands back — nothing else in this
repository reads a zip, so nothing bigger earns its dependency for it.

**Any failure to read one pull request's data fails the whole run**, unlike
the other tools here: this one exists to find gaps in selection, so a
pull request quietly dropped from it would be a gap the report itself
introduced. Only a genuinely absent record — expired, or a documentation-only
pull request whose Test job never started — is not a failure.

**Request cost**: up to two workflow-run lookups, two job lists, two artifact
lists and four zip downloads per pull request, plus one changed-file listing
where a record is missing — about twelve requests each, so a fourteen-day window
of a few dozen merges stays well inside the thousand `GITHUB_TOKEN` allows an
hour. `--max-pulls` stops rather than spending it.

## Tests

`pnpm test` from the repo root, or `pnpm --filter @cockpit/selection test`, runs both tiers:
`src/zip.js`, `src/model.js` and the argument parser under `tests/unit/`, and `src/github.js`'s
whole fetch pipeline — a stubbed `fetch` standing in for the API and the artifact zip alike —
under `tests/integration/`. Neither reaches a socket, so the suite asks nothing of the
environment it runs in.
