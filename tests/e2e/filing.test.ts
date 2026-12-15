import { type Locator, type Page, type Response } from '@playwright/test';
import { arrange, giveADashboard, giveAnEmptyDashboard, giveToAPanel, giveToTheInbox } from './support/arrange';
import {
  ADA,
  dashboardBar,
  dragItemOnto,
  expect,
  fileOnto,
  inbox,
  itemRow,
  itemsOn,
  openDashboard,
  openPanelSettings,
  phoneBar,
  press,
  pressFilingEntry,
  pressInPlace,
  pressInSubmenu,
  signIn,
  test,
  uniqueTitle,
  showPanel,
} from './support/app';

/**
 * F3: the walk that says filing an item works for a person. What a panel holds
 * and what the Inbox holds are queries, proved against a real store in
 * apps/api/tests/integration/http/panel-items.test.ts; which panels the picker
 * offers and what choosing one sends is proved in
 * apps/web/tests/unit/components/ItemList.test.tsx. What is only true in a
 * browser is that the two lists are drawn from one snapshot and really do
 * change together, and that the whole gesture is reachable on both devices.
 *
 * Under both projects, because the route differs: at 1280px the Inbox is a
 * column beside the dashboard, so the item leaves one side of the screen and
 * appears on the other; at 480px they are two screens and the menu is the only
 * way there is.
 *
 * **In the second person's account**, like the panel walks: every spec in a run
 * shares one database, so a walk that filled the first dashboard of Work would
 * leave it filled for whatever ran next.
 *
 * **Every walk arranges its dashboards, panels and rows through the API** and
 * drives only filing through the UI (`./support/arrange`); the page is opened
 * after, so it reads them. Where the filing is itself what makes the next thing
 * possible - the offer an Undo or a Show hangs on exists only straight after a
 * filing made by hand - that filing is the walk's own.
 */

/**
 * A dashboard of this walk's own with one panel on it, already open: `morePanels`
 * after it on the same dashboard, `onThePanel` filed onto the panel, `inTheInbox`
 * given to the Inbox, and `alsoADashboard` made after it (the later tab), all
 * through the API.
 */
async function ownDashboardWithAPanel(
  page: Page,
  isMobile: boolean,
  given: {
    morePanels?: string[];
    inTheInbox?: string[];
    onThePanel?: string[];
    alsoADashboard?: { name: string; panels: string[] };
  } = {},
): Promise<{ dashboard: string; panel: string }> {
  const dashboard = uniqueTitle('Today');
  const panel = uniqueTitle('Falcon');
  await signIn(page, ADA, isMobile);
  const board = await giveADashboard(page, dashboard, [panel, ...(given.morePanels ?? [])]);
  if (given.alsoADashboard) await giveADashboard(page, given.alsoADashboard.name, given.alsoADashboard.panels);
  await giveToAPanel(page, board.panels[0]!, given.onThePanel ?? []);
  await giveToTheInbox(page, given.inTheInbox ?? []);
  await page.reload();
  await goToTheDashboard(page, dashboard, isMobile);
  await showPanel(page, panel, isMobile);
  await expect(page.getByRole('region', { name: panel })).toBeVisible();
  return { dashboard, panel };
}

/** The server's answer to a change, which is what a walk waits on rather than on what is drawn. */
function answerTo(page: Page, change: string): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === `/v1/commands/${change}`,
  );
}

/** Where the Inbox is: a column beside the dashboard, or a screen of its own. */
async function goToTheInbox(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
  await expect(inbox(page)).toBeVisible();
}

async function goToTheDashboard(page: Page, dashboard: string, isMobile: boolean): Promise<void> {
  await openDashboard(page, dashboard, isMobile);
  await expect(page.getByRole('heading', { name: dashboard, level: 2 })).toBeVisible();
}

test.describe('Panels', () => {
  test.describe('an item filed onto a panel leaves the Inbox and is drawn on that panel', () => {
    test('files it from the row’s own menu, and it is still there after a reload', async ({
      page,
      isMobile,
    }) => {
      const title = uniqueTitle('Reply to Bart');
      // More panels than the window has room for, so its list scrolls;
      // the one filed onto is the last, found by searching for it.
      const panel = uniqueTitle('Last');
      const { dashboard } = await ownDashboardWithAPanel(page, isMobile, {
        morePanels: [...Array.from({ length: 13 }, (_, n) => uniqueTitle(`Panel ${n}`)), panel],
        inTheInbox: [title],
      });

      await goToTheInbox(page, isMobile);
      await expect(inbox(page).getByText(title)).toBeVisible();

      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'File…' }), isMobile);
      const picker = page.getByRole('dialog');
      const find = picker.getByRole('searchbox');

      // Opens with the search ready to type in at a desk, and not on a phone, where the keyboard would cover the list until the box is tapped
      // ("Phone shell: every form has its way out in a different place and the keyboard hides its button", issue 2331); the whole window is on
      // the screen: its Cancel is reachable however many panels there are.
      if (isMobile) await expect(find).not.toBeFocused();
      else await expect(find).toBeFocused();
      await expect(find).toBeInViewport({ ratio: 1 });
      await expect(picker.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 });
      await expect(picker.getByRole('heading', { name: dashboard, level: 3 })).toBeVisible();

      // A search leaves the one match, and Enter files it.
      await find.fill(panel);
      await expect(picker.getByRole('button', { name: panel, exact: true })).toBeVisible();
      await find.press('Enter');
      await expect(picker).toHaveCount(0);

      // Out of the Inbox, which is the whole of what filing it does to that
      // list: nothing about its status changed.
      await expect(inbox(page).getByText(title)).toHaveCount(0);

      await goToTheDashboard(page, dashboard, isMobile);
      await showPanel(page, panel, isMobile);
      await expect(page.getByRole('region', { name: panel }).getByText(title)).toBeVisible();

      // And it is really stored, rather than only drawn: the same two lists
      // after the page has been thrown away and read again.
      await page.reload();
      await goToTheDashboard(page, dashboard, isMobile);
      await showPanel(page, panel, isMobile);
      await expect(page.getByRole('region', { name: panel }).getByText(title)).toBeVisible();
      await goToTheInbox(page, isMobile);
      await expect(inbox(page).getByText(title)).toHaveCount(0);
    });

    test('puts it back in the Inbox when it is moved there', async ({ page, isMobile }) => {
      const title = uniqueTitle('Renew the domain');
      const { dashboard, panel } = await ownDashboardWithAPanel(page, isMobile, { onThePanel: [title] });

      const onThePanel = page.getByRole('region', { name: panel });
      await expect(onThePanel.getByText(title)).toBeVisible();

      // The Inbox is one of the places it can be moved to, so there is a way
      // back that is not "remove it from the last panel holding it".
      await fileOnto(page, title, /^Inbox/, isMobile);

      await expect(onThePanel.getByText(title)).toHaveCount(0);
      await goToTheInbox(page, isMobile);
      await expect(inbox(page).getByText(title)).toBeVisible();
    });

  });

});

