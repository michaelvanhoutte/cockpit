import {
  dashboardBar,
  dashboardsSheet,
  expect,
  inbox,
  openDashboardsSheet,
  openDashboard,
  openFirstWorkspace,
  phoneBar,
  press,
  test,
  uniqueTitle,
} from './support/app';
import {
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
});
