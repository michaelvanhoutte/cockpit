import { type Page } from '@playwright/test';
import { WORKSPACE_THEMES } from '@cockpit/shared';
import {
  STARTING_WORKSPACE,
  chooseWorkspaceAction,
  dashboardBar,
  deleteWorkspace,
  dragTabOnto,
  expect,
  expectNoSidewaysScroll,
  captureControl,
  makeWorkspace,
  openAddWorkspace,
  openFirstWorkspace,
  press,
  switchTo,
  tabOnIsWhollyInView,
  test,
  uniqueTitle,
  workspaceCount,
  workspaceTab,
  workspaceTabs,
} from './support/app';
import { giveAWorkspace } from './support/arrange';

/** `#rrggbb` as a browser reports a colour back. */
function asRgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * F3, because none of this exists below a real browser: a tab's menu is opened
 * by a right-click on a 1280px screen and by a tap on a 480px one, the drag
 * that moves a tab is measured off real rectangles, and a workspace renamed on
 * one tab has to change in a header that was already drawn.
 *
 * It is not re-proving the naming rules, which
 * apps/api/tests/integration/http/workspace-management.test.ts owns against a
 * real database, nor what the tab's menu and its form send, which
 * apps/web/tests/unit/components/WorkspaceTabs.test.tsx owns, nor where the
 * router sends you when a workspace is gone, which
 * apps/web/tests/unit/router.test.tsx owns. One walk per capability - making
 * one, changing one, moving one, deleting one - saying it works for a person.
 *
 * None of them touches the workspace an account starts with. Every spec in a
 * run, under both projects, shares one database (support/app.ts), so deleting
 * Workspace 1 would take the other specs' workspace with it; each walk makes
 * the workspace it is going to change, and puts it back. That is also why "the
 * last workspace can be deleted" is not here: it needs a database with nothing
 * in it, which this tier cannot arrange without emptying it for everything
 * else. The router's side of it is proved in apps/web/tests/unit/router.test.tsx,
 * and the server's in the integration tests above.
 */
