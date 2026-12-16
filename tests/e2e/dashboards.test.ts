import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import {
  capture,
  chooseTabAction,
  chooseWorkspaceAction,
  closeTheFilterSheet,
  dashboardBar,
  dashboardTab,
  dashboardTabs,
  dragDashboardTabOnto,
  expect,
  expectNoSidewaysScroll,
  filterSheet,
  inbox,
  itemRow,
  makeWorkspace,
  openAddDashboard,
  openDashboard,
  openFirstWorkspace,
  phoneBar,
  press,
  saveTheItem,
  setFormStatus,
  switchTo,
  test,
  uniqueTitle,
  showPanel,
} from './support/app';
import { arrange, giveAWorkspace, giveAnArrangement, giveAnEmptyDashboard, giveToAPanel } from './support/arrange';

/**
 * What is drawn on top at a point. A hit test cannot say: while a menu or a
 * window is open Radix makes everything outside it inert, which a hit test
 * skips, so the bar would be passed over even where it is painted over the
 * menu. Lifting that for the one question is what exposes paint order.
 */
const drawnOnTopAt = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([px, py]) => {
      const before = document.body.style.pointerEvents;
      document.body.style.pointerEvents = 'auto';
      const top = document.elementFromPoint(px!, py!);
      document.body.style.pointerEvents = before;
      return {
        inTheBar: !!top?.closest(
          '[role="search"][aria-label="Dashboard filter"], [role="group"][aria-label="Dashboard filter summary"]',
        ),
        role: top?.getAttribute('role') ?? top?.tagName.toLowerCase(),
      };
    },
    [x, y],
  );

/**
 * F3, because the bar, the field that grows in it and the address only exist in
 * a browser: the `+` is reached by a tap on a 480px screen and by a mouse on a
 * 1280px one, and landing on a dashboard by its own address is real navigation.
 *
 * It is not re-proving the naming rules, which
 * apps/api/tests/integration/http/dashboards.test.ts owns against a real store,
 * nor which view a workspace opens on, which
 * apps/web/tests/unit/router.test.tsx owns. This is the one walk that says the
 * capability works for a person.
 *
 * It adds its dashboard to a workspace it makes, not to a seeded one: every
 * spec in a run shares one database (support/app.ts), so a walk that filled
 * Work's bar would leave it filled for whatever ran next.
 */
