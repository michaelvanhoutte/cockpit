import { randomUUID } from 'node:crypto';

import {
  closeTheFilterSheet,
  dashboardBar,
  dashboardTab,
  dashboardsSheet,
  expect,
  filterSheet,
  inbox,
  openDashboardsSheet,
  openDashboard,
  openFirstWorkspace,
  phoneBar,
  press,
  seeingTheCards,
  swipeRow,
  test,
  uniqueTitle,
} from './support/app';
import {
  arrange,
  giveADashboard,
  giveAWorkspace,
  giveAnEmptyDashboard,
  giveToAPanel,
} from './support/arrange';

/**
 * F3, because the bar's place on every screen, a sheet and a Find screen laid
 * over the page, and what a width does to the shell exist only where there is a
 * layout engine. Which Items match, how Find groups them and what each press
 * asks for is apps/web/tests/unit/components/PhoneShell.test.tsx and
 * tests/unit/phoneFind.test.ts; where the phone line is, 768 px, is
 * packages/shared/tests/unit/domain/panel.test.ts.
 *
 * The phone project is a Galaxy A55, 480 px wide: below the line that the
 * Inbox fits beside the Dashboard, and so a phone.
 */
test.describe('Phone shell', () => {
  // These walks are about the shell, so the first card is not opened for them (`seeingTheCards`).
  test.beforeEach(async ({ page }) => {
    await seeingTheCards(page);
  });

  const barOrder = (page: Parameters<typeof phoneBar>[0]) =>
    phoneBar(page)
      .locator('a, button')
      .evaluateAll((entries) =>
        entries.map((entry) =>
          (entry.textContent ?? '').replace(/[^A-Za-z]/g, ''),
        ),
      );

  test.describe('every phone screen has the bar, and a desk has none', () => {
    test('reads Capture, Inbox, Dashboard, Find in the same place on the Dashboard, the Inbox and Capture; a desk has Workspace tabs instead', async ({
      page,
      isMobile,
    }) => {
      await openFirstWorkspace(page, isMobile);

      if (!isMobile) {
        await expect(phoneBar(page)).toHaveCount(0);
        await expect(
          page.getByRole('navigation', { name: 'Workspaces' }),
        ).toBeVisible();
        return;
      }

      await expect(
        page.getByRole('navigation', { name: 'Workspaces' }),
      ).toHaveCount(0);
      const where: (Awaited<
        ReturnType<ReturnType<typeof phoneBar>['boundingBox']>
      > | null)[] = [];
      await expect(phoneBar(page)).toBeVisible();
      expect(await barOrder(page)).toEqual([
        'Capture',
        'Inbox',
        'Dashboard',
        'Find',
      ]);
      where.push(await phoneBar(page).boundingBox());

      await phoneBar(page).getByRole('link', { name: /Inbox/ }).tap();
      await expect(inbox(page)).toBeVisible();
      where.push(await phoneBar(page).boundingBox());

      await phoneBar(page)
        .getByRole('link', { name: /Capture/ })
        .tap();
      await expect(page.getByLabel('What is on your mind?')).toBeVisible();
      expect(await barOrder(page)).toEqual([
        'Capture',
        'Inbox',
        'Dashboard',
        'Find',
      ]);
      where.push(await phoneBar(page).boundingBox());

      expect(where[0]).not.toBeNull();
      expect(where[1]).toEqual(where[0]);
      expect(where[2]).toEqual(where[0]);
    });
  });

  test.describe('the header names the screen, and on a Dashboard opens the Dashboards sheet', () => {
    test('lists the Dashboards with their Panel counts and a ✓, switches Dashboard and Workspace, asks a name for a new one, and closes unchanged', async ({
      page,
      isMobile,
    }) => {
      test.skip(
        !isMobile,
        'a desk has the Workspace tabs and the Dashboard bar, not the sheet',
      );
      await openFirstWorkspace(page, isMobile);
      // A second Dashboard with two Panels, and a second Workspace, given from outside: the sheet is what is walked.
      const research = await giveADashboard(page, uniqueTitle('Research'), [
        'Reading',
        'Notes',
      ]);
      const garden = await giveAWorkspace(page, uniqueTitle('Garden'));
      await page.reload();
      const header = page.locator('header[data-shell-header]');
      const opened = page.url();

      // Tapping the Dashboard's name opens the sheet, with a ✓ on this one and a count on each.
      await header.locator('button[aria-haspopup="dialog"]').tap();
      const sheet = dashboardsSheet(page);
      await expect(sheet).toBeVisible();
      await expect(
        sheet.getByRole('link', { name: /^Dashboard 1/ }),
      ).toContainText('✓');
      await expect(
        sheet.getByRole('link', { name: new RegExp(`^${research.name}`) }),
      ).toContainText('3 Panels');
      await expect(
        sheet.getByRole('link', { name: new RegExp(`^${research.name}`) }),
      ).not.toContainText('✓');

      // Close leaves the Dashboard as it was.
      await sheet.getByRole('button', { name: 'Close' }).tap();
      await expect(sheet).toBeHidden();
      expect(page.url()).toBe(opened);

      // Dashboard in the bar, while on a Dashboard, opens it too; choosing another Dashboard opens it and closes the sheet.
      await phoneBar(page)
        .getByRole('link', { name: /Dashboard/ })
        .tap();
      await expect(sheet).toBeVisible();
      await sheet
        .getByRole('link', { name: new RegExp(`^${research.name}`) })
        .tap();
      await expect(sheet).toBeHidden();
      await expect(header).toContainText(research.name);

      // From the Inbox, Dashboard in the bar goes to the Dashboard with no sheet.
      await phoneBar(page).getByRole('link', { name: /Inbox/ }).tap();
      await expect(inbox(page)).toBeVisible();
      await phoneBar(page)
        .getByRole('link', { name: /Dashboard/ })
        .tap();
      await expect(header).toContainText(research.name);
      await expect(sheet).toBeHidden();

      // Another Workspace's chip lists its Dashboards, and one of them opens.
      await openDashboardsSheet(page);
      await sheet.getByRole('tab', { name: garden.name, exact: true }).tap();
      await sheet.getByRole('link', { name: /^Dashboard 1/ }).tap();
      await expect(sheet).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`/w/${garden.id}/`));

      // New Dashboard asks the name the desk asks.
      await openDashboardsSheet(page);
      await sheet.getByRole('button', { name: /New Dashboard/ }).tap();
      await expect(page.getByLabel('Name of the new dashboard')).toBeVisible();
    });
  });

  test.describe('a phone keeps everything the Workspace tab’s menu does, in the Dashboards sheet', () => {
    test('carries the menu on the shown Workspace’s ⋯, and a + New Workspace chip that asks for a name', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'a desk has the Workspace tabs, whose menu this is');
      await openFirstWorkspace(page, isMobile);
      const sheet = await openDashboardsSheet(page);

      await sheet.getByRole('button', { name: /^Actions for / }).click();
      for (const entry of ['Edit…', 'Delete', 'Show All items tab', 'Add Dashboard…', 'New Workspace…'])
        await expect(page.getByRole('menuitem', { name: entry })).toBeVisible();
      // An entry that opens a window closes the sheet and leaves the window over the screen.
      await page.getByRole('menuitem', { name: 'Add Dashboard…' }).click();
      await expect(sheet).toBeHidden();
      await expect(page.getByLabel('Name of the new dashboard')).toBeVisible();
      await page.keyboard.press('Escape');

      // The chip at the end of the row runs the add the desk uses.
      await openDashboardsSheet(page);
      await dashboardsSheet(page).getByRole('button', { name: '+ New Workspace' }).click();
      await expect(dashboardsSheet(page)).toBeHidden();
      await expect(page.getByLabel('Name of the new workspace')).toBeVisible();
    });
  });

  test.describe('Find is a whole screen over everything but the bar', () => {
    test('finds an Item on this Dashboard first and opens it, goes to a Panel on another Dashboard, and gives way to Close and to the bar', async ({
      page,
      isMobile,
    }) => {
      test.skip(
        !isMobile,
        'a desk has Find item in its Go to panel column, which is unchanged',
      );
      await openFirstWorkspace(page, isMobile);
      const word = uniqueTitle('lookup').toLowerCase();
      const here = `${word} on this Dashboard`;
      const there = `${word} on the other Dashboard`;
      // One Item on a Dashboard that is opened, one on another Dashboard.
      const mine = await giveAnEmptyDashboard(page, uniqueTitle('Mine'), [
        'Mine panel',
      ]);
      const research = await giveAnEmptyDashboard(
        page,
        uniqueTitle('Research'),
        ['Papers'],
      );
      await giveToAPanel(page, mine.panels[0]!, [here]);
      await giveToAPanel(page, research.panels[0]!, [there]);
      await page.reload();
      await openDashboard(page, mine.name, isMobile);
      const find = page.getByRole('dialog', { name: 'Find', exact: true });

      await phoneBar(page).getByRole('button', { name: /Find/ }).tap();
      await expect(find).toBeVisible();
      await expect(find.getByRole('tab', { name: 'Items' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(find.getByText('Type a word from the Item.')).toBeVisible();

      // The Item on this Dashboard comes under 'On this Dashboard', the other under 'Other Dashboards'.
      await find.getByRole('searchbox').fill(word);
      await expect(
        find
          .getByRole('heading')
          .filter({ hasText: /^(On this Dashboard|Other Dashboards)$/ }),
      ).toHaveText(['On this Dashboard', 'Other Dashboards']);
      await expect(
        find.getByRole('button', { name: new RegExp(here) }),
      ).toBeVisible();
      await find.getByRole('searchbox').fill(`${word} nothing says this`);
      await expect(find.getByText(/^No open Item says/)).toBeVisible();

      // A tap on a found Item closes Find and opens the Item.
      await find.getByRole('searchbox').fill(word);
      await find.getByRole('button', { name: new RegExp(there) }).tap();
      await expect(find).toBeHidden();
      await expect(page.getByRole('dialog')).toContainText(there);
      await page.goBack();

      // A tap on a Panel of another Dashboard opens that Dashboard and closes Find.
      await phoneBar(page).getByRole('button', { name: /Find/ }).tap();
      await find.getByRole('tab', { name: 'Panels' }).tap();
      await find.getByRole('searchbox').fill(research.panels[0]!.name);
      await find.getByRole('button', { name: research.panels[0]!.name }).tap();
      await expect(find).toBeHidden();
      await expect(page.locator('header[data-shell-header]')).toContainText(
        research.name,
      );
      await expect(
        page.getByRole('region', { name: research.panels[0]!.name }),
      ).toBeVisible();

      // Close gives back the screen beneath; any other bar button gives way to its own screen.
      await phoneBar(page).getByRole('button', { name: /Find/ }).tap();
      await expect(find).toBeVisible();
      await find.getByRole('button', { name: 'Close' }).tap();
      await expect(find).toBeHidden();
      await expect(dashboardBar(page)).toBeVisible();
      await phoneBar(page).getByRole('button', { name: /Find/ }).tap();
      await press(
        phoneBar(page).getByRole('link', { name: /Inbox/ }),
        isMobile,
      );
      await expect(find).toBeHidden();
      await expect(inbox(page)).toBeVisible();
    });
  });
  /**
   * "Phone shell: Panel cards that open a Panel full screen" (issue 2329).
   */
  test.describe('a phone’s Dashboard is its Panel cards under their Sections, and a desk keeps the board', () => {
    test('draws a card per Panel with its count, later, late and first Item, a long name whole, and ends with Add a Panel; a desk draws every Panel', async ({
      page,
      isMobile,
    }) => {
      await openFirstWorkspace(page, isMobile);
      const tasks = uniqueTitle('Tasks');
      const long = uniqueTitle('A long Panel name that has to wrap whole on a phone');
      const notes = uniqueTitle('Notes');
      const cards = await giveAnEmptyDashboard(page, uniqueTitle('Cards'), [tasks, long, notes]);
      const [tasksPanel, longPanel, notesPanel] = cards.panels as [(typeof cards.panels)[number], (typeof cards.panels)[number], (typeof cards.panels)[number]];
      const late = uniqueTitle('Pay rent');
      const far = uniqueTitle('Plan the year');
      await giveToAPanel(page, tasksPanel, [late, far, uniqueTitle('Call Ada')]);
      const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA'); // clock-ok: late and later are read against the real clock's local day
      await arrange(page, 'set_due_date', { itemId: tasksPanel.itemIds[0], dueDate: day(-3) });
      await arrange(page, 'set_due_date', { itemId: tasksPanel.itemIds[1], dueDate: day(90) });
      // Two Sections among the Panels, saved the way the browser saves them.
      await arrange(page, 'save_layout', {
        dashboardId: cards.id,
        layoutId: randomUUID(),
        carriesSections: true,
        rows: [
          { height: null, cells: [{ panelId: tasksPanel.id, span: 12 }] },
          { height: null, title: 'This week', cells: [] },
          { height: null, cells: [{ panelId: longPanel.id, span: 12 }] },
          { height: null, title: 'Someday', cells: [] },
          { height: null, cells: [{ panelId: notesPanel.id, span: 12 }] },
        ],
      });
      await page.reload();
      await openDashboard(page, cards.name, isMobile);

      if (!isMobile) {
        // A desk keeps the board: every Panel, and no list of cards.
        for (const name of [tasks, long, notes]) await expect(page.getByRole('region', { name })).toBeVisible();
        await expect(page.locator('[data-phone-list]')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Add Panel' })).toBeVisible();
        return;
      }

      const list = page.locator('[data-phone-list]');
      await expect(list).toBeVisible();
      // The line on top, then each Panel under its Section's heading, and Add a Panel last.
      const order = await list.locator(':scope > *').evaluateAll((all) =>
        all.map((one) => one.getAttribute('data-phone-panel') ?? (one.tagName === 'P' ? 'summary' : (one.textContent ?? '').trim())),
      );
      expect(order).toEqual(['summary', tasks, 'This week', long, 'Someday', notes, '+ Add a Panel']);
      await expect(list.getByText('3 Panels · 2 items · 1 late')).toBeVisible();
      await expect(page.getByRole('region')).toHaveCount(0);

      const card = (name: string) => list.locator('[data-phone-panel]').filter({ hasText: name });
      // Two shown, one set aside as later, one late, and the first Item named.
      await expect(card(tasks)).toContainText('2 · 1 later');
      await expect(card(tasks)).toContainText('1 late');
      await expect(card(tasks)).toContainText(late);
      await expect(card(notes)).toContainText(/^[^]*0/);
      await expect(card(notes)).not.toContainText('late');
      // The long name is whole, wrapped over lines rather than cut off.
      const name = card(long).locator('span').nth(1);
      await expect(name).toHaveText(long);
      expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
      expect(await name.evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))).toBeGreaterThan(1.5);

      // Add a Panel asks the name the desk's Add Panel asks, and the new Panel is the last card.
      const added = uniqueTitle('Fresh');
      await press(page.getByRole('button', { name: '+ Add a Panel' }), isMobile);
      await page.getByLabel('Name of the new panel').fill(added);
      await page.getByLabel('Name of the new panel').press('Enter');
      await expect(card(added)).toBeVisible();
      await expect(list.locator(':scope > *').last()).toHaveText('+ Add a Panel');
      await expect(list.locator('[data-phone-panel]').last()).toHaveAttribute('data-phone-panel', added);

      // A Dashboard with no Panels is that button alone.
      const empty = await giveAnEmptyDashboard(page, uniqueTitle('Bare'));
      await page.reload();
      await openDashboard(page, empty.name, isMobile);
      await expect(list.locator(':scope > *')).toHaveCount(1);
      await expect(page.getByRole('button', { name: '+ Add a Panel' })).toBeVisible();
    });

    test('opens a Panel alone from its card, steps to the Panel before and after, goes back to the cards, and narrows the cards by the Dashboard filter', async ({
      page,
      isMobile,
    }) => {
      test.skip(!isMobile, 'a desk draws every Panel and has no cards to open');
      await openFirstWorkspace(page, isMobile);
      const [first, second, third] = [uniqueTitle('First'), uniqueTitle('Second'), uniqueTitle('Third')];
      const steps = await giveAnEmptyDashboard(page, uniqueTitle('Steps'), [first, second, third]);
      const [a, b, c] = steps.panels as [(typeof steps.panels)[number], (typeof steps.panels)[number], (typeof steps.panels)[number]];
      const high = uniqueTitle('Urgent');
      const plain = uniqueTitle('Reply to Bart');
      await giveToAPanel(page, a, [high]);
      await giveToAPanel(page, b, [plain]);
      await arrange(page, 'set_priority', { itemId: a.itemIds[0], priority: 'high' });
      await page.reload();
      await openDashboard(page, steps.name, isMobile);
      const list = page.locator('[data-phone-list]');
      const nav = page.locator('[data-phone-panel-nav]');
      const region = (name: string) => page.getByRole('region', { name, exact: true });
      const card = (name: string) => list.locator('[data-phone-panel]').filter({ hasText: name });

      // A tap opens the second Panel alone, naming the first and third either side.
      await press(card(second), isMobile);
      await expect(region(second)).toBeVisible();
      await expect(page.getByRole('region')).toHaveCount(1);
      await expect(nav.getByRole('button', { name: `‹ ${first}` })).toBeVisible();
      await expect(nav.getByRole('button', { name: `${third} ›` })).toBeVisible();

      // Next is the third, which has no next; previous goes back through the second to the first.
      await press(nav.getByRole('button', { name: `${third} ›` }), isMobile);
      await expect(region(third)).toBeVisible();
      await expect(nav.getByRole('button', { name: /›$/ })).toHaveCount(0);
      await press(nav.getByRole('button', { name: `‹ ${second}` }), isMobile);
      await expect(region(second)).toBeVisible();

      // A swipe on a row is the row's: it opens that row's Move to… window, and the Panel stays.
      await swipeRow(page, plain, 160);
      await expect(page.getByRole('dialog')).toContainText(plain);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(region(second)).toBeVisible();

      // ‹ Dashboard goes back to the cards, and so does Dashboard in the bar, which opens no sheet.
      await press(nav.getByRole('button', { name: new RegExp(`^${steps.name}`) }), isMobile);
      await expect(list).toBeVisible();
      await expect(page.getByRole('region')).toHaveCount(0);
      await press(card(first), isMobile);
      await expect(region(first)).toBeVisible();
      await press(phoneBar(page).getByRole('link', { name: /Dashboard/ }), isMobile);
      await expect(list).toBeVisible();
      await expect(dashboardsSheet(page)).toHaveCount(0);

      // The Dashboard filter's summary line sits above the cards, and the cards follow it.
      await press(dashboardTab(page, steps.name).getByRole('button', { name: 'Filter this dashboard' }), isMobile);
      await press(filterSheet(page).getByRole('group', { name: 'Priority' }).getByRole('button', { name: 'High' }), isMobile);
      await closeTheFilterSheet(page);
      const summary = page.getByRole('group', { name: 'Dashboard filter summary' });
      await expect(summary).toBeVisible();
      expect((await summary.boundingBox())!.y).toBeLessThan((await list.boundingBox())!.y);
      // The Panels with nothing high stay as cards reading 0, and the line counts them hidden.
      await expect(card(first)).toContainText('1');
      await expect(card(second)).toHaveText(new RegExp(`${second}\\s*0`));
      await expect(card(third)).toHaveText(new RegExp(`${third}\\s*0`));
      await expect(summary).toContainText('2 hidden');
      await expect(list.getByText('3 Panels · 1 item')).toBeVisible();

      // Going to a Panel from Find opens it alone.
      await press(phoneBar(page).getByRole('button', { name: /Find/ }), isMobile);
      const find = page.getByRole('dialog', { name: 'Find', exact: true });
      await find.getByRole('tab', { name: 'Panels' }).tap();
      await find.getByRole('searchbox').fill(third);
      await find.getByRole('button', { name: third }).tap();
      await expect(find).toBeHidden();
      await expect(region(third)).toBeVisible();
      await expect(page.getByRole('region')).toHaveCount(1);
    });
  });
});
