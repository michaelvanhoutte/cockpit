---
name: testing
description: Cockpit's binding guidance for tests - which kind of test a behaviour gets (backend, screen, browser or Cloudflare), where it lives, how it is named and shaped, and what must be run before claiming something works. Use whenever writing, moving, reviewing or deleting a test; when adding logic, fixing a bug or finishing a feature (tests ship in the same change); when generating a statement list (see the `engineering-plan` skill, which drafts one for every new piece of work); and before reporting that a change works.
---

# Testing in Cockpit

This skill is Cockpit's test strategy, binding on every agent and person writing or changing a test. To change it, change it here. Writing a test is nearly free and running one is not, so every test is a permanent cost paid by every later change and every CI run.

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
| **Browser test** | one per feature: the normal way you use it, from start to finish | `tests/e2e` |
| **Cloudflare test** | only what depends on Cloudflare itself | none yet; today it is the look at staging before promoting |

Within a kind, climb only as far as the behaviour needs, and cover *only* what the lower step could not: a backend or screen test with nothing real first; then one with the service's own real storage (a real query, schema or serialization); then one across services (unbuilt while there is one service); for the screen, one with its own backend (unbuilt). **Duplicating coverage upward is a violation.** If a unit test proves the calculation, the test with storage proves only that it is reachable and wired.

The reason for escalating must name what stops a lower kind proving it:

| Bad reason | Good reason |
|---|---|
| Backend test with storage, because it is integration-like | Backend test with storage, because a panel's contents are a query, so this only holds against a real database |
| Browser test, because it is user-facing | Browser test, because the drag only exists in a browser |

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

A backend test with storage that starts two services is a test across services, whatever folder it sits in. Kinds are roles, not folders to fill: with one service the two collapse, and `system/` and `service/` stay unbuilt. Never invent a test or an empty folder to populate the table.

**A test with nothing real may not touch** the filesystem, the network, a database, environment variables, global state or another process. If a test needs one, move it up a kind or refactor.

**Enter through the real interface, not around it.** For a Worker, the HTTP entry point is the service's own infrastructure, exactly like its database, so a backend test with storage calls `SELF.fetch('/v1/...')` and routing, request validation and error-to-status mapping run on the way to the real database. Importing an internal function skips all of that silently: the test passes against real infrastructure while the HTTP layer keeps no coverage anywhere, until a routing or validation bug reaches production. A screen test with its own backend likewise calls the frontend's real HTTP path.

| Wrong | Right |
|---|---|
| A backend test with storage `import`s `runCommand()` from the domain layer and calls it directly | It calls `SELF.fetch('/v1/commands/...')`, which runs the real route (validation, `runCommand()`, serialization) |

**The one exception: a behaviour the real interface makes unreachable by construction.** The database constraints (architecture, "The database is the second lock") catch writes the command handlers never validated, but the handlers shape-validate with Zod and check that what a command names exists, so no request can drive an invalid value at them. `apps/api/tests/integration/db/constraints.test.ts` therefore writes to D1 directly, still the service's own real infrastructure. It applies when the interface *cannot* reach the behaviour, never when going through it is merely inconvenient. Where a constraint *is* reachable, only a test through the interface holds the caller-visible answer: a capture naming a workspace that does not exist must come back 404, not the 500 a raw foreign-key error produces.

**Every test injects time.** No `Date.now()` or argument-less `new Date()` in a test, since a real read fails on a Wednesday or under load: `pnpm test:scripts` refuses one on a line a branch adds (`scripts/lib/clock-rule.mjs`), naming file and line. Mark a deliberate read in place with `// clock-ok: <reason>`. Fake time (`vi.useFakeTimers`, `vi.setSystemTime`, `page.clock`) and `performance.now()` pass. The Test job lists every test that took over half its timeout in its step summary, and fails nothing.

**Mocking, in a test with nothing real.** "No real dependencies" is not "mock everything", because a mock-heavy suite stays green while the mocks drift from reality:

- Prefer pure units over mocks. Code needing heavy mocking is a design smell to fix.
- Replace a boundary at the edge (the API client, the repository, the clock), not deep inside the code under test.
- **Assert on outcomes, not interactions**: what the code produced, not the sequence of calls it made. Choreographed mock calls are brittle and survive real breakage.
- A third party never appears here. Below the contract tier it is faked at the network boundary from recorded real responses ([references/third-parties.md](references/third-parties.md)).