/**
 * F3, and here rather than beside the other undo walk because putting an item
 * back where it came from needs a panel to have moved it to, and this file is
 * where a dashboard with one is arranged.
 *
 * Undoing a move is the second thing the bar can put back, and it is a
 * different inverse from undoing a dismissal: a status against a panel and an
 * order. What the inverse *is* belongs to
 * apps/web/tests/unit/components/ItemList.test.tsx; what is only true here is
 * that pressing Undo really does return the item to the list it left.
 */
test.describe('Triage', () => {
  test.describe('what just happened can be put back, until the offer runs out', () => {
    test('brings an item back out of the panel it was filed onto', async ({ page, isMobile }) => {
      const title = uniqueTitle('Filed by mistake');
      const { dashboard, panel } = await ownDashboardWithAPanel(page, isMobile, { inTheInbox: [title] });

      await goToTheInbox(page, isMobile);
      await fileOnto(page, title, panel, isMobile);
      await expect(inbox(page).getByText(title)).toHaveCount(0);

      const offer = page.getByRole('status');
      await expect(offer).toContainText(panel);
      await press(offer.getByRole('button', { name: 'Undo' }), isMobile);

      // Back in the Inbox, off the panel, and the offer gone with it.
      await expect(inbox(page).getByText(title)).toBeVisible();
      await goToTheDashboard(page, dashboard, isMobile);
      await expect(page.getByRole('region', { name: panel }).getByText(title)).toHaveCount(0);
      await expect(offer).toHaveCount(0);
    });
  });
});

/**
 * F3, and it can be nowhere else: a drag only exists in a browser, and where a
 * drop lands is a claim about where the rows actually are on the screen. jsdom
 * has no layout engine and does not carry a pointer position through a drop
 * event, so the level below can prove which gap a *position* picks out
 * (apps/web/tests/unit/dropAt.test.ts) and that a drop reaches the right
 * command (apps/web/tests/unit/components/ItemList.test.tsx), and nothing about
 * aiming.
 */
