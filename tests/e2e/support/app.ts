import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  expect,
  test as base,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';
// The one number the walk shares with the app: how long a finger has to rest
// before the row is picked out. Read rather than repeated, so a change to the
// gesture cannot leave the walk holding for the old length and passing anyway.
import { HOLD_MS } from '../../../apps/web/src/hold';
import { setAsideFixture } from '../../../scripts/lib/playwright-set-aside.mjs';
import { giveAWorkspace, holdWorkspacesToPutBack, putBackWorkspaces, recordWorkspace } from './arrange';
import { signInProjectOf } from './projects';

/**
 * Shared arrangement for the F3 walks. Not a page-object layer — F3 is
 * deliberately thin ("What each level is for", .claude/skills/testing/SKILL.md) and
 * an abstraction over four locators would hide the thing the tests exist to
 * prove.
 *
 * Every run starts from the same place: scripts/e2e-stack.mjs stamps out a
 * fresh register before the stack comes up, and each account's own store is
 * created empty by the first request that opens it. Neither is the storage
 * `pnpm dev` uses. So a run cannot be affected by what was clicked yesterday,
 * and cannot leave anything in the storage being developed against.
 *
 * Every walk begins by signing in, because nothing but the logon page works
 * until you have. The run signs in once per seeded person per project, ahead of
 * the walks (`support/sign-in.setup.ts`), and `signIn` loads that session into
 * the walk's own browser context and opens the app: signing in through the
 * issuer costs seconds, and a walk about anything else has no use for them.
 * **A walk that signs out ends the shared session for every walk after it**, so
 * such a walk signs in through Google itself (`signInThroughGoogle`).
 *
 * **Signing in leaves the application and comes back**, which is the real code
 * flow: the browser is sent to an issuer, chooses a Google account there, and
 * returns with something the Worker checks. The issuer is ours - a stub the
 * stack starts (scripts/lib/stub-issuer.mjs) - because no test run can reach
 * Google, and pointing at it is one line of configuration rather than a way
 * into the application that only tests are supposed to know about.
 *
 * What that does NOT give is isolation *within* a run. All the specs, under
 * both projects, share one stack and one database, so an item captured by the
 * first spec is still there when the second runs. There is no per-test reset
 * to be had cheaply: the only reliable one is restarting the stack, at about
 * nine seconds each. So the rule stands, for a smaller reason than before —
 * EVERY TEST CREATES WHAT IT NEEDS, NAMES IT UNIQUELY, AND ASSERTS ONLY ON
 * THAT. A count ("the inbox has three items") depends on which specs ran
 * first, and would break the day one is added.
 *
 * The way out now exists but is not taken: making a workspace is a capability
 * as of "Create a workspace from a settings page" (issue 30), and a spec that
 * makes its own would get real per-test isolation for free. It costs a
 * workspace and a page load per spec, so it stays available rather than
 * mandatory - and unique titles remain the rule for everything that does not
 * take it.
 */

/**
 * Once the stack is known to be gone, the note saying so.
 *
 * **A file, not a variable, and that is the whole of why this works.**
 * Playwright throws its worker process away and starts a fresh one after every
 * failed test, so module state does not outlive the walk that discovered
 * anything: the first version of this held a `let`, detected the dead stack
 * thirty-four times in one run, and skipped two. The output directory is
 * emptied at the start of each run, so the note cannot be left over from the
 * last one either.
 */
const NOTE = '.the-stack-went-away';

const noteIn = (info: TestInfo) => join(info.project.outputDir, NOTE);

/**
 * Every walk runs under this, which is why the specs import `test` from here
 * rather than from `@playwright/test` — **a new spec that imports it from
 * Playwright directly opts out of this silently**, the same trap as naming a
 * spec `.spec.ts` and having the explorer not count it.
 *
 * What it is for: when the test stack dies mid-run, everything after it fails
 * on a symptom of its own — a connection refused here, an element not found
 * there — and reads like a dozen unrelated bugs. Two E2E jobs died that way on
 * 3 September 2026 (wrangler quitting on a transient it should have survived,
 * cloudflare/workers-sdk#15317) and cost an artifact download and a log read
 * each to tell apart from real breakage.
 *
 * **That one transient is patched out now** (pnpm-workspace.yaml), and this
 * stays: the six runs of 5 September 2026 that pinned it down lost Vite three
 * times to the same contention, so a half of the stack going away happens for
 * more than one reason.
 *
 * **It never turns a red run green.** The stack going away is a failure worth
 * seeing — it may be the application that has become unstable — so the walk
 * that discovers it still fails, and skipping only begins afterwards. That
 * ordering is what makes a green run impossible here: nothing is skipped until
 * something has already failed.
 */
export const test = base.extend<{ againstALiveStack: void; workspacesPutBack: void; setAside: void }>({
  // Skips a walk on the set-aside list (tests/set-aside.jsonl) before anything below opens a page: first, so a listed walk never signs in.
  setAside: setAsideFixture,
  // Puts back every workspace the walk made (`recordWorkspace`), passed or
  // failed: a shard runs both projects' walks on one stack, and a workspace
  // left behind changes what every later walk sees. Auto, so it is set up
  // before `page` and torn down after it closes, leaving the failure's
  // evidence as the walk left it; `page` hands over each sign-in first.
  workspacesPutBack: [
    async ({ baseURL }, use) => {
      await use();
      await putBackWorkspaces(baseURL!);
    },
    { auto: true },
  ],
  page: async ({ page, isMobile }, use) => {
    if (isMobile) await openACardWhenTheWalkWaitsOnAPanel(page);
    await use(page);
    await holdWorkspacesToPutBack();
  },
  againstALiveStack: [
    async ({ request }, use, testInfo) => {
      const note = noteIn(testInfo);
      // Not "is the stack up?" before every walk: that is a request per walk to
      // answer a question whose answer is yes all but once in a suite's life.
      // The cheap version asks only once something has already gone wrong.
      if (existsSync(note)) test.skip(true, readFileSync(note, 'utf8'));

      await use();

      if (testInfo.status === testInfo.expectedStatus || existsSync(note)) return;
      if (await answering(request)) return;

      const gone =
        'the test stack exited during this run, so this walk was not run against a live server ' +
        '— read the [test api] and [test web] output above for why it went';
      mkdirSync(dirname(note), { recursive: true });
      writeFileSync(note, gone);
      // Printed as well as written, because the reason a walk was skipped never
      // reaches the terminal and this is the one line that explains the rest of
      // the run. Once, by the walk that found out.
      console.error(`\n${gone}\n`);
      testInfo.annotations.push({ type: 'stack', description: gone });
    },
    { auto: true },
  ],
});

/**
 * **A phone's Dashboard is Panel cards, and a Panel is opened to see its Items**
 * ("Phone shell: Panel cards that open a Panel full screen", issue 2329). Most
 * walks are about an Item and meet the Dashboard on the way to it, so on a
 * phone a walk that waits on something while the cards are on screen has a card
 * opened for it, as the person it stands in for would tap one: the Panel the walk
 * last named with `showPanel`, else the first. Playwright runs the handler before
 * the check that was about to fail, and only where the cards are drawn; a walk
 * about the cards themselves turns this off with `seeingTheCards`.
 */
const firstCards = new WeakMap<Page, Locator>();
const panelsShown = new WeakMap<Page, string>();
async function openACardWhenTheWalkWaitsOnAPanel(page: Page): Promise<void> {
  const first = page.locator('[data-phone-list] [data-phone-panel]').first();
  firstCards.set(page, first);
  await page.addLocatorHandler(first, async () => {
    // In the page: a locator press would be answered by this same handler again.
    await page.evaluate((wanted) => {
      const cards = [...document.querySelectorAll<HTMLElement>('[data-phone-panel]')];
      (cards.find((card) => card.dataset.phonePanel === wanted) ?? cards[0])?.click();
    }, panelsShown.get(page) ?? null);
  });
}

/** Leaves the cards alone for the rest of the walk, which is about them. */
export async function seeingTheCards(page: Page): Promise<void> {
  const first = firstCards.get(page);
  if (first) await page.removeLocatorHandler(first);
  firstCards.delete(page);
}

/** Puts the cards on screen and leaves them alone: back out of an open Panel, and no card opened for the walk after. */
export async function showTheCards(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  await seeingTheCards(page);
  const nav = page.locator('[data-phone-panel-nav]');
  if (await nav.isVisible()) await nav.getByRole('button').first().click();
  await expect(page.locator('[data-phone-list]')).toBeVisible();
}

/** The button that adds a Panel to the open Dashboard: on the bar at a desk, the last card of the list on a phone. */
export function addPanelButton(page: Page, isMobile: boolean): Locator {
  return page.getByRole('button', { name: isMobile ? '+ Add a Panel' : 'Add Panel', exact: true });
}

