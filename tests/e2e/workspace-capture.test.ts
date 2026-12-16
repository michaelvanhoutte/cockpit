import {
  captureBox,
  expect,
  expectNoSidewaysScroll,
  openCapture,
  openInbox,
  press,
  switchTo,
  test,
  uniqueTitle,
} from './support/app';
import type { Page } from '@playwright/test';
import { giveAWorkspace, giveAnEmptyDashboard, giveToAPanel } from './support/arrange';

/**
 * F3, because how Capture's most-used buttons and its Panel list are laid out,
 * and whether they fit, exists only in a real browser: jsdom has no layout.
 * What they offer and what choosing one does is
 * apps/web/tests/unit/components/CaptureNote.test.tsx. Each test makes a
 * Workspace of its own, so no other test's filings count among its Panels.
 */
test.describe('Capture', () => {
  test.describe('each most-used Panel’s button names its Dashboard above its Panel, and three fit one row', () => {
    test('draws the three in equal thirds of one row, the Dashboard small above the Panel, a long name ending in “…”', async ({
      page,
      isMobile,
    }) => {
      // Only a real layout wraps, truncates and stacks; which three are offered
      // is apps/web/tests/unit/mostUsedPanels.test.ts. A Workspace of the walk's
      // own, so no other walk's filings count among its Panels.
      await openInbox(page, isMobile);
      const workspace = await giveAWorkspace(page, uniqueTitle('Most used'));
      await page.reload();
      await switchTo(page, workspace.name, isMobile);
      const LONG = 'Admin & money: receipts, invoices, the bank, the accountants';
      const filed: [string, string, number][] = [
        ['Falcon', 'Tasks', 3],
        ['Atlas', 'Tasks', 2],
        ['Day to day', LONG, 1],
      ];
      for (const [dashboard, panel, count] of filed) {
        const board = await giveAnEmptyDashboard(page, dashboard, [panel]);
        await giveToAPanel(page, board.panels[0]!, Array.from({ length: count }, () => uniqueTitle('Filed')));
      }
      await page.reload();

      await openCapture(page, isMobile);

      const buttons = page.getByRole('group', { name: 'Most used Panels' }).getByRole('button');
      await expect(buttons).toHaveCount(3);
      const paths = filed.map(([dashboard, panel]) => `${dashboard} ▸ ${panel}`);
      for (const [at, path] of paths.entries()) await expect(buttons.nth(at)).toHaveAttribute('title', path);
      const drawn = await buttons.evaluateAll((all) =>
        all.map((button) => {
          const [dashboard, panel] = [...button.children] as HTMLElement[];
          const box = button.getBoundingClientRect();
          return {
            top: Math.round(box.top),
            width: Math.round(box.width),
            dashboardAbove: dashboard!.getBoundingClientRect().bottom <= panel!.getBoundingClientRect().top + 1,
            dashboardSmaller: parseFloat(getComputedStyle(dashboard!).fontSize) < parseFloat(getComputedStyle(panel!).fontSize),
            cutWithDots: panel!.scrollWidth > panel!.clientWidth && getComputedStyle(panel!).textOverflow === 'ellipsis',
          };
        }),
      );
      expect(new Set(drawn.map((one) => one.top)).size, 'the three wrap onto more than one row').toBe(1);
      expect(Math.max(...drawn.map((one) => one.width)) - Math.min(...drawn.map((one) => one.width))).toBeLessThanOrEqual(1);
      expect(drawn.map((one) => [one.dashboardAbove, one.dashboardSmaller])).toEqual(drawn.map(() => [true, true]));
      expect(drawn.map((one) => one.cutWithDots)).toEqual([false, false, true]);
      await expectNoSidewaysScroll(page);
      await expect(buttons.locator('[aria-hidden="true"]')).toHaveCount(0);

      // Under Any workspace the buttons span Workspaces and each gains a dot on
      // the Dashboard's line. Which three is the ranking's unit test: other
      // walks' filings count here, so only the row's shape is asserted.
      await page.getByRole('group', { name: 'Where' }).getByRole('button', { name: 'Any workspace' }).click();
      await expect(buttons).toHaveCount(3);
      const withDots = await buttons.evaluateAll((all) =>
        all.map((button) => {
          const [dashboard] = [...button.children] as HTMLElement[];
          const dot = dashboard!.querySelector('[aria-hidden="true"]') as HTMLElement | null;
          const box = button.getBoundingClientRect();
          const text = dashboard!.querySelector(':scope > span:not([aria-hidden])') as HTMLElement;
          return {
            top: Math.round(box.top),
            width: Math.round(box.width),
            dotBeforeName: !!dot && dot.getBoundingClientRect().right <= text.getBoundingClientRect().left + 1,
            sameLine: !!dot && Math.abs(dot.getBoundingClientRect().top - text.getBoundingClientRect().top) < text.getBoundingClientRect().height,
            inside: !!dot && dot.getBoundingClientRect().right <= box.right,
          };
        }),
      );
      expect(new Set(withDots.map((one) => one.top)).size, 'the three wrap onto more than one row').toBe(1);
      expect(Math.max(...withDots.map((one) => one.width)) - Math.min(...withDots.map((one) => one.width))).toBeLessThanOrEqual(1);
      expect(withDots.map((one) => [one.dotBeforeName, one.sameLine, one.inside])).toEqual(withDots.map(() => [true, true, true]));
      await expectNoSidewaysScroll(page);
    });
  });

  test.describe('Capture holds its form whole, and the Panel list floats over it', () => {
    const LONG_A = 'Capture, Dashboards, Panels & Items';
    const LONG_B = 'Recurring items and their Panels';

    /** A Workspace of its own whose Capture shows its most-used Panels, each filed on so it ranks. */
    async function openCaptureOnAWorkspaceWith(page: Page, isMobile: boolean, panels: string[]) {
      await openInbox(page, isMobile);
      const workspace = await giveAWorkspace(page, uniqueTitle('Floating list'));
      await page.reload();
      await switchTo(page, workspace.name, isMobile);
      const board = await giveAnEmptyDashboard(page, 'Cockpit', panels);
      for (const panel of board.panels.slice(0, 4)) await giveToAPanel(page, panel, [uniqueTitle('Filed'), uniqueTitle('Filed')]);
      await page.reload();
      await openCapture(page, isMobile);
      // Measured only once the row of most-used Panels has come, which grows the window.
      await expect(page.getByRole('group', { name: 'Most used Panels' })).toBeVisible();
    }

    const fieldOf = (page: Page) => page.getByRole('textbox', { name: 'Find a Panel to file on' }).or(page.getByRole('searchbox', { name: 'Find a Panel to file on' }));
    const listOf = (page: Page) => page.getByRole('list', { name: 'Panels to file on' });
    const windowOf = (page: Page) => page.getByRole('dialog').filter({ has: captureBox(page) });
    /** Whether the window's scrolling part holds more than it shows, which is what draws a bar. */
    const scrolls = (page: Page) =>
      windowOf(page).locator('.overflow-y-auto').first().evaluate((node) => node.scrollHeight > node.clientHeight);
    const whereRow = (page: Page) => page.getByRole('group', { name: 'Where' });

    test('with up to two Panels chosen at a desk there is no scroll bar, the window grows a row for each and stays centred, and the Panel list opens over the rows below without changing it', async ({ page, isMobile }) => {
      test.skip(isMobile, 'the phone Capture page is a page of its own, and scrolls by design');
      await page.setViewportSize({ width: 1280, height: 950 });
      await openCaptureOnAWorkspaceWith(page, isMobile, [LONG_A, LONG_B]);
      const most = page.getByRole('group', { name: 'Most used Panels' });
      const shape = async () => ({ window: await windowOf(page).boundingBox(), where: await whereRow(page).boundingBox() });
      const centred = async () => {
        const box = (await windowOf(page).boundingBox())!;
        expect(Math.abs(box.y + box.height / 2 - 475), 'the window stays centred').toBeLessThanOrEqual(2);
        return box;
      };

      // Nothing chosen: no bar, and the list floats.
      expect(await scrolls(page), 'a bar before anything is chosen').toBe(false);
      const before = await centred();
      const nothing = await shape();
      await press(fieldOf(page), isMobile);
      await expect(listOf(page)).toBeVisible();
      expect(await shape(), 'opening the list moved the window or the Where row').toEqual(nothing);
      expect(await scrolls(page), 'opening the list put a bar on the window').toBe(false);
      // The note box takes the cursor back, which closes the list.
      await press(captureBox(page), isMobile);
      await expect(listOf(page)).toHaveCount(0);

      // One chosen, its name long enough to take two lines: the window grows and the list still floats.
      await press(most.getByRole('button', { name: `Cockpit ▸ ${LONG_A}` }), isMobile);
      await expect(page.getByRole('button', { name: `Do not file on ${LONG_A}` })).toBeVisible();
      expect(await scrolls(page), 'a bar with one Panel chosen').toBe(false);
      const one = await centred();
      expect(one.height, 'the window grew for the chosen Panel').toBeGreaterThan(before.height);
      const chosen = await shape();
      await press(fieldOf(page), isMobile);
      await expect(listOf(page)).toBeVisible();
      expect(await shape(), 'Add another Panel… moved the window or the Where row').toEqual(chosen);
      expect(await scrolls(page)).toBe(false);
      await press(captureBox(page), isMobile);

      // A second.
      await press(most.getByRole('button', { name: `Cockpit ▸ ${LONG_B}` }), isMobile);
      await expect(page.getByRole('button', { name: `Do not file on ${LONG_B}` })).toBeVisible();
      expect(await scrolls(page), 'a bar with two Panels chosen').toBe(false);
      expect((await centred()).height).toBeGreaterThanOrEqual(one.height);
    });

    test('on a short screen the whole Panel list shows, and a list held shorter than its Panels scrolls to the end and its last option can be picked', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a short desk screen');
      await page.setViewportSize({ width: 1280, height: 950 });
      await openCaptureOnAWorkspaceWith(page, isMobile, Array.from({ length: 14 }, (_, at) => `Shelf ${at + 1}`));
      const closed = await windowOf(page).boundingBox();

      // Room: more Panels than the list holds scroll inside it, and the window is as it was.
      await press(fieldOf(page), isMobile);
      await expect(listOf(page)).toBeVisible();
      expect(await listOf(page).evaluate((node) => node.scrollHeight > node.clientHeight), 'the list does not scroll').toBe(true);
      expect(await windowOf(page).boundingBox(), 'the list changed the window').toEqual(closed);
      expect(await scrolls(page)).toBe(false);
      await press(captureBox(page), isMobile);

      // A laptop's 720px, then a window so short that neither side of the field holds the list's 14rem.
      for (const height of [720, 420]) {
        await page.setViewportSize({ width: 1280, height });
        await press(fieldOf(page), isMobile);
        const list = listOf(page);
        await expect(list).toBeVisible();
        const box = (await list.boundingBox())!;
        expect(box.y, `at ${height}px the list starts above the screen`).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height, `at ${height}px the list runs past the screen`).toBeLessThanOrEqual(height);
        if (height === 420) expect(box.height, 'the list was not held shorter than its Panels').toBeLessThan(224);
        // Scrolled to the end and left there: the box holding it is not to move the position back.
        await list.evaluate((node) => (node.scrollTop = node.scrollHeight));
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        expect(
          await list.evaluate((node) => node.scrollTop + node.clientHeight >= node.scrollHeight - 1),
          `at ${height}px the list was moved back from its end`,
        ).toBe(true);
        const last = list.getByRole('button').last();
        const name = (await last.locator('span').first().innerText()).trim();
        await press(last, isMobile);
        await expect(page.getByRole('button', { name: `Do not file on ${name}` })).toBeVisible();
      }
    });

    test('on a phone the list opens over the rows below it and a tapped option is chosen', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'the phone Capture page');
      await openCaptureOnAWorkspaceWith(page, isMobile, [LONG_A, LONG_B]);
      const button = page.getByRole('button', { name: 'Capture', exact: true });
      const before = await button.boundingBox();
      // The File on line grows when the list is drawn in it, and pushes the rows below it down.
      const fileOn = page.getByRole('group', { name: 'File on' });
      const line = await fileOn.boundingBox();
      await press(fieldOf(page), isMobile);
      await expect(listOf(page)).toBeVisible();
      expect(await button.boundingBox(), 'opening the list moved the rows below it').toEqual(before);
      expect(await fileOn.boundingBox(), 'the File on line grew for the list').toEqual(line);
      const first = listOf(page).getByRole('button').first();
      const name = (await first.locator('span').first().innerText()).trim();
      await press(first, isMobile);
      await expect(page.getByRole('button', { name: `Do not file on ${name}` })).toBeVisible();
      await expectNoSidewaysScroll(page);
    });
  });
});