test.describe('Panels', () => {
  test.describe('a dropped row is sent to the panel it was dropped on, in the place it was dropped', () => {
    test('drops an item between two rows, and where it was let go is where it lands', async ({
      page,
      isMobile,
    }) => {
      // Desktop only, and not because of the input: on a 480px screen the Inbox
      // and the dashboard are two screens, so there is nowhere to drag *from*.
      // The phone files an item by swiping it right, which is issue 145's walk.
      test.skip(isMobile, 'the Inbox and the dashboard are not on one screen here');
      const first = uniqueTitle('Renew the domain');
      const second = uniqueTitle('Read the routing paper');
      const arriving = uniqueTitle('Reply to Bart');
      // The panel reads second, first, and the third is left in the Inbox.
      const { dashboard, panel } = await ownDashboardWithAPanel(page, isMobile, {
        onThePanel: [second, first],
        inTheInbox: [arriving],
      });
      await expect.poll(() => itemsOn(page, panel)).toEqual([second, first]);
      await expect(itemRow(page, arriving)).toBeVisible();

      // Onto the bottom half of the first row, which is the gap between them.
      await goToTheInbox(page, isMobile);
      await dragItemOnto(page, arriving, { title: second, half: 'bottom' });

      await goToTheDashboard(page, dashboard, isMobile);
      await expect.poll(() => itemsOn(page, panel)).toEqual([second, arriving, first]);
      await goToTheInbox(page, isMobile);
      await expect(inbox(page).getByText(arriving)).toHaveCount(0);
    });

    test('reorders a panel when a row is dropped inside the panel it is already on, and not while it is sorted', async ({
      page,
      isMobile,
    }) => {
      const first = uniqueTitle('Renew the domain');
      const second = uniqueTitle('Read the routing paper');
      const third = uniqueTitle('Chase the invoice');
      // On the panel as the menu would have left them, each on top of the one
      // before: the panel reads third, second, first. A desk's Inbox also holds
      // the row dragged in at the end.
      const arriving = uniqueTitle('Apply the patch');
      const { dashboard, panel } = await ownDashboardWithAPanel(page, isMobile, {
        onThePanel: [third, second, first],
        inTheInbox: isMobile ? [] : [arriving],
      });
      await expect.poll(() => itemsOn(page, panel)).toEqual([third, second, first]);

      // **Three rows, not two, and that is the point.** Moving the top row down
      // past one row is where taking it out of its old place shifts the gaps
      // below: with two rows the answer is the same either way, because a place
      // past the end is clamped to the end, so a walk over two rows passes just
      // as well when the shift is not made at all.
      await dragItemOnto(page, third, { title: second, half: 'bottom' });

      await expect.poll(() => itemsOn(page, panel)).toEqual([second, third, first]);

      // Sorted by Title ("Sort a panel of items by the fields you choose",
      // issue 526): Chase, Read, Renew - and the mark says so.
      const sorted = answerTo(page, 'set_panel_sort');
      const question = await openPanelSettings(page, panel, isMobile, 'Sort');
      await press(question.getByText('Sorted', { exact: true }), isMobile);
      await press(question.getByRole('button', { name: '+ Sort by…' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Title' }), isMobile);
      await press(question.getByRole('button', { name: 'Save' }), isMobile);
      expect((await sorted).status()).toBe(200);
      await expect.poll(() => itemsOn(page, panel)).toEqual([third, second, first]);
      const onThePanel = page.getByRole('region', { name: panel });
      await expect(onThePanel.getByRole('img', { name: 'Sorted: Title ascending' })).toBeVisible();

      // Dragged to a new place in it, which a sorted panel does not take. That
      // nothing changed is read back below, once it is Manual again.
      await dragItemOnto(page, first, { title: third, half: 'top' });
      await expect.poll(() => itemsOn(page, panel)).toEqual([third, second, first]);

      // Still filed onto from the Inbox, where the Inbox is beside it: drawn
      // where the sort puts it, and filed at the top of the order you set.
      if (!isMobile) {
        await dragItemOnto(page, arriving, { title: first, half: 'bottom' });
        await expect.poll(() => itemsOn(page, panel)).toEqual([arriving, third, second, first]);
      }

      // Back to Manual: the order you set, untouched by the sort or the drag.
      const manual = answerTo(page, 'set_panel_sort');
      await openPanelSettings(page, panel, isMobile, 'Sort');
      await press(question.getByText('Manual', { exact: true }), isMobile);
      await press(question.getByRole('button', { name: 'Save' }), isMobile);
      expect((await manual).status()).toBe(200);
      await expect
        .poll(() => itemsOn(page, panel))
        .toEqual(isMobile ? [second, third, first] : [arriving, second, third, first]);
      await expect(onThePanel.getByRole('img', { name: /^Sorted/ })).toHaveCount(0);
    });
  });
});

/**
 * F3, and only in a browser: the question is asked by a drop, and a drop is a
 * gesture. Which answer sends which command is
 * apps/web/tests/unit/components/ItemList.test.tsx, and what each command does
 * to a panel is apps/api/tests/integration/http/panel-items.test.ts. What is
 * only true here is that a person can get one item onto two panels at once and
 * see it on both.
 *
 * Desktop only, for the reason the other drag walks are: on a phone the panels
 * are one to a screen, so there is nowhere to drag between.
 */
test.describe('Panels', () => {
  test.describe('a drop from one panel onto another asks which it is, and sends what was chosen, unless Shift or Ctrl already chose', () => {
    test('adds the item to the second panel, leaving it on the first; Shift moves and Ctrl adds a row without asking', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'two panels are not on one screen here');
      const second = uniqueTitle('Anna');
      const title = uniqueTitle('Belongs on both');
      const [moved, added] = [uniqueTitle('Moves with Shift'), uniqueTitle('Adds with Ctrl')];
      const { panel } = await ownDashboardWithAPanel(page, isMobile, {
        morePanels: [second],
        onThePanel: [title, moved, added],
      });
      await expect(page.getByRole('region', { name: second })).toBeVisible();
      await expect.poll(() => itemsOn(page, panel)).toEqual([title, moved, added]);

      // Dragged from one panel to the other: both answers are possible, so it
      // asks rather than guessing.
      const row = page.getByRole('region', { name: panel }).getByRole('listitem').first();
      const target = page.getByRole('region', { name: second });
      const from = await row.boundingBox();
      const to = await target.boundingBox();
      if (!from || !to) throw new Error('one of the two panels is not on screen');
      await row.dragTo(target, { targetPosition: { x: to.width / 2, y: to.height / 2 } });

      const question = page.getByRole('alertdialog');
      await expect(question).toBeVisible();
      await expect(question).toContainText(title);
      await press(question.getByRole('button', { name: 'Add it here as well' }), isMobile);

      // On both at once, which is the whole point of a panel being a view over
      // one shared list rather than a folder.
      await expect.poll(() => itemsOn(page, panel)).toEqual([title, moved, added]);
      await expect.poll(() => itemsOn(page, second)).toEqual([title]);

      // With a key held the question is already answered: Shift moves, Ctrl adds.
      const dragWith = async (key: 'Shift' | 'Control', label: string) => {
        const row = await page.getByRole('region', { name: panel }).getByRole('listitem').filter({ hasText: label }).boundingBox();
        // The strip under the rows of the second panel's list, which is no row's middle half: a drop there files, where one on a row's middle puts inside it.
        const list = await target.locator('[data-panel-body]').boundingBox();
        if (!row || !list) throw new Error(`${label} or the second panel is not on screen`);
        const drop = { x: list.x + list.width / 2, y: list.y + list.height - 6 };
        await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
        await page.mouse.down();
        await page.mouse.move(drop.x, drop.y, { steps: 12 });
        // Held as it is let go, which is when the keys are read.
        await page.keyboard.down(key);
        await page.mouse.move(drop.x + 2, drop.y, { steps: 2 });
        await page.mouse.up();
        await page.keyboard.up(key);
      };
      await dragWith('Shift', moved);
      await expect.poll(() => itemsOn(page, second)).toContain(moved);
      await expect.poll(() => itemsOn(page, panel)).toEqual([title, added]);
      await dragWith('Control', added);
      await expect.poll(() => itemsOn(page, second)).toContain(added);
      await expect.poll(() => itemsOn(page, panel)).toEqual([title, added]);
      await expect(question).toHaveCount(0);
    });
  });
});

/**
 * F3, and it can be nowhere else: scrolling and dragging both only exist in a
 * browser, and "the dashboard changed under the drag" is a claim about a real
 * page. How fast a drag near an edge scrolls, and how long a rest has to last,
 * are apps/web/tests/unit/switchWhileDragging.test.ts; that the bar reaches
 * those rules is apps/web/tests/unit/components/DashboardBar.test.tsx.
 *
 * Desktop only, like the other drag walks.
 */
test.describe('Panels', () => {
  test.describe('a drag resting on a dashboard’s name switches to it', () => {
    test('drops the item on a panel of the dashboard it switched to, and stays there', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'the Inbox and the dashboards are not on one screen here');
      const title = uniqueTitle('Goes to the other dashboard');
      // A second dashboard, with a panel of its own, made after the first so it
      // is the later tab; the page opens on the first.
      const elsewhere = uniqueTitle('Research');
      const toRead = uniqueTitle('To read');
      await ownDashboardWithAPanel(page, isMobile, {
        inTheInbox: [title],
        alsoADashboard: { name: elsewhere, panels: [toRead] },
      });
      await expect(itemRow(page, title)).toBeVisible();

      // Picked up on this dashboard, held over the other one's name until the
      // page changes under it, and let go on a panel that was not on screen
      // when the drag began.
      const row = itemRow(page, title);
      const tab = dashboardBar(page).getByRole('link', { name: elsewhere });
      // Scrolled to the middle of the bar before it is measured, which is what
      // `dragTabOnto` records one half of: the bar scrolls sideways once a
      // workspace has a few dashboards, and `boundingBox` reports where a tab is
      // without scrolling to it — so a tab off the end is measured at a
      // coordinate the mouse cannot reach and the drag silently does nothing.
      // Every walk in this file adds a dashboard to the same account, so by the
      // end of a run there are several.
      //
      // `scrollIntoViewIfNeeded` is not enough: a tab that is *partly* visible
      // is already "in view" by that test, and a tab ending past the right edge
      // is exactly that. Centring it puts the whole of it where a mouse can go.
      await tab.evaluate((el) => el.scrollIntoView({ inline: 'center', block: 'nearest' }));
      await row.scrollIntoViewIfNeeded();
      const from = await row.boundingBox();
      const over = await tab.boundingBox();
      if (!from || !over) throw new Error('the row or the tab is not on screen');
      const viewport = page.viewportSize();
      if (viewport && (over.x < 0 || over.x + over.width > viewport.width)) {
        throw new Error(
          `the ${elsewhere} tab is at ${over.x}px of a ${viewport.width}px screen, so the mouse cannot reach it`,
        );
      }

      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(over.x + over.width / 2, over.y + over.height / 2, { steps: 8 });
      // Held there. `dragover` keeps firing while a drag is still, and the dwell
      // is what tells a pause from a pointer crossing the bar on its way.
      for (let held = 0; held < 12; held += 1) {
        await page.mouse.move(over.x + over.width / 2, over.y + over.height / 2 + (held % 2));
        await page.waitForTimeout(100);
      }

      await expect(page.getByRole('region', { name: toRead })).toBeVisible();
      const target = await page.getByRole('region', { name: toRead }).boundingBox();
      if (!target) throw new Error('the other dashboard’s panel is not on screen');
      await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
      await page.mouse.up();

      // On the panel it was dropped on — and that dashboard is the one still
      // open, because it is where you just put something.
      await expect.poll(() => itemsOn(page, toRead)).toEqual([title]);
      await expect(page.getByRole('heading', { name: elsewhere, level: 2 })).toBeVisible();

      // And the other end of the same gesture: with the Inbox collapsed to its
      // chip, the row is held on the chip until the column opens under it, and
      // let go in the column's list - back in the Inbox, which stays open.
      await page.getByRole('button', { name: 'Collapse the Inbox' }).click();
      const chip = page.getByRole('button', { name: /^Inbox/ });
      await expect(chip).toBeVisible();
      const held = page.getByRole('region', { name: toRead }).getByRole('listitem').first();
      const heldAt = await held.boundingBox();
      const chipAt = await chip.boundingBox();
      if (!heldAt || !chipAt) throw new Error('the row or the chip is not on screen');
      await page.mouse.move(heldAt.x + heldAt.width / 2, heldAt.y + heldAt.height / 2);
      await page.mouse.down();
      await page.mouse.move(chipAt.x + chipAt.width / 2, chipAt.y + chipAt.height / 2, { steps: 8 });
      for (let rested = 0; rested < 12; rested += 1) {
        await page.mouse.move(chipAt.x + chipAt.width / 2, chipAt.y + chipAt.height / 2 + (rested % 2));
        await page.waitForTimeout(100);
      }
      await expect(page.getByRole('complementary', { name: 'Inbox' })).toBeVisible();
      const list = await inbox(page).boundingBox();
      if (!list) throw new Error('the Inbox is not on screen');
      await page.mouse.move(list.x + list.width / 2, list.y + list.height / 2, { steps: 8 });
      await page.mouse.up();

      await expect.poll(() => itemsOn(page, toRead)).toEqual([]);
      await expect(inbox(page).getByText(title)).toBeVisible();
      await expect(page.getByRole('complementary', { name: 'Inbox' })).toBeVisible();
    });
  });
});