## What each level is for

- **Correctness lives at the bottom.** Exhaustive inputs and outputs, boundary values and failure behaviour belong in a test with nothing real, and in one with real storage or its own backend only where that real infrastructure is intrinsic.
- **New behaviour normally gets a backend or screen test**, not a browser test.
- **A browser test is one per feature, the normal way you use it, from start to finish.** A feature is the outer describe, a product area. Further checks on that way are assertions in the same test. A browser test never re-tests business logic, enumerates edge cases or asserts what a lower test proves.
- **A second browser test for a feature is only for what exists only in a real browser**, such as dragging, scrolling or the layout on a phone. Its title or a plain comment says which.
- **A browser test runs on the phone as well only where the phone looks or behaves differently**; otherwise it skips the phone with `test.skip(isMobile, '<why>')`.
- **If a browser test fails and the fix is in pure logic, a lower test was missing.** Add it there too.

## Where the test goes

Folders per kind, inside the package that owns them, because a folder is a boundary that can be policed and a filename is not, and each must run and gate on its own command.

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

A file has an outer describe naming the **feature area of the product**, inside it a describe saying in product words what must hold, and inside that the tests, with their assertions. The runner then prints a list of what the product does, so nothing is stored separately and nothing goes stale.

```ts
describe('Triage', () => {
  describe('a dismissed item leaves the lists but is never erased', () => {
    it('...', ...);
  });
});
```

A list that cannot be read as a description of the product cannot be reviewed for whether the right things are proven, and a sentence phrased as what the person sees fails when the wiring is wrong.

**A feature area, not an entity, a function or a file.** `tools/test-explorer/concepts.json` is the list, and it nests the way the product does: `Accounts` (`Sign-in`, `User management`), `Workspaces` (`Inbox`: `Capture`, `Triage`; `Dashboards`: `Panels`, `Focus`; `Workspace management`, `Connector management`), `Across the app` (`Menus`, `Deleting`, `Ordering`, `Selection`, `Live updates`, `Updating`), `Associations`, `Offline`. Capitalised and undotted. `item.setStatus`, `command.idempotency` and `item.change` are all wrong, since they name an object or an operation.

**Everything the runner prints is that list**: the outer describe, the inner describe and the labels of table rows (`it.each`). A label interpolating an internal name (`$name` printing `set_status`) leaks the mechanism as badly as a mechanism-named describe; give the table a `situation` field in product language and interpolate that. Where one situation changes many outcomes, one describe with a table whose rows grow with the product beats one describe per endpoint.

**The Glossary in [docs/product/glossary.md](../../../docs/product/glossary.md) is the binding vocabulary.** Use its nouns exactly as defined. Where a describe needs a word it does not have, prefer one the product docs use in prose; if it is genuinely missing, **add it to the Glossary in the same change**, since a private synonym invented in a test file is how the two vocabularies drift apart.

[docs/architecture.md](../../../docs/architecture.md) is the mechanism, and its words must never surface in anything the runner prints. The check is mechanical, a word in the architecture but not the product docs being a mechanism word:

```bash
grep -rci "command" docs/product/       # 3  -> only the Glossary's own list of implementation words to avoid
grep -ci "command" docs/architecture.md # 19 -> it is the write path, an implementation
```

"Command", "envelope", "tombstone", "snapshot", "idempotency" and "last-write-wins" are in this class; they belong inside the test body. What the product calls the same things: capturing a thought, triaging an item, dismissing it, what a panel shows, a change replayed after reconnecting, a change made against an older version.

| Bad | Why |
|---|---|
| `commandService` dedupes by `commandId` | names the implementation, unreadable as intent |
| `command.idempotency`, `item.commands` | "command" is architecture vocabulary, not in the Glossary |
| `item.process` | still an object-and-operation; the area is `Triage` |
| every choice on an item asks for the change it names, for that item | circular: restates the label instead of saying what must hold |
| The panel contents query filters on assignment and excludes deleted rows | true, and still a mechanism statement |
| Actions work correctly | not falsifiable |

Good: *A panel shows exactly the actions assigned to it.* *A change replayed after reconnecting is applied only once.* *A change to an item that no longer exists is refused and nothing is stored.* *A dismissed item leaves the lists but is never erased.*