test.describe('Dashboards', () => {
  test.describe('a dashboard you add is one you can switch to and come back to', () => {
    test('puts it in the bar, opens it empty, and is reachable by its address', async ({
      page,
      isMobile,
    }) => {
      // Its own workspace, which is what the note above promises: adding to
      // Work would leave its bar filled for whatever spec ran next.
      const workspace = uniqueTitle('Bookkeeping');
      await openFirstWorkspace(page, isMobile);
      await makeWorkspace(page, workspace, isMobile);
      await switchTo(page, workspace, isMobile);
      await expect(dashboardBar(page)).toBeInViewport();
      await expectNoSidewaysScroll(page);

      const name = uniqueTitle('Research');
      await openAddDashboard(page, isMobile);
      // The question says when to make a dashboard and offers to show one, which
      // is the moment somebody pressing `+` is asking. Matched on the opening
      // clause, so rewording the sentence around it does not re-break this walk.
      //
      // Walking away from it is not here: Escape closing the question and
      // adding nothing belongs to the shared dialog rather than to this bar,
      // and is proved on it (apps/web/tests/unit/components/DashboardBar.test.tsx
      // presses Escape after a refusal and finds the box empty on reopening).
      await expect(
        page.getByRole('dialog').getByText(/One for each thing you manage on its own/),
      ).toBeVisible();
      // Enter, not the button: adding a dashboard is a one-gesture thing you do
      // often, and a real key event is the only way to know the field takes it.
      await page.getByLabel('Name of the new dashboard').fill(name);
      await page.getByLabel('Name of the new dashboard').press('Enter');

      // In the bar, and open on it: adding one puts you on it, so this walk
      // does not have to switch first.
      const tab = dashboardBar(page).getByRole('link', { name });
      await expect(tab).toBeVisible();
      await expect(page.getByRole('heading', { name })).toBeVisible();
      // A dashboard you add is one you can file into: it arrives with a panel,
      // so the Inbox has a target from the moment the dashboard exists rather
      // than an empty sheet. Matched on the title the panel arrives under.
      await expect(page.getByRole('heading', { name: 'Panel 1' })).toBeVisible();
      await expectNoSidewaysScroll(page);

      // The Inbox is on screen either way, which is what says the bar holds
      // dashboards and the Inbox is not one of them: a tab in the same bar
      // where there is no room beside, and already there where there is
      // ("Show the Inbox beside the dashboards instead of as a tab", issue
      // 117). Which of the two, and that they fit, is tests/e2e/inbox.test.ts.
      const address = page.url();
      if (isMobile) {
        await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
      }
      await expect(inbox(page)).toBeVisible();

      // Reachable by its own address, which is what makes a dashboard something
      // you can link to and come back to.
      await page.goto(address);
      await expect(page.getByRole('heading', { name })).toBeVisible();
    });
  });

  test.describe('a dashboard you move is where you put it in the bar', () => {
    /**
     * F3, and the drag exists nowhere below a browser at all - where the
     * pointer is over the bar is measured from the tabs' rectangles, and jsdom
     * has no layout engine to give it any. What the drag's answer does is
     * settled in apps/web/tests/unit/components/DashboardBar.test.tsx, and that
     * the server keeps the order in
     * apps/api/tests/integration/http/dashboards.test.ts.
     *
     * Desktop only: dragging a tab is a mouse gesture with no keyboard or
     * touch alternative, the same as the workspace strip above.
     */
    test('moves it when its tab is dragged over another, and the order survives a reload', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'a drag is the pointer’s; a finger has no way to move a tab');
      // Its own workspace, for the reason every walk here makes one: the run
      // shares one database, and a reordered bar would stay reordered for
      // whatever ran next.
      const workspace = uniqueTitle('Bookkeeping');
      await openFirstWorkspace(page, isMobile);
      await makeWorkspace(page, workspace, isMobile);
      await switchTo(page, workspace, isMobile);

      const mover = uniqueTitle('Mover');
      await openAddDashboard(page, isMobile);
      await page.getByLabel('Name of the new dashboard').fill(mover);
      await page.getByLabel('Name of the new dashboard').press('Enter');
      await expect(page.getByRole('heading', { name: mover })).toBeVisible();
      // Added after the one the workspace arrives with, which is what the drag
      // is about to change - and a walk that never saw it there would not know
      // the move happened.
      await expect.poll(async () => placesApart(await dashboardTabs(page), mover)).toBe(1);

      // Armed before the gesture, because the answer is what the reload below
      // has to come after: the bar paints a move before the server agrees, so
      // the poll under the drag is satisfied by the preview alone and a reload
      // fired on it would cancel the request in flight and read back an order
      // nothing ever wrote.
      const kept = page.waitForResponse(
        (response) =>
          response.url().endsWith('/v1/commands/reorder_dashboards') && response.status() === 200,
      );

      await dragDashboardTabOnto(page, mover, 'Dashboard 1');

      await expect.poll(async () => placesApart(await dashboardTabs(page), mover)).toBe(-1);
      await kept;

      // Read back from the server rather than painted: the bar shows a move
      // before the server has agreed, so only a reload says the order was kept
      // rather than merely drawn.
      await page.reload();
      await expect.poll(async () => placesApart(await dashboardTabs(page), mover)).toBe(-1);
      await expectNoSidewaysScroll(page);
    });

    /** Where the moved tab sits relative to the one the workspace arrived with. */
    function placesApart(tabs: string[], mover: string): number {
      return tabs.indexOf(mover) - tabs.indexOf('Dashboard 1');
    }
  });

  test.describe('deleting the dashboard you are on leaves you somewhere that works', () => {
    test('renames one on its own tab, and lands elsewhere after deleting it', async ({
      page,
      isMobile,
    }) => {
      // Its own workspace: every spec in a run shares one database, and a walk
      // that deleted a dashboard out of Work would take it from whatever ran
      // next.
      const workspace = uniqueTitle('Bookkeeping');
      await openFirstWorkspace(page, isMobile);
      await makeWorkspace(page, workspace, isMobile);
      await switchTo(page, workspace, isMobile);

      const doomed = uniqueTitle('Recherche');
      await openAddDashboard(page, isMobile);
      await page.getByLabel('Name of the new dashboard').fill(doomed);
      await page.getByLabel('Name of the new dashboard').press('Enter');
      await expect(page.getByRole('heading', { name: doomed })).toBeVisible();
      // The dashboard being deleted is the one being looked at.
      const itsAddress = page.url();

      // From the bar's own visible "…" this time, rather than the tab's
      // right-click - the same entries, from the same list ("Give the open
      // workspace and dashboard their own "…", and split the header's menu
      // into settings and you", issue 567). The form it opens is a dialog
      // over the workspace rather than a screen, which is a stacking and
      // focus-trapping question only a browser answers.
      const renamed = uniqueTitle('Renamed');
      await chooseTabAction(page, dashboardTab(page, doomed), 'Edit…', isMobile);
      await page.getByLabel(`Name of ${doomed}`).fill(renamed);
      await press(page.getByRole('button', { name: 'Save' }), isMobile);
      // In the bar, which is the only place a dashboard's name is now: the
      // list that used to hold a second copy of it is gone.
      await expect(dashboardTab(page, renamed)).toBeVisible();

      await chooseTabAction(page, dashboardTab(page, renamed), 'Delete', isMobile);
      // Its one panel is the one it arrived with, and the question names what
      // goes with the dashboard rather than only that it is going. The
      // "nothing on it" wording is reachable only after that panel has been
      // deleted, and is proved on the question itself
      // (apps/web/tests/unit/components/DashboardBar.test.tsx).
      await expect(page.getByText(`Delete ${renamed}? Its one panel goes with it.`)).toBeVisible();
      await press(page.getByRole('button', { name: `Yes, delete ${renamed}` }), isMobile);

      // Somewhere that works: a dashboard that is still there, and no tab in
      // the bar pointing at the one that has gone. The workspace moved
      // underneath by itself, the dashboard deleted being the one being looked
      // at.
      await expect(dashboardBar(page).getByRole('link', { name: renamed })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Dashboard 1' })).toBeVisible();
      expect(page.url()).not.toBe(itsAddress);
      await expectNoSidewaysScroll(page);
    });
  });

  test.describe('a person reads every item from All items', () => {
    /**
     * F3, because only a browser has the real tab, address and item form
     * together, on a mouse at 1280px and a finger at 480px. Which items the
     * table lists, how a row reads and how a header orders it is
     * apps/web/tests/unit/allItems.test.ts, and that the address turns the tab
     * on is apps/web/tests/unit/router.test.tsx.
     */
    test('shows the tab from the workspace’s menu, lists a finished item, and reopens it from its form', async ({
      page,
      isMobile,
    }) => {
      // Its own workspace, for the reason the walks above give.
      const workspace = uniqueTitle('Bookkeeping');
      await openFirstWorkspace(page, isMobile);
      await makeWorkspace(page, workspace, isMobile);
      await switchTo(page, workspace, isMobile);

      // A finished item, which no list shows: finished from its form.
      const finished = uniqueTitle('Filed the return');
      if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
      await capture(page, finished, isMobile);
      await press(itemRow(page, finished).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
      await setFormStatus(page, 'done', isMobile);
      await saveTheItem(page, isMobile);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(itemRow(page, finished)).toHaveCount(0);

      await openDashboard(page, 'Dashboard 1', isMobile);
      await expect(dashboardBar(page).getByRole('link', { name: 'All items' })).toHaveCount(0);
      await chooseWorkspaceAction(page, workspace, 'Show All items tab', isMobile);

      // After the dashboards, and open on it: the tab is the one marked, the
      // dashboard behind it is not.
      const tab = dashboardBar(page).getByRole('link', { name: 'All items' });
      await expect(tab).toBeVisible();
      await press(tab, isMobile);
      await expect(page).toHaveURL(/\/items$/);
      await expect(tab).toHaveClass(/(^|\s)active(\s|$)/);
      // A phone's bar holds only the screen it is on, so the Dashboard is not in it at all.
      if (isMobile) await expect(dashboardTab(page, 'Dashboard 1')).toHaveCount(0);
      else await expect(dashboardTab(page, 'Dashboard 1')).not.toHaveClass(/(^|\s)active(\s|$)/);
      const row = page.getByRole('row').filter({ hasText: finished });
      await expect(row).toContainText('Done');
      await expect(row).toContainText('Inbox');
      await expectNoSidewaysScroll(page);

      // A reload lands on the same table: the address and the remembered tab.
      await page.reload();
      await expect(row).toBeVisible();
      await expect(tab).toHaveClass(/(^|\s)active(\s|$)/);

      // Narrowed from the tab's funnel to what is finished: no row of another
      // status is left, and the finished one is.
      await press(tab.getByRole('button', { name: 'Filter All items' }), isMobile);
      await press(
        page.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Done', exact: true }),
        isMobile,
      );
      // A phone's filter is a sheet over the page, which hides the table from a
      // role query until it is closed - and closed before the funnel is reachable.
      if (isMobile) await closeTheFilterSheet(page);
      await expect(row).toBeVisible();
      await expect(page.getByRole('row').filter({ hasNotText: 'Done' })).toHaveCount(1); // the header
      await press(tab.getByRole('button', { name: 'Clear the filter and close it' }), isMobile);
      await expect(page.getByRole('group', { name: 'Status' })).toHaveCount(0);

      // The row opens its form, and the Status control reopens the item.
      await press(row.getByRole('button', { name: finished }), isMobile);
      await setFormStatus(page, 'to_do', isMobile);
      await saveTheItem(page, isMobile);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(row).toContainText('To do');

      // Then paged: sixty more items made through the API, since sixty captures
      // by hand is a minute spent on nothing this proves (that paging is by
      // count is apps/web/tests/unit/components/AllItemsBoard.test.tsx).
      const workspaceId = new URL(page.url()).pathname.split('/')[2]!;
      for (let at = 0; at < 60; at += 1) {
        const sent = await page.request.post('/v1/commands/capture_item', {
          data: {
            commandId: randomUUID(),
            issuedAt: new Date().toISOString(),
            workspaceId,
            itemId: randomUUID(),
            message: uniqueTitle(`Entry ${at}`),
          },
        });
        expect(sent.ok(), `capturing from outside failed: ${sent.status()}`).toBe(true);
      }
      await page.reload();

      // The header row and fifty items, then the rest of the sixty-one.
      const rows = page.getByRole('row');
      await expect(rows).toHaveCount(51);
      await press(page.getByRole('button', { name: 'Show more' }), isMobile);
      await expect.poll(() => rows.count()).toBe(62);
    });

    /**
     * F3, because only the whole app shows both halves at once: the Workspace
     * opened without an Item finished days ago, and All items fetching it. Which
     * Items opening brings is
     * apps/api/tests/integration/http/workspace-read-finished.test.ts.
     */
    test('opens a Workspace without an Item finished days ago, which All items lists where it was filed', async ({
      page,
      isMobile,
    }) => {
      await openFirstWorkspace(page, isMobile);
      const workspace = await giveAWorkspace(page, uniqueTitle('Household'));
      await page.reload();
      await switchTo(page, workspace.name, isMobile);
      const board = await giveAnEmptyDashboard(page, uniqueTitle('Bills'), [uniqueTitle('Rent')]);
      const panel = board.panels[0]!;
      // Captured, filed and finished days before now: the store judges a day by
      // its own clock, and a change older than one it follows is not applied.
      const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString(); // clock-ok: the store reads its own clock, which the walk cannot inject
      const [paid, due] = [uniqueTitle('Paid the October rent'), uniqueTitle('Pay the November rent')];
      const ids = [randomUUID(), randomUUID()];
      for (const [at, message] of [paid, due].entries()) {
        await arrange(page, 'capture_item', { itemId: ids[at], message, issuedAt: daysAgo(3) });
        await arrange(page, 'add_item_to_panel', { itemId: ids[at], panelId: panel.id, order: ids.slice(0, at + 1), issuedAt: daysAgo(3) });
      }
      await arrange(page, 'set_done', { itemId: ids[0], done: true, issuedAt: daysAgo(2) });
      await page.reload();

      await openDashboard(page, board.name, isMobile);
      const onThePanel = page.getByRole('region', { name: panel.name });
      await expect(onThePanel.getByText(due)).toBeVisible();
      await expect(onThePanel.getByText(paid)).toHaveCount(0);

      await chooseWorkspaceAction(page, workspace.name, 'Show All items tab', isMobile);
      await press(dashboardBar(page).getByRole('link', { name: 'All items' }), isMobile);
      const row = page.getByRole('row').filter({ hasText: paid });
      await expect(row).toContainText('Done');
      await expect(row).toContainText(panel.name);
    });

    /**
     * "Endings: All items and connected apps can't see how an Item ended" (issue
     * 1957). Which Items the Ending filter keeps is L1 (dashboard-filter.test.ts)
     * and the Status column and chips are F1 (AllItemsBoard.test.tsx); this is
     * that a person reads each ending as its row's Status, and in its form
     * ("Item status: a closed Item's ending shows nowhere but a hidden All items
     * column", issue 2135), and narrows to one.
     */
    test('shows how each finished Item ended on its row, narrows to one ending, and Done keeps every ending', async ({
      page,
      isMobile,
    }) => {
      await openFirstWorkspace(page, isMobile);
      const workspace = await giveAWorkspace(page, uniqueTitle('Job search'));
      await page.reload();
      await switchTo(page, workspace.name, isMobile);
      const board = await giveAnEmptyDashboard(page, uniqueTitle('Hunt'), [uniqueTitle('Interviews')]);
      const panel = board.panels[0]!;
      const [rejected, withdrew] = [randomUUID(), randomUUID()];
      await arrange(page, 'set_panel_stages', {
        panelId: panel.id,
        stages: {
          use: 'own',
          listId: randomUUID(),
          stages: [{ id: randomUUID(), name: 'Interviewing' }],
          endings: [{ id: rejected, name: 'Rejected' }, { id: withdrew, name: 'Withdrew' }],
        },
      });
      const [northwind, brightwave, tessellate, plain] = [
        uniqueTitle('Northwind Labs'),
        uniqueTitle('Brightwave'),
        uniqueTitle('Tessellate'),
        uniqueTitle('Plain Co'),
      ];
      await giveToAPanel(page, panel, [northwind, brightwave, tessellate, plain]);
      await arrange(page, 'set_done', { itemId: panel.itemIds[0], done: true, endingId: rejected });
      await arrange(page, 'set_done', { itemId: panel.itemIds[1], done: true, endingId: rejected });
      await arrange(page, 'set_done', { itemId: panel.itemIds[2], done: true, endingId: withdrew });
      await arrange(page, 'set_done', { itemId: panel.itemIds[3], done: true });
      await page.reload();

      await chooseWorkspaceAction(page, workspace.name, 'Show All items tab', isMobile);
      const tab = dashboardBar(page).getByRole('link', { name: 'All items' });
      await press(tab, isMobile);
      const rowOf = (title: string) => page.getByRole('row').filter({ hasText: title });
      const reads = (title: string, ending: string) =>
        expect(rowOf(title).getByText(ending, { exact: true }).locator('visible=true')).toBeVisible();
      await reads(northwind, 'Rejected');
      await reads(tessellate, 'Withdrew');
      await expect(rowOf(plain).getByText(/Rejected|Withdrew/)).toHaveCount(0);
      await expectNoSidewaysScroll(page);

      // Its form names the same status as its row (issue 2135).
      await press(rowOf(northwind).getByRole('button', { name: northwind }), isMobile);
      await expect(page.getByRole('dialog')).toContainText('Rejected');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // Narrowed to Rejected: the other endings and the plain close are gone.
      await press(tab.getByRole('button', { name: 'Filter All items' }), isMobile);
      await press(page.getByRole('group', { name: 'Ending' }).getByRole('button', { name: 'Rejected', exact: true }), isMobile);
      if (isMobile) await closeTheFilterSheet(page);
      await expect(rowOf(northwind)).toBeVisible();
      await expect(rowOf(brightwave)).toBeVisible();
      await expect(rowOf(tessellate)).toHaveCount(0);
      await expect(rowOf(plain)).toHaveCount(0);

      // Status Done with no ending chosen lists every finished Item, whatever its ending.
      // The bar is still open on a desk; a phone's summary line opens the sheet again.
      if (isMobile) await press(page.getByRole('group', { name: 'Dashboard filter summary' }).getByText('Edit'), isMobile);
      await press(page.getByRole('group', { name: 'Ending' }).getByRole('button', { name: 'Rejected', exact: true }), isMobile);
      await press(page.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Done', exact: true }), isMobile);
      if (isMobile) await closeTheFilterSheet(page);
      for (const title of [northwind, brightwave, tessellate, plain]) await expect(rowOf(title)).toBeVisible();
    });
  });

  test.describe('an open filter bar stays in view, and opening it starts from the top', () => {
    /**
     * F3, because a pinned bar and a scroll position exist only where something
     * is laid out and scrolled, which jsdom does neither of. A short window keeps
     * the Panels needed to scroll it few. A Dashboard and All items share the
     * scrolling element, the bar and the funnel's press handler, so one walk
     * covers both rather than one each.
     */
    test('pins the bar under the dashboard bar, scrolls to the top only when it opens, and leaves a switch where it was', async ({
      page,
      isMobile,
    }) => {
      const workspace = uniqueTitle('Bookkeeping');
      await openFirstWorkspace(page, isMobile);
      await makeWorkspace(page, workspace, isMobile);
      await switchTo(page, workspace, isMobile);
      // **A phone folds the filter into a summary line and a sheet.** Folded into this walk
      // rather than walked apart, which the Dashboards ceiling leaves no room for: the same
      // funnel, bar and pinned row. It is F3 because what fits on one line is layout and a
      // swipe is a touch gesture. Which conditions the line names, in what order, and what
      // each tap stores is apps/web/tests/unit/components/DashboardBar.test.tsx's.
      if (isMobile) {
        await openDashboard(page, 'Dashboard 1', isMobile);
        await press(dashboardTab(page, 'Dashboard 1').getByRole('button', { name: 'Filter this dashboard' }), isMobile);
        const sheet = filterSheet(page);
        await expect(sheet).toBeVisible();
        // Every condition at once.
        const within = (group: string, name: string) =>
          press(sheet.getByRole('group', { name: group }).getByRole('button', { name, exact: true }), isMobile);
        await within('Status', 'To do');
        await within('Status', 'In progress');
        await within('Priority', 'High');
        await within('Priority', 'Normal');
        await within('Priority', 'Low');
        await sheet.getByRole('combobox').selectOption({ label: 'This week' });
        await sheet.getByRole('searchbox', { name: 'Containing' }).fill('invoice');
        await within('Attachments', 'With');
        await press(sheet.getByRole('button', { name: 'Agent running' }), isMobile);

        // **A swipe down on the handle closes it**, and keeps what was set.
        const box = (await sheet.boundingBox())!;
        const x = box.x + box.width / 2;
        const y = box.y + 12;
        const touch = await page.context().newCDPSession(page);
        const at = (type: 'touchStart' | 'touchMove' | 'touchEnd', dy: number) =>
          touch.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + dy }],
          });
        await at('touchStart', 0);
        for (const dy of [30, 80, 140]) await at('touchMove', dy);
        await at('touchEnd', 140);
        await expect(sheet).toHaveCount(0);

        // **One row, and the rest as +n.** The line is as tall as one pill and
        // names where the others went.
        const line = page.getByRole('group', { name: 'Dashboard filter summary' });
        await expect(line).toBeVisible();
        await expect(line.getByText(/^\+\d+$/)).toBeVisible();
        const lineBox = (await line.boundingBox())!;
        const pill = (await line.getByText('To do', { exact: true }).boundingBox())!;
        expect(lineBox.height, 'the summary is one row tall').toBeLessThan(pill.height * 2.5);
        expect(lineBox.x + lineBox.width, 'and inside the screen').toBeLessThanOrEqual(page.viewportSize()!.width);
        await expectNoSidewaysScroll(page);

        // Kept across a reload, and cleared by its own ×.
        await page.reload();
        await expect(line).toBeVisible();
        await press(line.getByRole('button', { name: 'Clear the filter' }), isMobile);
        await expect(line).toHaveCount(0);
      }

      await page.setViewportSize({ width: page.viewportSize()!.width, height: 280 });

      const scroller = page.locator('[data-drag-scroll="dashboard"]');
      // A phone pins the one-line summary of a filter that is on; a desk pins the bar.
      const bar = isMobile
        ? page.getByRole('group', { name: 'Dashboard filter summary' })
        : page.getByRole('search', { name: 'Dashboard filter' });
      // The funnel opens the bar, or on a phone the sheet - where a filter is set
      // and the sheet closed, since the summary is what stays pinned.
      const openTheFilter = async (funnelButton: Locator) => {
        await press(funnelButton, isMobile);
        if (!isMobile) return;
        await press(filterSheet(page).getByRole('group', { name: 'Priority' }).getByRole('button', { name: 'High' }), isMobile);
        await closeTheFilterSheet(page);
      };
      const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
      const reach = () => scroller.evaluate((el) => el.scrollHeight - el.clientHeight);
      const scrollDown = async (to: 'bottom' | number) => {
        await scroller.evaluate((el, at) => {
          el.scrollTop = at === 'bottom' ? el.scrollHeight : at;
        }, to);
        await expect.poll(scrollTop).toBeGreaterThan(0);
      };
      // Directly under the dashboard bar: flush with the top of the element that
      // scrolls, and wholly inside the window.
      const expectPinned = async () => {
        await expect(bar).toBeVisible();
        const barBox = (await bar.boundingBox())!;
        const scrollerBox = (await scroller.boundingBox())!;
        expect(Math.abs(barBox.y - scrollerBox.y), 'the bar sits at the top of the scroller').toBeLessThanOrEqual(8);
        expect(barBox.y + barBox.height).toBeLessThanOrEqual(page.viewportSize()!.height);
        const barOfDashboards = (await dashboardBar(page).boundingBox())!;
        expect(barBox.y).toBeGreaterThanOrEqual(barOfDashboards.y + barOfDashboards.height - 1);
      };
      const funnel = (name: string) =>
        dashboardTab(page, 'Dashboard 1').getByRole('button', { name });
      // **Setup is not the behaviour**, so it goes through the API in one go and
      // the page is read once: Panels to scroll through (a short window alone
      // does not hold a Dashboard taller than it once the bar closes and takes
      // its own height back), a second Dashboard with its own, and enough items
      // that All items is taller than the window.
      await openDashboard(page, 'Dashboard 1', isMobile);
      await chooseWorkspaceAction(page, workspace, 'Show All items tab', isMobile);
      const [, , workspaceId, , dashboardId] = new URL(page.url()).pathname.split('/');
      const send = async (command: string, data: Record<string, unknown>) => {
        const sent = await page.request.post(`/v1/commands/${command}`, {
          data: { commandId: randomUUID(), issuedAt: new Date().toISOString(), workspaceId, ...data },
        });
        expect(sent.ok(), `${command} from outside failed: ${sent.status()} ${await sent.text()}`).toBe(true);
      };
      const other = uniqueTitle('Elsewhere');
      const otherId = randomUUID();
      await send('add_dashboard', { dashboardId: otherId, panelId: randomUUID(), name: other });
      // The Panels that give Dashboard 1 its height hold High items, because a
      // filter hides a Panel it leaves empty and a Dashboard of hidden Panels
      // has nothing to scroll.
      const tall = [0, 1, 2].map(() => ({
        panelId: randomUUID(),
        itemIds: Array.from({ length: isMobile ? 20 : 4 }, () => randomUUID()),
      }));
      await Promise.all([
        ...tall.map(({ panelId }, at) =>
          send('add_panel', { dashboardId: dashboardId!, panelId, name: `Extra ${at}` }),
        ),
        ...[0, 1].map((at) =>
          send('add_panel', { dashboardId: otherId, panelId: randomUUID(), name: `Other ${at}` }),
        ),
        ...tall.flatMap(({ itemIds }) =>
          itemIds.map((itemId) =>
            send('capture_item', {
              itemId,
              message: uniqueTitle('High'),
              priority: 'high',
            }),
          ),
        ),
        ...Array.from({ length: 12 }, (_, at) =>
          send('capture_item', {
            itemId: randomUUID(),
            message: uniqueTitle(`Entry ${at}`),
          }),
        ),
      ]);
      // One Panel's items go on in turn, since each names the order so far.
      await Promise.all(
        tall.map(async ({ panelId, itemIds }) => {
          for (let at = 0; at < itemIds.length; at += 1) {
            await send('add_item_to_panel', { itemId: itemIds[at]!, panelId, order: itemIds.slice(0, at + 1) });
          }
        }),
      );
      await page.reload();
      // A phone's Dashboard is cards that fit the screen: what scrolls is a Panel opened from one, so it is given enough Items.
      await showPanel(page, 'Extra 0', isMobile);

      // **A Dashboard.**
      await expect.poll(reach).toBeGreaterThan(150);
      await scrollDown('bottom');
      await openTheFilter(funnel('Filter this dashboard'));
      await expect(bar).toBeVisible();
      await expect.poll(scrollTop, 'opening the bar goes to the top').toBe(0);

      await scrollDown('bottom');
      await expectPinned();

      // **Menus and windows draw above it.** The bar is only pinned usefully
      // if it never hides what opens over it. By selector, since a modal hides
      // what is behind it from role queries; paint order exists only in a real
      // layout, hence F3. Item-row submenus take their level from the same
      // `z-floating` the menus do, so they are not walked apart.
      // By selector, since an open menu hides the bar from role queries too.
      const drawn = page.locator(
        isMobile
          ? '[role="group"][aria-label="Dashboard filter summary"]'
          : '[role="search"][aria-label="Dashboard filter"]',
      );
      const filterButton = (await drawn.getByText('High', { exact: true }).boundingBox())!;
      if (!isMobile) {
        // A desk's profile menu, too tall for the room under its button in a
        // window this short, opens beside it and lies over the bar (a menu
        // opens where all of it fits, `docs/product/across-the-app.md`).
        await press(page.getByRole('button', { name: 'Profile' }), isMobile);
        const shortcuts = page.getByRole('menuitem', { name: 'Keyboard shortcuts' });
        await expect(shortcuts).toBeVisible();
        // The entry is pressed where it lies over the bar: the walk means
        // nothing unless that point really is inside both. The first entry
        // that reaches into the bar is the one tried, since where the menu
        // starts depends on how tall the header above it is.
        const barBox = (await drawn.boundingBox())!;
        let under: Locator | undefined;
        for (const candidate of await page.getByRole('menuitem').all()) {
          const box = await candidate.boundingBox();
          if (box && box.y < barBox.y + barBox.height && box.y + box.height > barBox.y) {
            under = candidate;
            break;
          }
        }
        expect(under, 'some entry of the menu lies over the bar').toBeDefined();
        const entry = (await under!.boundingBox())!;
        const y = Math.max(entry.y, barBox.y) + 3;
        expect(y, 'the point is inside the entry').toBeLessThan(entry.y + entry.height);
        expect(y, 'and inside the bar').toBeLessThan(barBox.y + barBox.height);
        expect(await drawnOnTopAt(page, entry.x + entry.width / 2, y)).toEqual({
          inTheBar: false,
          role: 'menuitem',
        });
        await shortcuts.hover();
        await page.keyboard.press('Escape');
        await expect(shortcuts).toHaveCount(0);
        await press(page.getByRole('button', { name: 'Profile' }), isMobile);
        await shortcuts.click();
        await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
      } else {
        await openAddDashboard(page, isMobile);
        await expect(page.getByRole('dialog')).toBeVisible();
      }
      // Whichever window is open, its dimming is what is on top where a filter
      // button is, so a press there is not a press on a filter.
      const top = await drawnOnTopAt(
        page,
        filterButton.x + filterButton.width / 2,
        filterButton.y + filterButton.height / 2,
      );
      expect(top.inTheBar, 'the bar is drawn over the dimming').toBe(false);
      await page.keyboard.press('Escape');
      // A phone asked for the name from the Dashboards sheet, which Escape returns to.
      if (isMobile) await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // Filtered and scrolled: clearing closes the bar and goes nowhere. A phone
      // was filtered by opening the sheet above.
      if (!isMobile) await press(bar.getByRole('button', { name: 'High' }), isMobile);
      await scrollDown(200);
      await press(funnel('Clear the filter and close it'), isMobile);
      await expect(bar).toHaveCount(0);
      // Not zero: the bar's own height leaves with it and the Panels follow, but
      // nothing takes the Dashboard to its top.
      expect(await scrollTop(), 'closing does not scroll to the top').toBeGreaterThan(0);

      // **A switch to a filtered Dashboard.** The first is filtered again and
      // left; a second is scrolled down; the first's filled funnel comes back
      // to it without taking it to the top. Not on a phone: the other Dashboard is
      // cards that fit the screen, and leaving a Dashboard forgets the Panel opened
      // on it, so no scroll is kept to be walked.
      if (!isMobile) {
        await press(funnel('Filter this dashboard'), isMobile);
        await press(bar.getByRole('button', { name: 'High' }), isMobile);
        await openDashboard(page, other, isMobile);
        await expect(page.getByRole('heading', { name: other, level: 2 })).toBeVisible();
        await expect.poll(reach).toBeGreaterThan(100);
        await scrollDown(100);
        await press(dashboardTab(page, 'Dashboard 1').getByRole('img', { name: 'This dashboard is filtered' }), isMobile);
        await expect(page.getByRole('heading', { name: 'Dashboard 1', level: 2 })).toBeVisible();
        await expect(bar).toBeVisible();
        expect(await scrollTop(), 'a switch does not scroll').toBeGreaterThan(0);
        await press(funnel('Clear the filter and close it'), isMobile);
      }

      // **All items.**
      const tab = dashboardBar(page).getByRole('link', { name: 'All items' });
      await press(tab, isMobile);
      await expect(page).toHaveURL(/\/items$/);
      await expect.poll(reach).toBeGreaterThan(150);
      await scrollDown('bottom');
      await openTheFilter(tab.getByRole('button', { name: 'Filter All items' }));
      await expect(bar).toBeVisible();
      await expect.poll(scrollTop, 'opening the bar goes to the top').toBe(0);
      await scrollDown('bottom');
      await expectPinned();
    });
  });
  test.describe('going to a Find result or a Panel ends with it in view, and Esc puts the Dashboard back, as the column hides and the Panels rewrap', () => {
    /**
     * F3, because only a real layout widens the Dashboard into the column's room,
     * rewraps the Panels under the row picked and scrolls; what the click pair
     * asks for is apps/web/tests/unit (components/PanelList), and which row the
     * hold keeps is apps/web/tests/unit/panels/holding.test.ts. One walk of one
     * Dashboard: Panels of medium columns, the found Item in the last, a row
     * picked near the top, so the hidden column moves the row held and the scroll
     * to the result has to win over it.
     */
    test('click and double-click go to the Item, ↓ then Esc is back, Go to panel and » leave it where it ought to be, and a double-click opens the Item double-clicked, with every other row left shut', async ({
      page,
      isMobile,
    }) => {
      // The column is not drawn on a phone.
      test.skip(isMobile, 'Find item has no column on a phone');
      await page.setViewportSize({ width: 1500, height: 900 });
      await openFirstWorkspace(page, isMobile);
      const workspace = await giveAWorkspace(page, uniqueTitle('Notes'));
      await page.reload();
      await switchTo(page, workspace.name, isMobile);
      const names = ['Reading', 'Writing', 'Errands', 'Calls'].map((name) => uniqueTitle(name));
      const board = await giveAnEmptyDashboard(page, uniqueTitle('Thoughts'), names);
      // Thirteen Items on all but the third Panel, the found one the eleventh of the last: the page is tall enough to scroll, and the one that is not has only to be there.
      const itemsOf = (panel: number) => Array.from({ length: panel === 2 ? 4 : 13 }, (_, at) => uniqueTitle(`P${panel} Item ${at}`));
      const titles = names.map((_, panel) => itemsOf(panel));
      const found = titles[3]![10]!;
      for (const [at, panel] of board.panels.entries()) {
        await giveToAPanel(page, panel, titles[at]!);
        await arrange(page, 'set_panel_settings', { panelId: panel.id, columns: 'medium' });
      }
      await giveAnArrangement(page, board, [
        { panels: [board.panels[0]!] },
        { panels: [board.panels[1]!] },
        { panels: [board.panels[2]!, board.panels[3]!], height: 420 },
      ]);
      await page.reload();
      await openDashboard(page, board.name, isMobile);

      const scroller = page.locator('[data-drag-scroll="dashboard"]');
      const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
      const rowOf = (name: string, title: string) =>
        page.getByRole('region', { name }).getByRole('listitem').filter({ hasText: title });
      const target = rowOf(names[3]!, found);
      const pickedRow = rowOf(names[0]!, titles[0]![9]!);
      const find = page.getByRole('complementary', { name: 'Find item' });
      const list = page.getByRole('complementary', { name: 'Go to panel' });
      const result = find.getByRole('button', { name: new RegExp(`^${found}`) });
      /** Waits until the Dashboard's scroll and height have not moved for a dozen frames. */
      const stoodStill = () =>
        scroller.evaluate(
          (box) =>
            new Promise<void>((resolve) => {
              let last = '';
              let still = 0;
              const tick = () => {
                const now = `${box.scrollTop}/${box.scrollHeight}`;
                still = now === last ? still + 1 : 0;
                last = now;
                if (still >= 12) resolve();
                else requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            }),
        );
      const inView = async (row: Locator) => {
        const at = (await row.boundingBox())!;
        const view = (await scroller.boundingBox())!;
        return at.y >= view.y && at.y + at.height <= view.y + view.height;
      };
      const scrollTo = async (top: number) => {
        await scroller.evaluate((box, to) => (box.scrollTop = to), top);
        await stoodStill();
      };
      const pick = async () => {
        await pickedRow.click();
      };
      const openFind = async () => {
        await page.keyboard.press('f');
        await expect(page.getByRole('searchbox', { name: /^Find an Item/ })).toBeFocused();
        await page.keyboard.type(found);
        await expect(result).toBeVisible();
      };

      // **Where a hold would move the row picked**: the column hidden with », nothing gone to, keeps it at its height.
      await scrollTo(250);
      await pick();
      await expect(pickedRow).toBeVisible();
      const heldAt = (await pickedRow.boundingBox())!.y;
      await openFind();
      await page.getByRole('button', { name: 'Hide Find item' }).click();
      await expect(find).toHaveCount(0);
      await stoodStill();
      expect(Math.abs((await pickedRow.boundingBox())!.y - heldAt), 'the row picked stays at its height').toBeLessThan(1);

      // **A click on a result**: its row in view, outlined and focused, though the Panels rewrap under the row picked.
      await openFind();
      await result.click();
      await expect(find).toHaveCount(0);
      await expect(target).toBeFocused();
      await expect(target).toHaveAttribute('data-shown', '');
      await stoodStill();
      expect(await inView(target), 'the row clicked is in view').toBe(true);
      // The person's wheel takes the scroll back, and nothing scrolls them away again.
      await scroller.hover();
      await page.mouse.wheel(0, -150);
      await stoodStill();
      const wheeled = await scrollTop();
      await page.waitForTimeout(500);
      expect(Math.abs((await scrollTop()) - wheeled)).toBeLessThan(1);

      // **↓ to the result, then Esc**: the scroll F was pressed at.
      await scrollTo(0);
      await openFind();
      await page.keyboard.press('ArrowDown');
      await expect(target).toHaveAttribute('data-shown', '');
      await page.keyboard.press('Escape');
      await expect(find).toHaveCount(0);
      await stoodStill();
      expect(await scrollTop(), 'back where F was pressed').toBeLessThan(2);
      await scrollTo(250);
      await openFind();
      await page.keyboard.press('ArrowDown');
      await expect(target).toHaveAttribute('data-shown', '');
      await page.keyboard.press('Escape');
      await expect(find).toHaveCount(0);
      await stoodStill();
      expect(Math.abs((await scrollTop()) - 250), 'back where F was pressed').toBeLessThan(2);

      // **A Panel in Go to panel**: its header at the top, or as far as the page goes.
      await scrollTo(0);
      await page.keyboard.press('g');
      await expect(list).toBeVisible();
      await list.getByRole('button', { name: new RegExp(`^${names[3]}`) }).click();
      await expect(list).toHaveCount(0);
      await stoodStill();
      const header = page.getByRole('region', { name: names[3]! }).locator('header');
      const nearTheTop = Math.abs((await header.boundingBox())!.y - (await scroller.boundingBox())!.y) < 2;
      const atTheEnd = await scroller.evaluate((box) => box.scrollHeight - box.clientHeight - box.scrollTop < 2);
      expect(nearTheTop || atTheEnd, 'the Panel header is at the top, or the page is as far down as it goes').toBe(true);

      // **A double-click**: its form open, docked beside it, and only its own, with its row still in view.
      // The account's form is docked for it, and put back centered after, as every walk that docks it does.
      const form = page.getByRole('dialog');
      const presented = () =>
        page.waitForResponse(
          (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/v1/commands/set_item_form_presentation',
        );
      await pickedRow.dblclick();
      await expect(form).toBeVisible();
      if (await form.getByRole('button', { name: 'Dock' }).count()) {
        const docking = presented();
        await form.getByRole('button', { name: 'Dock' }).click();
        await docking;
      }
      await form.getByRole('button', { name: 'Close' }).click();
      await expect(form).toHaveCount(0);
      try {
        await scrollTo(250);
        await openFind();
        await result.dblclick();
        await expect(find).toHaveCount(0);
        // One form, and its title is the found Item's, so no row under the pointer was opened instead.
        const title = page.getByRole('textbox', { name: 'Title' });
        await expect(title).toHaveCount(1);
        await expect(title).toHaveValue(found);
        await expect(form).toHaveAttribute('data-docked-form', '');
        await stoodStill();
        expect(await inView(target), 'the row double-clicked is in view').toBe(true);
        const beside = (await target.boundingBox())!;
        expect(beside.x + beside.width, 'beside the form, not under it').toBeLessThanOrEqual((await form.boundingBox())!.x + 1);
      } finally {
        if (await form.getByRole('button', { name: 'Center' }).count().catch(() => 0)) {
          const centering = presented().catch(() => {});
          await form.getByRole('button', { name: 'Center' }).click().catch(() => {});
          await centering;
        }
        await form.getByRole('button', { name: 'Cancel' }).click().catch(() => {});
      }
    });
  });

  test.describe('a Dashboard’s Panels are found by name at its right, and G goes to one', () => {
    /**
     * F3, because where a header lands is layout and a scroll position, which
     * jsdom has neither of; what the list holds, its controls and the keys are
     * apps/web/tests/unit (components/PanelList, panelList, pages/Layout). One
     * walk: a Dashboard too tall for the window, the list shown by G, then ↓ and
     * Enter to two Panels, each hiding it again, and a reload; then ↓ onto another
     * Dashboard's Panel (Esc puts the first back, scroll and all) and into another
     * Workspace (Enter, and Back returns to where G was pressed), which are
     * history and scrolling, so only a browser has them.
     */
    test('goes to a Panel from the keyboard, its header at the top as far as the page allows for one too low, and keeps the list hidden across a reload, then crosses to another Dashboard and Workspace and Back returns to where G was pressed', async ({
      page,
      isMobile,
    }) => {
      const workspace = uniqueTitle('Bookkeeping');
      await openFirstWorkspace(page, isMobile);
      await makeWorkspace(page, workspace, isMobile);
      await switchTo(page, workspace, isMobile);
      await openDashboard(page, 'Dashboard 1', isMobile);
      const list = page.getByRole('complementary', { name: 'Go to panel' });
      const strip = page.getByRole('button', { name: 'Open Go to panel' });
      // A phone keeps collapse-and-jump, so there is nothing to walk.
      if (isMobile) {
        await expect(page.getByRole('region', { name: 'Panel 1' })).toBeVisible();
        await expect(list).toHaveCount(0);
        await expect(strip).toHaveCount(0);
        return;
      }

      const [, , workspaceId, , dashboardId] = new URL(page.url()).pathname.split('/');
      for (let at = 0; at < 9; at += 1) {
        const sent = await page.request.post('/v1/commands/add_panel', {
          data: {
            commandId: randomUUID(),
            issuedAt: new Date().toISOString(),
            workspaceId,
            dashboardId,
            panelId: randomUUID(),
            name: `Extra ${at}`,
          },
        });
        expect(sent.ok(), `add_panel from outside failed: ${sent.status()} ${await sent.text()}`).toBe(true);
      }
      await page.setViewportSize({ width: 1280, height: 520 });
      await page.reload();

      const scroller = page.locator('[data-drag-scroll="dashboard"]');
      const headerOf = (name: string) => page.getByRole('region', { name }).locator('header');
      const scrollTop = () => scroller.evaluate((el) => el.scrollTop);
      const reach = () => scroller.evaluate((el) => el.scrollHeight - el.clientHeight);
      const entry = (name: string) => list.getByRole('button', { name: new RegExp(`^${name}`) });
      // **Hidden until first shown**: a fresh browser has the strip only.
      await expect(strip).toBeVisible();
      await expect(list).toHaveCount(0);
      await page.keyboard.press('g');
      await expect(list).toBeVisible();
      await expect(list.getByRole('heading', { name: 'Go to panel' })).toBeVisible();
      await expect(entry('Extra 8')).toBeVisible();
      await expect.poll(reach, 'the Dashboard is taller than the window').toBeGreaterThan(150);
      // The list takes its width from the Panels: it is beside the scroller, not over it.
      const listBox = (await list.boundingBox())!;
      const scrollerBox = (await scroller.boundingBox())!;
      expect(listBox.x).toBeGreaterThanOrEqual(scrollerBox.x + scrollerBox.width - 1);

      // **Going to a Panel with the keys**: G has nothing highlighted, the first ↓
      // highlights the first entry and the rest move to the one named, Enter goes
      // and hides the list again.
      const goTo = async (name: string) => {
        const titles = await list.getByRole('listitem').allInnerTexts();
        const at = titles.findIndex((title) => title.startsWith(name));
        expect(at, `${name} is listed`).toBeGreaterThan(-1);
        for (let step = 0; step <= at; step += 1) await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
      };

      // **A Panel that can reach the top.**
      await goTo('Extra 3');
      await expect
        .poll(async () => Math.abs((await headerOf('Extra 3').boundingBox())!.y - (await scroller.boundingBox())!.y))
        .toBeLessThan(2);
      await expectNoSidewaysScroll(page);

      // **One too low to**: as far as the page goes, and no further. Enter hid the
      // list, so G shows it again.
      await expect(list).toHaveCount(0);
      await page.keyboard.press('g');
      await expect(list).toBeVisible();
      await goTo('Extra 8');
      await expect.poll(async () => (await reach()) - (await scrollTop())).toBeLessThan(2);
      expect((await headerOf('Extra 8').boundingBox())!.y, 'short of the top').toBeGreaterThan(scrollerBox.y + 2);
      await expectNoSidewaysScroll(page);

      // **Going hid it again, and a reload keeps it so.**
      await expect(list).toHaveCount(0);
      await expect(strip).toBeVisible();
      await page.reload();
      await expect(strip).toBeVisible();
      await expect(list).toHaveCount(0);
      await press(strip, isMobile);
      await expect(list).toBeVisible();

      // **Crossing to another Dashboard and Workspace, the screen following the
      // highlight.** A second Dashboard, set up from outside.
      await page.keyboard.press('g');
      const elsewhere = uniqueTitle('Elsewhere');
      const elsewhereId = randomUUID();
      const added = await page.request.post('/v1/commands/add_dashboard', {
        data: {
          commandId: randomUUID(),
          issuedAt: new Date().toISOString(),
          workspaceId,
          dashboardId: elsewhereId,
          panelId: randomUUID(),
          name: elsewhere,
        },
      });
      expect(added.ok(), `add_dashboard from outside failed: ${added.status()} ${await added.text()}`).toBe(true);
      for (let at = 0; at < 9; at += 1) {
        const sent = await page.request.post('/v1/commands/add_panel', {
          data: {
            commandId: randomUUID(),
            issuedAt: new Date().toISOString(),
            workspaceId,
            dashboardId: elsewhereId,
            panelId: randomUUID(),
            name: `Elsewhere ${at}`,
          },
        });
        expect(sent.ok(), `add_panel from outside failed: ${sent.status()} ${await sent.text()}`).toBe(true);
      }
      await page.reload();
      const startAt = new URL(page.url()).pathname;
      await scroller.evaluate((el) => (el.scrollTop = 120));
      const scrolledTo = await scrollTop();
      expect(scrolledTo, 'the Dashboard is scrolled before G').toBeGreaterThan(50);

      // A column left shown is hidden by G, as the Inbox is by I; the next G opens it in its mode.
      await expect(list).toBeVisible();
      await page.keyboard.press('g');
      await expect(list).toHaveCount(0);
      // G lists this Dashboard's Panels first, then the others; ↓ onto the other Dashboard's Panel shows that Dashboard, its header at the top; Esc is back where G was pressed.
      await page.keyboard.press('g');
      const pinned = list.getByRole('heading', { name: elsewhere, level: 4 });
      await expect(pinned).toBeVisible();
      const under = (name: string) =>
        list.getByRole('heading', { name, level: 4 }).locator('xpath=following-sibling::ul[1]/li');
      const before = await under('Dashboard 1').count();
      const titles = await under(elsewhere).allInnerTexts();
      const lowDown = titles.findIndex((title) => title.startsWith('Elsewhere 2'));
      expect(lowDown, 'a Panel low on the other Dashboard is listed').toBeGreaterThan(-1);
      for (let step = 0; step <= before + lowDown; step += 1) await page.keyboard.press('ArrowDown');
      await expect(page).toHaveURL(new RegExp(`/d/${elsewhereId}$`));
      await expect
        .poll(async () => Math.abs((await headerOf('Elsewhere 2').boundingBox())!.y - (await scroller.boundingBox())!.y))
        .toBeLessThan(2);
      await page.keyboard.press('Escape');
      await expect(page).toHaveURL(startAt);
      await expect.poll(scrollTop, 'the scroll from before G is handed back').toBeGreaterThan(scrolledTo - 3);
      expect(await scrollTop()).toBeLessThan(scrolledTo + 3);
      await expect(list).toHaveCount(0);

      // ↓ into another Workspace, then Enter: Back returns to where G was pressed.
      const known = (await (await page.request.get('/v1/workspaces')).json()) as {
        workspaces: { id: string; name: string }[];
      };
      const abroad = known.workspaces.find((one) => one.id !== workspaceId)!;
      await page.keyboard.press('g');
      await list.getByRole('button', { name: 'All' }).click();
      await page.keyboard.type(abroad.name);
      // Its snapshot is read when All is chosen: after a reload nothing is held to answer from, so the list has to wait for it.
      await expect(list.getByRole('heading', { name: abroad.name, level: 3 })).toBeVisible();
      // Until the other Workspaces' snapshots have landed a highlight can be taken back, so the press is repeated until it holds.
      await expect(async () => {
        await page.keyboard.press('ArrowDown');
        await expect(page).toHaveURL(new RegExp(`/w/${abroad.id}/d/`), { timeout: 1_000 });
      }).toPass();
      await page.keyboard.press('Enter');
      await expect(list).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/w/${abroad.id}/d/`));
      await page.goBack();
      await expect(page).toHaveURL(startAt);

      // **Find item** (issue 828): F, a word, Enter lands keyboard focus on the Item's row on another
      // Dashboard - a real router switch and a real layout, which only a browser has - leaving no form and no column.
      const itemId = randomUUID();
      const itemPanelId = randomUUID();
      const word = uniqueTitle('Quarterly').replace(/\s+/g, '');
      const asCommand = async (command: string, data: Record<string, unknown>) => {
        const sent = await page.request.post(`/v1/commands/${command}`, {
          data: { commandId: randomUUID(), issuedAt: new Date().toISOString(), workspaceId, ...data },
        });
        expect(sent.ok(), `${command} from outside failed: ${sent.status()} ${await sent.text()}`).toBe(true);
      };
      await asCommand('add_panel', { dashboardId: elsewhereId, panelId: itemPanelId, name: 'Found here' });
      await asCommand('capture_item', { itemId, message: `Pay ${word}` });
      await asCommand('add_item_to_panel', { itemId, panelId: itemPanelId, order: [itemId] });
      await page.reload();
      await expect(page.getByRole('button', { name: 'Open Find item' })).toBeVisible();
      await page.keyboard.press('f');
      const find = page.getByRole('complementary', { name: 'Find item' });
      await expect(find).toBeVisible();
      await expect(page.getByRole('searchbox', { name: /^Find an Item/ })).toBeFocused();
      await page.keyboard.type(word);
      await expect(find.getByRole('heading', { name: 'Other Dashboards' })).toBeVisible();
      await expect(find.getByRole('listitem')).toHaveCount(1);
      await page.keyboard.press('Enter');
      await expect(find).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`/d/${elsewhereId}$`));
      const row = page.locator(`[data-item-id="${itemId}"]`);
      await expect(row).toBeFocused();
      await expect(row).toHaveAttribute('data-shown', '');
      await expect
        .poll(async () => {
          const [at, view] = [(await row.boundingBox())!, (await scroller.boundingBox())!];
          return at.y >= view.y - 1 && at.y + at.height <= view.y + view.height + 1;
        }, 'the row found on another Dashboard is in view')
        .toBe(true);
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // Find searches open Items only ("Fetch a Workspace's finished Items the first time All items opens", issue 1434): once finished, the Item is no longer found, and no box brings it back.
      await asCommand('set_done', { itemId, done: true });
      await page.reload();
      await expect(page.getByRole('button', { name: 'Open Find item' })).toBeVisible();
      await page.keyboard.press('f');
      await expect(page.getByRole('searchbox', { name: /^Find an Item/ })).toBeFocused();
      await page.keyboard.type(word);
      await expect(find.getByText(`No open Item in`, { exact: false })).toBeVisible();
      await expect(find.getByRole('checkbox', { name: 'Include done' })).toHaveCount(0);
    });
  });
});