/**
 * F3, and it can be nowhere else: only a real browser scrolls. When to scroll,
 * and which box, is apps/web/tests/unit/dragScroll.test.ts.
 *
 * **The drag is `page.mouse`, never `dragTo`**, which scrolls its target into
 * view itself and so passes whether or not anything scrolled under a real
 * hand - which is how the walk this replaces (issue 143) passed with nothing
 * scrolling at all.
 *
 * Desktop only: the phone has no drag.
 */
test.describe('Panels', () => {
  test.describe('a drag reaches a place that was not on screen when it started', () => {
    test('scrolls the dashboard while an item is held at its bottom edge, until a panel below the fold is under the pointer, and does the same for a panel dragged by its header', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'there is no drag on a touchscreen');
      const last = uniqueTitle('Far below');
      const title = uniqueTitle('Goes far down');
      const { panel } = await ownDashboardWithAPanel(page, isMobile, {
        morePanels: [uniqueTitle('B'), uniqueTitle('C'), uniqueTitle('D'), uniqueTitle('E'), last],
        onThePanel: [title],
      });
      // Short enough that the panels added above cannot all be on screen.
      await page.setViewportSize({ width: 1280, height: 560 });
      await expect(page.getByRole('region', { name: last })).toBeAttached();
      await expect.poll(() => itemsOn(page, panel)).toEqual([title]);

      const scroller = page.locator('[data-drag-scroll="dashboard"]');
      const target = page.getByRole('region', { name: last });
      const seen = () =>
        target.evaluate((el) => {
          const at = el.getBoundingClientRect();
          return at.top >= 0 && at.bottom <= window.innerHeight;
        });
      expect(await seen(), 'the last panel was on screen before the drag').toBe(false);

      const row = page.getByRole('region', { name: panel }).getByRole('listitem').first();
      const from = await row.boundingBox();
      const over = await scroller.boundingBox();
      if (!from || !over) throw new Error('the row or the dashboard is not on screen');
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(over.x + over.width - 30, over.y + over.height - 6, { steps: 8 });
      // Held at the bottom edge. The moves are what keep a native drag
      // reporting where it is; the scrolling itself is a frame loop.
      for (let held = 0; held < 100 && !(await seen()); held += 1) {
        await page.mouse.move(over.x + over.width - 30, over.y + over.height - 6 + (held % 2));
        await page.waitForTimeout(60);
      }
      expect(await seen(), 'the last panel never scrolled into view').toBe(true);

      // Into the panel's list at its left edge, on screen.
      const at = await target.locator('[data-panel-body]').boundingBox();
      if (!at) throw new Error('the list of the panel below the fold is not on screen');
      await page.mouse.move(at.x + 40, at.y + 20, { steps: 8 });
      await page.mouse.up();

      const question = page.getByRole('alertdialog');
      await expect(question).toBeVisible();
      await press(question.getByRole('button', { name: 'Add it here as well' }), isMobile);
      await expect.poll(() => itemsOn(page, last)).toEqual([title]);

      // **And a panel's header drag scrolls the dashboard too**, which the
      // browser never does for a pointer gesture, and the arrangement drawn
      // under the hand follows the scroll while the pointer is still. Held at
      // the bottom until the gap under the last row is on screen, and dropped
      // there: the panel takes a row of its own.
      await scroller.evaluate((el) => (el.scrollTop = 0));
      const gap = page.locator('main [data-testid="row-seam"]').last();
      const gapInView = () =>
        gap.evaluate((el) => {
          const at = el.getBoundingClientRect();
          return at.top >= 0 && at.bottom <= window.innerHeight;
        });
      expect(await gapInView(), 'the gap was already on screen').toBe(false);
      const header = page.getByRole('region', { name: panel }).locator('header');
      const box = await header.boundingBox();
      if (!box) throw new Error('the panel’s header is not on screen');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(over.x + over.width / 2, over.y + over.height - 6, { steps: 8 });
      for (let held = 0; held < 200 && !(await gapInView()); held += 1) {
        await page.mouse.move(over.x + over.width / 2, over.y + over.height - 6 + (held % 2));
        await page.waitForTimeout(40);
      }
      expect(await gapInView(), 'the gap never scrolled into view').toBe(true);
      const seam = await gap.boundingBox();
      if (!seam) throw new Error('the gap is not on screen');
      await page.mouse.move(seam.x + seam.width / 2, seam.y + seam.height / 2, { steps: 4 });
      await page.mouse.up();
      await expect
        .poll(() =>
          page
            .locator('main [style*="grid-template-columns"]')
            .last()
            .evaluate((row) => [...row.querySelectorAll('section[aria-label]')].map((p) => p.getAttribute('aria-label'))),
        )
        .toEqual([panel]);
    });
  });
});