**A screen test is about the UI's own behaviour and its wiring, never a restatement of a backend behaviour.** Bad: a browser test for "removing an action from a panel leaves it on the other panels". Good: a screen test that "the remove control sends a remove for this panel", and the backend test that holds the outcome.

## Mandatory coverage

1. **Every feature has at least one test of what a person sees**: a browser test, or a screen test with its own backend where a browser test genuinely cannot reach it. A feature is a user-facing one from the functional definition ("snooze an inbox item", "swipe to remove a row"). Backend tests never count as that proof.
2. **Every bug fix gets a regression test at the lowest kind that reproduces the bug.**
3. **New logic ships with backend or screen tests in the same change.** Never a follow-up task.
4. A behaviour agreed but not yet built is `describe.todo` / `it.todo` in the real test file at the real level. **No todo may survive a merge**: removing one requires, in the same diff, either the test appearing or a comment saying we chose not to test it. A behaviour blocked on an unanswered product question becomes an issue, not a todo.
5. **A test that cannot fail is not a test.** See it go red once before the implementation lands, and say so in the pull request; where the implementation landed first, take the behaviour back out and watch it go red then, while the test is still in hand. A test never seen red passes for two indistinguishable reasons: the behaviour works, or it asks nothing. On "Recover from an expired sign-in instead of failing silently" (pull request 71) the obvious test for a stream error passed with the fix, without it and with its guard removed, because the runner could not produce the condition at all.
6. **A red check expires when the code it points at changes.** Red proves the test could fail against *that* implementation. Reshape the code afterwards (for a review finding, for a bug the browser found) and take the check again: three tests went vacuous that way in one run while still passing. A test that survives a rewrite of its subject untouched is the suspicious case.
7. **State a behaviour as what the person ends up seeing, not as what the function returns.** Correct logic wired to the wrong thing passes every test of the logic: a failure diagnosed correctly and announced on a query no screen renders an error for. *The workspace shows the sign-in banner* cannot pass while the wiring is wrong; *diagnose returns signed-out* can.

Tests are for confidence, not for covering everything. Cut a test only when it has **no distinct path** (same data, same query, same parameters) or is **already exercised** by something that would go red if it broke. "It is obvious" is not a reason on its own.

## Definition of done - non-negotiable

**This is the full definition, for a change that touches product code.** CLAUDE.md's Tests section carries a table scaling it down for a change confined to documentation or to tests alone; ask `node scripts/local-changes.mjs` rather than judging which row applies.

Do not claim something works until **all** of these hold:

1. **The fast tests (backend and screen) run in full and pass.** No selection.
2. **The slow tests (across services, browser): every test covering the features touched.** Select by feature, include when in doubt. CI catches a wrong selection on merge, but "I selected too narrowly" is never a valid explanation for a broken merge.
3. **The application was actually started and the changed behaviour exercised.** Green tests are never evidence that the app runs; this exists to prevent an all-green suite over an app that crashes on startup. Use the browser test where one covers it, otherwise start the app and drive it in the browser. In a browser, judge everything left on screen after each action (windows, panels, overlays), not only that the expected thing appeared: a form that opened correctly over a half-hidden window passed every check ("Open a captured Item's form from Capture's Captured line", pull request 1660). The home-screen widget, which has no browser, is proven on a real phone instead ([references/android-widget.md](references/android-widget.md)).
4. **Results reported faithfully.** Failures quoted with their output; any test narrowed or skipped stated, with why.
5. **New tests sit at the right level and respect the dependency limits.** A misplaced test gets moved, not grandfathered in.

If step 3 reveals a failure the tests missed, add the missing test before finishing: the gap is itself a bug.

### Running the tiers

Verify against `package.json` before relying on this; it goes stale.

