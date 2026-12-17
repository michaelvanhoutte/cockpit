# Cockpit

Unified Inbox & Dashboards. One Cloudflare Worker (`apps/api`) serves the Hono API, SSE and the built SPA (`apps/web`) as static assets on a single origin; `packages/shared` is the contract between them. Node 24 (>= 24.16), pnpm workspace.

## Run it

```bash
pnpm install
pnpm dev
```

`pnpm dev` applies the local D1 migrations, seeds the database, builds the SPA if it has never been built, then runs the API, the web app and the stub issuer you sign in against together, printing each address. Every step is idempotent, so re-running is safe; Ctrl+C stops all of them. `pnpm dev:api` and `pnpm dev:web` run one alone; `pnpm dev --phone` also serves it over https at this computer's network address, for a phone on the same Wi-Fi. `pnpm build`, `pnpm typecheck` and `pnpm test` run across every package.

**Read the ports off what `pnpm dev` prints.** Each worktree derives its own set from its path, so several can run the app at once. Never write a port into a document or a test — ask `portsFor` (`scripts/lib/ports.mjs`), as `playwright.config.ts` does.

## Deployed data is real

**Nothing may delete, re-seed, wipe or restore over production or staging.** Both hold real data, and staging's existing rows are the only proof that a migration, and the code either side of it, still reads what is already there. So migrations are expand-then-contract, and `pnpm backup:export --env production` runs before anything that writes to production. Staging needs no backup before an update (a merge, a store change, a command that rewrites rows), since a lost staging row costs a test fixture, not anyone's work. Restated here from `docs/deployment.md`, the document of record, because a session that never opens it still has to obey; the exceptions it allows are in its "The environments" and "Migrations and rollback".

## Writing

**Say it once, in as few sentences as it takes.** Documents, issues, pull request bodies and review replies are all read by agents on a context budget, so length is a cost paid on every future read.

- **Before adding a line to a document, ask whether somebody who reads the code would decide wrongly without it.** If not, leave it out. Most changes need no document change.
- **Give the instruction, then the reason in a clause.** A rule without a reason gets argued with; a rule buried in a paragraph of background gets skimmed.
- **Say what to do, not how the tool behaves.** Reach the mechanism only if the reason needs it.
- **No history.** The incident, the sampling, the costs and what was weighed stay in the issue or pull request that decided it. A document says what is true now and what to do about it.
- **Say it in one place.** A rule stated in a skill is referenced from here, not restated — except one that has to hold in a session that never loads that skill, and a restatement claiming that exception says so where it stands.
- **Parallel items are a table or a list**, not prose walking through each one.
- **Start at the point, and cut what the reader can see.** No "it is worth noting that"; no describing the code, diff or table that follows.

**Put a design or architecture choice you stop to ask the engineer about in what they would see in the product, before any internal term.** Use a small concrete case ("your Rent Panel holds A, B and C, and you reopen B"), say what they would see under each option and why in a clause, then say which you would pick. Terms such as read, series, filing, position or snapshot come after, if at all, since the engineer decides from the product rather than the code: two choices behind "Open a Workspace without its finished Items" (pull request 1635) were agreed only once retold that way.

**When you ask the engineer to approve something, open with one sentence saying what they decide and what happens on a yes; the details come after it.** Otherwise they have to work out the question from the material: the first list under "Tests: about 70 browser tests seem to repeat lower ones…" (issue 2357) had to be sent again because it did not say what to approve.

**Length is checked**: no paragraph, list item or table cell over 80 words, and a maximum for each document (`scripts/document-limits.json`). Over it, cut something and say in the pull request body what you cut. Where you shorten a document, lower its maximum. **Only the engineer raises one**, quoted in the body: `Engineer's decision on the document limits: "<their words>"`.

**Four rules are checked rather than reviewed**, over every Markdown file outside `poc/`: an issue number with no title named for it, a `§N` or `rule N` citation resolving to nothing the file offers, an unbalanced `**`, and a paragraph appearing near-verbatim in two places. `pnpm test:scripts` runs them, as does CI's `Checks` job; `scripts/lib/writing-rules.mjs` holds each one's reach. The same run reports the counting words on the lines you touched — "three things", "both", "nine areas" — as a prompt to check the claim, not a failure.

## Starting an issue

**`/build <number>` is the entry point for issue work.** It sequences everything below — confirm the issue is live, scope, build, test, prove it runs, review, ship — so assembling the phases by hand is only for work that never had an issue number.

## Scoping new work

**Run `scoping`, then `engineering-plan`, before writing code for any feature or fix.** Each is run by the person who owns it and neither calls the other: they share one ticket, which `scoping` files labelled `unsliced`, and `engineering-plan` adds to, then finishes or splits into children under it as parent. So product can stop after scoping. Starting the work triggers the first.