/**
 * F3: the bar after a filing offers to show the item where it went, and to show
 * it on a second panel as well ("Show and Also show on… in the undo bar after
 * moving an Item", issue 849). What the bar offers for which move, which panels
 * the picker leaves out and where Show asks to go are apps/web/tests/unit's;
 * that the screen really follows is only true in a browser.
 */
test.describe('Triage', () => {
  test.describe('Also show on… from the bar adds the item to a second panel without leaving where you are', () => {
    test('files it, adds it to another panel from the bar, and the Inbox stays on screen', async ({
      page,
      isMobile,
    }) => {
      const second = uniqueTitle('Errands');
      const title = uniqueTitle('Look into a chemistry thing');
      const { dashboard, panel } = await ownDashboardWithAPanel(page, isMobile, {
        morePanels: [second],
        inTheInbox: [title],
      });
      await showPanel(page, second, isMobile);
      await expect(page.getByRole('region', { name: second })).toBeVisible();

      await goToTheInbox(page, isMobile);
      await fileOnto(page, title, panel, isMobile);
      const offer = page.getByRole('status');
      await press(offer.getByRole('button', { name: 'Also show on…' }), isMobile);
      const picker = page.getByRole('dialog');
      await expect(picker.getByRole('button', { name: panel, exact: true })).toHaveCount(0);
      const added = answerTo(page, 'add_item_to_panel');
      await press(picker.getByRole('button', { name: second, exact: true }), isMobile);
      await added;

      await expect(picker).toHaveCount(0);
      await expect(inbox(page)).toBeVisible();
      await expect(offer).toContainText(`added to ${second}`);
      await goToTheDashboard(page, dashboard, isMobile);
      await showPanel(page, panel, isMobile);
      await expect(page.getByRole('region', { name: panel }).getByText(title)).toBeVisible();
      await showPanel(page, second, isMobile);
      await expect(page.getByRole('region', { name: second }).getByText(title)).toBeVisible();
    });
  });

  test.describe('Show goes to the item where it was moved', () => {
    test('opens the dashboard of the panel it was filed onto, with the item’s row highlighted', async ({
      page,
      isMobile,
    }) => {
      const later = { dashboard: uniqueTitle('Later'), panel: uniqueTitle('Errands') };
      const title = uniqueTitle('Look into a chemistry thing');
      await ownDashboardWithAPanel(page, isMobile, {
        inTheInbox: [title],
        alsoADashboard: { name: later.dashboard, panels: [later.panel] },
      });

      await goToTheInbox(page, isMobile);
      await fileOnto(page, title, later.panel, isMobile);
      await press(page.getByRole('status').getByRole('button', { name: 'Show', exact: true }), isMobile);

      await expect(page.getByRole('heading', { name: later.dashboard, level: 2 })).toBeVisible();
      await expect(itemRow(page, title)).toHaveAttribute('data-shown', '');
      await expect(page.getByRole('status')).toHaveCount(0);
    });
  });
});

/**
 * F3, and it can be nowhere else: where a row ends and whether a list spills out of its box exist only in a laid-out
 * browser. A note with three suggestions was drawn with its list over the bottom of its grey box, the tab's page and
 * Cancel ("File… window: with three suggestions the Panel list spills over the window's bottom edge and Cancel", issue
 * 2186). The words of a suggestion, and its hover text, are
 * apps/web/tests/unit/components/FilingWindow.test.tsx. Move to… draws the same list in the same box with no
 * suggestions above it and so more room, so it has no walk of its own.
 */
