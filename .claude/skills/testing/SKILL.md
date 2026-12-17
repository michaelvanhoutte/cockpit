---
name: testing
description: Cockpit's binding guidance for tests - which kind of test a behaviour gets (backend, screen, browser or Cloudflare), where it lives, how it is named and shaped, and what must be run before claiming something works. Use whenever writing, moving, reviewing or deleting a test; when adding logic, fixing a bug or finishing a feature (tests ship in the same change); when generating a statement list (see the `engineering-plan` skill, which drafts one for every new piece of work); and before reporting that a change works.
---

# Testing in Cockpit

This skill is Cockpit's test strategy, binding on every agent and person writing or changing a test. To change it, change it here. Writing a test is nearly free and running one is not, so every test is a permanent cost paid by every CI run. A session runs only the test files for what it changes, by name; CI runs the rest.

A test is called a test. Folders, commands, the CI job `E2E (F3)` and older code comments still carry the old codes: L1 backend unit, L2 backend integration, L3 backend system, F1 screen unit, F2 screen with its own backend, F3 browser.

**There are tests, and each test can have many assertions. An assertion costs almost no time; a test does.** So first look for an existing test that already gets the app into the state you need, and add the assertion there. Add a new test only when none does. This holds for all four kinds below.

**Open a reference file when the work calls for it:**

| Open | When |
|---|---|
| [references/browser-tests.md](references/browser-tests.md) | writing, changing or debugging a browser test under `tests/e2e/`, or anything about its stack, shards, budgets or selection |
| [references/third-parties.md](references/third-parties.md) | a test touching an outside service or a Claude prompt: fixtures, contract tests, behaviour suites, `scripts/outside-services.json`, credentials |
| [references/android-widget.md](references/android-widget.md) | a test of the home-screen widget (`apps/android-widget`, Kotlin) |
| [references/statement-lists.md](references/statement-lists.md) | generating a statement list, which the [engineering-plan](../engineering-plan/SKILL.md) skill does for every new piece of work. Worked example: [docs/statements-issue-36-experiment.md](../../../docs/statements-issue-36-experiment.md) |

## Pick the level: lowest that can prove the behaviour

There are four kinds of test, and **a behaviour is checked in one of them only**. Each kind up is an order of magnitude slower to run, harder to debug and more brittle, so ask in order and stop at the first yes.