- `scoping` decides whether the work has to be seen first and sharpens the requirements into the whole, unsliced piece of work.
- `engineering-plan` first counts, for each user action the work adds or changes, the round trips the screen waits on and the reads a change causes. It answers "no design needed" unless one breaks its rule on a path no open issue is fixing, or the work stores data, crosses a sync or async boundary, adds an integration or job, or changes state it cannot put back; then it settles the placement and enumerates the failure modes over the whole scope. Either way it opens with a plain description of how the change works, then answers its seven lenses in one line each (growth and waiting, stored shape, boundaries and placement, state and consistency, failure and recovery, running it, trust), drawn as a diff to the architecture page where one moves, and states every change the work makes to a database's tables, columns and indexes, or "No schema change". It stops for the engineer to agree the design, and only then cuts vertical slices, names each unit's model, and produces the statement list.

**Check the issue is still open and unclaimed at the moment you start it.** Several sessions work this repository at once, so it can be closed by work that merged before your branch point, or while you read it. Fetching `main` is not this check.

```bash
gh api repos/{owner}/{repo}/issues/<number> --jq '{state, title, assignees: [.assignees[].login]}'
gh api 'search/issues?q=repo:{owner}/{repo}+is:pr+<number>' --jq '.items[] | {number, title, state}'
```

**Work with no issue number needs the same check, asked of the files** — and asked again before you mark the pull request ready, since the pull request that supersedes yours can be open, and not yet touching your file, when you begin.

```bash
for n in $(gh api --paginate 'repos/{owner}/{repo}/pulls?state=open&per_page=100' --jq '.[].number'); do
  gh api --paginate repos/{owner}/{repo}/pulls/$n/files --jq '.[].filename' | grep -qx '<the file>' && echo "$n"
done
```

## Working in parallel

The desktop-app tools named here are missing from a terminal, scheduled or remote session: take the fallback where a rule gives one, and skip the rule where it does not.

**Fix a defect in what the issue builds or touches in the same pull request**, whether or not the statement list names it: a bug in the feature, a path its behaviour reaches, a test it makes flaky. A ticket per finding leaves the engineer sorting a pile of pointers into what was meant to work and what is optional. Name each such fix in the pull request body. Only a defect in code the issue has nothing to do with goes elsewhere: call `spawn_task` with what a fresh session needs (file paths, the symptom, what you were doing), or without it open a bare issue naming the symptom, and list each in the run's final report with whether it blocks anything and what the engineer needs to do.

**Mark a chapter at each phase boundary** — scoping settled, built, review findings in, browser pass done — with `mark_chapter`, which is what lets a long thread be re-entered without scrolling it. Three to eight in a session, not one per tool call.

**Look up the live state of every issue and pull request before saying what is left or what to run next**, never your memory of the plan, since other sessions build and merge work while this one waits: after "Inbox filing: only a Panel is ever proposed…" (issue 2036) was sliced, a session resumed days later told the engineer to build two children that had long merged.

**Rename the session only when the deliverable it was started for changes**, with `mcp__ccd_session_mgmt__set_session_title` (`session_id: "self"`) on desktop, or in the cloud `mcp__claude-code-remote__set_session_title` with the session id `mcp__claude-code-remote__get_session` returns when called with no argument. A `/build` run keeps the title of the issue it was given through its children, units and follow-ups: the sidebar is how parallel threads are told apart, and a title that follows the latest task stops saying what the session is for.

**`/where` prints this session's position** for a reader who has lost the thread.

## Tests

**Follow the `testing` skill before writing, moving or reviewing any test.** It is the test strategy, with no other copy: change a rule there.

Three of its rules are restated here because this file is in context always and the skill only once something triggers it:

- **Test at the lowest level that can prove the behaviour**, and escalate only for what that level physically cannot verify. Never re-prove lower-level coverage higher up the pyramid.
- **Add an assertion to a test that already reaches the state before writing a new test**, since an assertion costs almost nothing and a test costs every later run. Add a browser test only where no faster test can notice the behaviour breaking, or for a connection between parts no browser test goes through yet.
- **Nothing is "working" until the app has been started and the changed behaviour driven in the browser.** Green unit and integration tests are not evidence that the app runs. The exception is a change that has no browser pass, below.

**Write those steps down in the pull request** — what to open, what to click, what should happen. You have already driven them, and recording them saves the next person rediscovering it. Keep it to what a reader would not guess, and where a change has no product surface to drive, say that instead. **A check the issue or pull request says must be done on a real device gets its own line, `Real device: <device> - <what happened>`**, because `/build` refuses to mark the pull request ready while such a line has no result.