test.describe('Triage', () => {
  /**
   * A note in the Inbox carrying three suggestions, on a Dashboard whose name is too long for a phone's line, with File…
   * open on it. The Dashboard has twelve more Panels, so the list under Or choose yourself is longer than any window.
   */
  async function openFileWithThreeSuggestions(page: Page, isMobile: boolean, height?: number) {
    const dashboardName = uniqueTitle('A Dashboard named at length so its place gets cut');
    const title = uniqueTitle('Look into a chemistry thing');
    await signIn(page, ADA, isMobile);
    const dashboard = await giveADashboard(page, dashboardName, [
      uniqueTitle('Falcon'),
      uniqueTitle('Heron'),
      uniqueTitle('Plover'),
      ...Array.from({ length: 12 }, (_, n) => uniqueTitle(`Panel ${n}`)),
    ]);
    const [note] = await giveToTheInbox(page, [title]);
    const [first, second, third] = dashboard.panels;
    // The list is the background job's to write and no command a browser sends can (`propose_filing_suggestions` answers
    // 404), so the note is read back carrying it, as every read of the Workspace is from here on.
    const suggestions = [
      { kind: 'panel', panelId: first!.id, category: null, reason: 'It names a bird of prey.', sureness: 'sure' },
      { kind: 'panel', panelId: second!.id, category: null, reason: 'It could be a bird.', sureness: 'likely' },
      { kind: 'panel', panelId: third!.id, category: null, reason: 'It might be a bird.', sureness: 'likely' },
    ];
    await page.route('**/v1/workspaces/*/snapshot*', async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { items: { id: string; filingSuggestions?: unknown }[] };
      for (const item of body.items) if (item.id === note) item.filingSuggestions = suggestions;
      await route.fulfill({ response, json: body });
    });
    await page.reload();
    await goToTheInbox(page, isMobile);
    // Sized after the page is read and before the window opens, which takes its height from the screen's.
    if (height) await page.setViewportSize({ width: page.viewportSize()!.width, height });
    await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
    await pressFilingEntry(page, isMobile);
    const window = page.getByRole('dialog');
    await expect(window.locator('[data-suggestion]')).toHaveCount(3);
    return { window, dashboardName, firstPanel: first!.name };
  }

  /** The list is inside its grey box, which is inside the tab's page, and the page ends above Cancel. */
  async function expectTheListInsideItsBox(window: Locator) {
    const well = window.getByRole('searchbox').locator('xpath=..');
    const list = well.locator(':scope > div');
    const [listBox, wellBox, pageBox, cancelBox] = await Promise.all([
      list.boundingBox(),
      well.boundingBox(),
      window.getByRole('tabpanel').boundingBox(),
      window.getByRole('button', { name: 'Cancel' }).boundingBox(),
    ]);
    const bottom = (box: { y: number; height: number } | null) => box!.y + box!.height;
    expect(bottom(listBox)).toBeLessThanOrEqual(bottom(wellBox) + 0.5);
    expect(bottom(wellBox)).toBeLessThanOrEqual(bottom(pageBox) + 0.5);
    // Cancel is under the page at a desk, and in the bar over the top of the screen on a phone, which the page is padded below.
    if (cancelBox!.y < pageBox!.y) expect(bottom(cancelBox)).toBeLessThanOrEqual(pageBox!.y);
    else expect(bottom(pageBox)).toBeLessThanOrEqual(cancelBox!.y);
    return { list, listBox: listBox! };
  }

  /** A suggestion that is one line high holds its text and a pill at 12px type with padding, well under two lines of the 14px text. */
  async function expectEachSuggestionOnOneLine(window: Locator) {
    for (const row of await window.locator('[data-suggestion]').all()) {
      expect((await row.boundingBox())!.height).toBeLessThanOrEqual(46);
    }
  }

  test.describe('the File… window keeps its list inside its box, with each suggestion on one line', () => {
    test('with three suggestions at the full height of the window, and a place too long for the line is cut before the name', async ({
      page,
      isMobile,
    }) => {
      const { window, firstPanel } = await openFileWithThreeSuggestions(page, isMobile);
      await expectEachSuggestionOnOneLine(window);
      const { list, listBox } = await expectTheListInsideItsBox(window);

      // Rows of the list that are in view whole, before it scrolls.
      const rows = await list.locator('[data-choice]').all();
      let inView = 0;
      for (const row of rows) {
        const box = (await row.boundingBox())!;
        if (box.y >= listBox.y - 0.5 && box.y + box.height <= listBox.y + listBox.height + 0.5) inView += 1;
      }
      if (!isMobile) expect(inView).toBeGreaterThanOrEqual(3);

      if (isMobile) {
        const first = window.locator('[data-suggestion]').first();
        const cut = (text: string) => first.getByText(text).evaluate((el) => el.scrollWidth > el.clientWidth);
        expect(await cut(firstPanel)).toBe(false);
        expect(await cut('A Dashboard named')).toBe(true);
      }
    });

    test('on a screen too short for the whole window, the list shrinks and scrolls inside its box', async ({ page, isMobile }) => {
      const { window } = await openFileWithThreeSuggestions(page, isMobile, 600);
      await expectEachSuggestionOnOneLine(window);
      const { list } = await expectTheListInsideItsBox(window);
      // It is the list that scrolls: it holds more than it shows.
      expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

      // Shorter still, the list keeps a floor and the window's own contents scroll instead, so the list is never drawn over Cancel.
      await page.setViewportSize({ width: page.viewportSize()!.width, height: 420 });
      const well = window.getByRole('searchbox').locator('xpath=..');
      const [shortList, shortWell, cancel, window_] = await Promise.all([
        list.boundingBox(),
        well.boundingBox(),
        window.getByRole('button', { name: 'Cancel' }).boundingBox(),
        window.boundingBox(),
      ]);
      expect(shortList!.y + shortList!.height).toBeLessThanOrEqual(shortWell!.y + shortWell!.height + 0.5);
      expect(shortList!.height).toBeGreaterThan(0);
      expect(cancel!.y + cancel!.height).toBeLessThanOrEqual(window_!.y + window_!.height);
    });
  });
});

/**
 * F3, and it can be nowhere else: what a drop draws before the server has
 * answered is a claim about the page. Every filing is held three seconds on
 * its way out, so a row where it was let go inside a second and a half can only
 * be one the page drew itself - and it is read again after the answer, to see it
 * never went anywhere in between. Which orders are built and sent is
 * apps/web/tests/unit/components/FilingsAtOnce.test.tsx.
 *
 * Desktop only, for the reason the other drag walks are.
 */
test.describe('Panels', () => {
  test.describe('a dropped row is drawn where it was let go, before the server has answered', () => {
    const HELD_FOR_MS = 3_000;
    const AT_ONCE_MS = 1_500;

    async function holdFilings(page: Page) {
      await page.route(/\/v1\/commands\/(move|add|remove)_item_(to|from)_panel$/, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, HELD_FOR_MS));
        await route.continue();
      });
    }

    const answerToAFiling = (page: Page) =>
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          /\/v1\/commands\/(move|add)_item_to_panel$/.test(new URL(response.url()).pathname),
      );

    test('draws a row dropped from the Inbox between two rows there, and keeps it there through the answer', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'the Inbox and the dashboard are not on one screen here');
      const first = uniqueTitle('Renew the domain');
      const second = uniqueTitle('Read the routing paper');
      const arriving = uniqueTitle('Reply to Bart');
      const { panel } = await ownDashboardWithAPanel(page, isMobile, {
        onThePanel: [second, first],
        inTheInbox: [arriving],
      });
      await expect.poll(() => itemsOn(page, panel)).toEqual([second, first]);
      await holdFilings(page);
      const answered = answerToAFiling(page);

      await dragItemOnto(page, arriving, { title: second, half: 'bottom' });

      await expect.poll(() => itemsOn(page, panel), { timeout: AT_ONCE_MS }).toEqual([second, arriving, first]);
      await expect(inbox(page).getByText(arriving)).toHaveCount(0);
      expect((await answered).status()).toBe(200);
      await expect.poll(() => itemsOn(page, panel)).toEqual([second, arriving, first]);
      await expect(inbox(page).getByText(arriving)).toHaveCount(0);
    });

    test('draws the new order of a row dropped elsewhere in its own Panel, and keeps it there through the answer', async ({
      page,
      isMobile,
    }) => {
      const first = uniqueTitle('Renew the domain');
      const second = uniqueTitle('Read the routing paper');
      const third = uniqueTitle('Chase the invoice');
      const { panel } = await ownDashboardWithAPanel(page, isMobile, { onThePanel: [third, second, first] });
      await expect.poll(() => itemsOn(page, panel)).toEqual([third, second, first]);
      await holdFilings(page);
      const answered = answerToAFiling(page);

      await dragItemOnto(page, third, { title: second, half: 'bottom' });

      await expect.poll(() => itemsOn(page, panel), { timeout: AT_ONCE_MS }).toEqual([second, third, first]);
      expect((await answered).status()).toBe(200);
      await expect.poll(() => itemsOn(page, panel)).toEqual([second, third, first]);
    });
  });
});

/**
 * "Brainstorming: an Item can't hold other Items" (issue 1825): a parent's
 * children unfold under its row as full rows, and one can be dragged out like
 * any other. F3, and only in a browser: the drag is a gesture. That unfolding
 * folds and never picks, and that a child's menu acts on the child, is
 * apps/web/tests/unit/components/ItemList.test.tsx; which children the read
 * carries, apps/api/tests/integration/http/item-children.test.ts.
 *
 * Desktop only, for the reason the other drag walks are.
 */