/**
 * Shows one Panel's Items. A desk draws every Panel, so there is nothing to do;
 * a phone opens the Panel from its card, or steps to it from the Panel open, or
 * goes back to the cards first where it is not next to it.
 */
export async function showPanel(page: Page, name: string | RegExp, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  if (typeof name === 'string') panelsShown.set(page, name);
  // Under a window the Panel cannot be steered to, and is what the window was opened on.
  if (await page.locator('[role="dialog"]').count()) return;
  const region = typeof name === 'string' ? page.getByRole('region', { name, exact: true }) : page.getByRole('region', { name });
  const wanted = typeof name === 'string' ? { exact: name } : { source: name.source, flags: name.flags };
  // Pressed again until the Panel shows, since just after a Workspace switch its
  // snapshot may still be on its way and the card not drawn yet.
  await expect(async () => {
    if (await region.isVisible()) return;
    // In the page, so the press is not a locator action that the first card's handler would answer first.
    await page.evaluate((panel) => {
      const named = (text: string) => ('exact' in panel ? text === panel.exact : new RegExp(panel.source, panel.flags).test(text));
      const card = [...document.querySelectorAll<HTMLElement>('[data-phone-panel]')].find((one) => named(one.dataset.phonePanel ?? ''));
      if (card) return card.click();
      const buttons = [...(document.querySelector('[data-phone-panel-nav]')?.querySelectorAll('button') ?? [])];
      const step = buttons.slice(1).find((one) => named((one.textContent ?? '').replace(/[‹›]/g, '').trim()));
      (step ?? buttons[0])?.click();
    }, wanted);
    await region.waitFor({ state: 'visible', timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

/**
 * Whether the stack still answers. Anything but a plain yes counts as gone —
 * a refused connection throws, and a Worker answering something other than 200
 * is not a stack a walk can be run against either.
 *
 * Asked twice before it is believed. The contention that makes the Worker die
 * in the first place is the same contention that makes a request slow: on the
 * jobs this was written for, ordinary calls were taking over a second and a
 * half. One slow answer here would declare a live stack dead, skip the rest of
 * the run, and print a sentence that is not true — which is worse than the
 * confusion it exists to remove. A stack that has really gone refuses the
 * connection at once, so the second ask costs nothing in the case that matters.
 */
async function answering(request: APIRequestContext): Promise<boolean> {
  for (let ask = 0; ask < 2; ask += 1) {
    try {
      if ((await request.get('/health', { timeout: 5_000 })).ok()) return true;
    } catch {
      // Refused, or too slow to be worth waiting for. Ask once more.
    }
    if (ask === 0) await new Promise((wait) => setTimeout(wait, 1_000));
  }
  return false;
}

export { expect };

/**
 * Save on an open Item form. A phone's page stays open at Close, holding what it saved, so Close leaves it as Save
 * closes a desk's form.
 */
export async function saveTheItem(page: Page, isMobile: boolean): Promise<void> {
  const form = page.getByRole('dialog');
  if (!isMobile) {
    await press(form.getByRole('button', { name: 'Save' }), isMobile);
    return;
  }
  // A phone's page draws Save once something has changed, and keeps the page open after it.
  const save = form.getByRole('button', { name: 'Save' });
  if (await save.isVisible()) await press(save, isMobile);
  await press(form.getByRole('button', { name: 'Close' }), isMobile);
}

/**
 * Leaves an open Item form without saving: Cancel at a desk. A page (a phone's) puts every change back with Cancel, and
 * is left with Close - which is all there is to press where nothing had changed.
 */
export async function leaveTheItem(page: Page, isMobile: boolean): Promise<void> {
  const form = page.getByRole('dialog');
  // A page - a phone's, or a desk narrowed below the phone line - offers Cancel once something changed and Close until then.
  const onAPage = (await form.getAttribute('data-item-page')) !== null;
  if (!onAPage) {
    await press(form.getByRole('button', { name: 'Cancel' }), isMobile);
    return;
  }
  // On one of the tabs kept under ⋯, the way out is back to the Item first.
  const back = form.getByRole('button', { name: '‹ Item' });
  if (await back.isVisible()) await press(back, isMobile);
  const cancel = form.getByRole('button', { name: 'Cancel' });
  if (await cancel.isVisible()) await press(cancel, isMobile);
  await press(form.getByRole('button', { name: 'Close' }), isMobile);
}

/**
 * An open Item form's status, set through what its device draws: a chip and its
 * picker on a phone's page, the box at a desk. Held until Save either way.
 * Waiting is no status: `askFormToWait` opens the question of how long, which
 * the walk answers.
 */
export async function setFormStatus(
  page: Page,
  status: 'to_do' | 'in_progress' | 'done',
  isMobile: boolean,
): Promise<void> {
  const form = page.getByRole('dialog');
  if (!isMobile) {
    await form.getByTitle('Status').click();
    await page.getByRole('menuitemradio', { name: { to_do: 'To do', in_progress: 'In progress', done: 'Done' }[status], exact: true }).click();
    return;
  }
  const name = { to_do: 'To do', in_progress: 'In progress', done: 'Done' }[status];
  // The Status chip leads the phone's row of chips (issue 1068 took Type off it).
  await press(form.getByRole('group', { name: 'Fields' }).getByRole('button').nth(0), isMobile);
  await press(page.getByRole('menuitemradio', { name, exact: true }), isMobile);
}

/** An open Item form's *Wait for reply…* chip on its fields line, which opens the question of how long (waiting is no status, issue 1953). */
export async function askFormToWait(page: Page, isMobile: boolean): Promise<void> {
  const form = page.getByRole('dialog');
  // A phone's chips keep it behind More….
  if (isMobile) await press(form.getByRole('group', { name: 'Fields' }).getByRole('button', { name: 'More…' }), isMobile);
  await press(form.getByRole('group', { name: 'Fields' }).getByRole('button', { name: 'Wait for reply…' }), isMobile);
}

/** An open Item form's due date (`YYYY-MM-DD`), through the box at a desk and the Due chip's date picker on a phone. */
export async function setFormDueDate(page: Page, day: string, isMobile: boolean): Promise<void> {
  if (!isMobile) {
    await page.getByRole('dialog').getByLabel('Due date', { exact: true }).fill(day);
    return;
  }
  await press(page.getByRole('dialog').getByRole('button', { name: /^Due/ }), isMobile);
  await page.getByLabel('Pick a date').fill(day);
}

/**
 * Presses a control the way the device under test would. This is not a
 * nicety: Playwright's `click()` dispatches mouse events even on a project
 * with `hasTouch`, so a suite that only clicks proves nothing about touch
 * however many phone projects it runs under, and a control reachable only by
 * mouse would pass everywhere. `tap()` dispatches the real touchstart and
 * touchend, and refuses to run without `hasTouch` — hence the gate rather
 * than using it everywhere.
 */
export async function press(locator: Locator, isMobile: boolean): Promise<void> {
  if (isMobile) await locator.tap();
  else await locator.click();
}

/** A phone's Item page keeps all but four chips behind More…; a desk's line has no such button. */
export async function showAllTheChips(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  const form = page.getByRole('dialog');
  // Once the chips are drawn the button is there, or has been pressed already.
  await expect(form.getByRole('group', { name: 'Fields' })).toBeVisible();
  const more = form.getByRole('button', { name: 'More…' });
  if ((await more.count()) > 0) await press(more, isMobile);
}

/**
 * Switch an Item form to one of its tabs (Attachments, Details, Relations,
 * Suggestions): a desk shows them as tabs, a phone's page keeps them under ⋯.
 */
export async function openItemTab(form: Locator, name: string | RegExp, isMobile: boolean): Promise<void> {
  if (!isMobile) {
    await press(form.getByRole('tab', { name }), isMobile);
    return;
  }
  await press(form.getByRole('button', { name: 'More', exact: true }), isMobile);
  await press(form.page().getByRole('menuitem', { name }), isMobile);
}

/** Back to the Item tab: a desk's tab, a phone's ‹ Item. */
export async function backToTheItem(form: Locator, isMobile: boolean): Promise<void> {
  await press(isMobile ? form.getByRole('button', { name: '‹ Item' }) : form.getByRole('tab', { name: 'Item' }), isMobile);
}

/** A title no other run — or branch — will have produced. */
export function uniqueTitle(label: string): string {
  return `${label} ${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * A person nobody has added yet: a name and the address they will sign in with.
 *
 * **The register is not rebuilt between the two projects.** The stack rebuilds
 * its storage once per run and then serves `desktop` and `phone` from it, so a
 * walk that *adds* somebody meets its own leftovers on the second project - the
 * row already there, already signed in. `uniqueTitle` is the same answer for
 * item titles; this is it for people, whose address the register keeps unique.
 */
export function somebodyNew(label: string): { name: string; address: string } {
  const tag = crypto.randomUUID().slice(0, 8);
  return { name: `${label} ${tag}`, address: `${label.toLowerCase()}.${tag}@example.com` };
}

/**
 * The two people the register is seeded with (apps/api/seed.sql). Each owns an
 * account of their own, and they share nothing.
 */
/**
 * The workspace an account starts with (apps/api/src/accounts/changes.ts). The
 * one workspace a walk can name without making it first, and no walk deletes
 * it: every spec in a run shares one database, so taking it would take the
 * other specs' workspace with it.
 */
export const STARTING_WORKSPACE = 'Workspace 1';

export const MICHAEL = 'Michael';
export const ADA = 'Ada';

/** The cookies a sign-in left in the browser, which is all of it: the session is a cookie and nothing else. */
export type SavedSignIn = { cookies: Parameters<BrowserContext['addCookies']>[0] };

/**
 * Where the session of `name` is saved for the walks project `walks`.
 *
 * **Under the project's output directory**, which Playwright empties at the
 * start of every run: a session left by an earlier run cannot be loaded by this
 * one. **Keyed by project** so that the two devices never read each other's.
 */
export function signedInStateFile(info: TestInfo, walks: string, name: string): string {
  return join(info.project.outputDir, 'signed-in', `${walks} ${name}.json`);
}

/**
 * Signs in as a seeded person by loading the session the run made for them.
 *
 * Used as arrangement by every walk about something else. **It does not sign
 * out, and a walk that does has ended this session for the walks after it**:
 * such a walk signs in through Google itself (`signInThroughGoogle`). A walk
 * about signing in asserts its way through those steps rather than calling
 * this, because a helper that both arranges and asserts is a helper that can
 * make its own test vacuous.
 *
 * **A session the Worker refuses is a failure here**, not a walk that starts
 * signed out: the wait for the landing times out at the logon page.
 */
export async function signIn(page: Page, name: string, isMobile: boolean): Promise<void> {
  const info = test.info();
  const file = signedInStateFile(info, info.project.name, name);
  if (!existsSync(file)) {
    throw new Error(
      `no saved sign-in of ${name} at ${file}: the setup project "${signInProjectOf(info.project.name)}" writes it before the walks, so run the walks with it`,
    );
  }
  const { cookies } = JSON.parse(readFileSync(file, 'utf8')) as SavedSignIn;
  await page.context().addCookies(cookies);
  await page.goto('/');
  await waitForFirstScreen(page);
  await pastCapture(page, isMobile);
}

/**
 * Signs in through the issuer as a seeded person and goes on into the app: for a
 * walk that signs out or otherwise ends the session, which must not end the one
 * every other walk loads.
 */
export async function signInThroughGoogle(page: Page, name: string, isMobile: boolean): Promise<void> {
  await signInToFirstScreen(page, name, isMobile);
  await pastCapture(page, isMobile);
}

/**
 * The dashboard, from wherever a bare `/` opened.
 *
 * **Shared by every way into the app, not only `signIn`.** Continuing as a
 * guest can land here too, and the caller is expected to have already waited
 * for one of the two landings, the way `signInToFirstScreen` does for this one.
 */
export async function pastCapture(page: Page, isMobile: boolean): Promise<void> {
  // A phone's bare `/` opens Capture ("Open Cockpit on the Capture page on a
  // phone", issue 644), which is no dashboard: at a desk press the first
  // workspace's tab, on a phone Dashboard in the bottom bar.
  if (await captureBox(page).isVisible()) {
    await press(isMobile ? phoneBar(page).getByRole('link', { name: /Dashboard/ }) : page.locator('nav[aria-label="Workspaces"] a').first(), isMobile);
  }
  await expect(dashboardBar(page)).toBeVisible();
}

/**
 * The sign-in, stopping at whichever screen it lands on, for a walk whose
 * subject is what a new account is shown. Everything else wants `signIn`, which
 * goes on into the app.
 *
 * **It waits for one of the two landings before answering.** Pressing the
 * account and returning leaves the caller on the issuer, mid-redirect, and
 * whatever it asserts next is asked of a page the app has not drawn - which is
 * a walk that fails saying it could not find a heading rather than that it
 * never arrived.
 */
export async function signInToFirstScreen(
  page: Page,
  name: string,
  isMobile: boolean,
): Promise<void> {
  await page.goto('/signin');
  await press(page.getByRole('link', { name: 'Continue with Google' }), isMobile);
  await press(page.getByRole('link', { name: addressOf(name), exact: true }), isMobile);
  await waitForFirstScreen(page);
}

/**
 * Waits for one of the two landings, the dashboard or Capture. `or` is one wait
 * with one timeout, where two raced against each other would settle on the
 * first to *time out* as readily as on the first to appear.
 */
async function waitForFirstScreen(page: Page): Promise<void> {
  await dashboardBar(page).or(captureBox(page)).first().waitFor({ state: 'visible' });
}

/**
 * The same journey for somebody the seed does not hold - a person added while
 * the walk was running ("Add a user on the admin page, so a second person no
 * longer needs SQL", issue 231).
 *
 * The issuer offers the seeded addresses as links and any other in a box, which
 * is what this types into: the address is the walk's own, since it just typed it
 * into the page that added them.
 *
 * **It arranges and does not assert**, unlike `signIn` above: whether somebody
 * added a moment ago can actually get in is the claim its walk is making, so
 * waiting for the app here would make that walk prove itself.
 *
 * `name` is what Google calls them, typed into the issuer's own box; left out,
 * the issuer derives one from the address.
 */
export async function signInWith(
  page: Page,
  address: string,
  isMobile: boolean,
  name?: string,
): Promise<void> {
  await page.goto('/signin');
  await press(page.getByRole('link', { name: 'Continue with Google' }), isMobile);
  await page.getByPlaceholder('somebody@example.com').fill(address);
  if (name !== undefined) await page.getByPlaceholder('Their name at Google').fill(name);
  await press(page.getByRole('button', { name: 'Continue' }), isMobile);
}

/**
 * The Google account each of the seeded people signs in with, as seed.sql gives
 * it to them.
 *
 * The walks are written in names because that is what a person and the rest of
 * the application deal in; the issuer only knows addresses, and this is the one
 * place the two meet.
 */
export function addressOf(name: string): string {
  const address = { [MICHAEL]: 'michael@example.com', [ADA]: 'ada@example.com' }[name];
  if (!address) throw new Error(`no Google account is seeded for ${name}`);
  return address;
}

/**
 * Signs in as the first person and lands in their first workspace: "/" redirects
 * there and, inside it, to the view that workspace was last on (router.tsx).
 * Waits for the bar of dashboards, which is what says a workspace is open and
 * usable.
 */
export async function openFirstWorkspace(page: Page, isMobile: boolean): Promise<void> {
  await signIn(page, MICHAEL, isMobile);
}

/**
 * Deletes a workspace from the window it is managed in, answering the question
 * it asks.
 *
 * Arrangement, not assertion: the walk about *deleting* one asserts its way
 * through these same steps rather than calling this, because a helper that both
 * arranges and asserts is a helper that can make its own test vacuous.
 *
 * It exists because a spec that leaves workspaces behind changes the settings
 * page for every spec after it, in this run and in the other project - the run
 * shares one database. What that used to break was the box for making a
 * workspace: the four the ordering walks left behind pushed it off the bottom
 * of a 480px screen and failed the walk that says it is reachable there. That
 * particular one is gone - the box is above the list now, so where it sits no
 * longer depends on how long the list is - but the ordering walks still put
 * their workspaces back, because what they drag is the last two rows and every
 * row left behind pushes those two further down the page. A spec that makes
 * workspaces it does not need afterwards puts them back.
 */
export async function deleteWorkspace(page: Page, name: string, isMobile: boolean): Promise<void> {
  await chooseWorkspaceAction(page, name, 'Delete', isMobile);
  await press(page.getByRole('button', { name: `Yes, delete ${name}` }), isMobile);
  if (isMobile) await expect.poll(() => workspaceIsListed(page, name, true)).toBe(false);
  else await expect(workspaceTab(page, name)).toHaveCount(0);
}

/**
 * Opens Settings from the profile menu on one of its sections, and returns the
 * window. A desk's: a phone has no Settings, by decision, so a walk that needs
 * it skips below `sm` or reaches the same thing another way.
 *
 * Connections starts on the workspace that is open.
 */
export async function openSettings(
  page: Page,
  section: 'Connections' | 'MCP connections',
  isMobile: boolean,
): Promise<Locator> {
  await press(page.getByRole('button', { name: 'Profile' }), isMobile);
  await press(page.getByRole('menuitem', { name: 'Settings…', exact: true }), isMobile);
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await press(settings.getByRole('button', { name: section, exact: true }), isMobile);
  await expect(settings.getByRole('heading', { name: section, exact: true })).toBeVisible();
  return settings;
}

/** Shuts Settings from its own control, which hands the focus back to the profile. */
export async function closeSettings(page: Page, isMobile: boolean): Promise<void> {
  await press(page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close', exact: true }), isMobile);
  await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
}

/**
 * One workspace's tab in the header, and all of them left to right - which is
 * the order the reordering is about ("Reorder workspaces", issue 31), and now
 * also what a workspace is changed on.
 *
 * **By selector rather than by role**, which is not a style choice. A form or
 * a delete question is a modal, so while one is open the browser hides
 * everything behind it from assistive technology and a role query finds
 * nothing in the header at all - correctly, and not at all the same as the
 * tab having gone. These walks are about what is on the screen, and the tabs
 * are on it, behind a dimmed overlay; `toHaveCount(0)` written as a role query
 * would have passed for the wrong reason.
 */
export function workspaceTab(page: Page, name: string): Locator {
  return page.locator('nav[aria-label="Workspaces"] a').filter({ hasText: name });
}

/**
 * The tab of the workspace you are in, which carries a small caret. Pressing
 * it opens that workspace's menu (Edit…, Delete, Add Dashboard…, New
 * Workspace…), the way in a finger has as much as a pointer.
 */
export function currentWorkspaceTab(page: Page): Locator {
  return page.locator('nav[aria-label="Workspaces"] a').filter({ has: page.getByTestId('caret') });
}

/**
 * Makes a dashboard in the workspace you are in, from *Add Dashboard…* on that
 * workspace's menu, and waits for its question. The walk about the question
 * itself asserts its way through it rather than calling this.
 */
export async function openAddDashboard(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) {
    await (await openDashboardsSheet(page)).getByRole('button', { name: /New Dashboard/ }).click();
    return;
  }
  await chooseTabAction(page, currentWorkspaceTab(page), 'Add Dashboard…', isMobile);
}

export async function workspaceTabs(page: Page, isMobile = false): Promise<string[]> {
  if (!isMobile) return page.locator('nav[aria-label="Workspaces"] a').allTextContents();
  // A phone lists its Workspaces as the chips of the Dashboards sheet, then closes it again.
  const sheet = await openDashboardsSheet(page);
  const names = await sheet.getByRole('tab').allTextContents();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();
  return names;
}

/**
 * Switches workspace, and waits until the new one is really the one on screen.
 * **Every walk that changes workspace goes through here**, because pressing the
 * tab and carrying on is a race the fast machine always wins and CI does not.
 *
 * The old workspace stays fully on screen while the router works, so the
 * controls a walk reaches for next - the capture box, the button that adds a
 * dashboard - are the ones belonging to the workspace being left, and act on
 * it. A note settled into the workspace it was captured in ("Stop the browser
 * suite dying mid-run", pull request 184), and a thought was captured into
 * `ws-work` from a screen showing a workspace made seconds earlier, failing
 * the account-boundary walk in CI on a tree that passed everywhere else (pull
 * request 193, commit deed81d). `scripts/lib/e2e-conventions.mjs` is what
 * keeps the next walk from pressing the tab itself.
 *
 * **Shut any management window first.** The tabs are located by selector
 * rather than by role, deliberately (`workspaceTab`), so they are still found
 * behind a modal - where the overlay covers them, and pressing one times out
 * on pointer interception rather than saying the window is in the way.
 *
 * **It waits for the address to get deeper, not to change.** A tab's own
 * address is `/w/<id>`, and the router puts that in the bar before it does any
 * of the work - the run this was written for had `/w/ws-atlas` up a twentieth
 * of a second before the bad press. `/w/<id>` then redirects to the view the
 * workspace was last on, from a `beforeLoad` that awaits the workspace and its
 * dashboards (router.tsx), so a *deeper* address is the page saying it holds
 * this workspace's snapshot - which is the same snapshot the Inbox is drawn
 * from.
 */
export async function switchTo(page: Page, name: string, isMobile: boolean): Promise<void> {
  if (isMobile) {
    // A phone has no Workspace tabs: its Dashboards sheet has a chip for each. Clicked, not tapped, so a narrow window on the desk project can use it too.
    const sheet = await openDashboardsSheet(page);
    await sheet.getByRole('tab', { name, exact: true }).click();
    await expect(sheet.getByRole('heading', { name: new RegExp(`^Dashboards in ${name}$`, 'i') })).toBeVisible();
    const first = sheet.getByRole('link').first();
    await expect(first).toBeVisible();
    const workspace = (await first.getAttribute('href'))?.match(/^\/w\/[^/]+/)?.[0];
    if (!workspace) throw new Error(`the sheet lists no Dashboard of ${name} to open`);
    if (new URL(page.url()).pathname.startsWith(`${workspace}/`)) {
      await sheet.getByRole('button', { name: 'Close' }).click();
      await expect(sheet).toBeHidden();
      return;
    }
    await first.click();
    await page.waitForURL((url) => url.pathname.startsWith(`${workspace}/`));
    return;
  }
  const tab = workspaceTab(page, name);
  const workspace = await tab.getAttribute('href');
  if (!workspace) throw new Error(`the tab for ${name} has no address to wait for`);
  // Already there, which a walk cannot always know: making a workspace opens
  // it. Pressing the tab you are on opens that tab's menu rather than
  // switching ("Change a workspace or a dashboard on the tab it is", issue
  // 267), so a switch that is not one would leave a menu over the page.
  const where = new URL(page.url()).pathname;
  if (where === workspace || where.startsWith(`${workspace}/`)) return;
  await press(tab, isMobile);
  await page.waitForURL((url) => url.pathname.startsWith(`${workspace}/`));
}

/**
 * Drags one workspace tab onto another's place along the strip.
 *
 * Driven with the mouse, and only under the desktop project: Playwright's
 * touchscreen can tap and nothing else, so a finger drag cannot be expressed
 * here at all - and the app's drag is the pointer's anyway, with no other way
 * in from a finger or a keyboard.
 */
export async function dragTabOnto(page: Page, tab: string, onto: string): Promise<void> {
  await dragOnto(page, workspaceTab(page, tab), workspaceTab(page, onto), `${tab} onto ${onto}`);
}

/**
 * The same gesture on the bar below, where it moves a dashboard of the
 * workspace you are in ("Reorder a workspace's dashboards by dragging their
 * tabs", issue 503). Desktop only, for the reason `dragTabOnto` gives.
 */
export async function dragDashboardTabOnto(
  page: Page,
  tab: string,
  onto: string,
): Promise<void> {
  await dragOnto(page, dashboardTab(page, tab), dashboardTab(page, onto), `${tab} onto ${onto}`);
}

/** What both of those do, said once because a tab strip is a tab strip. */
async function dragOnto(page: Page, tab: Locator, onto: Locator, what: string): Promise<void> {
  // Scrolled to before they are measured, and that is not a nicety:
  // `boundingBox` reports a position without scrolling to it, so a tab outside
  // the strip's visible part is measured at a coordinate the mouse cannot be
  // moved to - and the drag then silently moves nothing while every assertion
  // after it is asked of a strip nothing touched. That is how the workspace
  // list's own drag walk once passed while dragging nothing at all.
  await tab.scrollIntoViewIfNeeded();
  await onto.scrollIntoViewIfNeeded();
  const from = await tab.boundingBox();
  const to = await onto.boundingBox();
  if (!from || !to) throw new Error(`cannot drag ${what}: one of them is not on screen`);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  // In steps, because a drag is a stream of moves: one jump would leave the
  // strip never having been told where the pointer went, and the first few
  // pixels are what tell a press from a drag at all.
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await page.mouse.up();
}


/**
 * The bar of views under the workspace tabs: the workspace's dashboards, and
 * the Inbox before them only on a screen too narrow to hold it beside them
 * ("Show the Inbox beside the dashboards instead of as a tab", issue 117).
 */
export function dashboardBar(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Dashboards' });
}

/**
 * The bar at the foot of every phone screen: Capture, Inbox, Dashboard, Find
 * ("Phone shell: the bottom bar, the Dashboards sheet and Find", issue 2328).
 * Where a phone moves between screens and Workspaces; a desk has none.
 */
export function phoneBar(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Phone' });
}

/** The phone's Dashboards sheet, which names a Dashboard to open and a Workspace to switch to. */
export function dashboardsSheet(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Dashboards' });
}

/**
 * Opens the Dashboards sheet from the header's name, first going to the
 * Dashboard where the screen is not one: the sheet is a Dashboard's.
 */
export async function openDashboardsSheet(page: Page): Promise<Locator> {
  const sheet = dashboardsSheet(page);
  if (await sheet.isVisible()) return sheet;
  const name = page.locator('header[data-shell-header] button[aria-haspopup="dialog"]');
  if (!(await name.isVisible())) await phoneBar(page).getByRole('link', { name: /Dashboard/ }).click();
  // From a Dashboard the bar's own Dashboard opens the sheet; from elsewhere it goes there first.
  if (!(await sheet.isVisible())) await name.click();
  await expect(sheet).toBeVisible();
  return sheet;
}

/** The Dashboard filter's bottom sheet, which is what a phone has in place of the bar. */
export function filterSheet(page: Page): Locator {
  return page.getByRole('dialog', { name: /^Filter/ });
}

/**
 * Closes the filter sheet from its *Done*, the last button of that name - on All
 * items the Status group has a *Done* of its own, earlier in the sheet.
 */
export async function closeTheFilterSheet(page: Page): Promise<void> {
  await filterSheet(page).getByRole('button', { name: 'Done', exact: true }).last().tap();
  await expect(filterSheet(page)).toHaveCount(0);
}

/**
 * One dashboard's tab in that bar, which is what it is renamed and deleted on.
 * By selector rather than by role for the reason `workspaceTab` gives: a form
 * or a question open over the workspace hides the bar behind it from assistive
 * technology, and these walks are about what is on the screen.
 */
export function dashboardTab(page: Page, name: string): Locator {
  return page.locator('nav[aria-label="Dashboards"] a').filter({ hasText: name });
}

/**
 * The bar's tabs in the order they are drawn, which is what a move changes.
 * On a screen too narrow for the Inbox beside them it holds the Inbox first,
 * so a walk reading this is reading what is on the screen rather than the
 * workspace's dashboards.
 */
export async function dashboardTabs(page: Page): Promise<string[]> {
  return page.locator('nav[aria-label="Dashboards"] a').allTextContents();
}

/**
 * Opens a dashboard, and does nothing where it is already the one on screen -
 * which is not a nicety: pressing the tab you are on opens that tab's menu
 * rather than switching ("Change a workspace or a dashboard on the tab it is",
 * issue 267), so a walk that pressed it anyway would carry on with a menu over
 * the page. On a phone the Inbox is a screen of its own, so coming back from it
 * really is a switch; on a wide screen the dashboard was never left.
 */
export async function openDashboard(page: Page, name: string, isMobile: boolean): Promise<void> {
  if (isMobile) {
    // A phone's bar holds the open Dashboard alone: another is chosen in the sheet.
    const open = dashboardBar(page).getByRole('link', { name });
    if ((await open.count()) > 0 && (await open.first().evaluate((el) => el.classList.contains('active')))) return;
    const sheet = await openDashboardsSheet(page);
    await sheet.getByRole('link', { name: new RegExp(`^${name}`) }).click();
    await expect(dashboardBar(page).getByRole('link', { name })).toHaveClass(/(^|\s)active(\s|$)/);
    return;
  }
  const tab = dashboardTab(page, name);
  // Asked of the element's own class list rather than of the attribute as a
  // string: the tab's classes include the variants that style the current one
  // (`[&.active]:…`), so "does the attribute contain active" is true of every
  // tab there is.
  if (await tab.evaluate((el) => el.classList.contains('active'))) return;
  await press(tab, isMobile);
  await expect(tab).toHaveClass(/(^|\s)active(\s|$)/);
}

/**
 * Opens the first workspace with its Inbox on screen, which is where capture
 * and triage happen.
 *
 * Two shapes, one Inbox ("Show the Inbox beside the dashboards instead of as a
 * tab", issue 117): on the 1280px project it is a column beside whatever the
 * workspace opened on, so it is already there; on the 480px one there is no
 * room for a column, so it is a tab in the bar and has to be switched to. The
 * projects are the two devices, so which one is running is what says which.
 */
export async function openInbox(page: Page, isMobile: boolean): Promise<void> {
  await openFirstWorkspace(page, isMobile);
  if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
  await expect(inbox(page)).toBeVisible();
}

/**
 * Opens the question that makes a workspace: *New Workspace…* on the menu of the workspace you are in at a desk, the
 * sheet's last chip on a phone.
 */
export async function openAddWorkspace(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) {
    await (await openDashboardsSheet(page)).getByRole('button', { name: '+ New Workspace' }).click();
    return;
  }
  await chooseTabAction(page, currentWorkspaceTab(page), 'New Workspace…', isMobile);
}

/**
 * Chooses what to do to a workspace from its menu: its tab's at a desk, and on a phone the ⋯ on its chip in the
 * Dashboards sheet ("Phone shell: the bottom bar, the Dashboards sheet and Find", issue 2328), which holds the same
 * entries. A phone's sheet closes when the entry opens a window; an entry that only switches something leaves it open.
 */
export async function chooseWorkspaceAction(
  page: Page,
  name: string,
  entry: string,
  isMobile: boolean,
): Promise<void> {
  if (!isMobile) {
    await chooseTabAction(page, workspaceTab(page, name), entry, isMobile);
    return;
  }
  const sheet = await openDashboardsSheet(page);
  await sheet.getByRole('tab', { name, exact: true }).click();
  await sheet.getByRole('button', { name: `Actions for ${name}` }).click();
  await page.getByRole('menuitem', { name: entry }).click();
  // An entry that only switches something leaves the sheet open over the screen it changed.
  if (/All items tab$/.test(entry)) await sheet.getByRole('button', { name: 'Close' }).click();
}

/** How many workspaces of this name are listed: tabs at a desk, chips in the Dashboards sheet on a phone. */
export async function workspaceCount(page: Page, name: string, isMobile: boolean): Promise<number> {
  if (!isMobile) return workspaceTab(page, name).count();
  return (await workspaceTabs(page, true)).filter((one) => one === name).length;
}

/** Whether a workspace is listed: its tab at a desk, its chip in the Dashboards sheet on a phone (which is left as it was). */
export async function workspaceIsListed(page: Page, name: string, isMobile: boolean): Promise<boolean> {
  if (!isMobile) return (await workspaceTab(page, name).count()) > 0;
  return (await workspaceTabs(page, true)).includes(name);
}

/**
 * Makes a workspace from the menu of the workspace you are in, and waits for its
 * tab. Arrangement for every walk that needs a workspace of its own; the walk
 * about *making* one asserts its own way through the question rather than
 * calling this, because a helper that both arranges and asserts is a helper
 * that can make its own test vacuous.
 */
export async function makeWorkspace(page: Page, name: string, isMobile: boolean): Promise<void> {
  if (isMobile) {
    // A phone has no Workspace menu to make one from, so the account is given it and the phone opens it.
    await giveAWorkspace(page, name);
    await page.reload();
    await switchTo(page, name, true);
    return;
  }
  await openAddWorkspace(page, isMobile);
  await page.getByLabel('Name of the new workspace').fill(name);
  await page.getByLabel('Name of the new workspace').press('Enter');
  await expect(workspaceTab(page, name)).toBeVisible();
  // By id, read off the tab's address, so a rename is still put back and another workspace of the same name is not.
  const href = await workspaceTab(page, name).first().getAttribute('href');
  const id = href?.match(/^\/w\/([^/?#]+)/)?.[1];
  expect(id, `the tab for ${name} has no workspace address`).toBeTruthy();
  recordWorkspace(page, id!);
}

/**
 * Chooses what to do to a workspace or a dashboard, on the tab it is ("Change
 * a workspace or a dashboard on the tab it is", issue 267).
 *
 * **One gesture per project, and each is the one that input really has.** A
 * mouse right-clicks. A finger cannot, so the phone project presses the tab it
 * is already on - which opens that tab's menu rather than switching to where
 * you already are, and is the way in a touchscreen has without a long press.
 * That is why this switches first on a phone: the walk asks for the menu of a
 * tab, and on a phone the way to a tab's menu goes through being on it.
 */
export async function chooseTabAction(
  page: Page,
  tab: Locator,
  entry: string,
  isMobile: boolean,
): Promise<void> {
  if (isMobile) {
    await tab.tap();
    // A tap on a tab you were not on switches to it, and the menu comes on the
    // next press; on the one you were already on the first press is the menu.
    // Waited for rather than counted straight away, which would race the menu
    // being drawn and tap a second time - closing the one just opened.
    const opened = await page
      .getByRole('menuitem', { name: entry })
      .waitFor({ state: 'visible', timeout: 2_000 })
      .then(() => true)
      .catch(() => false);
    if (!opened) await tab.tap();
  } else {
    await tab.click({ button: 'right' });
  }
  await press(page.getByRole('menuitem', { name: entry }), isMobile);
}

/**
 * Chooses what to do to one row of a list: its own menu, then the entry ("Ask
 * before deleting in a dialog, from the row's own menu", issue 116). The types
 * window offers its rows the same way, so every walk reaches them the same
 * way; a workspace, a dashboard and a panel open their own menu instead and
 * have `chooseTabAction` and `choosePanelAction`.
 *
 * This is also how a phone edits a row: the double-click that opens the same
 * form with a mouse is a gesture a touchscreen has already spent on zooming.
 */
export async function chooseRowAction(
  page: Page,
  row: string,
  entry: string,
  isMobile: boolean,
): Promise<void> {
  await press(page.getByRole('button', { name: `Actions for ${row}` }), isMobile);
  await press(page.getByRole('menuitem', { name: entry }), isMobile);
}

/**
 * Chooses what to do to a panel, from its own menu - the same menu a
 * workspace's or a dashboard's own tab opens (`chooseTabAction`), opened here
 * on the header itself rather than the header's own button, since a header
 * has no "already open" state a tap could repurpose the way a tab does, its
 * plain tap being spent on the drag gesture instead. A phone rests a finger
 * on the header and holds it instead, a real touch through CDP for
 * `holdRow`'s own reason: what has to be proved is that the gesture reaches
 * Radix's long-press detection as a `touch` pointer, which a synthetic
 * `contextmenu` event cannot say anything about - and would have said
 * nothing at all about the header's own drag handler once swallowing every
 * touch before Radix ever saw one (found in review; `PanelCard.tsx`'s
 * `onPointerDown` now excludes anything that is not a mouse for exactly this
 * reason).
 */
export async function choosePanelAction(
  page: Page,
  panelName: string,
  entry: string,
  isMobile: boolean,
): Promise<void> {
  // A phone's menu is on the Panel's own header, so the Panel is opened first.
  await showPanel(page, panelName, isMobile);
  const header = page.getByRole('region', { name: panelName }).locator('header');
  if (isMobile) {
    await holdPanelHeader(page, header);
  } else {
    await header.click({ button: 'right' });
  }
  // An entry that is a setting (*Card size: Wide*) is a checkbox entry, named the same way.
  await press(page.getByRole('menuitem', { name: entry }).or(page.getByRole('menuitemcheckbox', { name: entry })), isMobile);
}

/**
 * Opens a panel's Panel settings form from its menu and returns it, for the
 * walk to fill and save ("Change a Panel's name and settings in one Panel
 * settings form", issue 1206).
 */
export async function openPanelSettings(
  page: Page,
  panelName: string,
  isMobile: boolean,
  /** The tab to switch to, where it is not the first: the form opens on that every time. */
  tab?: string,
): Promise<Locator> {
  await choosePanelAction(page, panelName, 'Settings…', isMobile);
  const form = page.getByRole('dialog', { name: 'Panel settings' });
  await expect(form).toBeVisible();
  if (tab) {
    await press(form.getByRole('tab', { name: tab }), isMobile);
    await expect(form.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
  }
  return form;
}

/**
 * Rests a finger on a panel's header and holds it, the way a thumb opens its
 * menu on a phone ("A long press may open it as well, which is Radix's own
 * doing", `Menu.tsx`).
 *
 * `700` is Radix's own long-press timer (`@radix-ui/react-context-menu`'s
 * `ContextMenuTrigger`), not a number this repo owns or can import the way
 * `holdRow` imports `HOLD_MS` - a version bump could change it silently,
 * which this holds well past rather than guards against.
 */
async function holdPanelHeader(page: Page, header: Locator): Promise<void> {
  // Found in review: `boundingBox` reports a position without scrolling to
  // it, the same gotcha `dragTabOnto` documents - a header below the fold
  // would otherwise be held at a coordinate the finger cannot reach.
  await header.scrollIntoViewIfNeeded();
  const box = await header.boundingBox();
  if (!box) throw new Error('cannot hold the panel header: it is not on screen');
  const at = [
    { x: box.x + box.width / 2, y: box.y + box.height / 2, radiusX: 8, radiusY: 8, force: 1 },
  ];

  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
    await page.waitForTimeout(950);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await cdp.detach();
  }
}

/**
 * The colour the page is actually painted in, as the browser computed it - the
 * shell covers the viewport, so this is the ground behind the panels. Read from
 * the computed style rather than the inline one, because what is under test is
 * what a person sees rather than what the attribute says.
 */
export async function groundOf(page: Page): Promise<string> {
  return page.evaluate(() => {
    // The app shell is what the router mounts straight into #root.
    const shell = document.querySelector('#root > div');
    return shell ? getComputedStyle(shell).backgroundColor : '';
  });
}

/** The note box of Capture, whether it is drawn as a window or as the page. */
export function captureBox(page: Page): Locator {
  return page.getByLabel('What is on your mind?');
}

/**
 * The control that opens Capture, wherever the screen draws it: the header's
 * tab outside a workspace, the button above the Inbox at a desk (a square one
 * when the Inbox is folded), and the first link of the phone's bottom bar.
 * Never two of them at once.
 */
export function captureControl(page: Page): Locator {
  // By selector rather than role: a window open over the screen takes it out of the accessibility tree.
  return page
    .locator('header')
    .first()
    .locator('a', { hasText: /^Capture/ })
    .or(phoneBar(page).getByRole('link', { name: /Capture/ }))
    .or(page.locator('[data-shortcut-tip="capture"]'));
}

/**
 * Opens Capture: a window over the screen at a desk, the page on a phone
 * ("Capture over the screen you are on, and open it with C", issue 536). The
 * walk about `C` itself presses the key rather than calling this.
 */
export async function openCapture(page: Page, isMobile: boolean): Promise<void> {
  await press(captureControl(page), isMobile);
  await expect(captureBox(page)).toBeVisible();
}

/**
 * Leaves Capture the way its screen allows: Escape closes the window at a desk,
 * and Back leaves the page on a phone - which is what the tab pushed.
 */
export async function closeCapture(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) {
    await page.goBack();
  } else {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Capture', exact: true })).toBeHidden();
  }
  await expect(captureBox(page)).toBeHidden();
}

/**
 * The workspace's Inbox, holding everything still to deal with.
 *
 * **Two roles, because the Inbox is two things depending on the width.** Where
 * there is room it is a column beside the dashboards, which is complementary
 * content and says so; where there is not, it is the screen a tab opens, which
 * is a region of its own. Both are named by the same heading, so this asks for
 * the name and takes either role.
 */
export function inbox(page: Page): Locator {
  return page
    .getByRole('complementary', { name: 'Inbox' })
    .or(page.getByRole('region', { name: 'Inbox' }));
}

/** The row for one captured title, wherever it currently sits. */
export function itemRow(page: Page, title: string): Locator {
  return page.getByRole('listitem').filter({ hasText: title });
}

/** The line beside Capture's button saying what was just captured, with its Undo. */
export const capturedLine = (page: Page, note: string) =>
  page.getByRole('status').filter({ hasText: `Captured “${note}` });

/**
 * Captures a thought through the header's Capture tab, into the workspace you
 * are in, and waits until it is in the Inbox. **Not arrangement for a new
 * walk**: that goes through the commands API (`support/arrange.ts`), and a call
 * outside the Capture area is named by `scripts/lib/e2e-conventions.mjs`, which
 * lists the walks still to be rewritten. The capture walk itself asserts its
 * way through the same steps rather than calling this, because a helper that
 * both arranges and asserts is a helper that can make its own test vacuous.
 *
 * Leaves the screen you were on, Inbox screen included on a phone.
 */
export async function capture(page: Page, title: string, isMobile: boolean): Promise<void> {
  await openCapture(page, isMobile);
  await captureBox(page).fill(title);
  await captureBox(page).press('ControlOrMeta+Enter');
  // What the form says it just did, which is the only thing on screen that can
  // while the Inbox is behind a window or not drawn at all.
  await expect(capturedLine(page, title)).toBeVisible();
  await closeCapture(page, isMobile);
  await expect(itemRow(page, title)).toBeVisible();
}

/**
 * Fails if anything inside the Inbox column spills out of it sideways.
 *
 * A second check rather than a nicety: the column scrolls inside itself, so
 * something too wide for it scrolls *there* and the page stays exactly the
 * width it was - `expectNoSidewaysScroll` is structurally blind to it. That is
 * how the capture box pushed its own button out of the panel and was found by
 * looking rather than by running anything ("Show the Inbox beside the
 * dashboards instead of as a tab", issue 117).
 */
export async function expectNothingSpillsOutOfTheInbox(page: Page): Promise<void> {
  const column = await page.evaluate(() => {
    // Named by the heading up in the dashboard band rather than by a label of
    // its own ("Cockpit Shell Explorations", artboard 2c), so the column is the
    // only `aside` in the shell rather than the one wearing the name.
    const inbox = document.querySelector('main > aside');
    return inbox ? { scrollWidth: inbox.scrollWidth, clientWidth: inbox.clientWidth } : null;
  });
  expect(column, 'there is no Inbox column on this screen to measure').not.toBeNull();
  expect(
    column!.scrollWidth,
    `the Inbox spills out of its column: ${column!.scrollWidth}px of content in ${column!.clientWidth}px`,
  ).toBeLessThanOrEqual(column!.clientWidth);
}

/**
 * What this browser is still holding of whoever was signed in: the query keys
 * of the reads saved in IndexedDB (written by `apps/web/src/persistence.tsx`) and the keys the app has written to
 * localStorage.
 *
 * Read straight out of the browser rather than off the screen, because that is
 * where the leak this guards against would live: a screen showing nothing of
 * the last person can still be sitting on a stored copy the *next* cold open
 * paints from, a week later. jsdom has no IndexedDB, so nothing below this tier
 * can look.
 */
export async function whatTheBrowserStillHolds(
  page: Page,
): Promise<{ storedQueries: string[]; localKeys: string[] }> {
  return page.evaluate(async () => {
    const queries = await new Promise<{ queryKey: unknown[] }[]>((resolve) => {
      const open = indexedDB.open('cockpit-saved-reads');
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('reads')) return resolve([]);
        const read = db.transaction('reads').objectStore('reads').getAll();
        read.onsuccess = () => resolve(read.result);
        read.onerror = () => resolve([]);
      };
      open.onerror = () => resolve([]);
    });
    return {
      storedQueries: queries.map((q) => JSON.stringify(q.queryKey)),
      localKeys: Object.keys(localStorage),
    };
  });
}

/**
 * Fails if the page scrolls sideways. The check that catches "it renders, but
 * off the edge of the phone" — the failure that is invisible to every test
 * below this tier, because jsdom has no layout engine and reports every width
 * as zero.
 */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    return { scrollWidth, clientWidth };
  });
  expect(
    overflow.scrollWidth,
    `page scrolls sideways: content is ${overflow.scrollWidth}px wide in a ${overflow.clientWidth}px viewport`,
  ).toBeLessThanOrEqual(overflow.clientWidth);
}

/**
 * Whether the workspace tab you are on is wholly inside the strip that holds
 * it, rather than cut off at one end of it.
 *
 * The strip scrolls within itself instead of widening the page, so with enough
 * workspaces the one you are on can sit outside the part of it you can see -
 * and because the tab you are on is filled and joined to the strip below it, a
 * tab that is half out of view leaves an orphaned notch, which reads as broken
 * rather than as cut off.
 *
 * The current tab is found by being the filled one, which is what "the tab you
 * are on" means here; every other tab is transparent.
 */
export async function tabOnIsWhollyInView(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const strip = document.querySelector('nav[aria-label="Workspaces"]');
    if (!strip) return false;
    const on = [...strip.querySelectorAll('a')].find(
      (tab) => getComputedStyle(tab).backgroundColor !== 'rgba(0, 0, 0, 0)',
    );
    if (!on) return false;
    const held = strip.getBoundingClientRect();
    const tab = on.getBoundingClientRect();
    // A pixel of slack each way: these are fractional at a device pixel ratio
    // that is not a whole number, and being a fifth of a pixel proud of the
    // edge is not being cut off.
    return tab.left >= held.left - 1 && tab.right <= held.right + 1;
  });
}

/**
 * A finger down on a row, across it, and off — a real touch, not a synthetic
 * event.
 *
 * **Driven through CDP because Playwright cannot express a finger drag**: its
 * touchscreen taps and does nothing else, which is the limit recorded on
 * `dragTabOnto` above. `Input.dispatchTouchEvent` puts the touch in at the
 * browser's own input layer, so `touch-action`, the pointer events React sees
 * and the scrolling this gesture has to coexist with are all the real ones.
 * Driving `dispatchEvent` from `page.evaluate` would prove only that a handler
 * is attached, which the level below already does.
 *
 * Moved in steps, because a swipe is a stream of touches: one jump would leave
 * the row never having been told where the finger went.
 *
 * **Do not follow one of these with `press`.** Playwright's own touch input
 * stops landing for the rest of the page's life once a CDP touch has been
 * dispatched to it - measured: after a swipe, `tap()` on a button does nothing
 * while `click()` on the same button works. It is the two input paths
 * disagreeing, not the page: assert what the swipe did and end the walk there.
 * That holds for `whileSwipingRow` below as much as for `swipeRow` — it is the
 * CDP touch that spends the page, not what the gesture went on to mean.
 */
async function touchARowAcross(
  page: Page,
  title: string,
  across: number,
  /**
   * Read the row with the finger still down and put it back where it started
   * before lifting, rather than letting go at the far end.
   *
   * Both halves matter. The check has to run mid-gesture because that is the
   * only moment the row is saying anything; and the finger has to come home
   * afterwards because letting go past the threshold *acts* - so a walk that
   * only wanted to read the band would dismiss the item as it tidied up.
   */
  check?: () => Promise<void>,
): Promise<void> {
  const row = itemRow(page, title);
  await row.scrollIntoViewIfNeeded();
  const box = await row.boundingBox();
  if (!box) throw new Error(`cannot swipe ${title}: it is not on screen`);
  // Off-centre horizontally, so a swipe that has to travel a long way starts
  // with room to travel in: from the middle, a leftward swipe on a 480px screen
  // has 240px and a rightward one has 240px, which is enough for both.
  const y = box.y + box.height / 2;
  const from = box.x + box.width / 2;

  const cdp = await page.context().newCDPSession(page);
  const touch = (x: number) => [{ x, y, radiusX: 8, radiusY: 8, force: 1 }];
  const moveTo = (x: number) =>
    cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(x) });
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(from) });
    for (let step = 1; step <= 8; step += 1) await moveTo(from + (across * step) / 8);
    if (check) {
      try {
        await check();
      } finally {
        // Home again, so the release below means nothing - and in a `finally`
        // of its own, because a check that threw would otherwise let go at the
        // far end and *act*: a walk that failed reading the band would dismiss
        // the item on its way out, which is the one thing this walk home is
        // here to prevent. Measured with a check made to throw, not reasoned
        // about: without this `finally` the row was gone and the undo bar up.
        for (let step = 7; step >= 0; step -= 1) await moveTo(from + (across * step) / 8);
      }
    }
  } finally {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  }
}

export const swipeRow = (page: Page, title: string, across: number): Promise<void> =>
  touchARowAcross(page, title, across);

/**
 * The same finger, stopped part-way across with the row still under it, so
 * whatever the row is saying mid-gesture can be read ("Show what a swipe will
 * do before the finger lifts").
 *
 * It leaves nothing behind: the finger goes back to where it started before it
 * lifts, so reading the band is not also a dismissal.
 */
export const whileSwipingRow = (
  page: Page,
  title: string,
  across: number,
  check: () => Promise<void>,
): Promise<void> => touchARowAcross(page, title, across, check);

/**
 * Rests a finger on an item row and holds it still, which is how a selection
 * starts on a phone ("Start a selection with a long press, so a phone can do it
 * too", issue 170).
 *
 * A real touch through CDP, like `swipeRow` above and for the same reason:
 * Playwright's touchscreen can only tap, and what has to be proved here is that
 * the gesture a thumb makes reaches the handler as a `touch` pointer — which a
 * synthetic event cannot say anything about.
 *
 * **It holds longer than the app asks for.** `HOLD_MS` is what the app waits;
 * a walk that waited exactly that long would be racing its own timer, and the
 * one thing worse than a slow test is one that fails for the wrong reason.
 *
 * **`swipeRow`'s warning about following a CDP touch with `press` does not
 * hold here, and the difference is measured rather than assumed.** A swipe
 * dispatches a stream — touchStart, eight moves, touchEnd — and after one of
 * those Playwright's own `tap()` stops landing for the rest of the page's life.
 * This dispatches a start and an end with nothing between, and the walk that
 * uses it goes on to tap its way between the Inbox and a dashboard afterwards.
 * If that ever stops being true the walk fails at the navigation rather than
 * passing quietly, so this is a note for whoever reads the two together, not a
 * risk being carried.
 */
export async function holdRow(
  page: Page,
  title: string,
  /** Press near the row's top edge rather than its middle, where the undo offer floats over a short screen. */
  nearTheTop = false,
): Promise<void> {
  const row = itemRow(page, title);
  // Centred, not merely scrolled into view: a row left at the screen's foot sits where the selection bar
  // appears once the hold starts a selection, and the lift then lands on the bar's Move to….
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = await row.boundingBox();
  if (!box) throw new Error(`cannot hold ${title}: it is not on screen`);
  const at = [
    {
      x: box.x + box.width / 2,
      y: nearTheTop ? box.y + 12 : box.y + box.height / 2,
      radiusX: 8,
      radiusY: 8,
      force: 1,
    },
  ];

  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
    await page.waitForTimeout(HOLD_MS + 250);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await cdp.detach();
  }
}

/**
 * A tap too brief to start a long press, on a row that already has one
 * running - which is how a phone extends a selection past the row it held to
 * start one ("Pick a row by ctrl/shift-click instead of aiming for a
 * checkbox, and suspend single-row actions while a selection is held", issue
 * 438).
 *
 * **Dispatched in the page rather than through CDP, unlike `holdRow` above.**
 * A second and third raw touch through CDP on the same page, chained onto
 * `holdRow`'s own, stopped reaching the row reliably - not occasionally,
 * repeatable on every run once tried enough times, in CI and, once looked for,
 * locally too. What has to be proved here is that the row's own handler reads
 * a tap as a `touch` pointer and acts on it, which a `pointerdown` carrying
 * `pointerType: 'touch'` says exactly as well as a finger would, without
 * asking Chromium's own touch-emulation state machine to stay reliable across
 * several gestures on one page.
 */
export async function tapRow(page: Page, title: string): Promise<void> {
  const row = itemRow(page, title);
  await row.scrollIntoViewIfNeeded();
  await row.evaluate((el) => {
    const at = { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 2 };
    el.dispatchEvent(new PointerEvent('pointerdown', at));
    el.dispatchEvent(new PointerEvent('pointerup', at));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

/**
 * Drags one item row and lets it go over another row, above or below its
 * middle — which is what decides the gap it lands in.
 *
 * **The mouse, under both projects, and that is a limit of the tool rather than
 * a claim about the product**: Playwright's touchscreen cannot express a drag
 * at all (see `dragTabOnto`), and the browser's own drag-and-drop is a mouse
 * gesture anyway — a row is swiped on a phone, not dragged. The phone project
 * still gets the gesture against a 480px layout.
 *
 * Both rows are scrolled to and measured before the mouse moves, for the reason
 * `dragTabOnto` records: `boundingBox` reports a position without scrolling to
 * it, so a row below the fold is measured at a coordinate the mouse cannot
 * reach and the drag silently does nothing.
 */
export async function dragItemOnto(
  page: Page,
  title: string,
  onto: { title: string; half: 'top' | 'bottom' },
): Promise<void> {
  const dragged = itemRow(page, title);
  const target = itemRow(page, onto.title);
  await dragged.scrollIntoViewIfNeeded();
  await target.scrollIntoViewIfNeeded();
  const from = await dragged.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error(`cannot drag ${title} onto ${onto.title}: one is not on screen`);

  // An eighth in from the edge aimed at, inside the outer quarter that is the
  // gap beside the row: its middle half puts the row inside it (issue 1857).
  // Relative to the target, which is what `dragTo` takes.
  const y = onto.half === 'top' ? to.height / 8 : (to.height * 7) / 8;

  // `dragTo` rather than a stream of mouse moves, and the difference is not
  // cosmetic: the panel drag above works with the mouse because it is measured
  // in mouse events, while this is the browser's own drag-and-drop, which
  // Chromium only enters through the protocol `dragTo` speaks. Driven by hand
  // it produced no drop at all - the row was picked up and nothing arrived.
  await dragged.dragTo(target, { targetPosition: { x: to.width / 2, y } });
}

/**
 * A panel's button in the Move to picker, under the heading of the dashboard
 * it is on. Scoped because every dashboard arrives with a `Panel 1`, so another
 * walk's dashboard on the same stack makes the bare name match twice.
 */
export function panelInPicker(picker: Locator, dashboard: string, panel: string): Locator {
  const named = new RegExp(`^${dashboard.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(?:this dashboard)?$`);
  return picker
    .locator('section')
    .filter({ has: picker.page().getByRole('heading', { name: named }) })
    .getByRole('button', { name: panel, exact: true });
}

/**
 * The filing entry of the open row menu: *File…* on an Inbox row, or *Move to…* in a Panel row's Place ▸ submenu, which
 * is opened first ("Panels: a new Item can't be added straight inside another Item…", issue 2083).
 */
export async function pressFilingEntry(page: Page, isMobile: boolean): Promise<void> {
  const first = page.getByRole('menuitem', { name: /^(Place|File…)/ });
  await expect(first).toBeVisible();
  if ((await first.textContent())?.startsWith('Place')) await pressInSubmenu(page, /^Place/, 'Move to…', isMobile);
  else await press(first, isMobile);
}

/** An entry of a Panel row's open menu that sits in Place ▸ (Also show on…, Remove from this panel…), opening the submenu first. */
export async function pressInPlace(page: Page, entry: string | RegExp, isMobile: boolean): Promise<void> {
  await pressInSubmenu(page, /^Place/, entry, isMobile);
}

/**
 * An entry of a submenu of the open menu: the submenu is opened by pressing its name, and then the pointer travels to the
 * entry in steps, as a hand does. A pointer that jumps there in one move is read by the menu as leaving for another entry,
 * and the submenu closes under it, which a submenu opening away from the menu's own edge never shows.
 */
export async function pressInSubmenu(page: Page, trigger: RegExp, entry: string | RegExp, isMobile: boolean): Promise<void> {
  await press(page.getByRole('menuitem', { name: trigger }), isMobile);
  const target = page.getByRole('menuitem', { name: entry, ...(typeof entry === 'string' ? { exact: true } : {}) });
  await expect(target).toBeVisible();
  if (!isMobile) {
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
  }
  await press(target, isMobile);
}

/**
 * Files a captured item onto a panel, or back to the Inbox, through the
 * item's own menu - the one way there is on a phone, and used by every walk
 * that needs an item somewhere without meaning to prove the drag itself.
 *
 * The Inbox target says what it holds beside its name, so it is reached by a
 * pattern where a panel is reached by its exact title. `on` names the panel's
 * dashboard, which a name every dashboard has (`Panel 1`) needs.
 */
export async function fileOnto(
  page: Page,
  title: string,
  target: string | RegExp,
  isMobile: boolean,
  { on }: { on?: string } = {},
): Promise<void> {
  if (on && typeof target !== 'string') throw new Error(`fileOnto names a panel on ${on} by its exact title, not by a pattern`);
  await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
  // An Inbox row files with File…, a Panel row with Move to… in its Place ▸ submenu; both open the same window.
  await pressFilingEntry(page, isMobile);
  const picker = page.getByRole('dialog');
  await expect(picker).toBeVisible();
  await press(
    on
      ? panelInPicker(picker, on, target as string)
      : picker.getByRole('button', { name: target, ...(typeof target === 'string' ? { exact: true } : {}) }),
    isMobile,
  );
  await expect(picker).toHaveCount(0);
}

/**
 * The titles a panel is showing, top to bottom.
 *
 * **Assert on it with `expect.poll`, never on one call of it.** It reads the
 * DOM once, and what a panel shows arrives a moment after the change that moved
 * something into it - the command is sent, the snapshot re-read, and only then
 * is the list redrawn. A bare `expect(await itemsOn(...))` measures the list as
 * it was before any of that and fails while the product is working.
 *
 * **Three levels, not two**, to land on the title's own span rather than the
 * row it shares with whichever marks sit beside it (`ItemRow.tsx`) - "Possible
 * duplicate" among them since filed cards can carry it too ("Flag a duplicate
 * between two cards on dashboards", issue 410). Two levels read the whole
 * wrapper's text, mark and all, which made a panel's own titles depend on
 * which of them happened to be flagged.
 */
export async function itemsOn(page: Page, panel: string): Promise<string[]> {
  // A phone draws the Panel it has open, so the one asked about is opened.
  await showPanel(page, panel, (page.viewportSize()?.width ?? 1280) < 768);
  return page
    .getByRole('region', { name: panel })
    .getByRole('listitem')
    .evaluateAll((rows) => {
      const title = (row: Element) => row.querySelector('span > span > span')?.textContent ?? '';
      // In columns each stack is a list of its own, so the DOM reads down one
      // column and then the next. Read as the Panel does: first Item, second,
      // third, round the columns, a parent's unfolded children straight after it.
      // A Filter panel has one set of columns per group, read one group at a time.
      const sets = new Map<Element, Map<Element, string[][]>>();
      for (const row of rows) {
        const stack = row.closest('[data-column-stack]');
        const set = stack?.closest('[data-column-stacks]');
        if (!stack || !set) continue;
        const stacks = sets.get(set) ?? new Map<Element, string[][]>();
        const units = stacks.get(stack) ?? [];
        // A top-level row starts a unit; a parent's child row joins its parent's.
        if (row.parentElement === stack) units.push([title(row)]);
        else units[units.length - 1]?.push(title(row));
        stacks.set(stack, units);
        sets.set(set, stacks);
      }
      if (sets.size === 0) return rows.map(title);
      const reading: string[] = [];
      for (const stacks of sets.values()) {
        const columns = [...stacks.values()];
        for (let at = 0; columns.some((units) => at < units.length); at++) {
          for (const units of columns) if (units[at]) reading.push(...units[at]!);
        }
      }
      return reading;
    });
}