**When you point the engineer at the running app, say in product terms what changed, then give the address, the sign-in and the clicks that show it**, since an app handed over without them reads as nothing built ("Open a captured Item's form from Capture's Captured line", pull request 1660). **First check that what they will run holds the change**: the branch they start it from, merged with every branch the change needs, built fresh, since an app missing it reads as nothing built too (the phone shell's POC, tried from the `pnpm dev --phone` branch without it).

**When the app or its tooling cannot do what the engineer needs, change the tooling rather than handing them manual steps**, since a workaround is something they have to undo later ("pnpm dev --phone: serve the dev app to a phone on the same Wi-Fi", pull request 2326).

**Run only the test files for what you are changing, by name, and leave the full run to CI**, which runs every fast test on each push, so a full local run only repeats it. A mistake outside the files you had in mind costs one CI round. `node scripts/local-changes.mjs` prints those files as commands for the working tree; ask it rather than judging by eye.

| When | What you run |
|---|---|
| while building, and after each review fix | the test files for what you are changing, by name |
| before the first push | those same files once, and the app opened to look at the result |
| after the push | nothing: CI's round runs all the fast tests |
| just before a merge (`node scripts/merge-recheck.mjs <number>`) | the limit on test time, and where `main` has moved since CI's round, the type check and the build, no tests |

**A change confined to documentation (`docs/` except `docs/architecture.yml`, which CI reads, `.claude/` or root markdown) or to test files alone has no browser pass.** The first line of `local-changes.mjs`'s answer says which it is.

## Review findings

**Run `/code-review` and `/security-review` yourself before pushing, each at the level the change earns.** They are the only review a change gets, so nothing downstream will catch what they miss. The first line of `node scripts/local-changes.mjs`'s answer maps to a row:

| Change | `/code-review` | Security review |
|---|---|---|
| `documentation only` | `low` | none |
| `tests only (…)`, or the unit's recommended model is `haiku` | `medium` | none |
| `product changed` | `high` | none |
| `product changed (stored data)` | `xhigh` | none |
| `product changed (security)`, with or without stored data | `high`, or `xhigh` with stored data | as its own agent |

**Type the level into the command** — `/code-review xhigh`, never a bare `/code-review`, which reuses whatever level was typed last rather than the one the table gives. Never `max`, slow enough on a real diff to get skipped, and never `ultra`: a billed cloud review only the user can start.

**Leave these kinds out of a review's findings**, since each is declined on sight and a decline still costs a read and a written reason:

- **Already decided**: objecting to what the issue, its design, its Decisions or the approved POC specify, wording included.
- **Outside the work**: another issue's scope, code the issue neither builds nor touches, a deliberate copy of a sibling path's rule.
- **Not worth a round**: an efficiency point at a small bounded size, an edge needing an unlikely coincidence, a style-only point.
- **Untraced**: an unguarded state or a race whose writers or event order you have not traced; trace them first, and report it only if they reach it.
- **Not in a document**: a document that does not mention the change. One the change made false is a finding.
- **Wrong level**: asking for a test that re-proves lower-level coverage, or one its level cannot fail (see Tests).
- **Deliberate**: sharing code between tools kept apart by design; blanking or deleting deployed rows in an expand step, which belongs to the contract step; and, in a security review, another layer where an existing control already bounds the risk.

A pre-existing defect in what the issue builds or touches is a finding and gets fixed; one in unrelated code, or a gap another issue owns, goes elsewhere under "Working in parallel".

**Recheck a round of fixes instead of re-reviewing the whole diff.** One targeted `/code-review` pass over the files the fixes touched, and a targeted `/security-review` pass only where a fix itself touches a security path. Run a full second pass, at the diff's own row above, only where a fix touches a stored-data path, or the fixes change more than 25% of the original diff or 40 lines, whichever is larger. Fix or decline whatever the recheck finds without another local pass.

**Where the table asks for a security review, run it as its own foregrounded `general-purpose` `Agent` call, never inline via `Skill`.** Its prompt ends "your final reply must contain the markdown report and nothing else", which inline becomes the session's own last turn, leaving the work reviewed on an unpushed commit. As a subagent, on the session's model or stronger, that line binds the subagent instead and the session gets a report back to fix against and push in the same turn. `/code-review` carries no such line and runs inline.

**Open the pull request as a draft while the work is unfinished, and mark it ready when it is done.** Nothing fires on the transition — `ci.yml` names no `types`, so it runs on every push — so the draft is a signal to whoever reads the list, not a gate.

```bash
gh api repos/{owner}/{repo}/pulls -f title="..." -f head=<branch> -f base=main -F body=@<file> -F draft=true
node scripts/pull-request.mjs <number> ready
```

**Write the session record into the body after every push, and when you open and ready the pull request:** `node scripts/pull-request.mjs <number> body`. The waiter below does it after each wait; this covers a push whose wait you skip.

**Opening the pull request is not the end of the task: wait for the checks to settle, then fix what they report.** After each push, run `node scripts/ci-wait.mjs <number>` in the background (Bash `run_in_background`), from inside the repository. It refuses a conflicted pull request, which gets no checks — one of the two cases this file permits merging `main` in for; the other is below. Otherwise it marks `ci-start` and `ci-end`, writes the record to the body itself and prints each check. Do not poll by hand, and do not end a turn on a pending check.

**A finding is not handled until its own review thread says so**, because a push only adds an *Outdated* badge and GitHub never resolves a thread itself. Reply naming the commit that fixed it and what changed, then resolve; where the fix did not land or was declined on purpose, reply saying which, with a one-line reason for a decline, and leave the thread open. Never resolve without a reply, and never on the strength of a commit message rather than the committed code. `node scripts/pull-request.mjs <number> threads` lists the unresolved threads with their comment ids; reply with `gh api repos/{owner}/{repo}/pulls/<number>/comments/<comment_id>/replies -f body=...`, then `node scripts/pull-request.mjs <number> resolve <comment_id>`.

**List each declined finding of a local `/code-review` or `/security-review` in the pull request body's `## Review` paragraph, with a one-line reason**, because local reviews post no thread and `/periodic-review` learns what the reviewer got wrong from the body.

**Merge `main` into the branch only when GitHub reports the pull request conflicted, or when `node scripts/merge-recheck.mjs <number>` refuses the merge against today's `main`.** Any other merge buys nothing that lands, since the pull request lands squashed and CI already tests the branch merged with `main`, and only restarts CI.

**The tests may take a set time, and over it no feature merges.** The limit stands in `apps/harness-monitor/src/test-time-limit.json`: the middle value of the last ten rounds and the slowest but one, which the Cycle time page of the Harness Monitor shows. `merge-recheck.mjs` exits 3 on a pull request that changes the app while either is over (documentation, tests and the Monitor do not count as the app). The next change makes the tests faster, moves them to a cheaper kind or removes them; adding runners does not count. A pull request that does says so in its body, `Lowers test time: <from> to <to>, <how>`, even one that changes only tests, and features go on as soon as it has merged. **Only the engineer raises the limit**, and decides on merging an urgent fix over it; a pull request that raises it is refused unless its body quotes them, `Engineer's decision on the test time limit: "<their words>"`.

**Read what `main` has gained before running a skill and before finishing, not only what it has changed.** This file is read into a session once, at the start, and a skill is read from the worktree's own copy, so a rule that merges while you work changes nothing you believe until you look. Before a skill runs mid-session, narrow the diff below to its folder and, where `main` has a newer version, follow `main`'s (`git show origin/main:.claude/skills/<name>/SKILL.md`): on "Architecture page: the Harness Monitor is missing and nothing shows where the code departs from the intended design…" (issue 1651) the engineering plan was first run without "Make engineering-plan answer seven lenses and draw each one that moves" (pull request 1648) and "Make engineering-plan open with how it works, and draw its diagrams by boundary" (pull request 1650), and had to be run again. Diff against the commit you started from — not the merge-base with `origin/main`, which the conflict-merge above moves to `origin/main` itself, silencing the diff on exactly what that merge brought in.

```bash
git fetch origin main
git diff <the SHA HEAD was when you started>..origin/main --stat -- CLAUDE.md .claude/
```

Anything it prints is a rule you are already working under and have not read.

## Where things are decided

| Document | What it settles |
|---|---|
| `docs/functional-definition.md` | purpose, problems, decisions and non-functional requirements, plus a map to the rest |
| `docs/product/*.md` | what the product is, one file per area |
| `docs/design-system.md` | how it looks |
| `docs/architecture.md` | how it is built |
| `.claude/skills/testing/SKILL.md` | what counts as proof it works |
| `docs/deployment.md` | where it runs and how it gets there |
| `tools/architecture/README.md` | the architecture page drawn nightly from the checkout, from its services view (`services-design.html`) to the Modules and Dependencies page, every table and index and the deployment, which a design is a diff to |

Options documents (`docs/*-options.md`) record integration research. `poc/` holds proofs of concept and is outside the workspace, so it never runs in CI.

**Cite a section by its name, never by its number alone**, and name an issue before giving its number: a number is a locator, and tells the reader nothing on its own.

**When you add or change a rule, or a fact stops being true, sweep the whole repository for it** rather than fixing the file you happen to have open. Search for the claim itself, and remember that counts and enumerations are claims too — "nine areas" goes stale exactly as a sentence does.

**Write file content with `Write` and `Edit`, and keep the shell for commands.** A heredoc through layers of escaping mangles `\r\n`, lone backslashes and null bytes, and a half-applied scripted edit fails silently where `Edit` refuses on an `old_string` that does not match.

**Never run a command that discards uncommitted work**, whatever shell problem it would solve: `git checkout <ref> -- .`, `git restore .` and `git reset --hard` take the whole working tree, and nothing was committed to recover from. Commit first, or `cd`.