test.describe('Panels', () => {
  test.describe('a parent’s children are rows of their own under it', () => {
    test('files a child dragged from under its parent onto another Panel', async ({ page, isMobile }) => {
      test.skip(isMobile, 'two panels are not on one screen here');
      const dashboard = uniqueTitle('Today');
      const panel = uniqueTitle('Falcon');
      const second = uniqueTitle('Anna');
      const parent = uniqueTitle('Chapter 3');
      const child = uniqueTitle('Storm scene');
      await signIn(page, ADA, isMobile);
      const board = await giveADashboard(page, dashboard, [panel, second]);
      await giveToAPanel(page, board.panels[0]!, [parent]);
      const parentId = board.panels[0]!.itemIds[0]!;
      const [childId] = await giveToTheInbox(page, [child]);
      await arrange(page, 'add_children', { parentId, childIds: [childId] });
      await page.reload();
      await goToTheDashboard(page, dashboard, isMobile);
      const falcon = page.getByRole('region', { name: panel });
      await expect(falcon.getByText('· 0 of 1 done')).toBeVisible();

      await press(falcon.getByRole('button', { name: `Unfold ${parent}` }), isMobile);
      const row = falcon.locator(`[data-child-rows="${parentId}"]`).getByRole('listitem').filter({ hasText: child });
      await expect(row).toBeVisible();
      const target = page.getByRole('region', { name: second });
      const to = await target.boundingBox();
      if (!to) throw new Error('the second panel is not on screen');
      await row.dragTo(target, { targetPosition: { x: to.width / 2, y: to.height / 2 } });
      // Out of its parent onto another Panel asks ("Drag to nest in Panels and the Inbox", issue 1859); Add files it there too.
      const filed = answerTo(page, 'add_item_to_panel');
      await page.getByRole('alertdialog').getByRole('button', { name: 'Add it here as well' }).click();
      await filed;

      await expect(target.getByText(child)).toBeVisible();
      // Still inside its parent: adding it elsewhere does not take it out.
      await expect(row).toBeVisible();
    });
  });
});

/**
 * F3, and only in a browser: the label at the pointer and the keys it reads exist only in a drag, and a card's drop on another
 * board's column is a gesture ("Show what a held Shift or Ctrl does as a row is dragged", issue 2030). What each answer comes
 * to, and every place the label shows, is apps/web/tests/unit/dragKeys.test.ts, components/ItemList.test.tsx and
 * components/StageBoard.test.tsx; what is only true here is that the whole gesture reaches the screen: the label, the add
 * and the pick that stays after it.
 *
 * Desktop only: a phone has no row drag and no keys.
 */
test.describe('Panels', () => {
  test.describe('Ctrl-dragging a card onto another board’s column adds it there, and it lands picked', () => {
    test('says + Add at the pointer, files the card on both boards, picked, and keeps it there after a reload', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone has no row drag and no keys');
      const [quiz, admin] = [uniqueTitle('Quiz'), uniqueTitle('Admin')];
      const title = uniqueTitle('Offsite');
      await signIn(page, ADA, isMobile);
      const dashboard = await giveAnEmptyDashboard(page, uniqueTitle('Boards'), [quiz, admin]);
      await giveToAPanel(page, dashboard.panels[0]!, [title]);
      for (const panel of dashboard.panels) await arrange(page, 'set_panel_settings', { panelId: panel.id, view: 'board' });
      await page.reload();
      await goToTheDashboard(page, dashboard.name, isMobile);
      const boardOf = (index: number) => page.locator(`[data-board="${dashboard.panels[index]!.id}"]`);
      const cardOn = (index: number) => boardOf(index).locator('[data-item-row]').filter({ hasText: title });
      await expect(cardOn(0)).toBeVisible();

      // Where it is let go: the column named In progress, or its tab where the Panel has room for one column at a time.
      const column = boardOf(1).getByRole('region', { name: 'In progress' }).or(boardOf(1).getByRole('tab', { name: /^In progress/ }));
      const from = await cardOn(0).boundingBox();
      const to = await column.first().boundingBox();
      if (!from || !to) throw new Error('the card or the other board is not on screen');
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width / 2, to.y + 20, { steps: 12 });
      await page.keyboard.down('Control');
      await page.mouse.move(to.x + to.width / 2 + 2, to.y + 22, { steps: 2 });
      await expect(page.locator('[data-drag-key-label]')).toHaveText('+ Add');
      const added = answerTo(page, 'add_item_to_panel');
      await page.mouse.up();
      await page.keyboard.up('Control');
      expect((await added).status()).toBe(200);

      await expect(page.locator('[data-drag-key-label]')).toHaveCount(0);
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      // The column it took is In progress, which a board shown one column at a time opens by its tab.
      const inProgress = async (index: number) => {
        const tab = boardOf(index).getByRole('tab', { name: /^In progress/ });
        if (await tab.count()) await tab.click();
      };
      await inProgress(0);
      await inProgress(1);
      await expect(cardOn(0)).toBeVisible();
      await expect(cardOn(1)).toBeVisible();
      await expect(cardOn(1)).toHaveClass(/row-picked/);
      await page.reload();
      await goToTheDashboard(page, dashboard.name, isMobile);
      await expect(cardOn(0)).toBeVisible();
      await expect(cardOn(1)).toBeVisible();
    });
  });
});

/**
 * F3: "Panels: a new Item can't be added straight inside another Item or under a category heading, the row menu is too
 * long to scan, and filing has three sets of names" (issue 2087). Which entries a row's menu shows, the window's words
 * and what each way sends are apps/web/tests/unit's (ItemRow, FilingWindow and ItemList). **What is only true in a
 * browser** is that a submenu really opens by pointer, keyboard and finger, that each way moves the Item on a live
 * snapshot and is put back by Undo, and that the window keeps one size, which is layout.
 */
