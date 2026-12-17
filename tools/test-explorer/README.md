# Test Explorer

Says which part of the product owns which tests, at which level, and which code no test
runs. It reads the repository and writes a model; the Harness Monitor draws it at `/tests`,
which is where to read it.

The Monitor holds the latest model of `main` and of each open pull request, sent by CI
("The Harness Monitor" in [docs/architecture.md](../../docs/architecture.md)).
`GET /tests?format=json` answers the tree, and `&pr=<number>` a pull request's.

## Running it

| From the repo root | Does |
|---|---|
| `pnpm test:coverage` | runs the suites with coverage; run it first, or every coverage figure reads unknown |
| `pnpm test:explorer` | writes `tools/test-explorer/out/model.json` (gitignored) |
| `pnpm test:explorer:check` | the CI check ("The concepts.json CI check" below) |
| `node tools/test-explorer/src/cli.js --help` | lists the rest: another checkout, another output file, sending to the Monitor |
| `pnpm --filter @cockpit/test-explorer test` | runs this package's own tests |

`--send <file>` replaces the tests the Monitor shows for `main`, or with
`--pull-request <n>` for that pull request. CI does both, so nobody needs it by hand.

## Where the rows come from, and where the counts come from

| | Comes from |
|---|---|
| Which rows exist, and how they nest | [`concepts.json`](./concepts.json) alone, whether or not a test names the area |
| Every rule, case and count in a row | the `describe` and `it` blocks in the test files |
| Statements run, and branches nothing takes | the merged coverage of the last instrumented run |

A row at zero is not a fault: the registry names the area and no test does yet. Where a row
looks wrong, open `concepts.json` first.

## The area registry

`concepts.json` lists the areas of the product, in the Glossary's words.

| Field | Rule |
|---|---|
| `key` | exactly the text of the tests' outer `describe` |
| `sourcePatterns` | the source files the area owns, as paths or globs |
| `parent` | optional: the `key` of the area this one nests under, as the product nests (a Dashboard holds Panels) |
| `basicBrowserTest` | [browser-tests.md](../../.claude/skills/testing/references/browser-tests.md), "Which tests a pull request runs" |

- **A file may belong to several areas.** `apps/api/src/domain/items.ts` serves Capture and
  Triage, so a rule of one area per file cannot hold. A row's total counts such a file once.
- **A file no pattern matches falls under Infrastructure**, always the last row.
- **`sourcePatterns` may be empty**: for an area that only holds others (`Workspaces`), one
  declared ahead of its code (`Focus`), or one whose code is not TypeScript (`Home-screen widget`).
- **Renaming or deleting a source file means changing its path here.** A path that names no
  file fails `tests/integration/concepts-registry.test.js`, because the area would otherwise
  quietly lose that file's coverage. A glob that matches nothing passes.
- **A `parent` that does not exist, or loops, gives a warning** and the area becomes a top row,
  so a typo never hides rows.

The file also holds `e2eShardBudget`, which this tool does not read (browser-tests.md, "Time
limits").

## What counts as a rule

The tool reads the test files and never runs them, so it works while the suite is red, and it
cannot say whether a test passes.

- **The outer `describe` is the area, each `describe` directly inside it a rule, and each `it`
  a case.** An area with no inner `describe` counts as one rule.
- **A skipped test counts as a case. A todo is listed but not counted as one.**
- **The folder decides the level**, whatever the test does:

| Level | Folder |
|---|---|
| L1 | `tests/unit/` of `apps/api`, `apps/harness-monitor` and every package |
| L2 | `tests/integration/` of the same |
| L3 | `tests/system/` of the same; none exists |
| F1, F2 | `apps/web/tests/unit/`, `apps/web/tests/service/` |
| F3 | `tests/e2e/` |
| Contract | `tests/contract/` of `apps/api` and the connectors |

**n/a is not zero.** Contract reads n/a for an area no contract suite names. L3 reads n/a only
while the repository has one Worker, and it has two.

## Coverage

- **A missing measurement reads unknown, never zero**, since a zero would look like a clean result.
  A file the run did not measure is left out of its area's figures and named in a warning.
- **Only `main` has coverage.** A pull request's run is not instrumented, so its figures read unknown.
- **Browser tests are not in it**, so code only they reach reads as not run.
- **`apps/api` and `apps/harness-monitor` need the `istanbul` provider**; the others use `v8`.
  Their tests run in Cloudflare's runtime, where `v8` coverage cannot attach.
- **The share of statements run is read where it is low, never as a target**: a line can run
  with nothing checking what it does.

## The concepts.json CI check

`pnpm test:explorer:check` fails on:

- an outer `describe` naming an area that is not in `concepts.json`: a typo, or a new area to add;
- an entry of `not-worth-a-test.json` that names no source file the tool reads, is listed twice,
  gives no reason, or has no `notRun`.

It does not fail on a count, a row of zeros or a coverage figure.

## Files decided not worth a test

[`not-worth-a-test.json`](./not-worth-a-test.json) lists the source files judged not worth a
test: wiring, a type, a log line.

| Field | Holds |
|---|---|
| `file` | the path from the repo root |
| `reason` | one sentence a reviewer can disagree with |
| `notRun` | how many of its statements no test ran when it was decided |

Read `notRun` off "Statements not run" on the Monitor's page, or work it out from the model as
the file's `total` less `covered`.

Whoever acts on a prompt copied from that page writes the entry, in the pull request that
decides it, so the decision is reviewed like code. The Monitor's Gaps tab then lists the file
under "Decided not to test". Once more than `notRun` of its statements go unrun, it returns
to "Files to test next".

## What it deliberately does not do

- **It does not block a merge on what the tests cover.** A limit here would reward arguing that a code
  path needs no test over writing one.
- **It does not say which tests an area owes.** A behaviour is checked at one level only, so an
  empty level is not a gap by itself.
- **It puts no suggested tests among the figures.** Every figure is measured, and an opinion beside
  them would make the rest harder to trust. The Monitor gives a prompt to copy instead.
- **It does not link an untaken branch to a rule**, since nothing measures which test ran which line.

## Known limitations

- **`describe.each` is not seen as an area or a rule.** Its cases count under the plain
  `describe` around it, and are lost when that one is an area holding other rules.
- **A test written directly in an area that also holds rules is not counted**; put it in a rule.
- **A table given as a variable, or as a tagged template, counts as one case**, or none for the
  tagged template. Only an array written in place gives a case per row.
- **The home-screen widget's Kotlin tests are not counted**; Gradle runs them.