| Kind | Right when | Lives in |
|---|---|---|
| **Backend test** | the behaviour is about data: what is allowed, refused, changed or undone | `tests/unit` and `tests/integration` of `apps/api`, `packages/shared` and the connectors: without the service's own real storage, or with it |
| **Screen test** | the behaviour is about what you see: labels, what is greyed out, what opens | `apps/web/tests` |
| **Browser test** | no faster test can notice the behaviour breaking, or it goes through a connection between parts no browser test goes through yet ([When to add a browser test](#when-to-add-a-browser-test)) | `tests/e2e` |
| **Cloudflare test** | only what depends on Cloudflare itself | no folder of its own: the backend tests `apps/api/tests/on-cloudflare.ts` names, run on Cloudflare's simulation too |

Within a kind, climb only as far as the behaviour needs, and cover *only* what the lower step could not: nothing real first, then the service's own real storage, then other services (unbuilt). **Duplicating coverage upward is a violation.** If a unit test proves the calculation, the test with storage proves only that it is reachable and wired.

**Name what stops a lower kind proving it.** "Because it is user-facing" is not a reason; "because the drag only exists in a browser" is, and so is "because a panel's contents are a query, so this only holds against a real database".

## What each level may use

**Vertical** = infrastructure this service owns (its DB, queue, storage, cache). **Horizontal** = anything crossing a service boundary (other services, Slack/Notion/Teams/WhatsApp/Mail, third-party APIs, the network).

| Test | Vertical | Horizontal | Proves |
|---|---|---|---|
| Backend, nothing real (`tests/unit`) | none real | none real | logic: calculations, branching, validation, error paths, edge cases |
| Backend with its own storage (`tests/integration`) | real, this service's own | forbidden, fakes only | the service works against its own real infrastructure, entered the way a real caller enters it |
| Backend across services | real | real | services wired together work at the API level; no browser |
| Screen, nothing real (`apps/web/tests/unit`) | none real (replace API client, stores, router, timers) | none real | component and view-model logic: rendering branches, state transitions, formatting, input validation |
| Screen with its own backend | its own backend, or a faithful local fake | nothing else | the screen and its backend agree: contracts, payloads, errors, loading states |
| Browser (`tests/e2e`) | everything real | everything real (third parties per [references/third-parties.md](references/third-parties.md)) | a feature works with the whole thing tied together, in a real browser |

A backend test with storage that starts two services is a test across services, whatever folder it sits in. Never invent a test or an empty folder to populate the table: `system/` and `service/` stay unbuilt until a second service exists.

**A test with nothing real may not touch** the filesystem, the network, a database, environment variables, global state or another process. If a test needs one, move it up a kind or refactor.

**Enter through the real interface, not around it.** For a Worker, the HTTP entry point is the service's own infrastructure, exactly like its database, so a backend test with storage calls `SELF.fetch('/v1/...')` and routing, request validation and error-to-status mapping run on the way to the real database. Importing an internal function (`runCommand()`) skips all of that silently: the test passes while the HTTP layer keeps no coverage anywhere, until a routing or validation bug reaches production. A screen test with its own backend likewise calls the frontend's real HTTP path.

**The one exception: a behaviour the real interface cannot reach.** The database constraints (architecture, "The database is the second lock") catch writes no request can produce, since the handlers validate first, so `apps/api/tests/integration/db/constraints.test.ts` writes to D1 directly. Never use it because going through the interface is merely inconvenient; where a constraint *is* reachable, test it through the interface (a capture naming a workspace that does not exist must come back 404, not the 500 a raw foreign-key error produces).

**Every test injects time.** No `Date.now()` or argument-less `new Date()` in a test, since a real read fails on a Wednesday or under load: `pnpm test:scripts` refuses one on a line a branch adds (`scripts/lib/clock-rule.mjs`), naming file and line. Mark a deliberate read in place with `// clock-ok: <reason>`. Fake time (`vi.useFakeTimers`, `vi.setSystemTime`, `page.clock`) and `performance.now()` pass.

**Mocking, in a test with nothing real.** A mock-heavy suite stays green while the mocks drift from reality:

- Prefer pure units over mocks. Code needing heavy mocking is a design smell to fix.
- Replace a boundary at the edge (the API client, the repository, the clock), not deep inside the code under test.
- **Assert on outcomes, not interactions**: what the code produced, not the sequence of calls it made. Choreographed mock calls are brittle and survive real breakage.
- A third party never appears here. Below the contract tier it is faked at the network boundary from recorded real responses ([references/third-parties.md](references/third-parties.md)).

## What each level is for

- **Correctness lives at the bottom.** Exhaustive inputs, boundary values and failure behaviour belong in a test with nothing real. New behaviour normally gets a backend or screen test, not a browser test.
- **A browser test never re-tests business logic, enumerates edge cases or asserts what a lower test proves.** When one is added is the next section.
- **A browser test runs on the phone as well only where the phone looks or behaves differently**; otherwise it skips the phone with `test.skip(isMobile, '<why>')`.
- **If a browser test fails and the fix is in pure logic, a lower test was missing.** Add it there too.

## When to add a browser test

**Write the faster tests first. Add a browser test, or a check to one, only if:**

1. you broke the behaviour on purpose and no faster test could notice it, or
2. it goes through a connection between parts that no browser test goes through yet.

**If an existing browser test already gets there, add the check to that one**; otherwise a new test's title or a plain comment says which of the two it is for. A screen test is enough proof of what a person sees.

| Change | Browser test? | Why |
|---|---|---|
| An Item's colour is still there after a reload | No | Faster tests check both the saving and the drawing |
| Dropping a row onto another puts it inside | No | Faster tests check what the drop does, and other browser tests already drag rows |
| Wait for reply starts with the days from Settings | No | It is a value passed along, not a new connection |
| A long title must not run under the ⋮ button | Yes, 1 | Only a browser knows how wide things are; add it to an existing test that opens that screen |
| Resizing a box on a whiteboard | Yes, 1 | No faster test draws the real whiteboard |
| Connecting Gmail: sign in, mail arrives, Done takes the label off | Yes, 2 | It links Google, the timer, the server and the screen |

**This wins over the test list in a ticket**, which may have been written before it; say in the pull request which of its browser tests you left to faster ones.

**It is about adding browser tests, never a reason to remove one**, since an existing one also catches what a later change breaks by accident. What may remove one is in "Mandatory coverage", "Budget" and "Flakiness".

## Where the test goes

Folders per kind, inside the package that owns them, because a folder is a boundary that can be policed and a filename is not.

```
apps/api/tests/{unit,integration}/
apps/api/tests/contract/                         the live contract tier (references/third-parties.md)
apps/web/tests/{unit,service}/                   service/ unbuilt until a screen test needs its own backend
packages/shared/tests/unit/
packages/connectors/*/tests/{unit,contract}/    a connector's own logic, and its own live tier
tests/e2e/                                       browser tests, repo root because it belongs to no package
apps/android-widget/                             A1 and A2 (references/android-widget.md)
```

Mirror the source layout inside `unit/` so an untested module stays visible. No test in any `src/` tree.

## Name it after the product, not the mechanism

A file has an outer describe naming the **feature area of the product**, inside it a describe saying in product words what must hold, and inside that the tests, with their assertions. For example, `describe('Triage')` holding `describe('a dismissed item leaves the lists but is never erased')`. The runner then prints a list of what the product does, which nothing stores and so nothing lets go stale; one that does not read as the product cannot be reviewed for whether the right things are proven.

**A feature area, not an entity, a function or a file.** `tools/test-explorer/concepts.json` is the list (`Sign-in`, `Capture`, `Triage`, `Panels`, `Live updates` and so on), capitalised and undotted. `item.setStatus` and `command.idempotency` name an object or an operation, so they are wrong.

**Everything the runner prints is that list**: the outer describe, the inner describe and the labels of table rows (`it.each`). A label interpolating an internal name (`$name` printing `set_status`) leaks the mechanism as badly as a mechanism-named describe; give the table a `situation` field in product language and interpolate that. Prefer one describe with a table whose rows grow with the product to one describe per endpoint.

**The Glossary in [docs/product/glossary.md](../../../docs/product/glossary.md) is the binding vocabulary.** Use its nouns exactly as defined. Where a describe needs a word it does not have, prefer one the product docs use in prose; if it is genuinely missing, **add it to the Glossary in the same change**, since a private synonym invented in a test file is how the two vocabularies drift apart.

[docs/architecture.md](../../../docs/architecture.md) is the mechanism, and its words never surface in anything the runner prints: a word in the architecture but not the product docs is one (`grep -rci "command" docs/product/` finds 3 hits, all the Glossary's own list of words to avoid; `docs/architecture.md` 19). So "command", like "envelope", "tombstone", "snapshot", "idempotency" and "last-write-wins", belongs inside the test body. The product says: capturing a thought, triaging an item, dismissing it, what a panel shows, a change replayed after reconnecting.

Bad: `commandService` dedupes by `commandId` (names the implementation); `item.process` (an object and an operation; the area is `Triage`); "every choice on an item asks for the change it names" (circular); "the panel contents query filters on assignment" (true, and still mechanism); "actions work correctly" (not falsifiable).

Good: *A panel shows exactly the actions assigned to it.* *A change replayed after reconnecting is applied only once.* *A change to an item that no longer exists is refused and nothing is stored.*

**A screen test is about the UI's own behaviour and its wiring, never a restatement of a backend behaviour.** Bad: a browser test for "removing an action from a panel leaves it on the other panels". Good: a screen test that "the remove control sends a remove for this panel", and the backend test that holds the outcome.

## Mandatory coverage

1. **Every feature has at least one test of what a person sees**: a screen test, or a browser test where "When to add a browser test" asks for one. A feature is a user-facing one from the functional definition ("snooze an inbox item", "swipe to remove a row"). Backend tests never count as that proof.
2. **Every bug fix gets a regression test at the lowest kind that reproduces the bug.**
3. **New logic ships with backend or screen tests in the same change.** Never a follow-up task.
4. A behaviour agreed but not yet built is `describe.todo` / `it.todo` in the real test file at the real level. **No todo may survive a merge**: removing one requires, in the same diff, either the test appearing or a comment saying we chose not to test it. A behaviour blocked on an unanswered product question becomes an issue, not a todo.
5. **A test that cannot fail is not a test.** See it go red once before the implementation lands, and say so in the pull request; where the implementation landed first, take the behaviour back out and watch it go red then, while the test is still in hand. A test never seen red passes for two indistinguishable reasons: the behaviour works, or it asks nothing.
6. **A red check expires when the code it points at changes.** Reshape the code afterwards (for a review finding, for a bug the browser found) and take the check again: three tests went vacuous that way in one run while still passing.
7. **State a behaviour as what the person ends up seeing, not as what the function returns.** Correct logic wired to the wrong thing passes every test of the logic: a failure diagnosed correctly and announced on a query no screen renders an error for. *The workspace shows the sign-in banner* cannot pass while the wiring is wrong; *diagnose returns signed-out* can.

Cut a test only when it has **no distinct path** (same data, same query, same parameters) or is **already exercised** by something that would go red if it broke. "It is obvious" is not a reason.

## Definition of done - non-negotiable

**This is the full definition, for a change that touches product code.** CLAUDE.md's Tests section says what a session runs and when, and which changes have no browser pass; `node scripts/local-changes.mjs` prints the commands.

Do not claim something works until **all** of these hold:

1. **The test files for what you changed pass, run by name.** The ones `node scripts/local-changes.mjs` prints, and those covering a behaviour you touched that it could not name. A browser test is one of them only when you change the test itself: CI runs every fast test and the browser tests.
2. **The application was actually started and the changed behaviour exercised.** Use the browser test where one covers it, otherwise start the app and drive it in the browser. In a browser, judge everything left on screen after each action (windows, panels, overlays), not only that the expected thing appeared. The home-screen widget, which has no browser, is proven on a real phone instead ([references/android-widget.md](references/android-widget.md)).
3. **Results reported faithfully.** Failures quoted with their output; any test skipped stated, with why.
4. **New tests sit at the right level.** A misplaced test gets moved, not grandfathered in.

If step 2 reveals a failure the tests missed, add the missing test before finishing.

### Running the tiers

Verify against `package.json` before relying on this; it goes stale.

| Command | Runs |
|---|---|
| `pnpm dev` | starts the app: migrations, seed and both halves in one command, **printing the addresses** (read them off that line; a worktree derives its own, `scripts/lib/ports.mjs`). `pnpm dev:api` and `pnpm dev:web` run one half ([readme.md](../../../readme.md)) |
| `pnpm test:fast` | for a full run by hand, which no change asks for, since CI covers it on each push: the backend and screen tests with nothing real, everywhere, in seconds, plus the repository's own checks (`test:scripts`, `test:lint`, `test:runners`). It leaves `apps/api`'s tests with storage out, since that alone takes about two minutes |
| `pnpm --filter @cockpit/api test:integration` | the API's tests with storage: the API in process through `SELF.fetch(...)`, on Node (`apps/api/vitest.config.ts`) against real SQLite, where `apps/api/tests/node` stands in for what Cloudflare provides: the register, an account's own store, files, the key store, the queue and the timer. A use of Cloudflare the stand-in does not have fails naming itself: add it there, with a test in `apps/api/tests/integration/accounts/stand-in.test.ts`, which runs on both; model in `apps/api/tests/integration/http/item-changes.test.ts` |
| `pnpm --filter @cockpit/api test:simulation [file]` | the same files on Cloudflare's own simulation (`apps/api/vitest.simulation.config.ts`), as every one does after a merge. Before one only those `apps/api/tests/on-cloudflare.ts` names do: add a file there when it leans on Cloudflare in a way none listed does |
| `pnpm test:e2e` | the browser tests on their own stack ([references/browser-tests.md](references/browser-tests.md)) |
| `pnpm test:node <files>` | Node's test runner over the named repository test files (`scripts/`, `tests/lint/`, `tests/runners/`), recorded on the session record as `test:scripts` is |
| `pnpm test:all` | `test:fast`, the API's tests with storage and the browser tests; CI runs it on merge |
| `pnpm test` | `-r test` across packages |
| `test:contract` | the live tier, in neither `test:fast` nor `test:all`, which stay free of anything that costs money or reaches a third party ([references/third-parties.md](references/third-parties.md)) |

Each kind has its own runner command where it exists (`test:unit`, `test:integration`, `test:f-unit`, `test:e2e`, `test:contract`). Vitest runs everything below the browser, Playwright the browser tests (`playwright.config.ts`), Gradle the widget.

## Budget

- **The fast tests complete in under 5 minutes, those with nothing real in seconds.** A hard gate, since CI runs them in full on every push and a merge waits for that round. Past it, restore it (push tests down, delete redundant ones, parallelize); never skip runs.
- **Keep tests across services and browser tests few and thin.**
- **A backend or screen test a change adds or edits takes at most 1 second, a browser test 15.** Past it the round fails naming the test; cut it back to the normal way the feature is used. A test the change did not touch is never judged, since the same test swings 2 to 4 times between runs. The API's run on Cloudflare's simulation is left out. Browser limits, the shard budget and how they are measured: [references/browser-tests.md](references/browser-tests.md).
- **A pull request's tests take at most the time in the limit file**, `apps/harness-monitor/src/test-time-limit.json`: the middle value of the last ten rounds and the slowest but one of them. Over it, the next change makes the tests faster, moves them to a cheaper kind or removes them before another feature merges; adding runners does not count. Only the engineer raises it.

## Flakiness

A test that passes and fails without a code change is a bug in the suite.

- **Never retry-to-green.** It masks either a real intermittent bug or a broken test, and both must be diagnosed, not laundered.
- **Never weaken an assertion** to fix it: no removed checks, widened tolerances or sleeps.
- **Fix it at once, or set it aside the same day** with `pnpm test:set-aside <file> "<full name>" --seen "<how it was seen>"`, which opens its ticket (`--issue <number>` uses one that exists). It then stops counting in every round and is counted every night on that ticket. Fixing it means removing its line from `tests/set-aside.jsonl`.
- **Only a test seen to fail and pass on the same commit, or failing on two separate days with no change to it, is set aside**; one that failed once is a break until shown otherwise.
- **Delete a test still set aside after two weeks, and its line**, so a suite holds only tests whose failures mean something. A session does it, since no check fails on a date.

The cause found every time so far is a browser test acting on what the app has drawn rather than on what it has kept; [references/browser-tests.md](references/browser-tests.md) has the answers and how to reproduce the class.

## Reviewing tests

Reject: tests of the wrong kind; coverage duplicated upward; a new test where an assertion in an existing one would do; a browser test or check added for neither reason in "When to add a browser test", or a new one that does not say which; tests with nothing real that use real dependencies or assert on choreographed calls; backend tests with storage that use horizontal dependencies; a test with storage or its own backend calling an internal function instead of entering through the real interface; a feature with no test of what a person sees; an outer describe that is not a feature area; a describe or table label carrying a word the Glossary does not have (run the grep above), or one so circular it restates itself; a surviving todo; a test that still passes once the behaviour it covers is taken back out; a behaviour stated as what a function returns where the wiring is what could be wrong; a "done" claim not backed by the definition of done.

**Make a violation impossible rather than catch it in review.** Built today:

- `eslint.config.mjs`, run by CI's `Lint` job and `pnpm lint`, fails a filesystem, network or database import under a `tests/unit/` folder, a focused test (`it.only`, `test.describe.only`) in any test file, and a component formatting a date itself rather than through `apps/web/src/dateFormat.ts`. A misplaced dependency is a red check: move the test up a kind, never widen the glob.
- `pnpm test:scripts` holds the clock rule, the outside-services list and the browser-test conventions; CI's `E2E (F3)` shards hold each area's basic test and the shard budget.
- `CLAUDE.md` requires following this skill and documents the one-command start, because "the application was started" is only enforceable while starting it is trivial.