test.describe('Workspace management', () => {
  test.describe('a workspace you make is one you can switch to', () => {
    /**
     * The `+` at the end of the strip is the only way in, and the question it
     * opens says when to make a workspace - which is the moment somebody pressing
     * it is asking.
     */
    test('makes one from the tab strip, on a question that says when to make a workspace, and opens it before the server has answered', async ({
      page,
      isMobile,
    }) => {
      const HELD_FOR_MS = 3_000;
      const AT_ONCE_MS = 1_500;
      await openFirstWorkspace(page, isMobile);
      // The answer is held, so what is on screen is what the tab drew itself.
      let madeId = '';
      await page.route('**/v1/commands/create_workspace', async (route) => {
        madeId = route.request().postDataJSON().workspaceId;
        await new Promise((resolve) => setTimeout(resolve, HELD_FOR_MS));
        await route.continue();
      });
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname.endsWith('/commands/create_workspace'),
      );

      await openAddWorkspace(page, isMobile);

      // Matched on a clause rather than the whole sentence, so rewording it
      // does not re-break this walk.
      await expect(
        page.getByRole('dialog').getByText(/One for each part of your life you work in for hours/),
      ).toBeVisible();

      const name = uniqueTitle('Bookkeeping');
      await page.getByLabel('Name of the new workspace').fill(name);
      await page.getByLabel('Name of the new workspace').press('Enter');

      // At the end of the strip, and opened: a new workspace goes after every
      // one the account has ever had, and making one then having to find it is
      // two gestures for what reads as one.
      // A phone lists it in the Dashboards sheet, which this walk does not open while the answer is held.
      if (!isMobile) await expect(workspaceTab(page, name)).toBeVisible({ timeout: AT_ONCE_MS });
      await expect
        .poll(() => madeId !== '' && page.url().includes(`/w/${madeId}/d/`), { timeout: AT_ONCE_MS })
        .toBe(true);
      if (!isMobile) await expect(page.getByRole('heading', { name: 'Dashboard 1' })).toBeVisible({ timeout: AT_ONCE_MS });
      // Holding the panel every dashboard arrives with, so it can be filed
      // into from the moment it exists.
      await expect(page.getByRole('region', { name: 'Panel 1' })).toBeVisible({ timeout: AT_ONCE_MS });
      // And it is still there once the server's copy has landed.
      expect((await answered).status()).toBe(200);
      await expect(page.getByRole('region', { name: 'Panel 1' })).toBeVisible();
      expect(page.url()).toContain(`/w/${madeId}/d/`);
      await expectNoSidewaysScroll(page);
      await page.unroute('**/v1/commands/create_workspace');

      // Put back: the run shares one database, and every workspace left behind
      // is one more tab in every other spec's strip.
      await deleteWorkspace(page, name, isMobile);
    });
  });

  test.describe('changing a workspace does not take the workspace away', () => {
    /**
     * F3 and only F3: what the shell is painted in, and how tall it is, are
     * things a browser computes. In jsdom every rectangle is zero pixels tall
     * in the same place, so nothing below this tier can tell a shell that
     * changed from one that did not.
     */
    test('leaves the header and the workspace behind the form, shows its new name and colour at once, and deleting it lands you on one that is still there', async ({
      page,
      isMobile,
    }) => {
      /** The header's stripe and where it ends, as they are painted right now. */
      const chrome = () =>
        page.evaluate(() => {
          const header = document.querySelector('header')!;
          return {
            colour: getComputedStyle(header).borderTopColor,
            ends: Math.round(header.getBoundingClientRect().bottom),
          };
        });
      const stripe = async () => (await chrome()).colour;

      /**
       * The same reading, once two in a row agree: switching workspace repaints
       * the chrome a moment after the address changes, so a reading taken the
       * instant a switch finishes is the previous workspace's colour.
       */
      const settledChrome = async () => {
        let last = '';
        await expect
          .poll(async () => {
            const now = JSON.stringify(await chrome());
            const twice = now === last;
            last = now;
            return twice;
          })
          .toBe(true);
        return JSON.parse(last) as Awaited<ReturnType<typeof chrome>>;
      };

      const name = uniqueTitle('Bookkeeping');
      const renamed = uniqueTitle('Accounts');
      await openFirstWorkspace(page, isMobile);
      await switchTo(page, STARTING_WORKSPACE, isMobile);
      const startingStripe = (await settledChrome()).colour;
      await makeWorkspace(page, name, isMobile);
      await switchTo(page, name, isMobile);
      await expect(dashboardBar(page)).toBeVisible();
      const before = await settledChrome();

      await chooseWorkspaceAction(page, name, 'Edit…', isMobile);
      await expect(page.getByLabel(`Name of ${name}`)).toBeVisible();

      // The form opens over the workspace, and nothing of the shell moves. The
      // header and Capture by what is drawn rather than by role: a modal hides
      // what is behind it from assistive technology.
      expect(await chrome()).toEqual(before);
      await expect(page.locator('header').first()).toBeVisible();
      await expect(captureControl(page)).toBeVisible();

      // A colour neither this Workspace nor the one switched to below has:
      // which one a new Workspace is handed depends on how many exist, and
      // every spec in the run shares one database.
      const theme = WORKSPACE_THEMES.find(({ tint }) => ![before.colour, startingStripe].includes(asRgb(tint)))!;
      await press(page.getByRole('button', { name: `${theme.name} for ${name}` }), isMobile);
      await page.getByLabel(`Name of ${name}`).fill(renamed);
      await press(page.getByRole('button', { name: 'Save' }), isMobile);

      // Its name in the tabs and its colour on the header, with no reload; the
      // colour goes with a switch away and comes back with it.
      await expect.poll(() => workspaceCount(page, renamed, isMobile)).toBe(1);
      expect(await workspaceCount(page, name, isMobile)).toBe(0);
      await expect.poll(stripe).toBe(asRgb(theme.tint));
      await switchTo(page, STARTING_WORKSPACE, isMobile);
      await expect.poll(stripe).toBe(startingStripe);
      await switchTo(page, renamed, isMobile);
      await expect.poll(stripe).toBe(asRgb(theme.tint));

      // Deleted while it is the one on the screen.
      const itsUrl = page.url();
      await chooseWorkspaceAction(page, renamed, 'Delete', isMobile);
      await expect(page.getByText(`Delete ${renamed}? There is nothing in it.`)).toBeVisible();
      await press(page.getByRole('button', { name: `Yes, delete ${renamed}` }), isMobile);
      await expect.poll(() => workspaceCount(page, renamed, isMobile)).toBe(0);
      await expectNoSidewaysScroll(page);

      // The focus lands in the strip rather than at the top of a page you
      // cannot see: the question closes by ceasing to exist along with the tab
      // it was asked from, and the workspace it should land on is one the app
      // is still moving to when the question goes, which only a browser holds.
      if (!isMobile) await expect(page.locator('nav[aria-label="Workspaces"] a:focus')).toHaveCount(1);

      // The workspace moves on by itself, and the address it left is not a dead
      // end either: a workspace you can work in, not a failed read.
      await expect.poll(() => page.url()).not.toBe(itsUrl);
      await expect(dashboardBar(page)).toBeVisible();
      await page.goto(itsUrl);
      await expect(dashboardBar(page)).toBeVisible();
      expect(page.url()).not.toBe(itsUrl);
    });
  });

  test.describe('a workspace you move is where you put it in the tabs', () => {
    /**
     * F3, and the drag exists nowhere below a browser at all - where the
     * pointer is over the strip is measured from the tabs' rectangles, and
     * jsdom has no layout engine to give it any. What the drag's answer does
     * is settled in apps/web/tests/unit/components/WorkspaceTabs.test.tsx, and
     * that the server keeps the order in apps/api/tests/integration/http.
     *
     * Two workspaces of this walk's own, for the reason every spec here makes
     * its own: the run shares one database, so a walk that moved a seeded
     * workspace would reorder the tabs under every other spec. Both are put
     * back afterwards.
     *
     * **The one moved is much narrower than the one it is dragged over**, so
     * every run is the drag that has to stay put once it has passed: painted
     * in front, the narrow tab leaves the pointer beyond its own edge
     * (`placeAmong`, apps/web/src/tabDrag.ts). Two names of about one width
     * test that only when a step happens to land in the few pixels between.
     */
    async function twoOfMyOwn(page: Page, isMobile: boolean): Promise<[string, string]> {
      const first = uniqueTitle('Anchor with a longer name');
      const second = uniqueTitle('Mover');
      await openFirstWorkspace(page, isMobile);
      for (const name of [first, second]) await makeWorkspace(page, name, isMobile);
      // Made one after the other, so the second is after the first - which is
      // the thing the move is about to change.
      await expect
        .poll(async () => {
          const tabs = await workspaceTabs(page);
          return tabs.indexOf(second) - tabs.indexOf(first);
        })
        .toBe(1);
      return [first, second];
    }

    /**
     * Desktop only: dragging a tab is a mouse gesture with no keyboard or
     * touch alternative any more. Playwright's touchscreen can tap and
     * nothing else, so a finger drag cannot be expressed here at all.
     */
    test('moves it in the tabs when the tab is dragged over another, and with more tabs than fit keeps the page from scrolling sideways and the tab you are on in view', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'a drag is the pointer’s; a finger moves a tab from its menu');
      const [first, second] = await twoOfMyOwn(page, isMobile);

      await dragTabOnto(page, second, first);

      await expect
        .poll(async () => {
          const tabs = await workspaceTabs(page);
          return tabs.indexOf(second) - tabs.indexOf(first);
        })
        .toBe(-1);

      // Enough of them that the strip is wider than its room, given through
      // the API and taken back by it: a tab scrolled out of its strip is
      // geometry, which jsdom has none of.
      const names = Array.from({ length: 8 }, (_, n) => uniqueTitle(`Crowding the strip ${n}`));
      for (const name of names) await giveAWorkspace(page, name);
      await page.reload();
      await switchTo(page, STARTING_WORKSPACE, isMobile);
      await switchTo(page, names[7]!, isMobile);
      await expect(dashboardBar(page)).toBeVisible();
      const strip = page.locator('nav[aria-label="Workspaces"]');
      expect(await strip.evaluate((el) => el.scrollWidth > el.clientWidth), 'the strip has more tabs than room').toBe(true);
      await expectNoSidewaysScroll(page);
      // Polled: the tab is brought into view again once the font has landed.
      await expect.poll(() => tabOnIsWhollyInView(page)).toBe(true);
    });
  });

});