| Command | Runs |
|---|---|
| `pnpm dev` | starts the app: migrations, seed and both halves in one command, **printing the addresses** (read them off that line; a worktree derives its own pair, `scripts/lib/ports.mjs`). `pnpm dev:api` and `pnpm dev:web` run one half. Full sequence in [readme.md](../../../readme.md) |
| `pnpm test:fast` | the backend and screen tests with nothing real, everywhere, in seconds, plus the repository's own checks (`test:scripts`, `test:lint`, `test:runners`). It leaves `apps/api`'s tests with storage out, since that alone takes over three minutes and would push the run near the budget |
| `pnpm --filter @cockpit/api test:integration` | the API's tests with storage: the API in process through `SELF.fetch(...)` against real local storage, D1 for the account register and a real Durable Object for an account's own data (`@cloudflare/vitest-plugin`, `apps/api/vitest.config.ts`); model in `apps/api/tests/integration/http/item-changes.test.ts` |
| `pnpm test:e2e` | the browser tests on their own stack ([references/browser-tests.md](references/browser-tests.md)) |
| `pnpm test:all` | `test:fast`, the API's tests with storage and the browser tests with their ceilings; CI runs it on merge |
| `pnpm test` | `-r test` across packages |
| `test:contract` | the live tier, in neither `test:fast` nor `test:all`, which stay free of anything that costs money or reaches a third party ([references/third-parties.md](references/third-parties.md)) |

Each kind has its own runner command (`test:unit`, `test:integration`, `test:system`, `test:f-unit`, `test:f-service`, `test:e2e`, `test:contract`) where it exists: `apps/api` has `test:unit`, `test:integration` and `test:contract`; each connector has `test:unit`, plus `test:contract` where it has a live tier; `packages/shared` and `apps/web` have `test:unit`/`test:f-unit` only. Vitest runs everything below the browser, Playwright runs the browser tests (`playwright.config.ts` at the root), Gradle runs the widget.

## Budget

- **The fast tests complete in under 5 minutes locally, those with nothing real in seconds.** A hard gate, because the definition of done runs them in full on every change. Exceeding it makes restoring it priority work (push tests down, delete redundant ones, parallelize), never resolved by skipping runs.
- **Keep tests across services and browser tests few and thin.** Before adding one, ask what it proves that nothing below can, and whether an assertion in a test that already reaches that state would do.
- **A browser test takes at most 15 seconds on CI, and each area has a ceiling on its tests.** Where one passes it, cut it back to the normal way the feature is used. Limits, shard budget and how they are measured: [references/browser-tests.md](references/browser-tests.md).

## Flakiness

A test that passes and fails without a code change is a bug in the suite.

- **Never retry-to-green.** It masks either a real intermittent bug or a broken test, and both must be diagnosed, not laundered.
- **Never weaken an assertion** to fix it: no removed checks, widened tolerances or sleeps.
- **Fix it at once or quarantine it**, out of the gating run and tracked as an open bug with an owner. A test that stays quarantined is deleted, so a suite holds only tests whose failures mean something.

The cause found every time so far is a browser test acting on what the app has drawn rather than on what it has kept; [references/browser-tests.md](references/browser-tests.md) has the answers and how to reproduce the class.

## Reviewing tests

Reject: tests of the wrong kind; coverage duplicated upward; a new test where an assertion in an existing one would do; a second browser test for a feature that does not say what only a real browser shows; tests with nothing real that use real dependencies or assert on choreographed calls; backend tests with storage that use horizontal dependencies; a test with storage or its own backend calling an internal function instead of entering through the real interface; a feature with no test of what a person sees; an outer describe that is not a feature area; a describe or table label carrying a word the Glossary does not have (run the grep above), or one so circular it restates itself; a surviving todo; a test that still passes once the behaviour it covers is taken back out; a behaviour stated as what a function returns where the wiring is what could be wrong; a "done" claim not backed by the definition of done.

**Make a violation impossible rather than catch it in review.** Built today:

- `eslint.config.mjs`, run by CI's `Lint` job and `pnpm lint`, fails a filesystem, network or database import under a `tests/unit/` folder, a focused test (`it.only`, `test.describe.only`) in any test file, and a component formatting a date itself rather than through `apps/web/src/dateFormat.ts`. The API client is not banned, since what screen tests import from it reaches no network. A misplaced dependency is a red check: move the test up a kind, never widen the glob.
- `pnpm test:scripts` holds the clock rule, the outside-services list and the browser-test conventions; CI's `E2E (F3)` shards hold the per-area ceilings and the shard budget.
- `CLAUDE.md` requires following this skill before writing or changing a test, and documents the one-command start, because "the application was started" is only enforceable while starting it is trivial.