test.describe('Panels', () => {
  test.describe('a Panel row’s menu groups its filing entries in submenus that open by pointer, keyboard and finger', () => {
    test('Place ▸ opens Move to…’s window, and Children ▸ opens Split… from the keyboard', async ({ page, isMobile }) => {
      const title = uniqueTitle('Reply to Bart');
      // Two paragraphs, so there is somewhere to cut and Split… is not greyed out.
      await ownDashboardWithAPanel(page, isMobile, { onThePanel: [`${title}\n\nAnd ask about the date`] });
      const actions = itemRow(page, title).getByRole('button', { name: 'Item actions' });

      // A pointer or a finger: Place ▸ opens, and Move to… opens the window with its three ways.
      await press(actions, isMobile);
      await pressInSubmenu(page, /^Place/, 'Move to…', isMobile);
      const chooser = page.getByRole('dialog');
      await expect(chooser.getByRole('heading', { name: /^Move “/ })).toBeVisible();
      await expect(chooser.getByRole('tab')).toHaveText(['On a Panel', 'Child of an Item', 'Merge into an Item']);
      await press(chooser.getByRole('button', { name: 'Cancel' }), isMobile);
      await expect(chooser).toHaveCount(0);

      // A keyboard (a desk only, a phone has none): the arrow right opens Children ▸ on its first entry, Add a child item…,
      // and Enter on Split… opens it.
      if (isMobile) return;
      await press(actions, isMobile);
      await page.getByRole('menuitem', { name: /^Children/ }).focus();
      await page.keyboard.press('ArrowRight');
      await expect(page.getByRole('menuitem', { name: 'Add a child item…' })).toBeFocused();
      await page.getByRole('menuitem', { name: 'Split…' }).focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog').getByRole('heading', { name: /^Split “/ })).toBeVisible();
    });
  });

  test.describe('Move to… and Also show on… place an Item the way a tab says, and Undo puts it back', () => {
    test('moves a row onto another Panel, inside an Item and into one, and shows one also inside an Item', async ({ page, isMobile }) => {
      const [onPanel, inside, merged, alsoInside, chapter] = [
        uniqueTitle('Move me'),
        uniqueTitle('Make me a child'),
        uniqueTitle('Merge me'),
        uniqueTitle('Show me too'),
        uniqueTitle('Chapter'),
      ];
      const errands = uniqueTitle('Errands');
      const { panel } = await ownDashboardWithAPanel(page, isMobile, {
        morePanels: [errands],
        onThePanel: [onPanel, inside, merged, alsoInside, chapter],
      });
      const falcon = page.getByRole('region', { name: panel });
      const undo = () => press(page.getByRole('status').getByRole('button', { name: 'Undo' }), isMobile);
      const moveFrom = async (title: string, tab?: string) => {
        await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
        await pressFilingEntry(page, isMobile);
        const chooser = page.getByRole('dialog');
        if (tab) await press(chooser.getByRole('tab', { name: tab }), isMobile);
        return chooser;
      };

      // On a Panel: off this one and on the other, and Undo files it back.
      const moved = answerTo(page, 'move_item_to_panel');
      await press((await moveFrom(onPanel)).getByRole('button', { name: errands, exact: true }), isMobile);
      expect((await moved).status()).toBe(200);
      await expect(falcon.getByText(onPanel)).toHaveCount(0);
      await showPanel(page, errands, isMobile);
      await expect.poll(() => itemsOn(page, errands)).toEqual([onPanel]);
      await undo();
      await showPanel(page, panel, isMobile);
      await expect(falcon.getByText(onPanel)).toBeVisible();

      // Child of an Item: the Item holding it counts it, off this list as a row of its own, and Undo files it back.
      const put = answerTo(page, 'put_inside');
      await press((await moveFrom(inside, 'Child of an Item')).getByRole('button', { name: chapter, exact: true }), isMobile);
      expect((await put).status()).toBe(200);
      await expect(itemRow(page, chapter)).toContainText('0 of 1 done');
      await undo();
      await expect(itemRow(page, chapter)).not.toContainText('of 1 done');
      await expect(itemRow(page, inside)).toHaveCount(1);

      // Merge into an Item: it is gone, its words are in the Item, which keeps its title, and Undo brings it back.
      const merge = answerTo(page, 'merge_items');
      await press((await moveFrom(merged, 'Merge into an Item')).getByRole('button', { name: chapter, exact: true }), isMobile);
      expect((await merge).status()).toBe(200);
      await expect(itemRow(page, merged)).toHaveCount(0);
      await expect(itemRow(page, chapter)).toBeVisible();
      await undo();
      await expect(itemRow(page, merged)).toBeVisible();

      // Also show on… as a child: it stays on this Panel and is a child of the Item too, and Undo takes only that off.
      await press(itemRow(page, alsoInside).getByRole('button', { name: 'Item actions' }), isMobile);
      await pressInPlace(page, 'Also show on…', isMobile);
      const also = page.getByRole('dialog');
      await expect(also.getByRole('heading', { name: `Also show “${alsoInside}” on…` })).toBeVisible();
      await expect(also.getByRole('tab')).toHaveText(['On a Panel', 'Child of an Item']);
      const added = answerTo(page, 'add_children');
      await press(also.getByRole('tab', { name: 'Child of an Item' }), isMobile);
      await press(also.getByRole('button', { name: chapter, exact: true }), isMobile);
      expect((await added).status()).toBe(200);
      // A row of this Panel and, the Item holding it being unfolded from the step before, a row inside it.
      const rowsOf = (title: string) => falcon.locator('[data-item-row]').filter({ hasText: title });
      await expect(rowsOf(alsoInside)).toHaveCount(2);
      await expect(itemRow(page, chapter).first()).toContainText('0 of 1 done');
      const taken = answerTo(page, 'remove_child');
      await undo();
      expect((await taken).status()).toBe(200);
      await expect(rowsOf(alsoInside)).toHaveCount(1);
      await expect(itemRow(page, chapter)).not.toContainText('of 1 done');
    });
  });

  test.describe('the Move to… window keeps one size, whatever tab is open and however long its list', () => {
    test('is the same width and height on every tab, with a long list or a search that finds nothing', async ({ page, isMobile }) => {
      const title = uniqueTitle('Reply to Bart');
      const more = Array.from({ length: 30 }, (_, n) => uniqueTitle(`Panel ${n}`));
      await ownDashboardWithAPanel(page, isMobile, { morePanels: more, onThePanel: [title] });
      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await pressFilingEntry(page, isMobile);
      const chooser = page.getByRole('dialog');
      await expect(chooser.getByRole('tab').first()).toBeVisible();
      const size = async () => {
        const box = (await chooser.boundingBox())!;
        return { width: Math.round(box.width), height: Math.round(box.height) };
      };
      const first = await size();

      for (const tab of ['Child of an Item', 'Merge into an Item', 'On a Panel']) {
        await press(chooser.getByRole('tab', { name: tab }), isMobile);
        expect(await size()).toEqual(first);
      }
      // A long list scrolls inside, and a list with nothing in it leaves the window as tall.
      await chooser.getByRole('searchbox').fill('no Panel is named like this');
      await expect(chooser.getByText(/^Nothing matches/)).toBeVisible();
      expect(await size()).toEqual(first);
      // On a phone it fills the width the screen leaves it, on a desk it is a form's width.
      const viewport = page.viewportSize()!;
      if (isMobile) expect(first.width).toBeGreaterThanOrEqual(viewport.width - 40);
      else expect(first.width).toBeLessThanOrEqual(704);
    });
  });
});