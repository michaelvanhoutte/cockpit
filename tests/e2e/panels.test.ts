import { randomUUID } from 'node:crypto';
import { type Locator, type Page, type Response } from '@playwright/test';
import { MIN_ROW_HEIGHT } from '@cockpit/shared';
import type { CommandName } from '@cockpit/shared';
import {
  arrange,
  giveADashboard,
  giveAnArrangement,
  giveAnEmptyDashboard,
  giveToAPanel,
  giveToTheInbox,
  type ArrangedDashboard,
  type ArrangedPanel,
  type PanelToGive,
} from './support/arrange';
import {
  ADA,
  captureBox,
  choosePanelAction,
  dashboardBar,
  dashboardTab,
  expect,
  expectNoSidewaysScroll,
  inbox,
  itemRow,
  itemsOn,
  openDashboard,
  openPanelSettings,
  pastCapture,
  phoneBar,
  press,
  pressFilingEntry,
  pressInPlace,
  signIn,
  switchTo,
  test,
  uniqueTitle,
  showTheCards,
  addPanelButton,
  showPanel,
} from './support/app';

/**
 * F3, because the whole of this feature is layout. Whether a dashboard fits the
 * screen it is drawn on, and whether a panel really moves when it is dragged,
 * are claims no level below this one can make: jsdom has no layout engine and
 * reports every width as zero, and it performs no drag.
 *
 * It is not re-proving the naming rules, which
 * apps/api/tests/integration/http/panels.test.ts owns against a real store, nor
 * which layout a screen picks, which apps/web/tests/unit/panels/arrangement.test.ts
 * owns. These are the walks that say the capability works for a person.
 *
 * Each walk makes its own dashboard, **in the second person's account**: every
 * spec in a run shares one database (support/app.ts), so a walk that filled the
 * first dashboard of Work would leave it filled for whatever ran next. Ada's
 * account is the one nothing else here touches, and using it also keeps these
 * walks from lengthening the workspace list that the walks about workspaces
 * assert against - a spec that quietly moves another spec's controls down the
 * page is the order-dependence this tier is arranged to avoid.
 *
 * **Every walk arranges its dashboards, panels and rows through the API** and
 * drives only the panel behaviour its title names through the UI
 * (`./support/arrange`); the page is opened after, so it reads them. The one
 * walk whose title is adding a panel adds its panels by hand.
 */

/**
 * An empty dashboard of this walk's own, already open, holding the `panels`
 * given and nothing else - **the panel it arrives with taken back off**. Its
 * own name is returned for the rare walk that switches away and has to come
 * back. `arranged` is for whatever else the walk needs read with the page: it
 * runs after the dashboard exists and before the page is opened on it.
 *
 * Every dashboard arrives with a panel, and every walk below is about the
 * panels it puts there itself: leaving it would put a `Panel 1` at the head of
 * three expectations that are not about it. That a dashboard arrives with one
 * at all is walked where it belongs, in tests/e2e/dashboards.test.ts.
 */
async function ownDashboard(
  page: Page,
  isMobile: boolean,
  panels: PanelToGive[] = [],
  arranged: (board: ArrangedDashboard) => Promise<void> = async () => {},
): Promise<string> {
  const name = uniqueTitle('Today');
  await signIn(page, ADA, isMobile);
  const board = await giveAnEmptyDashboard(page, name, panels);
  await arranged(board);
  await page.reload();
  await openDashboard(page, name, isMobile);
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
  // A phone draws the Panel it has open: each is opened in turn, and the first is left open.
  const names = panels.map((panel) => (typeof panel === 'string' ? panel : panel.name));
  for (const panel of [...names].reverse()) {
    await showPanel(page, panel, isMobile);
    await expect(page.getByRole('region', { name: panel })).toBeVisible();
  }
  return name;
}

/**
 * Adds a panel of items by hand, from the dashboard's own bar, beside the
 * control naming its layout ("Pick the layout you are on, by name"), rather
 * than in a strip at the foot of the board. Only for the walk that is about
 * adding one; every other walk is given its panels (`ownDashboard`).
 */
async function addPanel(page: Page, name: string, isMobile: boolean): Promise<void> {
  await showTheCards(page, isMobile);
  await press(addPanelButton(page, isMobile), isMobile);
  await page.getByLabel('Name of the new panel').fill(name);
  await page.getByLabel('Name of the new panel').press('Enter');
  await showPanel(page, name, isMobile);
  await expect(page.getByRole('region', { name })).toBeVisible();
}

/** The panels as they are laid out, left to right and top to bottom. */
async function panelsOnScreen(page: Page): Promise<string[]> {
  // A phone draws a card for each Panel, or the one Panel it has open.
  const cards = page.locator('[data-phone-panel]');
  if (await cards.count()) return cards.evaluateAll((all) => all.map((card) => (card as HTMLElement).dataset.phonePanel ?? ''));
  return page.locator('main section[aria-label]').evaluateAll((boxes) =>
    boxes.map((box) => box.getAttribute('aria-label') ?? ''),
  );
}

/**
 * The same, but as the panels on each line - which is the thing rows added and
 * a flat list cannot express ("Rows of panels, not a grid that wraps").
 *
 * Read off the drawn grid rather than off the layout, because which panels
 * share a line is exactly the claim: a stored row nobody can see is not an
 * arrangement.
 */
async function rowsOnScreen(page: Page): Promise<string[][]> {
  return page
    .locator('main [style*="grid-template-columns"]')
    .evaluateAll((rows) =>
      rows.map((row) =>
        [...row.querySelectorAll('section[aria-label]')].map(
          (panel) => panel.getAttribute('aria-label') ?? '',
        ),
      ),
    );
}

/**
 * Fails if the dashboard itself has to be scrolled sideways to be seen.
 *
 * `expectNoSidewaysScroll` asks whether the *page* scrolls, and that is not the
 * same question here: the column a dashboard is drawn in scrolls vertically,
 * which in CSS also makes it scroll horizontally rather than push the document
 * wider. So a grid twice the width of the screen leaves the page perfectly
 * still and hides half of every dashboard - measured, not assumed, by giving
 * the grid fixed-pixel columns and watching the page-level check stay green.
 *
 * Both checks are kept. The page one catches the thing that takes the header
 * and the bar sideways with it; this one catches the thing that only takes the
 * panels.
 *
 * The column rather than `main`, which since "Show the Inbox beside the
 * dashboards instead of as a tab" (issue 117) also holds the Inbox: the
 * dashboard is the last of `main`'s children at every width, with or without
 * the Inbox beside it.
 *
 * Polled rather than measured once, because a window that has just been resized
 * is a window mid-answer: the Inbox leaves the row below 768px, and for a frame
 * after the resize the dashboard is still the narrow column it had beside it.
 * What is under test is where the layout settles, not what it passes through.
 */
async function expectTheDashboardFits(page: Page): Promise<void> {
  const room = () =>
    page
      .locator('main > div')
      .last()
      .evaluate((area) => ({ over: area.scrollWidth - area.clientWidth, area: area.clientWidth }));
  await expect
    .poll(async () => (await room()).over, {
      message: `the dashboard scrolls sideways, in a ${(await room()).area}px column`,
    })
    .toBeLessThanOrEqual(0);
}

/** A day as the device writes it (*21 Nov*, *Nov 21*), which is all a card on a board says of how it ended (issue 2167). */
const DAY_ONLY = /^(\d{1,2} [A-Z][a-z]{2,}|[A-Z][a-z]{2,} \d{1,2})( \d{4})?$/;
const A_DAY = /\d{1,2} [A-Z][a-z]{2}|[A-Z][a-z]{2} \d{1,2}/;

/**
 * The server's answer to the one change an arrangement gesture sends, waited
 * for from before the gesture is made.
 *
 * **Nothing on the page can stand in for this.** A dashboard draws the
 * arrangement a gesture produces before it sends it, and drops that drawing
 * once the store agrees (components/PanelBoard.tsx) - so the panels look
 * identical either side of the save, and every assertion about where they are
 * passes on a change that has not left the browser yet. What follows such a
 * gesture in a walk therefore has to wait here, or it is racing a request.
 *
 * **It takes the next answer of that name, whichever gesture asked for it**, so
 * it only says anything about the gesture it brackets if the walk's earlier
 * changes have already been answered. Nothing here can check that; the caller
 * has to have waited.
 *
 * `CommandName` rather than a bare string, because a wait for a name nothing
 * sends does not fail - it hangs until the timeout, saying only that the
 * response never came. Renaming the command breaks the typecheck instead.
 */
function answerTo(page: Page, command: CommandName): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === `/v1/commands/${command}`,
  );
}

/** The control that used to pick a layout, which nothing draws any more ("Draw a Dashboard on its one Layout, with nothing to choose it by", issue 712). */
function layoutControl(page: Page) {
  return page.getByRole('button', { name: /Layout for this dashboard/ });
}

/**
 * Drags one panel by its header onto the left edge of another, and waits for
 * the server's answer to the arrangement it sent - which is also how these
 * walks wait for the arrangement to have landed before the next change.
 */
async function dragBefore(page: Page, panel: string, before: string): Promise<void> {
  const answered = answerTo(page, 'save_layout');
  await page.mouse.move(...(await grabOf(page.getByRole('region', { name: panel }).locator('header'))));
  await page.mouse.down();
  // Measured once the pick-up has collapsed the board to headers, which moves
  // every panel the pointer is aimed at.
  await expect
    .poll(async () => (await page.getByRole('region', { name: before }).boundingBox())!.height)
    .toBeLessThan(100);
  const collapsed = (await page.getByRole('region', { name: before }).boundingBox())!;
  await page.mouse.move(collapsed.x + 4, collapsed.y + collapsed.height / 2, { steps: 8 });
  await page.mouse.up();
  expect((await answered).status()).toBe(200);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
}

/**
 * Drags one row onto the left or right half of another, as a person aims at a
 * column: `dragTo`, for the reason `dragItemOnto` records (support/app.ts).
 */
async function dragRowOnto(page: Page, title: string, onto: string, side: 'left' | 'right'): Promise<void> {
  const dragged = itemRow(page, title);
  const target = itemRow(page, onto);
  await dragged.scrollIntoViewIfNeeded();
  await target.scrollIntoViewIfNeeded();
  const to = await target.boundingBox();
  if (!to) throw new Error(`cannot drag ${title} onto ${onto}: it is not on screen`);
  await dragged.dragTo(target, {
    // An eighth in, inside the outer quarter: the middle half puts the row inside it (issue 1857).
    targetPosition: { x: side === 'left' ? to.width / 8 : (to.width * 7) / 8, y: to.height / 2 },
  });
}

/** Opens the form of the Item `title` from its row, at a desk, and answers its description box on the Item tab. */
async function openTheDescriptionOf(page: Page, title: string, isMobile: boolean): Promise<Locator> {
  await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
  await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
  return page.getByRole('dialog').getByRole('textbox', { name: 'Description' });
}

/**
 * A row dragged onto the middle of another and held there until that row says it will take it: a drop inside a row
 * waits for the pointer to rest on it for half a second ("Drag to nest: nothing shows that a drop between rows files
 * an Item on the Panel", issue 1982), which `dragTo` never does. A drag held by `page.mouse` is only seen on a move,
 * and a row not seen for 600 ms starts its wait again, so it is nudged move after move; a busy run that spaces the
 * moves out only waits longer, which is why this waits on the row's own mark rather than on a fixed time. Letting go asks
 * Child of or Merge into ("Drag to nest: dropping a row on an Item always makes it a child, with no way to merge it
 * instead", issue 2113), and `answer` is the entry picked.
 */
async function dragRowInto(page: Page, dragged: Locator, target: Locator, answer: 'Child of' | 'Merge into' = 'Child of'): Promise<void> {
  await dragged.scrollIntoViewIfNeeded();
  await target.scrollIntoViewIfNeeded();
  const [from, to] = [await dragged.boundingBox(), await target.boundingBox()];
  if (!from || !to) throw new Error('one of the two rows is not on screen');
  const middle = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(middle.x, middle.y, { steps: 8 });
  for (let until = Date.now() + 10_000, nudge = 0; Date.now() < until; nudge += 1) { // clock-ok: the browser's rest is counted on its real clock, which the walk cannot inject
    await page.mouse.move(middle.x, middle.y - 1 + (nudge % 3));
    if (nudge % 8 === 7 && (await target.evaluate((row) => row.hasAttribute('data-receiving')))) break;
  }
  await page.mouse.up();
  await page.getByRole('menu', { name: 'Dropped on an Item' }).getByRole('menuitem', { name: new RegExp(`^${answer} `) }).click();
}
test.describe('Panels', () => {
  /**
   * The three things done to a panel from its own header, in one walk because
   * they are one setup: a dashboard with panels on it. Moving is here rather
   * than beside the drag that also moves one ("Move a panel to another
   * dashboard, from its menu or by dragging it onto a tab", issue 439),
   * because a finger has no drag - the menu is the only route a phone has, and
   * this walk runs on both projects. What the picker offers, and that a name
   * collision is renamed rather than refused, are settled below jsdom's own
   * layout engine in apps/web/tests/unit/components/PanelBoard.test.tsx and
   * against a real store in apps/api/tests/integration/http/panels.test.ts.
   */
  test.describe('a panel you add is one you can rename, move to another dashboard, and delete', () => {
    test('puts it on the dashboard and keeps it there through all three', async ({
      page,
      isMobile,
    }) => {
      const elsewhere = uniqueTitle('Elsewhere');
      await ownDashboard(page, isMobile, [], async () => {
        await giveADashboard(page, elsewhere);
      });

      const falcon = uniqueTitle('Project Falcon');
      const reading = uniqueTitle('To read');
      await addPanel(page, falcon, isMobile);
      await addPanel(page, reading, isMobile);
      if (isMobile) {
        // The cards, in the order added; the Panels themselves are opened one at a time below.
        await showTheCards(page, isMobile);
        await expect(page.locator('[data-phone-panel]')).toHaveText([new RegExp(falcon), new RegExp(reading)]);
      } else {
        expect(await panelsOnScreen(page)).toEqual([falcon, reading]);
      }
      await expectNoSidewaysScroll(page);
      await expectTheDashboardFits(page);
      await showPanel(page, falcon, isMobile);

      // Renaming happens in the Panel settings form, from the panel's own
      // menu, which is the same two gestures every row of a management window
      // takes.
      const renamed = uniqueTitle('Falcon');
      const form = await openPanelSettings(page, falcon, isMobile);
      await form.getByRole('textbox', { name: 'Name' }).fill(renamed);
      await press(form.getByRole('button', { name: 'Save' }), isMobile);
      await expect(form).toHaveCount(0);
      await expect(page.getByRole('region', { name: renamed })).toBeVisible();

      await showPanel(page, reading, isMobile);
      await choosePanelAction(page, reading, 'Delete', isMobile);
      await expect(
        page.getByText(`Delete ${reading}? It goes from every layout of this dashboard.`),
      ).toBeVisible();
      await press(page.getByRole('button', { name: `Yes, delete ${reading}` }), isMobile);
      await expect.poll(() => panelsOnScreen(page)).toEqual([renamed]);
      await expectNoSidewaysScroll(page);
      await expectTheDashboardFits(page);

      // And choosing a dashboard in the picker really does take the panel off
      // the one you were looking at and onto the one you picked.
      const moved = answerTo(page, 'move_panel_to_dashboard');
      await choosePanelAction(page, renamed, 'Move to another dashboard', isMobile);
      const picker = page.getByRole('dialog');
      await expect(picker).toBeVisible();
      await press(picker.getByRole('button', { name: elsewhere }), isMobile);
      expect((await moved).status()).toBe(200);

      await expect(page.getByRole('region', { name: renamed })).toHaveCount(0);
      await openDashboard(page, elsewhere, isMobile);
      await showPanel(page, renamed, isMobile);
      await expect(page.getByRole('region', { name: renamed })).toBeVisible();
    });
  });

  test.describe('a dashboard is drawn with its one arrangement on every screen from 768px up, and one panel across below it', () => {
    test('never scrolls sideways, keeps every change in that one arrangement across a reload, and offers no layout to choose', async ({
      page,
      isMobile,
    }) => {
      // Desktop only: arranging a dashboard is a pointer gesture.
      test.skip(isMobile, 'arranging a dashboard is a pointer gesture');
      const first = uniqueTitle('Project Falcon');
      const second = uniqueTitle('To read');
      const third = uniqueTitle('People');
      const here = await ownDashboard(page, isMobile, [first, second, third]);
      await expect(layoutControl(page)).toHaveCount(0);

      // Arranged on the screen it is on now, which records the dashboard's
      // arrangement. Nothing is asked.
      await dragBefore(page, second, first);
      await expect(layoutControl(page)).toHaveCount(0);
      await expectNoSidewaysScroll(page);
      await expectTheDashboardFits(page);

      // A different screen draws the same rows, narrower or wrapped to a line
      // below, so the panels are in the same order on both.
      const arranged = await panelsOnScreen(page);
      const firstScreen = page.viewportSize()!.width;
      await page.setViewportSize({ width: firstScreen > 900 ? 800 : 1100, height: 800 });
      await expect.poll(() => panelsOnScreen(page)).toEqual(arranged);
      await expectNoSidewaysScroll(page);
      await expectTheDashboardFits(page);

      // A change made on that other screen goes into the same arrangement and
      // asks nothing - moving the third panel onto a line of its own ahead of
      // the other two.
      const movedAgain = answerTo(page, 'save_layout');
      const topSeam = page.locator('main [data-testid="row-seam"]').first();
      await page.mouse.move(
        ...(await grabOf(page.getByRole('region', { name: third }).locator('header'))),
      );
      await page.mouse.down();
      await page.mouse.move(
        ...(await centreOf(page.getByRole('region', { name: second }).locator('header'))),
        { steps: 4 },
      );
      await page.mouse.move(...(await centreOf(topSeam)), { steps: 4 });
      await page.mouse.up();
      expect((await movedAgain).status()).toBe(200);
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(layoutControl(page)).toHaveCount(0);
      await expectNoSidewaysScroll(page);
      await expectTheDashboardFits(page);
      const rearranged = await panelsOnScreen(page);
      const rows = (await rowsOnScreen(page)).map((row) => row.length);

      // A phone is never arranged: under 768px the arrangement is read only for
      // its order, and the dashboard is one panel to a line with nothing to
      // rearrange it by. Nothing is deleted - it is drawn again below.
      await page.setViewportSize({ width: 420, height: 800 });
      await expect.poll(() => panelsOnScreen(page)).toEqual(rearranged);
      await expect(page.locator('[data-phone-panel]')).toHaveCount(rearranged.length);
      await expect(page.getByTestId('row-line')).toHaveCount(0);
      await expect(page.getByTestId('column-line')).toHaveCount(0);
      await expectNoSidewaysScroll(page);

      // A card opens its Panel alone, and ‹ Dashboard brings the cards back, on a screen too short for the opened board.
      await page.setViewportSize({ width: 420, height: 240 });
      const lastPanel = rearranged.at(-1)!;
      await page.locator('[data-phone-panel]').last().click();
      await expect(page.getByRole('region', { name: lastPanel })).toBeVisible();
      await expect(page.getByRole('region', { name: rearranged[0]! })).toHaveCount(0);
      await page.locator('[data-phone-panel-nav]').getByRole('button').first().click();
      await expect(page.locator('[data-phone-panel]')).toHaveCount(rearranged.length);
      await page.reload();
      await expect(page.locator('[data-phone-panel]')).toHaveCount(rearranged.length);

      // Back on the first screen it is the arrangement just made, and it is
      // still there after a reload.
      await page.setViewportSize({ width: firstScreen, height: 800 });
      await expect.poll(() => panelsOnScreen(page)).toEqual(rearranged);
      await expect.poll(async () => (await rowsOnScreen(page)).map((row) => row.length)).toEqual(rows);
      await page.reload();
      await expect.poll(() => panelsOnScreen(page)).toEqual(rearranged);
      await expect.poll(async () => (await rowsOnScreen(page)).map((row) => row.length)).toEqual(rows);
      await expect(layoutControl(page)).toHaveCount(0);
      await expectNoSidewaysScroll(page);
      await expectTheDashboardFits(page);
    });
  });

  test.describe('a panel is never narrower than its name, its count and its menu need, because its row wraps first', () => {
    // F3 for the reason the rest of this file is: the header is drawn to the
    // panel's own width, which is a container query, and jsdom has neither a
    // layout engine nor container queries. A row used to squeeze a panel under
    // the 200px where the count is dropped ("Wrap a Dashboard row's Panels
    // instead of squeezing them", issue 1414); it wraps at 240px now, so the
    // header is walked at the narrowest a panel is ever drawn.
    test('keeps the count and the whole name where a row has wrapped to give a panel its least width', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'it sets a desk width of its own, which a phone is not tested at');
      // Wide enough for three panels side by side, so the layout this records
      // is one the narrow screen below has to wrap.
      await page.setViewportSize({ width: 1600, height: 900 });
      const waiting = uniqueTitle('Waiting on people');
      const falcon = uniqueTitle('Project Falcon');
      const reading = uniqueTitle('To read');
      await ownDashboard(page, isMobile, [waiting, falcon, reading]);

      const panel = page.getByRole('region', { name: waiting });
      const count = panel.getByText('0', { exact: true });
      await expect(count).toBeVisible();

      // Recorded as the dashboard's arrangement, so narrowing wraps it rather
      // than arranging the panels afresh for the screen they are now on.
      await dragBefore(page, reading, falcon);

      // A window at which three panels would each be under 240px: each is drawn
      // 240px or more, and the header still has its count.
      await page.setViewportSize({ width: 800, height: 800 });
      await expect
        .poll(async () => (await panel.boundingBox())!.width)
        .toBeGreaterThanOrEqual(239.9);
      await expect(count).toBeVisible();
      await expect(panel.getByRole('heading', { name: waiting })).toBeVisible();
      await expectNoSidewaysScroll(page);
      await expectTheDashboardFits(page);
    });
  });

  test.describe('a panel goes where you drag it, on this dashboard or onto another', () => {
    // Desktop only, and the reason is the gesture rather than the screen: a
    // panel is moved with a pointer held down and dragged, which a finger
    // spends on scrolling the page instead - moving there is the entry in the
    // panel's own menu, which the walk above drives on both projects.
    test.skip(({ isMobile }) => !!isMobile, 'dragging a panel is a pointer gesture');

    test('joins the row it is dropped on, takes a line of its own in the gap between two, and changes dashboard when dropped on a tab', async ({
      page,
      isMobile,
    }) => {
      const elsewhere = uniqueTitle('Elsewhere');
      const first = uniqueTitle('Project Falcon');
      const second = uniqueTitle('To read');
      const third = uniqueTitle('People');
      const here = await ownDashboard(page, isMobile, [first, second, third], async () => {
        await giveADashboard(page, elsewhere);
      });
      // Two fit across a desktop board, so the third starts on a line of its
      // own - which is what makes this a drag between rows rather than along
      // one, and the only arrangement that can show a row being left behind.
      await expect.poll(() => rowsOnScreen(page)).toEqual([[first, second], [third]]);

      // Waited for from before the gesture, because the board draws the
      // arrangement a drag produces before it sends it: every assertion below
      // would pass on a change still sitting in the browser.
      const saved = answerTo(page, 'save_layout');
      // A pointer gesture rather than the browser's own drag, which is what
      // lets the panels move as it goes. The header is the handle; where the
      // pointer ends up is what decides the slot, so the left edge of the
      // first panel rather than its middle.
      const onto = page.getByRole('region', { name: first });
      await page.mouse.move(
        ...(await grabOf(page.getByRole('region', { name: third }).locator('header'))),
      );
      await page.mouse.down();
      // Measured after the pick-up, which collapses every panel to its header
      // and so moves the one aimed at.
      await expect.poll(async () => (await onto.boundingBox())!.height).toBeLessThan(100);
      const box = (await onto.boundingBox())!;

      // **One aim, held.** The panels move as the drag does, so the target
      // moves too: a walk that steps to one panel's middle and then measures
      // the next aim off a panel that step has just shifted is reading
      // coordinates from a board that no longer exists, and lands wherever the
      // churn leaves it. So this picks the slot ahead of the first panel once,
      // from before the gesture, and holds the pointer there while the board
      // settles under it.
      await page.mouse.move(box.x + 4, box.y + box.height / 2, { steps: 8 });

      // **Drawn before it is dropped**, which is the whole of this gesture and
      // the one claim no arithmetic can make: the arrangement under the hand is
      // the one the drop will keep, measured against rows really on a screen.
      // The board used to draw nothing at all until the drop landed.
      await expect.poll(() => rowsOnScreen(page)).toEqual([[third, first, second]]);

      await page.mouse.up();
      expect((await saved).status()).toBe(200);

      // One row now, holding all three, and the line the third panel came from
      // has gone with it rather than staying behind as a blank.
      await expect.poll(() => rowsOnScreen(page)).toEqual([[third, first, second]]);

      // **And let go in the gap between rows, a panel takes a line of its
      // own.** The seam is four pixels of gap at rest and opens to something a
      // hand can hit only while a panel is actually in the air, so whether it
      // is a target at all is a question about a real drag against a real
      // layout - the one claim in this gesture that no amount of firing events
      // at the element can answer. The board's half of it, what the drop
      // *means*, is settled in
      // apps/web/tests/unit/components/PanelBoard.test.tsx.
      //
      // Aimed at where the gap above the row *is*, measured while the drag is
      // on rather than beforehand: at rest it is four pixels, and a point
      // picked from that would be off the seam the moment it opened.
      const toItsOwnLine = answerTo(page, 'save_layout');
      const board = page.getByRole('region', { name: second });
      await page.mouse.move(...(await grabOf(board.locator('header'))));
      await page.mouse.down();
      const seam = page.locator('main [data-testid="row-seam"]').first();
      // Two moves, because a drag that jumps straight to its destination in one
      // step gives the page nothing to react to: the seams open on the first.
      await page.mouse.move(...(await centreOf(board)), { steps: 4 });
      // The part of the seam below the Dashboard bar: a board whose first row was
      // picked up is pulled up by the gap opening, which leaves the seam's middle
      // under the bar's tabs, where a release moves the panel to another dashboard.
      const seamBox = (await seam.boundingBox())!;
      const seamTop = Math.max(seamBox.y, (await page.locator('[data-drag-scroll="dashboard"]').boundingBox())!.y);
      await page.mouse.move(seamBox.x + seamBox.width / 2, (seamTop + seamBox.y + seamBox.height) / 2, { steps: 4 });
      await page.mouse.up();
      expect((await toItsOwnLine).status()).toBe(200);
      await expect.poll(() => rowsOnScreen(page)).toEqual([[second], [third, first]]);

      // **And let go on another dashboard's own tab, it goes there** ("Move a
      // panel to another dashboard, from its menu or by dragging it onto a
      // tab", issue 439). The same handle and the same gesture; what is new is
      // where it is let go, on a part of the page drawn by something other
      // than the board that captured the pointer.
      const movedAway = answerTo(page, 'move_panel_to_dashboard');
      // Scrolled to first: the bar scrolls sideways once an account has a few
      // dashboards, and `boundingBox` reports where a tab is without scrolling
      // to it (`dragTabOnto`, support/app.ts).
      await dashboardTab(page, elsewhere).scrollIntoViewIfNeeded();
      await page.mouse.move(
        ...(await grabOf(page.getByRole('region', { name: third }).locator('header'))),
      );
      await page.mouse.down();
      await page.mouse.move(...(await centreOf(dashboardTab(page, elsewhere))), { steps: 8 });
      await page.mouse.up();
      expect((await movedAway).status()).toBe(200);

      await expect(page.getByRole('region', { name: third })).toHaveCount(0);
      await openDashboard(page, elsewhere, isMobile);
      await expect(page.getByRole('region', { name: third })).toBeVisible();

      await openDashboard(page, here, isMobile);
      await expectNoSidewaysScroll(page);
      await expectTheDashboardFits(page);
    });
  });

  /**
   * "Drag to nest in Panels and the Inbox" (issue 1857): the drag exists only in
   * a browser, and the middle half of a row is a claim about where the row is
   * on the screen. Which half a position is, what the drop leaves and what Undo
   * sends are apps/web/tests/unit/nesting.test.ts's and puttingBack.test.ts's;
   * what is only true here is that a real drop shows the row inside the other
   * and Undo brings it back. Desktop only: a phone has no drag, and keeps *Add as
   * child of…*.
   */
  test.describe('a row dropped on the middle of another is put inside it, and Undo brings it back', () => {
    test.skip(({ isMobile }) => !!isMobile, 'a row is dragged with a pointer, which a phone has none of');

    test('shows it under the row it was dropped on, off the Panel’s top level, and puts it back on Undo', async ({
      page,
      isMobile,
    }) => {
      const panel = uniqueTitle('Falcon');
      const [storm, chapter] = [uniqueTitle('Storm scene'), uniqueTitle('Chapter 4')];
      await ownDashboard(page, isMobile, [panel], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [storm, chapter]);
      });
      const region = page.getByRole('region', { name: panel });
      const topLevel = region.locator('[data-item-row]:not([data-child-rows] [data-item-row])');
      const inside = region.locator('[data-child-rows] [data-item-row]');
      await expect(topLevel).toHaveCount(2);

      const dragged = itemRow(page, storm);
      const target = itemRow(page, chapter);
      const put = answerTo(page, 'put_inside');
      await dragRowInto(page, dragged, target);
      expect((await put).status()).toBe(200);

      // Under Chapter 4, which unfolded to show it, and gone from the Panel's top level.
      await expect(inside).toHaveCount(1);
      await expect(inside).toContainText(storm);
      await expect(topLevel).toHaveCount(1);
      await expect(topLevel).toContainText(chapter);

      // One change that files it again and takes it out of the new parent (issue 1859).
      const filedAgain = answerTo(page, 'move_item_to_panel');
      await press(page.getByRole('status').getByRole('button', { name: 'Undo' }), isMobile);
      expect((await filedAgain).status()).toBe(200);
      await expect(inside).toHaveCount(0);
      await expect(topLevel).toHaveCount(2);
      await expect.poll(() => itemsOn(page, panel)).toEqual([storm, chapter]);
    });
  });

  /**
   * "Drag to nest: dropping a row on an Item always makes it a child, with no way to merge it instead" (issue 2113): the
   * drag exists only in a browser. Which entries the menu offers, what each sends and what Escape does are
   * apps/web/tests/unit/rowDropMenu.test.ts's and components/ItemList.test.tsx's; what is only true here is that a real
   * drop asks, and that a row merged this way leaves the Panel and its words show at the end of the other Item's
   * description on its Item tab, which Undo takes out ("Merge into an Item: the merged words show only on the Details
   * tab…", issue 2159).
   * Desktop only: a phone has no row drag.
   */
  test.describe('a row dropped on the middle of another asks Child of or Merge into', () => {
    test.skip(({ isMobile }) => !!isMobile, 'a row is dragged with a pointer, which a phone has none of');

    test('Merge into takes the row off the Panel and writes its words at the end of the other Item’s description, and Undo takes them out', async ({
      page,
      isMobile,
    }) => {
      const panel = uniqueTitle('Falcon');
      const [gutter, house] = [uniqueTitle('Fix gutter'), uniqueTitle('House repairs')];
      await ownDashboard(page, isMobile, [panel], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [gutter, house]);
        const [gutterId, houseId] = board.panels[0]!.itemIds;
        await arrange(page, 'set_description', { itemId: houseId, description: 'The roof first, then the windows.' });
        await arrange(page, 'set_description', { itemId: gutterId, description: 'The left downpipe leaks onto the terrace.' });
      });
      await expect(itemRow(page, gutter)).toBeVisible();

      const merged = answerTo(page, 'merge_items');
      await dragRowInto(page, itemRow(page, gutter), itemRow(page, house), 'Merge into');
      expect((await merged).status()).toBe(200);
      await expect(itemRow(page, gutter)).toHaveCount(0);
      await expect.poll(() => itemsOn(page, panel)).toEqual([house]);

      // Its words are at the end of the other Item's description, on the Item tab, once the read lands.
      const description = await openTheDescriptionOf(page, house, isMobile);
      await expect(description).toHaveText(new RegExp(`^The roof first, then the windows\\.\\s*${gutter}\\s*The left downpipe leaks onto the terrace\\.$`));
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      const unmerged = answerTo(page, 'unmerge_items');
      await press(page.getByRole('status').getByRole('button', { name: 'Undo' }), isMobile);
      expect((await unmerged).status()).toBe(200);
      await expect(itemRow(page, gutter)).toBeVisible();
      await expect.poll(async () => (await itemsOn(page, panel)).sort()).toEqual([gutter, house].sort());
      await expect(await openTheDescriptionOf(page, house, isMobile)).toHaveText('The roof first, then the windows.');
    });

    test('a card dropped on a card in board view asks too, Child of shows it inside that card, and Undo puts it back as a card', async ({
      page,
      isMobile,
    }) => {
      const panel = uniqueTitle('Falcon');
      const [storm, chapter] = [uniqueTitle('Storm scene'), uniqueTitle('Chapter 4')];
      await ownDashboard(page, isMobile, [panel], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [storm, chapter]);
        await arrange(page, 'set_panel_settings', { panelId: board.panels[0]!.id, view: 'board' });
      });
      const region = page.getByRole('region', { name: panel });
      const cards = region.locator('[data-card]');
      await expect(cards).toHaveCount(2);

      const put = answerTo(page, 'put_inside');
      // A card is a list item inside its own item, so the row is found by its mark, not by its role.
      const cardRow = (title: string) => region.locator('[data-item-row]').filter({ hasText: title });
      await dragRowInto(page, cardRow(storm), cardRow(chapter), 'Child of');
      expect((await put).status()).toBe(200);
      await expect(cards).toHaveCount(1);
      await expect(region.locator('[data-child-rows] [data-item-row]')).toContainText(storm);

      const filedAgain = answerTo(page, 'move_item_to_panel');
      await press(page.getByRole('status').getByRole('button', { name: 'Undo' }), isMobile);
      expect((await filedAgain).status()).toBe(200);
      await expect(cards).toHaveCount(2);
    });
  });

  /**
   * "Drag to nest: nothing shows that a drop between rows files an Item on the Panel" (issue 1982): the rest, the
   * outline and the label only happen with a real drag. When each shows and what each outline is called are
   * apps/web/tests/unit/components/ItemList.test.tsx's and nesting.test.ts's. Desktop only: a phone has no row drag.
   */
  test.describe('dragging from the Inbox onto a sorted Panel shows where it will land, and lands there', () => {
    test.skip(({ isMobile }) => !!isMobile, 'a row is dragged with a pointer, which a phone has none of');

    test('says File on the Panel until a row has been rested on, then Child or merge, and lets go where it says', async ({
      page,
      isMobile,
    }) => {
      const panel = uniqueTitle('Falcon');
      const [chapter, storm] = [uniqueTitle('Chapter 4'), uniqueTitle('Storm scene')];
      const [ferry, offsite] = [uniqueTitle('Ferry scene'), uniqueTitle('Offsite dates')];
      await ownDashboard(page, isMobile, [panel], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [chapter, storm]);
        await giveToTheInbox(page, [ferry, offsite]);
      });
      const sorted = answerTo(page, 'set_panel_sort');
      const settings = await openPanelSettings(page, panel, isMobile, 'Sort');
      await press(settings.getByText('Sorted', { exact: true }), isMobile);
      await press(settings.getByRole('button', { name: '+ Sort by…' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Title' }), isMobile);
      await press(settings.getByRole('button', { name: 'Save' }), isMobile);
      expect((await sorted).status()).toBe(200);
      await expect(settings).toHaveCount(0);
      const region = page.getByRole('region', { name: panel });
      const topLevel = region.locator('[data-item-row]:not([data-child-rows] [data-item-row])');
      const inside = region.locator('[data-child-rows] [data-item-row]');
      await expect(topLevel).toHaveCount(2);

      /** Carries a row from the Inbox to the middle of `over`, and holds there for `held` ms, or until `over` says it will take it when `held` is 'until armed'. */
      const carryTo = async (title: string, over: Locator, held: number | 'until armed') => {
        const [from, to] = [await itemRow(page, title).boundingBox(), await over.boundingBox()];
        if (!from || !to) throw new Error('the row or its target is not on screen');
        const middle = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        await page.mouse.move(middle.x, middle.y, { steps: 8 });
        for (let until = Date.now() + (held === 'until armed' ? 10_000 : held), nudge = 0; Date.now() < until; nudge += 1) { // clock-ok: the browser's rest is counted on its real clock, which the walk cannot inject
          await page.mouse.move(middle.x, middle.y - 1 + (nudge % 3));
          if (held === 'until armed' && nudge % 8 === 7 && (await over.evaluate((row) => row.hasAttribute('data-receiving')))) break;
        }
        return middle;
      };

      // Over a row only for a moment: the Panel is what a drop files on, and says so.
      await carryTo(ferry, itemRow(page, chapter), 200);
      await expect(region.getByText(`File on ${panel}`)).toBeVisible();
      await expect(region.getByText('Child or merge')).toHaveCount(0);
      // Off the middle half and let go: a top-level row, as the label said.
      const row = (await itemRow(page, chapter).boundingBox())!;
      await page.mouse.move(row.x + row.width / 2, row.y + row.height - 3, { steps: 4 });
      const filed = answerTo(page, 'move_item_to_panel');
      await page.mouse.up();
      expect((await filed).status()).toBe(200);
      await expect(topLevel).toHaveCount(3);
      await expect(inside).toHaveCount(0);

      // Rested on a row for over half a second: that row says Child or merge, and the Panel no longer says File on.
      await carryTo(offsite, itemRow(page, chapter), 'until armed');
      await expect(region.getByText('Child or merge')).toBeVisible();
      await expect(region.getByText(`File on ${panel}`)).toHaveCount(0);
      const put = answerTo(page, 'put_inside');
      await page.mouse.up();
      await page.getByRole('menu', { name: 'Dropped on an Item' }).getByRole('menuitem', { name: new RegExp(`^Child of ${chapter}`) }).click();
      expect((await put).status()).toBe(200);
      await expect(inside).toHaveCount(1);
      await expect(inside).toContainText(offsite);
    });
  });

  /**
   * "Drag to nest in Panels and the Inbox" (issue 1859): dragging a child out of its parent onto its Panel's own
   * rows is a drag, which exists only in a browser. Where each landing goes and what Undo sends are
   * apps/web/tests/unit/components/ItemList.test.tsx's and puttingBack.test.ts's. Desktop only, as the drag above.
   */
  test.describe('a child dragged out of its parent onto its own Panel’s rows is taken out of it', () => {
    test.skip(({ isMobile }) => !!isMobile, 'a row is dragged with a pointer, which a phone has none of');

    test('becomes a top-level row of the Panel, the parent’s count drops by one, and Undo puts it back inside', async ({
      page,
      isMobile,
    }) => {
      const panel = uniqueTitle('Falcon');
      const [storm, chapter, ferry] = [uniqueTitle('Storm scene'), uniqueTitle('Chapter 4'), uniqueTitle('Ferry scene')];
      await ownDashboard(page, isMobile, [panel], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [storm, chapter, ferry]);
      });
      const region = page.getByRole('region', { name: panel });
      const topLevel = region.locator('[data-item-row]:not([data-child-rows] [data-item-row])');
      const inside = region.locator('[data-child-rows] [data-item-row]');
      const put = answerTo(page, 'put_inside');
      await dragRowInto(page, itemRow(page, storm), itemRow(page, chapter));
      expect((await put).status()).toBe(200);
      await expect(inside).toContainText(storm);
      await expect(topLevel).toHaveCount(2);
      await expect(itemRow(page, chapter)).toContainText('0 of 1 done');

      // Out again, onto the gap before the other row.
      const out = answerTo(page, 'move_item_to_panel');
      // The child's row is the one with a parent's rows around it, so it is found by its own marker.
      const child = region.locator('[data-item-row]').filter({ hasText: storm });
      const other = region.locator('[data-item-row]').filter({ hasText: ferry });
      const at = await other.boundingBox();
      // An eighth into the row, inside the outer quarter that is the gap before it.
      await child.dragTo(other, { targetPosition: { x: at!.width / 2, y: at!.height / 8 } });
      expect((await out).status()).toBe(200);
      await expect(inside).toHaveCount(0);
      await expect(topLevel).toHaveCount(3);
      await expect(itemRow(page, chapter)).not.toContainText('of 1 done');

      const back = answerTo(page, 'put_inside');
      await press(page.getByRole('status').getByRole('button', { name: 'Undo' }), isMobile);
      expect((await back).status()).toBe(200);
      await expect(inside).toContainText(storm);
      await expect(topLevel).toHaveCount(2);
    });
  });

  /**
   * "Panels and parents: Take out of a parent would leave a moved child nowhere" (issue 1877), now the first group of the
   * child's Move to… window ("Panels: a new Item can't be added straight inside another Item…", issue 2087): the menu and
   * window exist only in a browser. Which change it sends and where it files are apps/web/tests/unit/takingOut.test.ts's.
   * Desktop only, as the drags above, which put the child inside.
   */
  test.describe('Out of <parent> in a child’s Move to… makes it a row again right under its parent', () => {
    test.skip(({ isMobile }) => !!isMobile, 'a row is put inside another by dragging it, which a phone has none of');

    test('shows it as a top-level row directly under the parent, and Undo puts it back inside', async ({ page, isMobile }) => {
      const panel = uniqueTitle('Falcon');
      const [storm, chapter, ferry] = [uniqueTitle('Storm scene'), uniqueTitle('Chapter 4'), uniqueTitle('Ferry scene')];
      await ownDashboard(page, isMobile, [panel], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [storm, chapter, ferry]);
      });
      const region = page.getByRole('region', { name: panel });
      const topLevel = region.locator('[data-item-row]:not([data-child-rows] [data-item-row])');
      const inside = region.locator('[data-child-rows] [data-item-row]');
      const put = answerTo(page, 'put_inside');
      await dragRowInto(page, itemRow(page, storm), itemRow(page, chapter));
      expect((await put).status()).toBe(200);
      await expect(inside).toContainText(storm);
      await expect(topLevel).toHaveCount(2);

      const out = answerTo(page, 'move_item_to_panel');
      await press(region.locator('[data-item-row]').filter({ hasText: storm }).getByRole('button', { name: 'Item actions' }), isMobile);
      await pressFilingEntry(page, isMobile);
      // The place its parent is drawn in comes first, under a heading naming the parent.
      const window = page.getByRole('dialog');
      await expect(window.getByRole('heading', { name: `Out of ${chapter}` })).toBeVisible();
      await press(window.getByRole('button', { name: panel, exact: true }).first(), isMobile);
      expect((await out).status()).toBe(200);
      await expect(inside).toHaveCount(0);
      // Directly under the parent: the Panel reads parent, child, other.
      await expect(topLevel).toHaveCount(3);
      await expect.poll(() => itemsOn(page, panel)).toEqual([chapter, storm, ferry]);

      const back = answerTo(page, 'put_inside');
      await press(page.getByRole('status').getByRole('button', { name: 'Undo' }), isMobile);
      expect((await back).status()).toBe(200);
      await expect(inside).toContainText(storm);
      await expect(topLevel).toHaveCount(2);
    });
  });

  /**
   * "Split a wide Panel's rows into columns, at a minimum width set in its
   * settings" (issue 1207): the count the form promises, the reading order the
   * grid draws, and a real row dragged between columns are all layout, which
   * only a browser has. Desktop only: a phone is one column, and a row is moved
   * there from its menu.
   */
  test.describe('a wide panel set to columns reads across, then down, and a row dragged between columns lands where it was dropped', () => {
    test.skip(({ isMobile }) => !!isMobile, 'a row is dragged with a pointer, and a phone is one column');

    test('draws the count its form promised, moves a row onto the left half of another, keeps it through a reload, and takes no reorder once sorted', async ({
      page,
      isMobile,
    }) => {
      // Wide enough that the panel beside the Inbox holds three Medium columns.
      await page.setViewportSize({ width: 2000, height: 1000 });
      const panel = uniqueTitle('Falcon');
      const titles = ['one', 'two', 'three', 'four', 'five', 'six'].map(uniqueTitle);
      const child = uniqueTitle('under');
      await ownDashboard(page, isMobile, [panel], async (board) => {
        await giveToAPanel(page, board.panels[0]!, titles);
        const [childId] = await giveToTheInbox(page, [child]);
        await arrange(page, 'add_children', { parentId: board.panels[0]!.itemIds[1]!, childIds: [childId!] });
      });
      const [first, second, third, fourth, fifth, sixth] = titles as [
        string, string, string, string, string, string,
      ];
      await expect.poll(() => itemsOn(page, panel)).toEqual([first, second, third, fourth, fifth, sixth]);

      const form = await openPanelSettings(page, panel, isMobile);
      await form.getByRole('radio', { name: 'Split into columns' }).check();
      await expect(form.getByRole('radio', { name: /^Medium/ })).toBeChecked();
      await expect(form.getByText(/^Here that gives 3 columns\./)).toBeVisible();
      const set = answerTo(page, 'set_panel_settings');
      await press(form.getByRole('button', { name: 'Save' }), isMobile);
      expect((await set).status()).toBe(200);
      await expect(form).toHaveCount(0);

      // Across, then down: the first three share one line, in order, and the
      // fourth starts the next - the count the form promised is what is drawn.
      const tops = async () =>
        Promise.all(
          [first, second, third, fourth].map(async (title) => (await itemRow(page, title).boundingBox())!.y),
        );
      await expect
        .poll(async () => {
          const [a, b, c, d] = await tops();
          return [a === b, b === c, d! > c!];
        })
        .toEqual([true, true, true]);
      const lefts = await Promise.all(
        [first, second, third].map(async (title) => (await itemRow(page, title).boundingBox())!.x),
      );
      expect(lefts[0]).toBeLessThan(lefts[1]!);
      expect(lefts[1]).toBeLessThan(lefts[2]!);

      // The fourth, dropped on the left half of the first, is first.
      const moved = answerTo(page, 'add_item_to_panel');
      await dragRowOnto(page, fourth, first, 'left');
      expect((await moved).status()).toBe(200);
      await expect.poll(() => itemsOn(page, panel)).toEqual([fourth, first, second, third, fifth, sixth]);

      // And on the right half of a row on the first line, from the second line:
      // after it, which no reading of the pointer's height alone can say.
      const movedAgain = answerTo(page, 'add_item_to_panel');
      await dragRowOnto(page, sixth, second, 'right');
      expect((await movedAgain).status()).toBe(200);
      await expect.poll(() => itemsOn(page, panel)).toEqual([fourth, first, second, sixth, third, fifth]);

      await page.reload();
      await expect.poll(() => itemsOn(page, panel)).toEqual([fourth, first, second, sixth, third, fifth]);
      const [x, y] = await Promise.all([fourth, first].map(async (title) => itemRow(page, title).boundingBox()));
      expect(x!.y).toBe(y!.y);

      // An unfolded parent's children stay in its column, not a full-width band (issue 1878),
      // and only that column grows: each column stacks on its own (issue 1892). After the drag above
      // the columns read fourth, sixth / first, third / second, fifth; the second unfolds its child under it.
      const box = async (title: string) => (await itemRow(page, title).boundingBox())!;
      const [sixthWas, thirdWas, fifthWas] = await Promise.all([box(sixth), box(third), box(fifth)]);
      await press(page.getByRole('button', { name: `Unfold ${second}` }), isMobile);
      const under = page.locator('[data-child-rows] [data-item-row]').filter({ hasText: child });
      await expect(under).toBeVisible();
      const [parentBox, childBox, fifthBox, sixthBox, thirdBox] = await Promise.all([
        box(second),
        under.boundingBox().then((found) => found!),
        box(fifth),
        box(sixth),
        box(third),
      ]);
      expect(childBox.y).toBeGreaterThanOrEqual(parentBox.y + parentBox.height - 1);
      expect(childBox.x).toBeGreaterThanOrEqual(parentBox.x);
      expect(childBox.x + childBox.width).toBeLessThanOrEqual(parentBox.x + parentBox.width + 1);
      // Its own column runs longer: the row below it in that column starts under the child.
      expect(fifthBox.y).toBeGreaterThanOrEqual(childBox.y + childBox.height);
      // The other columns stay where they were, with no gap beside the child.
      expect(sixthBox.y).toBe(sixthWas.y);
      expect(thirdBox.y).toBe(thirdWas.y);
      // Folded again, the columns line up as before.
      await press(page.getByRole('button', { name: `Fold ${second}` }), isMobile);
      await expect(under).toHaveCount(0);
      expect((await box(fifth)).y).toBe(fifthWas.y);
      expect((await box(sixth)).y).toBe(sixthWas.y);

      // Sorted, a row is dragged to no new place in it.
      const sorted = answerTo(page, 'set_panel_sort');
      const question = await openPanelSettings(page, panel, isMobile, 'Sort');
      await press(question.getByText('Sorted', { exact: true }), isMobile);
      await press(question.getByRole('button', { name: '+ Sort by…' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Title' }), isMobile);
      await press(question.getByRole('button', { name: 'Save' }), isMobile);
      expect((await sorted).status()).toBe(200);
      await expect(question).toHaveCount(0);
      // By title, which the panel draws only once the workspace is read back
      // after the save: read before that, it is still the order you set.
      const inTheSortsOrder = [...titles].sort();
      await expect.poll(() => itemsOn(page, panel)).toEqual(inTheSortsOrder);
      let reordered = 0;
      page.on('request', (request) => {
        if (request.url().endsWith('/v1/commands/add_item_to_panel')) reordered += 1;
      });
      await dragRowOnto(page, inTheSortsOrder[3]!, inTheSortsOrder[0]!, 'left');
      expect(await itemsOn(page, panel)).toEqual(inTheSortsOrder);
      // The reload comes after the drop has been handled, so a reorder it sent
      // has been counted, and what was kept is what is drawn.
      await page.reload();
      await expect.poll(() => itemsOn(page, panel)).toEqual(inTheSortsOrder);
      expect(reordered).toBe(0);
    });
  });

  test.describe('every panel is its header alone while one is in the air, and the one you hold stays under the pointer', () => {
    test.skip(({ isMobile }) => !!isMobile, 'dragging a panel is a pointer gesture');

    test('keeps the grabbed header where it was taken when the board collapses, changes nothing on the first move, keeps the dropped one where it was let go when the board opens, and does the same for a row taken by its grip, kept through a reload', async ({
      page,
      isMobile,
    }) => {
      // Tall enough that three sized rows overflow it and the first one is
      // reachable to drag the lines of, and short enough that they do overflow.
      await page.setViewportSize({ width: 1280, height: 900 });
      const names = ['Falcon', 'Reading', 'People', 'Plans', 'Ideas'].map((label) => uniqueTitle(label));
      await ownDashboard(page, isMobile, names);
      const [one, two, three, four, five] = names as [string, string, string, string, string];
      const arranged = [[one, two], [three, four], [five]];
      await expect.poll(() => rowsOnScreen(page)).toEqual(arranged);

      // Every row sized tall by its own line, bottom up: a line pulled only
      // moves what is below it, so the lines above keep the place they were
      // found at.
      for (const at of [2, 1, 0]) {
        const saved = answerTo(page, 'save_layout');
        const [lineX, lineY] = await centreOf(page.getByTestId('row-line').nth(at));
        await page.mouse.move(lineX, lineY);
        await page.mouse.down();
        await page.mouse.move(lineX, lineY + 200, { steps: 8 });
        await page.mouse.up();
        expect((await saved).status()).toBe(200);
      }

      // Scrolled to the foot, where the panel taken is low on the screen.
      const dashboard = page.locator('[data-drag-scroll="dashboard"]');
      await dashboard.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const headerOf = (name: string) => page.getByRole('region', { name }).locator('header');
      const headerTop = async (name: string) => (await headerOf(name).boundingBox())!.y;
      const bar = dashboardBar(page);
      const belowBar = async (name: string) => {
        const box = (await bar.boundingBox())!;
        return (await headerTop(name)) - (box.y + box.height);
      };
      await dashboard.evaluate((el) => {
        el.scrollTop = 0;
      });
      const usualTop = await belowBar(one);
      await dashboard.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const grabbedAt = await headerTop(five);
      const [grabX, grabY] = await grabOf(headerOf(five));

      await page.mouse.move(grabX, grabY);
      await page.mouse.down();

      // Collapsed to headers, and the one in hand has not moved off the pointer.
      await expect(page.getByRole('region', { name: one }).getByRole('listitem')).toHaveCount(0);
      await expect
        .poll(async () => (await page.getByRole('region', { name: one }).boundingBox())!.height)
        .toBeLessThan(100);
      await expect.poll(async () => Math.abs((await headerTop(five)) - grabbedAt) <= 1).toBe(true);

      // **The first move with the pointer still on the header changes nothing**:
      // had the board collapsed out from under it, the pointer would be in a
      // gap or over another panel and the move would rearrange.
      await page.mouse.move(grabX + 2, grabY + 1);
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      expect(await rowsOnScreen(page)).toEqual(arranged);

      // Two rows up, into the gap above everything.
      await page.mouse.move(...(await centreOf(page.getByTestId('row-seam').first())), { steps: 6 });
      await expect.poll(() => rowsOnScreen(page)).toEqual([[five], [one, two], [three, four]]);
      const letGoAt = await headerTop(five);

      await page.mouse.up();

      // Open again, and the panel dropped is where scrolling alone reaches: the
      // room above that held it in the air is gone, so it is the first row,
      // directly below the Dashboard bar.
      await expect(page.getByRole('region', { name: one }).getByRole('listitem')).toHaveCount(0);
      await expect
        .poll(async () => (await page.getByRole('region', { name: one }).boundingBox())!.height)
        .toBeGreaterThan(300);
      await expect.poll(async () => Math.abs((await belowBar(five)) - usualTop) <= 1).toBe(true);
      expect(await headerTop(five)).toBeLessThan(letGoAt);

      // **A whole row, by the grip at its left edge, anchors the same way**: the
      // bottom row taken at the foot of the page keeps its header under the
      // pointer as the board collapses, and carried to the top it is still
      // there after a reload.
      await dashboard.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const rowGrabbedAt = await headerTop(three);
      const [gripX, gripY] = await centreOf(page.getByTestId('row-grip').nth(2));
      await page.mouse.move(gripX, gripY);
      await page.mouse.down();
      await expect
        .poll(async () => (await page.getByRole('region', { name: one }).boundingBox())!.height)
        .toBeLessThan(100);
      await expect.poll(async () => Math.abs((await headerTop(three)) - rowGrabbedAt) <= 1).toBe(true);

      const rowSaved = answerTo(page, 'save_layout');
      const first = (await page.getByRole('region', { name: five }).boundingBox())!;
      await page.mouse.move(gripX, first.y - 4, { steps: 8 });
      await expect.poll(() => rowsOnScreen(page)).toEqual([[three, four], [five], [one, two]]);
      await page.mouse.up();
      expect((await rowSaved).status()).toBe(200);

      await page.reload();
      await expect.poll(() => rowsOnScreen(page)).toEqual([[three, four], [five], [one, two]]);

      // **The first Panel taken from the top and dropped into the last row**
      // leaves the Dashboard unable to scroll far enough to hold its header
      // where it was let go; what scrolling cannot reach is given up, so the
      // board ends at its last row and starts below the Dashboard bar.
      const gapBelowRows = async () => {
        const rows = await rowsOnScreen(page);
        const last = rows[rows.length - 1]!;
        const lastBox = (await page.getByRole('region', { name: last[0]! }).boundingBox())!;
        return dashboard.evaluate(
          (el, lastBottom) => el.getBoundingClientRect().top - el.scrollTop + el.scrollHeight - lastBottom,
          lastBox.y + lastBox.height,
        );
      };
      const toTheFoot = () =>
        dashboard.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
      const toTheTop = () =>
        dashboard.evaluate((el) => {
          el.scrollTop = 0;
        });
      const settle = () =>
        page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await toTheFoot();
      const usualGap = await gapBelowRows();
      await toTheTop();

      const rows = await rowsOnScreen(page);
      const taken = rows[0]![0]!;
      const onto = rows[rows.length - 1]![0]!;
      const saved = answerTo(page, 'save_layout');
      await page.mouse.move(...(await grabOf(headerOf(taken))));
      await page.mouse.down();
      await expect
        .poll(async () => (await page.getByRole('region', { name: onto }).boundingBox())!.height)
        .toBeLessThan(100);
      await page.mouse.move(...(await centreOf(headerOf(onto))), { steps: 8 });
      await settle();
      await page.mouse.up();
      expect((await saved).status()).toBe(200);
      await expect
        .poll(async () => (await page.getByRole('region', { name: onto }).boundingBox())!.height)
        .toBeGreaterThan(300);

      // At the foot the Dashboard ends at the last row, with no room below it.
      await toTheFoot();
      expect(Math.abs((await gapBelowRows()) - usualGap)).toBeLessThanOrEqual(1);
      // Scrolled to the top, the first row's header is where it always is, below
      // the Dashboard bar and with no room above it.
      await toTheTop();
      const firstRow = (await rowsOnScreen(page))[0]![0]!;
      expect(Math.abs((await belowBar(firstRow)) - usualTop)).toBeLessThanOrEqual(1);

      // **A board shorter than the screen once open**: the lower row's Panel dropped
      // on the upper row's gives up the room above that held it in the air, so the
      // first row sits directly below the Dashboard bar with no empty space above it.
      await page.setViewportSize({ width: 1280, height: 1600 });
      const shortNames = ['Falcon', 'Reading', 'People'].map((label) => uniqueTitle(label));
      await ownDashboard(page, isMobile, shortNames);
      const [shortOne, shortTwo, shortThree] = shortNames as [string, string, string];
      await expect.poll(() => rowsOnScreen(page)).toEqual([[shortOne, shortTwo], [shortThree]]);
      expect(await dashboard.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
      const shortTop = await belowBar(shortOne);

      const shortSaved = answerTo(page, 'save_layout');
      await page.mouse.move(...(await grabOf(headerOf(shortThree))));
      await page.mouse.down();
      await expect
        .poll(async () => (await page.getByRole('region', { name: shortOne }).boundingBox())!.height)
        .toBeLessThan(100);
      await page.mouse.move(...(await centreOf(headerOf(shortOne))), { steps: 8 });
      await settle();
      await page.mouse.up();
      expect((await shortSaved).status()).toBe(200);
      await expect
        .poll(async () => (await page.getByRole('region', { name: shortOne }).boundingBox())!.height)
        .toBeGreaterThan(120);

      const shortFirst = (await rowsOnScreen(page))[0]![0]!;
      expect(Math.abs((await belowBar(shortFirst)) - shortTop)).toBeLessThanOrEqual(1);
    });
  });

  /**
   * "A Panel doesn't shrink or scroll to fit a shorter dashboard row" (issue
   * 432). The one claim no level below can make: both lines are four pixels of
   * gap, and whether a hand can take hold of one at all is a question about a
   * real pointer against a real layout - as is containment, which is real
   * flex/grid layout math jsdom cannot compute at all. What the gestures
   * *mean* is settled in apps/web/tests/unit/components/PanelBoard.test.tsx,
   * and the arithmetic under them in
   * apps/web/tests/unit/panels/arrangement.test.ts.
   */
  test.describe('a row is as tall, and a panel as wide, as the line you drag says, and nothing spills out of it', () => {
    // Desktop only for the reason the drag above is: both lines are taken hold
    // of with a pointer, which a finger spends on scrolling the page.
    test.skip(({ isMobile }) => !!isMobile, 'sizing a row is a pointer gesture');

    test('keeps the height and the shares a drag sets across a reload', async ({ page, isMobile }) => {
      const { first, second, row, under } = await twoPanelsInARow(page, isMobile);
      const wasTall = (await row.boundingBox())!.height;

      // Waited for from before the gesture, because the board draws the size
      // under the hand and sends it only when the hand stops.
      let saved = answerTo(page, 'save_layout');
      const [lineX, lineY] = await centreOf(under);
      await page.mouse.move(lineX, lineY);
      await page.mouse.down();
      await page.mouse.move(lineX, lineY + 120, { steps: 8 });
      await page.mouse.up();
      expect((await saved).status()).toBe(200);
      await expect.poll(async () => (await row.boundingBox())!.height).toBe(wasTall + 120);

      // Two whole columns across the line between them, which takes an even row
      // to three quarters and one quarter - a share, so it is read as the ratio
      // of the two rather than as a width in pixels.
      saved = answerTo(page, 'save_layout');
      const between = page.getByTestId('column-line').first();
      const [betweenX, betweenY] = await centreOf(between);
      const aColumn = (await row.boundingBox())!.width / 12;
      await page.mouse.move(betweenX, betweenY);
      await page.mouse.down();
      await page.mouse.move(betweenX + aColumn * 2, betweenY, { steps: 8 });
      await page.mouse.up();
      expect((await saved).status()).toBe(200);
      await expect.poll(() => shareOfTheRow(page, first, second)).toBeCloseTo(2, 1);

      // Kept rather than merely drawn: everything above would pass on a change
      // still sitting in the browser.
      await page.reload();
      await expect.poll(() => rowsOnScreen(page)).toEqual([[first, second]]);
      await expect.poll(async () => (await row.boundingBox())!.height).toBe(wasTall + 120);
      await expect.poll(() => shareOfTheRow(page, first, second)).toBeCloseTo(2, 1);
    });

    test('shrinks and scrolls a panel to fit a row dragged short, and fits the row again on a double-click', async ({
      page,
      isMobile,
    }) => {
      // Enough items that the row's own natural height is well past the floor
      // a drag can shrink it to - otherwise shrinking it would prove nothing.
      const { first, second, row, under, items } = await twoPanelsInARow(page, isMobile, { items: 8 });

      // **Nothing shows more than its row gives it.** Whether a panel's own
      // box, and the well inside it, really stay inside the row drawn around
      // them is the half of this no arithmetic below the tier can check. The
      // first panel is the busy one, holding all eight; the second has nothing
      // in it, which is what makes the pair a comparison.
      const busyWell = page.getByRole('region', { name: first }).locator('[data-panel-body]');
      const bareWell = page.getByRole('region', { name: second }).locator('[data-panel-body]');
      expect(
        (await row.boundingBox())!.height,
        'the row should already stand well above the floor, or shrinking it proves nothing',
      ).toBeGreaterThan(MIN_ROW_HEIGHT);

      // Dragged far past the floor rather than to it exactly, so the result
      // does not depend on how tall this checkout's items happen to measure:
      // `withRowHeight` clamps whatever the pointer says.
      let saved = answerTo(page, 'save_layout');
      const [lineX, lineY] = await centreOf(under);
      await page.mouse.move(lineX, lineY);
      await page.mouse.down();
      await page.mouse.move(lineX, lineY - 1000, { steps: 8 });
      await page.mouse.up();
      expect((await saved).status()).toBe(200);
      await expect.poll(async () => (await row.boundingBox())!.height).toBe(MIN_ROW_HEIGHT);

      // Neither panel's own box reaches past the row around it.
      const rowBox = (await row.boundingBox())!;
      const busyBox = (await page.getByRole('region', { name: first }).boundingBox())!;
      const bareBox = (await page.getByRole('region', { name: second }).boundingBox())!;
      expect(busyBox.y + busyBox.height, 'the busy panel spills past its row').toBeLessThanOrEqual(
        rowBox.y + rowBox.height + 2,
      );
      expect(bareBox.y + bareBox.height, 'the bare panel spills past its row').toBeLessThanOrEqual(
        rowBox.y + rowBox.height + 2,
      );

      // The busy panel is clipped rather than merely squeezed - there is
      // more in it than the well now shows, and it is reachable by scroll
      // rather than lost. Filing several keeps the Inbox's own order, so the
      // last item captured is the last on the panel - the one a scroll has
      // to reach.
      expect(await busyWell.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      const lastOnThePanel = page.getByRole('region', { name: first }).getByText(items.at(-1)!);
      await busyWell.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const scrolledWellBox = (await busyWell.boundingBox())!;
      const lastBox = (await lastOnThePanel.boundingBox())!;
      expect(lastBox.y, 'scrolling the well should bring the last item into it').toBeGreaterThanOrEqual(
        scrolledWellBox.y - 2,
      );
      expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(scrolledWellBox.y + scrolledWellBox.height + 2);

      // The bare panel has nothing to clip, so it shows nothing to scroll - a
      // scrollbar here would be its own kind of wrong, drawn over a well with
      // nothing hidden in it.
      expect(await bareWell.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);

      // Double-clicked back to fit its content: the busy panel's well holds
      // everything again, with nothing left to scroll to.
      saved = answerTo(page, 'save_layout');
      await under.dblclick();
      expect((await saved).status()).toBe(200);
      await expect.poll(async () => (await row.boundingBox())!.height).toBeGreaterThan(MIN_ROW_HEIGHT);
      expect(await busyWell.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    });

    test('fills a row dragged taller than its panels need, every well to the row’s foot', async ({
      page,
      isMobile,
    }) => {
      // Two: enough for the busy well to have something to fill.
      const { first, second, row, under } = await twoPanelsInARow(page, isMobile, { items: 2 });
      const busyWell = page.getByRole('region', { name: first }).locator('[data-panel-body]');
      const bareWell = page.getByRole('region', { name: second }).locator('[data-panel-body]');

      const fitHeight = (await row.boundingBox())!.height;
      const saved = answerTo(page, 'save_layout');
      const [lineX, lineY] = await centreOf(under);
      await page.mouse.move(lineX, lineY);
      await page.mouse.down();
      await page.mouse.move(lineX, lineY + 300, { steps: 8 });
      await page.mouse.up();
      expect((await saved).status()).toBe(200);
      await expect.poll(async () => (await row.boundingBox())!.height).toBeGreaterThan(fitHeight);

      const rowBox = (await row.boundingBox())!;
      const grownBusyWellBox = (await busyWell.boundingBox())!;
      const grownBareWellBox = (await bareWell.boundingBox())!;
      // Each panel is a card with a 1px edge and its list runs to it, so
      // a list that fills the row ends that far short of the row's own bottom.
      const INSET = 1;
      expect(
        Math.abs(rowBox.y + rowBox.height - (grownBusyWellBox.y + grownBusyWellBox.height) - INSET),
        'the busy well should fill the taller row',
      ).toBeLessThanOrEqual(2);
      expect(
        Math.abs(rowBox.y + rowBox.height - (grownBareWellBox.y + grownBareWellBox.height) - INSET),
        'the bare well should fill the taller row',
      ).toBeLessThanOrEqual(2);
      expect(await busyWell.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    });

    test('fits a row to what a Dashboard filter leaves, and writes and rearranges nothing', async ({
      page,
      isMobile,
    }) => {
      // Narrowed to one item, the row has to shrink to it, below the floor a
      // drag can reach, which only a layout engine can say. The bare panel has
      // nothing matching, so it goes while the filter is on. What is shown for
      // which condition is apps/web/tests/unit/components/PanelBoard.test.tsx's.
      const { first, second, row, items } = await twoPanelsInARow(page, isMobile, { items: 3 });
      const storedHeight = (await row.boundingBox())!.height;
      const storedShare = await shareOfTheRow(page, first, second);
      let layoutsSent = 0;
      page.on('request', (request) => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/v1/commands/save_layout') {
          layoutsSent += 1;
        }
      });
      await page.getByRole('button', { name: 'Filter this dashboard' }).click();
      await page.getByRole('searchbox', { name: 'Containing' }).fill(items[1]!);
      await expect.poll(() => itemsOn(page, first)).toEqual([items[1]]);
      await expect.poll(async () => (await row.boundingBox())!.height).toBeLessThan(MIN_ROW_HEIGHT);

      // No line to take hold of, so nothing to drag or double-click. The
      // panel with nothing matching is not drawn, the bar says so, and the one
      // left fills the row it shared.
      await expect(page.getByTestId('row-line')).toHaveCount(0);
      await expect(page.getByTestId('column-line')).toHaveCount(0);
      await expect(page.getByRole('region', { name: second })).toHaveCount(0);
      await expect(page.getByText('1 panel hidden', { exact: true })).toBeVisible();
      const rowWidth = (await row.boundingBox())!.width;
      expect((await page.getByRole('region', { name: first }).boundingBox())!.width).toBeCloseTo(rowWidth, 0);

      // A panel dragged by its header goes nowhere.
      const header = page.getByRole('region', { name: first }).locator('header');
      const [headerX, headerY] = await centreOf(header);
      await page.mouse.move(headerX, headerY);
      await page.mouse.down();
      await page.mouse.move(headerX + 200, headerY + 120, { steps: 8 });
      await page.mouse.up();
      await expect.poll(() => rowsOnScreen(page)).toEqual([[first]]);

      // Cleared from the tab's own funnel: the stored height is back, because
      // nothing was written in between.
      await page.getByRole('button', { name: 'Clear the filter and close it' }).click();
      await expect.poll(async () => (await row.boundingBox())!.height).toBe(storedHeight);
      await expect.poll(() => itemsOn(page, first)).toEqual(items);
      // Both panels back in the row, at the widths they were stored with.
      await expect(page.getByText(/panels? hidden/)).toHaveCount(0);
      await expect.poll(() => shareOfTheRow(page, first, second)).toBeCloseTo(storedShare, 1);
      expect(layoutsSent, 'a filtered board must not write a layout').toBe(0);
      await expectNoSidewaysScroll(page);
      await expectTheDashboardFits(page);
    });

    test('narrows the dashboard to what is in progress, and to what is waiting for a reply only when asked, whatever its status', async ({
      page,
      isMobile,
    }) => {
      // One item is started and one waits, then the filter's Status group keeps one at a time.
      // Which statuses match is packages/shared/tests/unit/domain/dashboard-filter.test.ts's.
      const { first, items } = await twoPanelsInARow(page, isMobile, {
        items: 3,
        also: async (panel) => {
          await arrange(page, 'set_started', { itemId: panel.itemIds[1], started: true });
          await arrange(page, 'wait_for_reply', { itemId: panel.itemIds[2], days: 3, timeZone: 'UTC' });
        },
      });
      const [plain, started, waiting] = items as [string, string, string];
      await expect(itemRow(page, started).getByText('In progress')).toBeVisible();
      await expect(itemRow(page, waiting).getByText(/^Waiting since/)).toBeVisible();
      await page.getByRole('button', { name: 'Filter this dashboard' }).click();
      const status = page.getByRole('group', { name: 'Status' });
      await expect(status.getByRole('button')).toHaveText(['To do', 'In progress']);
      await status.getByRole('button', { name: 'In progress' }).click();
      await expect.poll(() => itemsOn(page, first)).toEqual([started]);
      await status.getByRole('button', { name: 'In progress' }).click();
      await status.getByRole('button', { name: 'To do' }).click();
      await expect.poll(() => itemsOn(page, first)).toEqual([plain, waiting]);
      await status.getByRole('button', { name: 'To do' }).click();
      await page.getByRole('button', { name: 'Waiting', exact: true }).click();
      await expect.poll(() => itemsOn(page, first)).toEqual([waiting]);
      await page.getByRole('button', { name: 'Clear the filter and close it' }).click();
      await expect.poll(() => itemsOn(page, first)).toEqual(items);
    });
  });

  /**
   * "Wrap a Dashboard row's Panels instead of squeezing them" (issue 1414).
   * The arithmetic is apps/web/tests/unit/panels/wrapping.test.ts's; what only
   * a browser can say is that the grid draws it, that the docked form's edge
   * is what changes the room, and that no Panel is ever painted under 240px on
   * the way. The Inbox's edge and the form's reach a row through the same
   * measured width of the board, so the form's is walked and the Inbox's is not.
   */
  test.describe('a row of Panels wraps as the room it has narrows, unwraps as it widens, and no Panel is drawn under 240 px', () => {
    test.skip(({ isMobile }) => !!isMobile, 'the room changes by dragging the docked form’s edge');

    test('goes from three across to two with the third under them, to one, and back, as the docked form’s edge is dragged, storing nothing', async ({
      page,
      isMobile,
    }) => {
      await page.setViewportSize({ width: 1500, height: 900 });
      const [first, second, third, thin, wide] = [1, 2, 3, 4, 5].map((at) => uniqueTitle(`Panel ${at}`)) as [
        string,
        string,
        string,
        string,
        string,
      ];
      const note = uniqueTitle('Row of an Item');
      await ownDashboard(page, isMobile, [first, second, third, thin, wide], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [note]);
        await giveAnArrangement(page, board, [
          { panels: board.panels.slice(0, 3) },
          { panels: board.panels.slice(3), shares: [1, 11] },
        ]);
      });
      await expect.poll(() => rowsOnScreen(page)).toEqual([[first, second, third], [thin, wide]]);
      let layoutsSent = 0;
      page.on('request', (request) => {
        if (request.method() === 'POST' && request.url().includes('/v1/commands/save_layout')) layoutsSent++;
      });
      await page.evaluate(installThePanelWidthWatch);

      // Room for three, with the dividers between them; the row of shares 1 and
      // 11 twelfths keeps the thin Panel at its least rather than at a twelfth.
      expect(await acrossOnTheFirstLine(page)).toBe(3);
      await expect(page.getByTestId('column-line')).toHaveCount(3);
      expect((await boxOf(page, thin)).width).toBeGreaterThanOrEqual(239.9);
      await expectTheDashboardFits(page);

      try {
        await dockTheFormOn(page, first, note);

        // Widened until the room left holds one.
        await dragTheFormEdgeTo(page, 440);
        expect(await acrossOnTheFirstLine(page)).toBe(1);
        await expect(page.getByTestId('column-line')).toHaveCount(0);
        expect((await boxOf(page, third)).width).toBeCloseTo(await roomOf(page), 0);
        await expectTheDashboardFits(page);

        // Narrowed until two fit: the third spans the line under them, with
        // nothing drawn between the lines, and the row of two keeps its divider.
        await dragTheFormEdgeTo(page, 540);
        expect(await acrossOnTheFirstLine(page)).toBe(2);
        const [one, two, three] = await Promise.all([first, second, third].map((name) => boxOf(page, name)));
        expect(Math.round(one!.y)).toBe(Math.round(two!.y));
        expect(three!.y).toBeGreaterThan(one!.y + one!.height - 1);
        expect(three!.width).toBeCloseTo(one!.width + two!.width + 4, 0);
        await expect(page.getByTestId('column-line')).toHaveCount(1);
        expect((await boxOf(page, thin)).width).toBeGreaterThanOrEqual(239.9);
        await expectTheDashboardFits(page);

        // Room for three again, as the form gives it back.
        await dragTheFormEdgeTo(page, 800);
        expect(await acrossOnTheFirstLine(page)).toBe(3);
        await expect(page.getByTestId('column-line')).toHaveCount(3);
        await expectTheDashboardFits(page);

        // And down to one again, by widening the form.
        await dragTheFormEdgeTo(page, 440);
        expect(await acrossOnTheFirstLine(page)).toBe(1);
        await expect(page.getByTestId('column-line')).toHaveCount(0);
        await expectTheDashboardFits(page);
      } finally {
        await putTheFormBackCentered(page);
      }

      // The form gone from the side, the row is whole again.
      await expect.poll(() => acrossOnTheFirstLine(page)).toBe(3);
      await expect(page.getByTestId('column-line')).toHaveCount(3);
      expect(await narrowestPanelDrawn(page), 'a Panel was drawn under 240 px on the way').toBeGreaterThanOrEqual(239.9);
      expect(layoutsSent, 'wrapping a row stores nothing').toBe(0);
      await expectNoSidewaysScroll(page);
      await expectTheDashboardFits(page);
    });
  });

  /**
   * jsdom measures nothing, so that a row is the right shape on the first
   * paint of a page opened with the form already docked is only a browser's to
   * say. The painted frames are watched from before the page loads
   * (`installThePanelWidthWatch`), because the row is right once the width has
   * been read and the question is whether a frame went out before that.
   */
  test.describe('a row is wrapped for the room it has from the first paint, including a page opened with the form already docked', () => {
    test.skip(({ isMobile }) => !!isMobile, 'the room changes by dragging the docked form’s edge');

    test('draws two across with the third under them, and a Dashboard nobody has arranged by the room it really has', async ({
      page,
      isMobile,
    }) => {
      await page.setViewportSize({ width: 1500, height: 900 });
      const [first, second, third] = [1, 2, 3].map((at) => uniqueTitle(`Panel ${at}`)) as [string, string, string];
      const [alone, beside, below] = [1, 2, 3].map((at) => uniqueTitle(`Unarranged ${at}`)) as [string, string, string];
      const note = uniqueTitle('Row of an Item');
      const unarranged = uniqueTitle('Nobody arranged');
      await ownDashboard(page, isMobile, [first, second, third], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [note]);
        await giveAnArrangement(page, board, [{ panels: board.panels }]);
        await giveAnEmptyDashboard(page, unarranged, [alone, beside, below]);
      });
      await expect.poll(() => rowsOnScreen(page)).toEqual([[first, second, third]]);

      try {
        await dockTheFormOn(page, first, note);
        await dragTheFormEdgeTo(page, 540);
        const room = await roomOf(page);

        // Opened again with the form docked: no frame goes out with a Panel
        // thin, because the row is drawn for the width it will have.
        await page.addInitScript(installThePanelWidthWatch);
        await page.reload();
        await expect.poll(() => rowsOnScreen(page)).toEqual([[first, second, third]]);
        expect(await acrossOnTheFirstLine(page)).toBe(2);
        expect(await roomOf(page)).toBeCloseTo(room, 0);
        const [one, two, three] = await Promise.all([first, second, third].map((name) => boxOf(page, name)));
        expect(three!.width).toBeCloseTo(one!.width + two!.width + 4, 0);
        expect(await narrowestPanelDrawn(page), 'a Panel was drawn under 240 px').toBeGreaterThanOrEqual(239.9);

        // A Dashboard with no arrangement is laid out by the width the Panels
        // have beside the form, not the width before it opened.
        await openDashboard(page, unarranged, isMobile);
        await expect(page.getByRole('region', { name: alone })).toBeVisible();
        await page.reload();
        await expect(page.getByRole('region', { name: alone })).toBeVisible();
        await expect.poll(() => rowsOnScreen(page)).toEqual([[alone], [beside], [below]]);
        expect(await narrowestPanelDrawn(page), 'a Panel was drawn under 240 px').toBeGreaterThanOrEqual(239.9);
      } finally {
        await putTheFormBackCentered(page);
      }
    });
  });

  /**
   * A drop and a height both ask the page where the row is, and a wrapped row is
   * several lines high, so both need a real layout.
   */
  test.describe('a wrapped row is still one row, whose Panels are dropped onto and whose height is that of each line', () => {
    test.skip(({ isMobile }) => !!isMobile, 'a drag is a pointer gesture');

    test('takes a Panel dropped on its last, spanning Panel into the row, and gives each line the height the line under it is dragged to', async ({
      page,
      isMobile,
    }) => {
      // Narrow enough (the Inbox column still beside the Dashboard) that a row of three has
      // room for two, with the third under them.
      await page.setViewportSize({ width: 1000, height: 900 });
      const [first, second, third, fourth] = [1, 2, 3, 4].map((at) => uniqueTitle(`Panel ${at}`)) as [
        string,
        string,
        string,
        string,
      ];
      await ownDashboard(page, isMobile, [first, second, third, fourth], async (board) => {
        await giveAnArrangement(page, board, [
          { panels: board.panels.slice(0, 3) },
          { panels: board.panels.slice(3) },
        ]);
      });
      await expect.poll(() => rowsOnScreen(page)).toEqual([[first, second, third], [fourth]]);
      expect(await acrossOnTheFirstLine(page)).toBe(2);
      let layoutsSent = 0;
      page.on('request', (request) => {
        if (request.method() === 'POST' && request.url().includes('/v1/commands/save_layout')) layoutsSent++;
      });

      // Dropped on the third Panel, which spans the line under the other two:
      // it joins their row, and one layout is sent.
      const dropped = answerTo(page, 'save_layout');
      await page.mouse.move(...(await centreOf(page.getByRole('region', { name: fourth }).locator('header'))));
      await page.mouse.down();
      await expect.poll(async () => (await boxOf(page, third)).height).toBeLessThan(100);
      await page.mouse.move(...(await centreOf(page.getByRole('region', { name: third }))), { steps: 8 });
      await page.mouse.up();
      expect((await dropped).status()).toBe(200);
      await expect.poll(async () => (await rowsOnScreen(page)).map((row) => row.length)).toEqual([4]);
      expect(layoutsSent).toBe(1);
      await page.reload();
      await expect.poll(async () => (await rowsOnScreen(page)).map((row) => row.length)).toEqual([4]);

      // Two lines of two, and the line under the row sets the height of each.
      expect(await acrossOnTheFirstLine(page)).toBe(2);
      const row = page.locator('main [data-panel-row]').first();
      const wasTall = (await row.boundingBox())!.height;
      const saved = answerTo(page, 'save_layout');
      const [lineX, lineY] = await centreOf(page.getByTestId('row-line').first());
      await page.mouse.move(lineX, lineY);
      await page.mouse.down();
      await page.mouse.move(lineX, lineY + 80, { steps: 8 });
      await page.mouse.up();
      expect((await saved).status()).toBe(200);
      await expect.poll(async () => (await row.boundingBox())!.height).toBeCloseTo(wasTall + 80, 0);
      const heights = async () => (await Promise.all([first, third].map((name) => boxOf(page, name)))).map((box) => Math.round(box.height));
      const [topLine, secondLine] = await heights();
      expect(topLine).toBe(secondLine);
      await page.reload();
      await expect.poll(async () => (await row.boundingBox())!.height).toBeCloseTo(wasTall + 80, 0);
      await expect.poll(heights).toEqual([topLine, secondLine]);
      await expectNoSidewaysScroll(page);
      await expectTheDashboardFits(page);
    });
  });
});

/**
 * A Filter gathers Items it was never filed onto, which is the one thing about
 * it no level below this can show for a person: what it draws comes from every
 * Panel of the Workspace rather than from its own list, and the way to tell
 * that it worked is that a row filed somewhere else appears on it.
 *
 * Which Items a window takes in is settled against a fixed day in
 * packages/shared/tests/unit/domain/filters.test.ts, what the Panel does with them in
 * apps/web/tests/unit/components/PanelBoard.test.tsx, and that the store
 * refuses a filing onto one in
 * apps/api/tests/integration/http/panel-items.test.ts. This is the walk.
 */
/** Today, where the browser running this is, which is what a due date is written as. */
function today(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${String(now.getDate()).padStart(2, '0')}`;
}

test.describe('Panels', () => {
  /**
   * "Keep a Panel out of proposals with Never propose" (issue 848). In the
   * guest's account, because it is the one that arrives with proposals: the
   * model is never reached in this tier. Each project flags a different panel,
   * so the two running at once on one account never meet. What is proposed,
   * learned from and refused is apps/api/tests/integration/http/note-cleanup.test.ts;
   * that the chip is hidden from the snapshot, and the settings form, are
   * apps/web/tests/unit/components/{ItemList,PanelBoard}.test.tsx.
   */
  test.describe('a panel flagged Never propose is no longer suggested in the Inbox', () => {
    test('takes the suggestion naming it off its Inbox row', async ({ page, isMobile }) => {
      const [panel, row] = isMobile
        ? ['Admin & money', 'Look into a cheaper energy tariff']
        : ['Errands', "Mum's birthday on the 24th - present?"];
      const suggestion = `On ${panel}`;
      await page.goto('/signin');
      await press(page.getByRole('link', { name: 'Continue as guest' }), isMobile);
      await dashboardBar(page).or(captureBox(page)).first().waitFor({ state: 'visible' });
      await pastCapture(page, isMobile);
      await switchTo(page, 'Personal', isMobile);
      if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
      await expect(inbox(page).getByRole('listitem').filter({ hasText: row })).toContainText(suggestion);

      if (isMobile) await openDashboard(page, 'Day to day', isMobile);
      await showPanel(page, panel, isMobile);
      // Renamed and unticked in one save: the header takes the new name and no
      // Inbox row names the Panel any more ("Change a Panel's name and
      // settings in one Panel settings form", issue 1206).
      const renamed = uniqueTitle(panel);
      const answered = answerTo(page, 'set_panel_settings');
      const form = await openPanelSettings(page, panel, isMobile, 'Inbox');
      await form.getByRole('textbox', { name: 'Name' }).fill(renamed);
      // The box names the Panel as it is now typed.
      await form.getByRole('checkbox', { name: `Suggest ${renamed} for new items in the Inbox` }).uncheck();
      await press(form.getByRole('button', { name: 'Save' }), isMobile);
      expect((await answered).status()).toBe(200);
      await expect(page.getByRole('region', { name: renamed })).toBeVisible();

      if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
      const stillThere = inbox(page).getByRole('listitem').filter({ hasText: row });
      await expect(stillThere).toBeVisible();
      await expect(stillThere).not.toContainText(suggestion);
      await expect(stillThere).not.toContainText(`On ${renamed}`);
    });
  });

  test.describe('a filter gathers what is filed elsewhere and due in the window it was given', () => {
    test('shows an item filed on another panel once it is told to show what is due today', async ({
      page,
      isMobile,
    }) => {
      // Named apart from the other project's, for the reason the dashboard is:
      // the two devices share one database, so a fixed name would leave the
      // picker below offering the same panel twice.
      const work = uniqueTitle('Work');
      const gathering = uniqueTitle('Due soon');
      // An item due today, filed on the other panel - which is the whole point:
      // it is on Work, and it is about to appear on a panel it was never filed
      // onto.
      const chase = uniqueTitle('Chase the invoice');
      // Filed beside it but dated nowhere, so only the second set below gathers it.
      const idle = uniqueTitle('Sort the receipts');
      const here = await ownDashboard(page, isMobile, [work, { name: gathering, kind: 'filter' }], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [chase, idle]);
        await arrange(page, 'set_due_date', { itemId: board.panels[0]!.itemIds[0], dueDate: today() });
      });

      // Nothing chosen yet, so it says how to choose rather than drawing rows.
      const filter = page.getByRole('region', { name: gathering });
      await showPanel(page, gathering, isMobile);
      await expect(filter.getByText('Choose what this shows from its menu.')).toBeVisible();
      await showPanel(page, work, isMobile);
      await expect.poll(() => itemsOn(page, work)).toEqual([chase, idle]);

      // A Filter is never a place to file into, so it is not among the targets
      // the filing above went through. Nor is Work, which it is on already.
      await press(itemRow(page, chase).getByRole('button', { name: 'Item actions' }), isMobile);
      await pressInPlace(page, 'Also show on…', isMobile);
      const picker = page.getByRole('dialog');
      await expect(picker.getByRole('searchbox')).toBeVisible();
      await expect(picker.getByRole('button', { name: work, exact: true })).toHaveCount(0);
      await expect(picker.getByRole('button', { name: gathering, exact: true })).toHaveCount(0);
      await press(picker.getByRole('button', { name: 'Cancel' }), isMobile);
      await expect(picker).toHaveCount(0);

      const saved = answerTo(page, 'set_panel_filter');
      await choosePanelAction(page, gathering, 'Filter…', isMobile);
      await press(page.getByRole('button', { name: '+ And…' }), isMobile);
      // A Due date, from the menu of every field, as a row of its own.
      await press(page.getByRole('menuitem', { name: 'Due date' }), isMobile);
      // Due today, or overdue, which is what a fresh condition already says.
      await press(page.getByRole('dialog').getByRole('button', { name: 'Save' }), isMobile);
      expect((await saved).status()).toBe(200);

      // Holds it rather than equals it: a Filter gathers across the whole
      // workspace, and the run shares one database with the other device's
      // project - so anything that project filed and dated is legitimately
      // here too. What this walk claims is that its own row arrived.
      await expect.poll(() => itemsOn(page, gathering)).toContain(chase);
      // Still filed where it was filed: a Filter draws what it gathers and
      // takes nothing away from anywhere.
      await expect.poll(() => itemsOn(page, work)).toEqual([chase, idle]);
      await showPanel(page, gathering, isMobile);
      // And the funnel says what it is gathering, without reopening the
      // question.
      await expect(filter.getByRole('img', { name: 'Shows due today or overdue' })).toBeVisible();
      // The row is the usual one, minus the entries that would take it off a
      // panel it was never filed onto: no Remove from this panel, and no Move
      // to…, which would leave a Panel the row is not on. It keeps Also show on….
      await press(
        filter
          .getByRole('listitem')
          .filter({ hasText: chase })
          .getByRole('button', { name: 'Item actions' }),
        isMobile,
      );
      await press(page.getByRole('menuitem', { name: /^Place/ }), isMobile);
      await expect(page.getByRole('menuitem', { name: 'Also show on…' })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: 'Move to…' })).toHaveCount(0);
      await expect(page.getByRole('menuitem', { name: 'Remove from this panel' })).toHaveCount(0);
      await page.keyboard.press('Escape');

      // **Then grouped by Panel** ("Group a Filter panel's items by the Dashboard
      // or Panel they are filed on", issue 805): chosen in the question, saved
      // with the conditions, and drawn again after a reload - which only holds
      // with the question, the store and the drawing tied together. The Panel's
      // name comes first and its Dashboard's after, and the row sits under it
      // without an "also in" for the Panel it is filed on.
      const grouped = answerTo(page, 'set_panel_filter');
      await choosePanelAction(page, gathering, 'Filter…', isMobile);
      await press(
        page
          .getByRole('radiogroup', { name: 'Group by' })
          .getByText('Panel', { exact: true }),
        isMobile,
      );
      await press(page.getByRole('dialog').getByRole('button', { name: 'Save' }), isMobile);
      expect((await grouped).status()).toBe(200);

      const underWork = () =>
        filter.getByRole('heading', { level: 4 }).filter({ hasText: work }).locator('xpath=..');
      await expect(underWork()).toContainText(`· ${here}`);
      await expect(underWork().getByRole('listitem').filter({ hasText: chase })).toHaveCount(1);
      // Never its own heading's Panel: what it still says is the other device's
      // Filter, which gathers it from the one shared database too.
      await expect(underWork().getByText(new RegExp(`^also in .*${work}`))).toHaveCount(0);
      await expect(
        filter.getByRole('img', { name: 'Shows due today or overdue; grouped by panel' }),
      ).toBeVisible();

      await page.reload();
      await expect(underWork().getByRole('listitem').filter({ hasText: chase })).toHaveCount(1);

      // **Then a second set** ("Let a Filter hold sets of rows joined by or",
      // issue 1737): Due date not set, which gathers the undated item the first
      // set leaves out. Wiring only - the rule is proved in shared's
      // filters.test.ts and the question's drawing in PanelBoard.test.tsx; what
      // only a browser proves is that the sets the question sends are the sets
      // the store keeps and the board draws from after a reload.
      await expect.poll(() => itemsOn(page, gathering)).not.toContain(idle);
      const twoSets = answerTo(page, 'set_panel_filter');
      await choosePanelAction(page, gathering, 'Filter…', isMobile);
      const question = page.getByRole('dialog');
      await press(question.getByRole('button', { name: '+ Or another set…' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Due date' }), isMobile);
      await question.getByRole('combobox', { name: /Due date is/ }).last().selectOption('none');
      await expect(question.getByRole('group', { name: 'Set 2' })).toBeVisible();
      await press(question.getByRole('button', { name: 'Save' }), isMobile);
      expect((await twoSets).status()).toBe(200);

      await expect.poll(() => itemsOn(page, gathering)).toContain(idle);
      await page.reload();
      await expect.poll(() => itemsOn(page, gathering)).toContain(idle);
      await expect.poll(() => itemsOn(page, gathering)).toContain(chase);
    });

    /**
     * A grouped Filter's heading goes to the Panel it names ("Filter panel
     * grouped by Panel or Dashboard: make a heading go to that Panel or
     * Dashboard", issue 1736). F3 because only a browser sees the router
     * switch, the board take the request and the outline come together; which
     * place a heading asks for is apps/web/tests/unit/components/ItemList.test.tsx.
     */
    test('a Panel heading opens the Panel’s Dashboard, outlines the Panel, clears a filter hiding it, and Back returns', async ({
      page,
      isMobile,
    }) => {
      const gathering = uniqueTitle('Due soon');
      const tasks = uniqueTitle('Tasks');
      const chase = uniqueTitle('Chase the invoice');
      const here = uniqueTitle('Today');
      const away = uniqueTitle('Privé');
      await signIn(page, ADA, isMobile);
      const filterBoard = await giveAnEmptyDashboard(page, here, [{ name: gathering, kind: 'filter' }]);
      const awayBoard = await giveAnEmptyDashboard(page, away, [tasks]);
      await giveToAPanel(page, awayBoard.panels[0]!, [chase]);
      await arrange(page, 'set_due_date', { itemId: awayBoard.panels[0]!.itemIds[0], dueDate: today() });
      await arrange(page, 'set_panel_filter', {
        panelId: filterBoard.panels[0]!.id,
        sets: [[[{ field: 'dueDate', window: 'today', orOverdue: true }]]],
        groupBy: 'panel',
      });
      await page.reload();
      await openDashboard(page, here, isMobile);
      await showPanel(page, gathering, isMobile);

      const heading = () => page.getByRole('button', { name: `Go to ${tasks} · ${away}` });
      const landed = async () => {
        await expect(page.getByRole('heading', { name: away, level: 2 })).toBeVisible();
        // A phone opens the Panel alone, which is the finding of it; a desk outlines it among the others.
        if (isMobile) await expect(page.getByRole('region', { name: tasks })).toBeVisible();
        else await expect(page.getByRole('region', { name: tasks })).toHaveAttribute('data-jumped-to', '');
      };

      await press(heading(), isMobile);
      await landed();

      // Back returns to the Filter panel, where the heading is again.
      await page.goBack();
      await expect(page.getByRole('heading', { name: here, level: 2 })).toBeVisible();
      await showPanel(page, gathering, isMobile);
      await expect(heading()).toBeVisible();

      // A Dashboard filter hiding Tasks is cleared on the way in.
      const key = `cockpit.dashboard-filter.${awayBoard.id}`;
      await page.evaluate(([k]) => localStorage.setItem(k!, JSON.stringify({ text: 'nothing matches this' })), [key]);
      await press(heading(), isMobile);
      await landed();
      await expect.poll(() => page.evaluate(([k]) => localStorage.getItem(k!), [key])).toBeNull();
    });
  });
});

test.describe('Layouts', () => {
  /**
   * A Section, a titled row of the board holding no Panels ("Add, rename and
   * delete a titled Section on a Dashboard", issue 896). In the browser
   * because the chain crosses the question, the band's own menu and the store,
   * and only a browser drives the menu; how it is drawn and what it offers are
   * apps/web/tests/unit/components/PanelBoard.test.tsx, where it is kept is
   * apps/api/tests/integration/http/sections.test.ts. Dragging it between rows
   * ("Drag a Section between a Dashboard's rows", issue 897) is in the browser
   * because the drag exists only there; where it is placed is
   * apps/web/tests/unit/panels/dragging.test.ts.
   */
  test.describe('adding, renaming, moving and deleting a Section work end to end, and deleting asks nothing', () => {
    test('lands at the foot from + Panel, keeps its title and a drag to the top across a reload, and goes from its own menu with no question', async ({
      page,
      isMobile,
    }) => {
      const falcon = uniqueTitle('Project Falcon');
      await ownDashboard(page, isMobile, [falcon]);
      test.skip(isMobile, 'a phone lists a Section as a heading among the Panel cards; renaming, dragging and deleting one are a desk\'s');
      const rows = page.locator('main [data-panel-row]');

      const week = uniqueTitle('This week');
      const added = answerTo(page, 'save_layout');
      await press(page.getByRole('button', { name: 'Add Panel' }), isMobile);
      await page.getByLabel('Name of the new panel').fill(week);
      await press(
        page.locator('label').filter({ has: page.getByRole('radio', { name: /Section/ }) }),
        isMobile,
      );
      await expect(page.getByRole('dialog', { name: 'What is the new section called?' })).toBeVisible();
      // Typed before Section was chosen, and still there under the Section's label.
      await page.getByLabel('Title of the new section').press('Enter');
      expect((await added).status()).toBe(200);
      await expect(rows.last().getByRole('heading', { name: week })).toBeVisible();
      await page.reload();
      await expect(rows.last().getByRole('heading', { name: week })).toBeVisible();

      const later = uniqueTitle('Later');
      const renamed = answerTo(page, 'save_layout');
      await press(page.getByRole('button', { name: `Actions for ${week}` }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Rename' }), isMobile);
      await page.getByLabel(`New title for ${week}`).fill(later);
      await press(page.getByRole('button', { name: 'Save' }), isMobile);
      expect((await renamed).status()).toBe(200);
      await expect(page.getByRole('heading', { name: later })).toBeVisible();
      await page.reload();
      await expect(rows.last().getByRole('heading', { name: later })).toBeVisible();

      // **Dragged by its band to the top** ("Drag a Section between a
      // Dashboard's rows", issue 897), where only a mouse can do it: it is
      // still first after a reload. Measured once the pick-up has collapsed the
      // board to headers, which moves every row the pointer is aimed at.
      if (!isMobile) {
        const [bandX, bandY] = await centreOf(rows.last());
        await page.mouse.move(bandX, bandY);
        await page.mouse.down();
        await expect
          .poll(async () => (await page.getByRole('region', { name: falcon }).boundingBox())!.height)
          .toBeLessThan(100);
        const moved = answerTo(page, 'save_layout');
        const first = (await rows.first().boundingBox())!;
        await page.mouse.move(bandX, first.y + 4, { steps: 8 });
        await page.mouse.up();
        expect((await moved).status()).toBe(200);
        await expect(rows.first().getByRole('heading', { name: later })).toBeVisible();
        await page.reload();
        await expect(rows.first().getByRole('heading', { name: later })).toBeVisible();
        await expect.poll(() => panelsOnScreen(page)).toEqual([falcon]);
      }

      const deleted = answerTo(page, 'save_layout');
      await press(page.getByRole('button', { name: `Actions for ${later}` }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Delete' }), isMobile);
      expect((await deleted).status()).toBe(200);
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: later })).toHaveCount(0);
      await expect.poll(() => panelsOnScreen(page)).toEqual([falcon]);
    });
  });
});

/** How many times wider one panel is drawn than another beside it on its row. */
async function shareOfTheRow(page: Page, wider: string, narrower: string): Promise<number> {
  const of = async (name: string) =>
    (await page.getByRole('region', { name }).boundingBox())!.width;
  return (await of(wider)) / (await of(narrower));
}

/** The middle of something, as the pair `page.mouse.move` takes. */
/**
 * Where a Panel's header is picked up: its left end, over the title. The middle
 * of a header can be under the view control, a button that takes the press
 * instead of starting a drag, and a narrow Panel puts it there.
 */
async function grabOf(header: Locator): Promise<[number, number]> {
  const box = await header.boundingBox();
  if (!box) throw new Error('nothing to aim at');
  return [box.x + 12, box.y + box.height / 2];
}

async function centreOf(what: Locator): Promise<[number, number]> {
  const box = await what.boundingBox();
  if (!box) throw new Error('nothing to aim at');
  return [box.x + box.width / 2, box.y + box.height / 2];
}

/** Where a Panel is on the page, by name. */
async function boxOf(page: Page, panel: string): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await page.getByRole('region', { name: panel }).boundingBox();
  if (!box) throw new Error(`${panel} is not drawn`);
  return box;
}

/** The room the first row has, which is the room every row of the Dashboard has. */
async function roomOf(page: Page): Promise<number> {
  return (await page.locator('main [data-panel-row]').first().boundingBox())!.width;
}

/** How many of the first row's Panels share its first line. */
async function acrossOnTheFirstLine(page: Page): Promise<number> {
  return page
    .locator('main [data-panel-row]')
    .first()
    .evaluate((row) => {
      const tops = [...row.querySelectorAll('section[data-panel-cell]')].map((panel) =>
        Math.round(panel.getBoundingClientRect().top),
      );
      return tops.filter((top) => top === tops[0]).length;
    });
}

/** The form's own changes of presentation, which are the account's. */
function answeredThePresentation(page: Page, timeout?: number): Promise<Response> {
  return page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/v1/commands/set_item_form_presentation',
    ...(timeout === undefined ? [] : [{ timeout }]),
  );
}

/**
 * Opens an Item's form and docks it. The account is shared by every walk in
 * the run, so a form left docked by another is already docked: only a centered
 * one is asked to dock.
 */
async function dockTheFormOn(page: Page, panel: string, title: string): Promise<void> {
  await page
    .getByRole('region', { name: panel })
    .getByRole('listitem')
    .filter({ hasText: title })
    .getByRole('button', { name: 'Item actions' })
    .click();
  await page.getByRole('menuitem', { name: 'Open' }).click();
  const form = page.getByRole('dialog');
  await expect(form).toBeVisible();
  const dock = form.getByRole('button', { name: 'Dock' });
  if (await dock.count()) {
    const docking = answeredThePresentation(page);
    await dock.click();
    await docking;
  }
  await expect(form).toHaveAttribute('data-docked-form', '');
}

/** Every walk that docks the form puts it back centered, which is what the next walk assumes of the account. Best effort, so a failure above is reported as itself. */
async function putTheFormBackCentered(page: Page): Promise<void> {
  const form = page.getByRole('dialog');
  if (await form.getByRole('button', { name: 'Center' }).count().catch(() => 0)) {
    const recentering = answeredThePresentation(page, 5_000).catch(() => {});
    await form.getByRole('button', { name: 'Center' }).click().catch(() => {});
    await recentering;
  }
  await form.getByRole('button', { name: 'Cancel' }).click().catch(() => {});
}

/**
 * Drags the docked form's edge a few pixels at a time until the room the
 * Dashboard has is `target` px, give or take a step: right gives the room to
 * the Dashboard, left takes it back, whichever the room is short of.
 */
async function dragTheFormEdgeTo(page: Page, target: number): Promise<void> {
  const grip = (await page.getByRole('dialog').getByRole('separator', { name: 'Resize the form' }).boundingBox())!;
  const y = grip.y + grip.height / 2;
  let x = grip.x + grip.width / 2;
  const toTheRight = (await roomOf(page)) < target;
  const reached = (room: number) => (toTheRight ? room >= target : room <= target);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let step = 0; step < 200 && !reached(await roomOf(page)); step++) {
    x += toTheRight ? 8 : -8;
    await page.mouse.move(x, y);
  }
  await page.mouse.up();
  expect(reached(await roomOf(page)), `the form’s edge could not be dragged to leave ${target}px`).toBe(true);
}

/**
 * Starts recording, for every frame the browser paints, how thin the thinnest
 * Panel was, so a Panel drawn too thin for a single frame fails a walk that
 * only looked at where things settled. Run inside the page: as an init script
 * to be there before a page loads, or evaluated into one that has.
 *
 * Sampled at the start of each frame, and again once the board's own width
 * has been told of (a browser tells it before it paints), the last reading of
 * a frame being the one painted.
 */
function installThePanelWidthWatch(): void {
  const seen = window as unknown as { narrowestPerFrame?: (number | undefined)[] };
  if (seen.narrowestPerFrame) return;
  const frames: (number | undefined)[] = (seen.narrowestPerFrame = []);
  let frame = 0;
  const sample = () => {
    const widths = [...document.querySelectorAll('[data-panel-cell]')].map((panel) => panel.getBoundingClientRect().width);
    if (widths.length > 0) frames[frame] = Math.min(...widths);
  };
  const tick = () => {
    frame++;
    sample();
    const board = document.querySelector('[data-panel-row]')?.parentElement;
    if (board && !board.hasAttribute('data-watched')) {
      board.setAttribute('data-watched', '');
      new ResizeObserver(sample).observe(board);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** How thin the thinnest Panel was in any frame painted since the watch began. */
async function narrowestPanelDrawn(page: Page): Promise<number> {
  return page.evaluate(() => {
    const frames = (window as unknown as { narrowestPerFrame?: (number | undefined)[] }).narrowestPerFrame ?? [];
    const seen = frames.filter((width): width is number => width !== undefined);
    // None seen reads as thin, so a watch that never ran fails rather than passes.
    return seen.length > 0 ? Math.min(...seen) : 0;
  });
}

/**
 * A dashboard of this walk's own holding two panels on one row - two fit
 * across a desktop board, so both land on it without a drag - with the row and
 * the line under it that sizes it. `items` of them are filed on the first, top
 * to bottom in the order returned, and `also` arranges anything more of the
 * first panel (an item started, say) before the page reads it; the second is
 * empty.
 */
async function twoPanelsInARow(
  page: Page,
  isMobile: boolean,
  given: { items?: number; also?: (first: ArrangedPanel, items: string[]) => Promise<void> } = {},
) {
  const first = uniqueTitle('Project Falcon');
  const second = uniqueTitle('To read');
  const items = Array.from({ length: given.items ?? 0 }, (_, at) => uniqueTitle(`Item ${at}`));
  await ownDashboard(page, isMobile, [first, second], async (board) => {
    await giveToAPanel(page, board.panels[0]!, items);
    await given.also?.(board.panels[0]!, items);
  });
  await expect.poll(() => rowsOnScreen(page)).toEqual([[first, second]]);
  if (items.length > 0) await expect.poll(() => itemsOn(page, first)).toEqual(items);
  const row = page.locator('main [style*="grid-template-columns"]').first();
  const under = page.getByTestId('row-line').first();
  return { first, second, row, under, items };
}

/**
 * "Items due months from now crowd this week's work" (issue 1873). F3 for the
 * wiring only: that a Panel opens with an Item due 60 days out hidden, shows it
 * from its menu and keeps it shown over a reload. Which rows are set aside, and
 * how the header and menu say so, is packages/shared/tests/unit/domain/panel-contents.test.ts
 * and apps/web/tests/unit/components/PanelBoard.test.tsx.
 */
test.describe('Panels', () => {
  test.describe('a Panel of items hides an Item due more than 30 days out until its menu shows it', () => {
    test('opens with it hidden and counted as later, shows it from the menu, and keeps it shown after a reload', async ({ page, isMobile }) => {
      const panel = uniqueTitle('Tasks');
      const [soon, later] = [uniqueTitle('Renew the passport'), uniqueTitle('Cancel the VPN')];
      const dueIn60Days = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10); // clock-ok: the browser under test runs on the real clock, so the due date is counted from it
      const name = await ownDashboard(page, isMobile, [panel], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [soon, later]);
        await arrange(page, 'set_due_date', { itemId: board.panels[0]!.itemIds[1], dueDate: dueIn60Days });
      });
      const region = page.getByRole('region', { name: panel });

      await expect.poll(() => itemsOn(page, panel)).toEqual([soon]);
      // On a phone the suffix sits on the header's one line beside the count.
      const suffix = region.getByRole('button', { name: '· 1 later' });
      await expect(suffix).toBeVisible();
      const [count, beside] = await Promise.all([region.locator('header').getByText('1', { exact: true }).boundingBox(), suffix.boundingBox()]);
      expect(Math.abs(count!.y - beside!.y)).toBeLessThan(count!.height);

      await choosePanelAction(page, panel, 'Show 1 later item', isMobile);
      await expect.poll(() => itemsOn(page, panel)).toEqual([soon, later]);
      await expect(region.getByRole('button', { name: '· 1 later' })).toHaveCount(0);

      await page.reload();
      await openDashboard(page, name, isMobile);
      await expect.poll(() => itemsOn(page, panel)).toEqual([soon, later]);
    });
  });

  test.describe('a Panel’s colour is chosen in its settings and shows as its header and border, and nowhere else', () => {
    test('paints that Panel’s header and border, leaves its rows and the other Panel as they were, keeps it through a reload, and None takes it away', async ({ page, isMobile }) => {
      const [coloured, plain] = [uniqueTitle('Falcon'), uniqueTitle('Reading')];
      const [onColoured, onPlain] = [uniqueTitle('Answer Tom'), uniqueTitle('Book the dentist')];
      const name = await ownDashboard(page, isMobile, [coloured, plain], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [onColoured]);
        await giveToAPanel(page, board.panels[1]!, [onPlain]);
      });
      const look = async (panel: string, title: string) => {
        await showPanel(page, panel, isMobile);
        return page.evaluate(
          ([region, rowTitle]) => {
            const found = document.querySelector(`section[aria-label="${region}"]`)!;
            const row = [...found.querySelectorAll('[data-item-row]')].find((one) => one.textContent?.includes(rowTitle!))!;
            const of = (element: Element) => getComputedStyle(element);
            return {
              header: of(found.querySelector('header')!).backgroundColor,
              border: of(found).borderTopColor,
              borderWidth: of(found).borderTopWidth,
              row: of(row).backgroundColor,
            };
          },
          [panel, title] as const,
        );
      };
      await expect.poll(() => itemsOn(page, coloured)).toEqual([onColoured]);
      const before = await look(coloured, onColoured);
      const untouched = await look(plain, onPlain);

      const picking = await openPanelSettings(page, coloured, isMobile, 'Colour');
      await press(picking.getByRole('radio', { name: 'Rose' }), isMobile);
      // Picked, not yet applied: the form is the question, and Save is the answer.
      expect((await look(coloured, onColoured)).header).toBe(before.header);
      const colourSet = answerTo(page, 'set_panel_colour');
      await press(picking.getByRole('button', { name: 'Save' }), isMobile);
      expect((await colourSet).status()).toBe(200);
      await expect.poll(async () => (await look(coloured, onColoured)).header).not.toBe(before.header);

      const painted = await look(coloured, onColoured);
      expect(painted.border).not.toBe(before.border);
      expect(painted.borderWidth).toBe('2px');
      expect(painted.row).toBe(before.row);
      expect(await look(plain, onPlain)).toEqual(untouched);
      await expectNoSidewaysScroll(page);

      await page.reload();
      await openDashboard(page, name, isMobile);
      await expect.poll(() => look(coloured, onColoured)).toEqual(painted);

      const clearing = await openPanelSettings(page, coloured, isMobile, 'Colour');
      await expect(clearing.getByRole('radio', { name: 'Rose' })).toBeChecked();
      await press(clearing.getByRole('radio', { name: 'None' }), isMobile);
      await press(clearing.getByRole('button', { name: 'Save' }), isMobile);
      await expect.poll(() => look(coloured, onColoured)).toEqual(before);
    });
  });

  /**
   * "Panel settings: one form for how a Panel looks, sorts, colours and stages"
   * (issue 1927). What each tab sends is F1 (PanelBoard.test.tsx); this is the
   * one path through the form, the change queue and the store, and the heights,
   * which only a browser has.
   */
  test.describe('a sort and a colour chosen in the Panel settings form show on the Panel and survive a reload', () => {
    test('sorts the rows by Title and paints the header and border in one Save, both held after a reload', async ({ page, isMobile }) => {
      const panel = uniqueTitle('Falcon');
      const titles = [uniqueTitle('Renew'), uniqueTitle('Answer'), uniqueTitle('Chase')];
      const name = await ownDashboard(page, isMobile, [panel], async (board) => {
        await giveToAPanel(page, board.panels[0]!, titles);
      });
      const sortedByTitle = [...titles].sort();
      await expect.poll(() => itemsOn(page, panel)).toEqual(titles);
      const headerOf = () =>
        page.getByRole('region', { name: panel }).locator('header').evaluate((header) => getComputedStyle(header).backgroundColor);
      const before = await headerOf();

      const form = await openPanelSettings(page, panel, isMobile, 'Sort');
      await press(form.getByText('Sorted', { exact: true }), isMobile);
      await press(form.getByRole('button', { name: '+ Sort by…' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Title' }), isMobile);
      await press(form.getByRole('tab', { name: 'Colour' }), isMobile);
      await press(form.getByRole('radio', { name: 'Rose' }), isMobile);
      const [sorted, coloured] = [answerTo(page, 'set_panel_sort'), answerTo(page, 'set_panel_colour')];
      await press(form.getByRole('button', { name: 'Save' }), isMobile);
      expect((await sorted).status()).toBe(200);
      expect((await coloured).status()).toBe(200);

      await expect.poll(() => itemsOn(page, panel)).toEqual(sortedByTitle);
      await expect.poll(headerOf).not.toBe(before);
      const painted = await headerOf();

      await page.reload();
      await openDashboard(page, name, isMobile);
      await expect.poll(() => itemsOn(page, panel)).toEqual(sortedByTitle);
      await expect.poll(headerOf).toBe(painted);

      // None takes the colour away, and it stays away.
      const clearing = await openPanelSettings(page, panel, isMobile, 'Colour');
      await expect(clearing.getByRole('radio', { name: 'Rose' })).toBeChecked();
      await press(clearing.getByRole('radio', { name: 'None' }), isMobile);
      await press(clearing.getByRole('button', { name: 'Save' }), isMobile);
      await expect.poll(headerOf).toBe(before);
      await page.reload();
      await openDashboard(page, name, isMobile);
      await expect.poll(headerOf).toBe(before);
    });
  });

  test.describe('the Panel settings form keeps one height on every tab, and only a phone ever scrolls it', () => {
    /** How far the form's own content runs past what it shows. */
    const hidden = (form: Locator) => form.evaluate((dialog) => dialog.scrollHeight - dialog.clientHeight);

    test('keeps Cancel and Save where they are across every tab, with no scrolling of the form or its tab bar on a desk', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone may scroll the form, which the test below proves');
      const panel = uniqueTitle('Falcon');
      await ownDashboard(page, isMobile, [panel]);

      const form = await openPanelSettings(page, panel, isMobile);
      const cancel = form.getByRole('button', { name: 'Cancel' });
      const save = form.getByRole('button', { name: 'Save' });
      const tabBar = form.getByRole('tablist', { name: 'Panel settings' });
      const [cancelAt, saveAt] = [(await cancel.boundingBox())!, (await save.boundingBox())!];
      for (const tab of ['How it looks', 'Sort', 'Colour', 'Stages', 'Inbox', 'Notes']) {
        await press(form.getByRole('tab', { name: tab }), isMobile);
        await expect(form.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
        expect(await cancel.boundingBox()).toEqual(cancelAt);
        expect(await save.boundingBox()).toEqual(saveAt);
        expect(await hidden(form)).toBeLessThanOrEqual(0);
        // The selected tab's underline sits 1px over the bar's border; that must not make the bar scroll up and down.
        expect(await tabBar.evaluate((bar) => getComputedStyle(bar).overflowY)).toBe('hidden');
      }
      // Sorted, with its rows, and a stage list of its own, still within the one height.
      await press(form.getByRole('tab', { name: 'Sort' }), isMobile);
      await press(form.getByText('Sorted', { exact: true }), isMobile);
      for (const field of ['Title', 'Priority']) {
        await press(form.getByRole('button', { name: /^\+ (Sort|Then) by…$/ }), isMobile);
        await press(page.getByRole('menuitem', { name: field }), isMobile);
      }
      expect(await save.boundingBox()).toEqual(saveAt);
      expect(await hidden(form)).toBeLessThanOrEqual(0);
    });

    test('scrolls a list of twenty stages inside its own box, the form still, and the last stage can be reached', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone may scroll the form, which the test below proves');
      const panel = uniqueTitle('Job search');
      await ownDashboard(page, isMobile, [panel], async (board) => {
        const stages = Array.from({ length: 20 }, (_, at) => ({ id: randomUUID(), name: `Stage number ${at + 1}` }));
        await arrange(page, 'set_panel_stages', { panelId: board.panels[0]!.id, stages: { use: 'own', listId: randomUUID(), stages } });
      });

      const form = await openPanelSettings(page, panel, isMobile, 'Stages');
      const save = form.getByRole('button', { name: 'Save' });
      expect(await hidden(form)).toBeLessThanOrEqual(0);
      const list = form.getByRole('group', { name: 'Stages in order' });
      expect(await list.evaluate((box) => box.scrollHeight > box.clientHeight)).toBe(true);
      const last = form.getByRole('textbox', { name: 'Stage 20' });
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport();
      expect(await hidden(form)).toBeLessThanOrEqual(0);
      await expect(save).toBeInViewport();
    });

    test('lets a phone scroll the form to Save when its tallest tab does not fit', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'a desk shows the whole form');
      const panel = uniqueTitle('Job search');
      await ownDashboard(page, isMobile, [panel], async (board) => {
        const stages = Array.from({ length: 20 }, (_, at) => ({ id: randomUUID(), name: `Stage number ${at + 1}` }));
        await arrange(page, 'set_panel_stages', { panelId: board.panels[0]!.id, stages: { use: 'own', listId: randomUUID(), stages } });
      });

      const form = await openPanelSettings(page, panel, isMobile);
      const save = form.getByRole('button', { name: 'Save' });
      await save.scrollIntoViewIfNeeded();
      await expect(save).toBeInViewport();
      await expectNoSidewaysScroll(page);
    });
  });

  /**
   * "Board view: a Panel has no stages of its own" (issue 1894). What the form
   * sends for each choice is F1 (apps/web/tests/unit/components/PanelStages.test.tsx)
   * and what the store keeps is L2 (panel-stages.test.ts); this is that the
   * two meet, through a reload, with the list shared rather than copied.
   */
  test.describe('a Panel given its own stages can be shared with another, which then says so', () => {
    test('saves a list of stages on one Panel, links a second to it, and both say Also used by after a reload', async ({ page, isMobile }) => {
      const [jobs, recruiters] = [uniqueTitle('Job search'), uniqueTitle('Recruiters')];
      const name = await ownDashboard(page, isMobile, [jobs, recruiters]);

      const own = await openPanelSettings(page, jobs, isMobile, 'Stages');
      await press(own.getByRole('radio', { name: 'Its own stages' }), isMobile);
      for (const stage of ['Applied', 'Interview']) {
        await press(own.getByRole('button', { name: '+ Add step' }), isMobile);
        await page.keyboard.type(stage);
      }
      const saved = answerTo(page, 'set_panel_stages');
      await press(own.getByRole('button', { name: 'Save' }), isMobile);
      expect((await saved).status()).toBe(200);

      const linking = await openPanelSettings(page, recruiters, isMobile, 'Stages');
      await linking.getByRole('combobox', { name: 'Same stages as' }).selectOption({ label: jobs });
      const shown = linking.getByRole('list', { name: 'Steps in order' }).getByRole('textbox');
      await expect.poll(() => shown.evaluateAll((boxes) => boxes.map((box) => (box as HTMLInputElement).value))).toEqual(['Applied', 'Interview']);
      await expect(linking.getByText(/Also used by/)).toHaveText(`Also used by ${jobs} · editing here changes both.`);
      const linked = answerTo(page, 'set_panel_stages');
      await press(linking.getByRole('button', { name: 'Save' }), isMobile);
      expect((await linked).status()).toBe(200);

      await page.reload();
      await openDashboard(page, name, isMobile);
      const reopened = await openPanelSettings(page, jobs, isMobile, 'Stages');
      await expect(reopened.getByRole('radio', { name: 'Same as' })).toBeChecked();
      await expect(reopened.getByText(/Also used by/)).toHaveText(`Also used by ${recruiters} · editing here changes both.`);
      await expectNoSidewaysScroll(page);
    });
  });

  /**
   * "Endings: a Panel's stages have no endings to choose from" (issue 1955) and
   * "Stages: lay a list out as one column" (issue 2137). What the form sends
   * and the column's order are F1 (PanelStages.test.tsx) and what the store keeps
   * is L2 (panel-stages.test.ts); this is that the column is one column on a
   * desk and a phone alike, that endings come back after a reload, and that
   * an ending added here is offered under Done in a row's Status once saved.
   */
  test.describe('Steps and Endings are saved together in a Panel’s stages', () => {
    test('adds Rejected, Withdrew and Cancelled under Done, saves, offers Cancelled under Done in Status, and finds them after a reload with the steps unchanged', async ({ page, isMobile }) => {
      const [panel, title] = [uniqueTitle('Job search'), uniqueTitle('Acme')];
      const name = await ownDashboard(page, isMobile, [panel], async (board) => {
        const stages = ['Applied', 'Interview'].map((stage) => ({ id: randomUUID(), name: stage }));
        await arrange(page, 'set_panel_stages', { panelId: board.panels[0]!.id, stages: { use: 'own', listId: randomUUID(), stages } });
        await giveToAPanel(page, board.panels[0]!, [title]);
      });

      const form = await openPanelSettings(page, panel, isMobile, 'Stages');
      const [steps, endings] = [form.getByRole('group', { name: 'Steps' }), form.getByRole('group', { name: 'Endings' })];
      // One column on a desk and a phone alike: the endings under the steps, left edges together.
      const [stepsAt, endingsAt] = [(await steps.boundingBox())!, (await endings.boundingBox())!];
      expect(endingsAt.y).toBeGreaterThan(stepsAt.y + stepsAt.height - 1);
      expect(Math.abs(endingsAt.x - stepsAt.x)).toBeLessThan(1);
      for (const ending of ['Rejected', 'Withdrew', 'Cancelled']) {
        await press(endings.getByRole('button', { name: '+ Add ending' }), isMobile);
        await page.keyboard.type(ending);
      }
      const saved = answerTo(page, 'set_panel_stages');
      await press(form.getByRole('button', { name: 'Save' }), isMobile);
      expect((await saved).status()).toBe(200);

      // The ending is offered under Done in the row's Status.
      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
      await expect(page.getByRole('menuitemradio', { name: 'Cancelled' })).toBeVisible();
      await page.keyboard.press('Escape');

      await page.reload();
      await openDashboard(page, name, isMobile);
      const reopened = await openPanelSettings(page, panel, isMobile, 'Stages');
      const values = (list: string) =>
        reopened.getByRole('list', { name: list }).getByRole('textbox').evaluateAll((boxes) => boxes.map((box) => (box as HTMLInputElement).value));
      await expect.poll(() => values('Endings in order')).toEqual(['Rejected', 'Withdrew', 'Cancelled']);
      expect(await values('Steps in order')).toEqual(['Applied', 'Interview']);
      await expectNoSidewaysScroll(page);
    });
  });

  /**
   * "Board view: an Item's step in a process can't be recorded" (issue 1895).
   * Which choices Status offers is L1 (stage-choices.test.ts) and F1
   * (ItemRow.test.tsx, ItemList.test.tsx), and what the store keeps is L2
   * (item-stages.test.ts); this is that a stage picked from a row's menu
   * reaches the store and comes back on the row's pill.
   */
  test.describe('an Item filed on a Panel with stages is put in one from its row’s Status, and its pill names it', () => {
    test('picks Interview, the pill says Interview through a reload, and To do takes it off', async ({ page, isMobile }) => {
      const [jobs, title] = [uniqueTitle('Job search'), uniqueTitle('Acme')];
      const name = await ownDashboard(page, isMobile, [jobs], async (board) => {
        const panel = board.panels[0]!;
        const stages = ['Applied', 'Interview'].map((stage) => ({ id: randomUUID(), name: stage }));
        await arrange(page, 'set_panel_stages', { panelId: panel.id, stages: { use: 'own', listId: randomUUID(), stages } });
        await giveToAPanel(page, panel, [title]);
      });
      const row = itemRow(page, title);
      /** Status ▸ the choice, from the row's menu: a mouse chooses with the keyboard, which keeps the submenu open; a phone taps. */
      const chooseStatus = async (choice: string) => {
        await press(row.getByRole('button', { name: 'Item actions' }), isMobile);
        await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
        const entry = page.getByRole('menuitemradio', { name: choice });
        if (isMobile) return press(entry, isMobile);
        await entry.focus();
        await page.keyboard.press('Enter');
      };

      const started = answerTo(page, 'set_started');
      await chooseStatus('Interview');
      expect((await started).status()).toBe(200);
      await expect(row.getByText('Interview', { exact: true })).toBeVisible();

      await page.reload();
      await openDashboard(page, name, isMobile);
      await expect(row.getByText('Interview', { exact: true })).toBeVisible();

      const back = answerTo(page, 'set_started');
      await chooseStatus('To do');
      expect((await back).status()).toBe(200);
      await expect(row.getByText('Interview', { exact: true })).toHaveCount(0);
    });
  });

  /**
   * "Endings: closing an Item records nothing about how it ended" (issue 1956).
   * Whether closing asks, what it lists and what the pill says are L1
   * (stage-choices.test.ts), the popup and its answers are F1 (ItemRow.test.tsx)
   * and what the store keeps is L2 (item-endings.test.ts); this is that the
   * question opens beside the row in a browser, an ending chosen is written,
   * and the closed card says it. A phone has no ✓ and no swipe that marks
   * done, so there it closes from the row's Status, where the endings stand in place of Done and asking is not needed.
   */
  test.describe('an Item closed from a Filter panel is asked how it ended, and its card says how, from which step and when', () => {
    test('asks beside the row with no Just done, Escape keeps it open, and closing as Rejected reads only the date on its card', async ({ page, isMobile }) => {
      const [gathering, interviews, title] = [uniqueTitle('Due soon'), uniqueTitle('Interviews'), uniqueTitle('Northwind Labs')];
      const name = await ownDashboard(page, isMobile, [{ name: gathering, kind: 'filter' }, interviews], async (board) => {
        const [filter, panel] = [board.panels[0]!, board.panels[1]!];
        const [applied, interviewing] = [randomUUID(), randomUUID()];
        await arrange(page, 'set_panel_stages', {
          panelId: panel.id,
          stages: {
            use: 'own',
            listId: randomUUID(),
            stages: [{ id: applied, name: 'Applied' }, { id: interviewing, name: 'Interviewing' }],
            endings: ['Not a fit', 'Withdrew', 'Rejected'].map((ending) => ({ id: randomUUID(), name: ending })),
          },
        });
        await giveToAPanel(page, panel, [title]);
        await arrange(page, 'set_started', { itemId: panel.itemIds[0], started: true, stageId: interviewing });
        await arrange(page, 'set_due_date', { itemId: panel.itemIds[0], dueDate: today() });
        await arrange(page, 'set_panel_filter', { panelId: filter.id, sets: [[[{ field: 'dueDate', window: 'today', orOverdue: true }]]] });
        await arrange(page, 'set_panel_settings', { panelId: panel.id, view: 'board' });
      });
      const region = page.getByRole('region', { name: gathering });
      const row = region.locator('[data-item-row]', { hasText: title });
      await expect(row).toBeVisible();

      const closed = answerTo(page, 'set_done');
      if (isMobile) {
        // No ✓ on a touch screen: the endings stand in place of Done in the row's Status, so choosing one asks nothing.
        await press(row.getByRole('button', { name: 'Item actions' }), isMobile);
        await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
        expect(await page.getByRole('menuitemradio').allTextContents()).toEqual(['To do', 'Applied', 'Interviewing✓', 'Not a fit', 'Withdrew', 'Rejected']);
        await press(page.getByRole('menuitemradio', { name: 'Rejected', exact: true }), isMobile);
      } else {
        await row.hover();
        await row.getByRole('button', { name: 'Mark done' }).click();
        const question = page.getByRole('dialog', { name: 'How did it end?' });
        await expect(question).toBeVisible();
        await expect(question).toContainText(title + ' · from Interviewing');
        expect(await question.getByRole('button').allTextContents()).toEqual(['Not a fit', 'Withdrew', 'Rejected']);
        // Beside the row it was asked from, not at the edge of the page.
        const [rowAt, questionAt] = [(await row.boundingBox())!, (await question.boundingBox())!];
        expect(questionAt.y).toBeGreaterThanOrEqual(rowAt.y);
        expect(questionAt.y).toBeLessThan(rowAt.y + rowAt.height + 40);
        await expectNoSidewaysScroll(page);

        // Escape cancels it: nothing is sent and the Item stays open.
        await page.keyboard.press('Escape');
        await expect(question).toHaveCount(0);
        await expect(row).toBeVisible();
        await row.hover();
        await row.getByRole('button', { name: 'Mark done' }).click();
        await press(question.getByRole('button', { name: 'Rejected' }), isMobile);
      }
      expect((await closed).status()).toBe(200);

      // The board's Closed column keeps it under its ending: its card wears only the day, which the ending's own row already names (issue 2167), and no step.
      // Drawn as tabs where the Panel is too narrow for its columns, which a phone and this two-Panel row both are.
      const done = page.getByRole('region', { name: interviews }).locator('[data-item-row]', { hasText: title });
      const toDone = async () => {
        await showPanel(page, interviews, isMobile);
        await press(page.getByRole('region', { name: interviews }).getByRole('tab', { name: /^Closed/ }), isMobile);
        const rejected = page.getByRole('region', { name: interviews }).getByRole('button', { name: /^Rejected/ });
        if ((await rejected.getAttribute('aria-expanded')) !== 'true') await press(rejected, isMobile);
      };
      await toDone();
      await expect(done.getByText(DAY_ONLY)).toBeVisible();
      await expect(done.getByText(/Rejected/)).toHaveCount(0);
      await expect(done.getByText(/from Interviewing/)).toHaveCount(0);

      await page.reload();
      await openDashboard(page, name, isMobile);
      await toDone();
      await expect(done.getByText(DAY_ONLY)).toBeVisible();
      await expect(done.getByText(/Rejected/)).toHaveCount(0);
    });
  });

  /**
   * "Endings: the board's Done column forgets closings after a day" (issue
   * 1958). Which rows the Closed column has and what each counts is L1
   * (panel-board.test.ts), what the board does with a drop and a failed read is
   * F1 (StageBoard.test.tsx), and the counts and pages against a real store are
   * L2 (closed-column.test.ts); this is that it works in a browser: a card
   * dragged onto an ending is closed with it, the row opens to the newest first
   * with its *+ N more*, and a card dragged back onto a step is reopened. A
   * phone has no drag, so its walk is only that the Closed tab lists the
   * endings and opens one.
   */
  test.describe('a board whose Panel has endings keeps every closing in one Closed column, by ending', () => {
    /** A Panel of its own with Applied and Interviewing, Rejected and Withdrew, `older` Items closed as Rejected days ago, and Brightwave still at Interviewing. */
    async function aBoardWithClosings(page: Page, isMobile: boolean, older: number) {
      const [interviews, brightwave] = [uniqueTitle('Interviews'), uniqueTitle('Brightwave')];
      const [applied, interviewing, rejected, withdrew] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      await ownDashboard(page, isMobile, [interviews], async (board) => {
        const panel = board.panels[0]!;
        await arrange(page, 'set_panel_stages', {
          panelId: panel.id,
          stages: {
            use: 'own',
            listId: randomUUID(),
            stages: [{ id: applied, name: 'Applied' }, { id: interviewing, name: 'Interviewing' }],
            endings: [{ id: rejected, name: 'Rejected' }, { id: withdrew, name: 'Withdrew' }],
          },
        });
        await giveToAPanel(page, panel, [brightwave]);
        await arrange(page, 'set_started', { itemId: panel.itemIds[0], started: true, stageId: interviewing });
        // Closed 3 days ago, a minute apart, which the Workspace's read leaves out and only the Closed column's count and rows hold.
        for (let n = 0; n < older; n += 1) {
          const itemId = randomUUID();
          const at = (minutes: number) => new Date(Date.now() - 3 * 24 * 60 * 60 * 1000 - (older - n) * 60_000 + minutes * 1000).toISOString(); // clock-ok: closings days ago, as the store's own clock sees them
          await arrange(page, 'capture_item', { itemId, message: `Older ${String(n).padStart(2, '0')}`, panelIds: [panel.id], issuedAt: at(0) });
          await arrange(page, 'set_done', { itemId, done: true, endingId: rejected, issuedAt: at(30) });
        }
        await arrange(page, 'set_panel_settings', { panelId: panel.id, view: 'board' });
      });
      return { interviews, brightwave, rejected, withdrew };
    }

    test.describe('at a desk', () => {
      test.skip(({ isMobile }) => !!isMobile, 'a card is dragged with a pointer, which a phone has none of');

      test('counts every closing by ending, closes a card dragged onto an ending, opens it newest first with the rest 25 at a time, and reopens it dragged back onto a step', async ({ page, isMobile }) => {
        // Tall enough for the Closed column's 28 cards, so the page never scrolls between a card and the column it is dragged to.
        await page.setViewportSize({ width: 1600, height: 3200 });
        const { interviews, brightwave, rejected } = await aBoardWithClosings(page, isMobile, 27);
        const region = page.getByRole('region', { name: interviews });
        const closed = region.getByRole('region', { name: 'Closed', exact: true });
        const ending = (id: string) => closed.locator(`[data-column="ending:${id}"]`);
        const button = (name: RegExp) => closed.getByRole('button', { name });
        const cardOf = (inside: Locator) => inside.locator('[data-item-row]', { hasText: brightwave });

        // After the steps, one Closed column with each ending and its count, and no Done row while nothing is closed plain.
        await expect(region.getByRole('region', { name: 'Done', exact: true })).toHaveCount(0);
        await expect(button(/^Done/)).toHaveCount(0);
        await expect(button(/^Rejected 27/)).toBeVisible();
        await expect(button(/^Withdrew 0/)).toBeVisible();

        // Dragged onto Rejected, it is closed with that ending and counted at once.
        const closing = answerTo(page, 'set_done');
        await cardOf(region.getByRole('region', { name: 'Interviewing', exact: true })).dragTo(ending(rejected));
        expect((await closing).status()).toBe(200);
        await expect(button(/^Rejected 28/)).toBeVisible();

        // Opened, the newest is first, from the step it left, and the older ones follow 25 at a time.
        await button(/^Rejected/).click();
        const cards = ending(rejected).locator('[data-card]');
        await expect(cards.first()).toContainText(brightwave);
        await expect(cards.first()).toContainText(A_DAY);
        await expect(cards.first()).not.toContainText('Rejected');
        await expect(cards.first()).not.toContainText('from Interviewing');
        await expect(cards).toHaveCount(25);
        await ending(rejected).getByRole('button', { name: '+ 3 more' }).click();
        await expect(cards).toHaveCount(28);
        await expect(ending(rejected).getByRole('button', { name: /more/ })).toHaveCount(0);

        // Dragged back onto a step it is reopened there, and leaves the count.
        const reopened = answerTo(page, 'set_done');
        await cardOf(ending(rejected)).dragTo(region.getByRole('region', { name: 'Applied', exact: true }));
        expect((await reopened).status()).toBe(200);
        await expect(cardOf(region.getByRole('region', { name: 'Applied', exact: true }))).toBeVisible();
        await expect(button(/^Rejected 27/)).toBeVisible();
      });

      /** "Item status: a closed Item keeps the stage it left from…" (issue 2136): the Undo and the draw are F1 (StageBoard.test.tsx, drawnAhead.test.ts); this is one drag and its Undo in a browser. */
      test('a card dragged from a step onto the Closed column is closed plain, and Undo puts it back at that step', async ({ page, isMobile }) => {
        await page.setViewportSize({ width: 1600, height: 1200 });
        const { interviews, brightwave } = await aBoardWithClosings(page, isMobile, 0);
        const region = page.getByRole('region', { name: interviews });
        const step = (name: string) => region.getByRole('region', { name, exact: true });
        const cardIn = (inside: Locator) => inside.locator('[data-item-row]', { hasText: brightwave });
        await expect(cardIn(step('Interviewing'))).toBeVisible();

        const closing = answerTo(page, 'set_done');
        await cardIn(step('Interviewing')).dragTo(region.getByRole('region', { name: 'Closed', exact: true }).locator('[data-closed]'));
        expect((await closing).status()).toBe(200);
        await expect(cardIn(step('Interviewing'))).toHaveCount(0);

        const reopening = answerTo(page, 'set_done');
        await page.getByRole('button', { name: 'Undo' }).click();
        expect((await reopening).status()).toBe(200);
        await expect(cardIn(step('Interviewing'))).toBeVisible();
      });
    });

    test.describe('on a phone', () => {
      test.skip(({ isMobile }) => !isMobile, 'the one-column board is a phone’s');

      test('has a Closed tab after the steps’ tabs, which lists the endings and opens one', async ({ page, isMobile }) => {
        const { interviews } = await aBoardWithClosings(page, isMobile, 2);
        const region = page.getByRole('region', { name: interviews });

        await expect(region.getByRole('tab', { name: /^Closed/ })).toBeVisible();
        const tabs = await region.getByRole('tab').allTextContents();
        expect(tabs.map((tab) => tab.replace(/\d+$/, ''))).toEqual(['To do', 'Applied', 'Interviewing', 'Closed']);
        await press(region.getByRole('tab', { name: /^Closed/ }), isMobile);
        await expect(region.getByRole('button', { name: /^Done/ })).toHaveCount(0);
        await expect(region.getByRole('button', { name: /^Withdrew 0/ })).toBeVisible();
        await press(region.getByRole('button', { name: /^Rejected 2/ }), isMobile);
        await expect(region.locator('[data-card]', { hasText: 'Older 01' })).toBeVisible();
        await expectNoSidewaysScroll(page);
      });
    });
  });

  /**
   * "Board view: a Panel can only be a list" (issue 1896). Which column each
   * card is in is L1 (panel-board.test.ts), what a drop sends is F1
   * (StageBoard.test.tsx) and what the store keeps is L2 (panel-settings.test.ts,
   * item-stages.test.ts); what is only true here is that a Panel switched to a
   * board draws its columns in a browser and that a real drag between them
   * moves the card, the move reaching the store. Desktop only: a phone has no
   * drag and no room for the columns.
   */
  test.describe('a Panel switched to a board shows a column per stage, and a card dragged onto a column is moved by it', () => {
    test.skip(({ isMobile }) => !!isMobile, 'a card is dragged with a pointer, which a phone has none of');

    test('switches to a board, moves a card by its row’s menu and by drag, picks it with a list row beside it, finishes it, drags another onto a second board’s stage, is a board after a reload, with categories shown drags a card to another column under its own category’s heading, under another heading to take that category, and with no category onto a column of other categories, where it stays, and drags a child out of its card onto a column, which labels it while held and keeps it there after a reload', async ({ page, isMobile }) => {
      // Wide enough for three Panels side by side and every column of a board in its own.
      await page.setViewportSize({ width: 3600, height: 900 });
      const [jobs, list, quiz, title, other, across] = [uniqueTitle('Job search'), uniqueTitle('List'), uniqueTitle('Quiz'), uniqueTitle('Acme'), uniqueTitle('Plain'), uniqueTitle('Katrol')];
      const [hagel, spiegel, gewoon] = [uniqueTitle('Hagel'), uniqueTitle('Spiegel'), uniqueTitle('Gewoon')];
      const [parent, kid] = [uniqueTitle('Categorie'), uniqueTitle('Dodelijke planten')];
      let jobsPanel: { id: string; itemIds: string[] } | undefined;
      let applied = '';
      const name = await ownDashboard(page, isMobile, [jobs, list, quiz], async (board) => {
        const panel = board.panels[0]!;
        jobsPanel = panel;
        const stages = ['Applied', 'Interview'].map((stage) => ({ id: randomUUID(), name: stage }));
        applied = stages[0]!.id;
        await arrange(page, 'set_panel_stages', { panelId: panel.id, stages: { use: 'own', listId: randomUUID(), stages } });
        await arrange(page, 'set_panel_stages', { panelId: board.panels[2]!.id, stages: { use: 'own', listId: randomUUID(), stages: [{ id: randomUUID(), name: 'Beslist' }] } });
        await giveToAPanel(page, panel, [title, across, hagel, spiegel, gewoon]);
        await giveToAPanel(page, board.panels[1]!, [other]);
        await giveToAPanel(page, board.panels[2]!, [parent]);
        await arrange(page, 'add_children', { parentId: board.panels[2]!.itemIds[0]!, childIds: await giveToTheInbox(page, [kid]) });
      });
      const region = page.getByRole('region', { name: jobs });
      const column = (stage: string) => region.getByRole('region', { name: stage, exact: true });
      const card = (inColumn: string) => column(inColumn).locator('[data-item-row]', { hasText: title });

      const switched = answerTo(page, 'set_panel_settings');
      await region.getByRole('button', { name: `Show ${jobs} as a board`, exact: true }).click();
      expect((await switched).status()).toBe(200);
      await expect(column('To do')).toBeVisible();
      await expect(column('Interview')).toBeVisible();
      await expect(card('To do')).toBeVisible();

      // The card is the list row: a right-click opens its menu, whose Status offers the board's columns.
      await card('To do').click({ button: 'right' });
      await expect(page.getByRole('menuitem', { name: /^Place/ })).toBeVisible();
      await page.getByRole('menuitem', { name: /^Status/ }).hover();
      const chosen = answerTo(page, 'set_started');
      await page.getByRole('menuitemradio', { name: 'Applied' }).focus();
      await page.keyboard.press('Enter');
      expect((await chosen).status()).toBe(200);
      await expect(card('Applied')).toBeVisible();

      const started = answerTo(page, 'set_started');
      await card('Applied').dragTo(column('Interview'));
      expect((await started).status()).toBe(200);
      await expect(card('Interview')).toBeVisible();

      // One selection spans the board and the list beside it.
      await card('Interview').click();
      await page.getByRole('region', { name: list }).locator('[data-item-row]', { hasText: other }).click({ modifiers: ['ControlOrMeta'] });
      await expect(page.getByText('2 selected')).toBeVisible();

      // The row picked beside the card is on another Panel, so one question is asked for it as for a row dragged there (issue 2030); Move takes it here too.
      const finished = answerTo(page, 'set_done');
      await card('Interview').dragTo(column('Done'));
      await page.getByRole('alertdialog').getByRole('button', { name: 'Move it here' }).click();
      expect((await finished).status()).toBe(200);
      await expect(card('Done')).toBeVisible();

      // A card dragged onto another board's stage, which is another stage list, asks move or add with Add greyed out and the reason under it (issue 1994);
      // Move takes it there at that stage, as a row dragged between Panels does.
      const quizRegion = page.getByRole('region', { name: quiz });
      await quizRegion.getByRole('button', { name: `Show ${quiz} as a board`, exact: true }).click();
      const beslist = quizRegion.getByRole('region', { name: 'Beslist', exact: true });
      const [moved, staged] = [answerTo(page, 'move_item_to_panel'), answerTo(page, 'set_started')];
      await column('To do').locator('[data-item-row]', { hasText: across }).dragTo(beslist);
      const question = page.getByRole('alertdialog');
      await expect(question.getByRole('button', { name: 'Add it here as well' })).toBeDisabled();
      await expect(question.getByText(/an Item can be on one board with stages only/)).toBeVisible();
      await question.getByRole('button', { name: 'Move it here' }).click();
      expect((await moved).status()).toBe(200);
      expect((await staged).status()).toBe(200);
      await expect(beslist.locator('[data-item-row]', { hasText: across })).toBeVisible();
      await expect(region.locator('[data-item-row]', { hasText: across })).toHaveCount(0);

      await page.reload();
      await openDashboard(page, name, isMobile);
      await expect(card('Done')).toBeVisible();
      await expect(beslist.locator('[data-item-row]', { hasText: across })).toBeVisible();

      // Showing categories, sorted by Title, a card dragged to another column takes that column's stage and lands under its own category's heading
      // there (issue 1998), one let go under another heading takes that heading's category and the column, and one with no category let go on a column
      // holding only other categories stays in it after the read (issue 2018): what each drop decides is F1, but only a browser moves a card with a
      // pointer, and the commands must reach the server in an order it keeps.
      const [hagelId, spiegelId] = jobsPanel!.itemIds.slice(2);
      for (const [itemId, category] of [[hagelId, 'Natuur'], [spiegelId, 'Muziek']] as const) {
        await arrange(page, 'set_item_category', { itemId, category });
        await arrange(page, 'set_started', { itemId, started: true, stageId: applied });
      }
      await arrange(page, 'set_panel_sort', { panelId: jobsPanel!.id, sort: [{ field: 'title', direction: 'asc' }] });
      await arrange(page, 'set_panel_settings', { panelId: jobsPanel!.id, showCategories: true });
      await page.reload();
      await openDashboard(page, name, isMobile);
      const row = (inColumn: string, text: string) => column(inColumn).locator('[data-card]', { hasText: text });
      await expect(column('Applied').locator('[data-category-heading]')).toHaveText([/^Muziek\s*1\+?$/, /^Natuur\s*1\+?$/]);
      // To do holds one card with no category, so it draws no heading.
      await expect(column('To do').locator('[data-category-heading]')).toHaveCount(0);
      const [from, to] = [await row('Applied', hagel).boundingBox(), await row('To do', gewoon).boundingBox()];
      if (!from || !to) throw new Error('the card or the column is not on screen');
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width / 2, to.y + to.height + 40, { steps: 12 });
      await page.mouse.move(to.x + to.width / 2 + 2, to.y + to.height + 40, { steps: 2 });
      await page.mouse.up();
      // It moved alone: To do heads Hagel's own Natuur above No category, and Applied keeps its Muziek over Spiegel.
      await expect(column('To do').locator('[data-category-heading]')).toHaveText([/^Natuur\s*1\+?$/, /^No category\s*1$/]);
      await expect(column('Applied').locator('[data-category-heading]')).toHaveText([/^Muziek\s*1\+?$/]);
      await expect(row('Applied', spiegel)).toBeVisible();
      await expect(row('To do', hagel)).toBeVisible();

      // Let go on Applied's Muziek heading, the Natuur card takes Muziek and Applied, whichever the order the server gets them in.
      const [lifted, muziek] = [await row('To do', hagel).boundingBox(), await column('Applied').locator('[data-category-heading]').first().boundingBox()];
      if (!lifted || !muziek) throw new Error('the card or the heading is not on screen');
      const [columned, recategorised] = [answerTo(page, 'set_started'), answerTo(page, 'set_item_category')];
      await page.mouse.move(lifted.x + lifted.width / 2, lifted.y + lifted.height / 2);
      await page.mouse.down();
      await page.mouse.move(muziek.x + muziek.width / 2, muziek.y + muziek.height / 2, { steps: 12 });
      await page.mouse.move(muziek.x + muziek.width / 2 + 2, muziek.y + muziek.height / 2, { steps: 2 });
      await page.mouse.up();
      expect((await columned).status()).toBe(200);
      expect((await recategorised).status()).toBe(200);
      await expect(column('Applied').locator('[data-category-heading]')).toHaveText([/^Muziek\s*2\+?$/]);
      await expect(row('Applied', hagel)).toBeVisible();

      // A card with no category let go on the title of a column holding only another category stays in it, under a new No category heading,
      // and is still there once the Workspace has been read again.
      const [bare, titled] = [await row('To do', gewoon).boundingBox(), await column('Applied').boundingBox()];
      if (!bare || !titled) throw new Error('the card or the column is not on screen');
      const settled = answerTo(page, 'set_started');
      await page.mouse.move(bare.x + bare.width / 2, bare.y + bare.height / 2);
      await page.mouse.down();
      await page.mouse.move(titled.x + titled.width / 2, titled.y + 8, { steps: 12 });
      await page.mouse.move(titled.x + titled.width / 2 + 2, titled.y + 8, { steps: 2 });
      await page.mouse.up();
      expect((await settled).status()).toBe(200);
      await expect(column('Applied').locator('[data-category-heading]')).toHaveText([/^Muziek\s*2\+?$/, /^No category\s*1$/]);
      await page.reload();
      await openDashboard(page, name, isMobile);
      await expect(row('Applied', gewoon)).toBeVisible();
      await expect(row('To do', gewoon)).toHaveCount(0);
      await expect(column('Applied').locator('[data-category-heading]')).toHaveText([/^Muziek\s*2\+?$/, /^No category\s*1$/]);

      // A child dragged out of its card onto a column (issue 1995), on the second board: what the drop decides is F1 (StageBoard.test.tsx), what the
      // store does with the two changes is its own; only a browser drags with a pointer and shows the column's label while it is held.
      const parentCard = quizRegion.locator('[data-card]', { hasText: parent });
      const child = parentCard.locator('[data-child-rows] [data-item-row]', { hasText: kid });
      if ((await child.count()) === 0) await press(page.getByRole('button', { name: `Unfold ${parent}` }), isMobile);
      await expect(child).toBeVisible();
      const [childAt, beslistAt] = [await child.boundingBox(), await beslist.boundingBox()];
      if (!childAt || !beslistAt) throw new Error('the child or the column is not on screen');
      await page.mouse.move(childAt.x + childAt.width / 2, childAt.y + childAt.height / 2);
      await page.mouse.down();
      await page.mouse.move(beslistAt.x + beslistAt.width / 2, beslistAt.y + 120, { steps: 12 });
      await page.mouse.move(beslistAt.x + beslistAt.width / 2 + 2, beslistAt.y + 120, { steps: 2 });
      await expect(beslist.getByText(`Beslist · out of ${parent}`)).toBeVisible();
      const [left, took] = [answerTo(page, 'move_item_to_panel'), answerTo(page, 'set_started')];
      await page.mouse.up();
      expect((await left).status()).toBe(200);
      expect((await took).status()).toBe(200);
      await expect(beslist.locator('[data-card]', { hasText: kid })).toBeVisible();
      await expect(parentCard.locator('[data-child-rows] [data-item-row]', { hasText: kid })).toHaveCount(0);
      await expect(beslist.getByText('out of')).toHaveCount(0);
      await page.reload();
      await openDashboard(page, name, isMobile);
      await expect(beslist.locator('[data-card]', { hasText: kid })).toBeVisible();
    });

  });
  /**
   * "Board view: a board in a narrow Panel or on a phone has no room for its
   * columns" (issue 1897), at a desk: a Panel too narrow for its columns draws
   * them as tabs and a real drag onto a tab moves the card. Desktop only: a
   * phone's walk is below.
   */
  test.describe('at a desk a board too narrow for its columns draws tabs, and a card dragged onto a tab is moved to it', () => {
    test.skip(({ isMobile }) => !!isMobile, 'a card is dragged with a pointer, which a phone has none of');

    test('drags a card from the To do tab onto Interview, and the counts change', async ({ page, isMobile }) => {
      // Narrow enough that six columns of at least 160 px do not fit beside the Inbox, and wide enough to be a desk.
      await page.setViewportSize({ width: 800, height: 900 });
      const [jobs, title] = [uniqueTitle('Job search'), uniqueTitle('Acme')];
      await ownDashboard(page, isMobile, [jobs], async (board) => {
        const panel = board.panels[0]!;
        const stages = ['Applied', 'Screening', 'Interview', 'Offer'].map((stage) => ({ id: randomUUID(), name: stage }));
        await arrange(page, 'set_panel_stages', { panelId: panel.id, stages: { use: 'own', listId: randomUUID(), stages } });
        await giveToAPanel(page, panel, [title]);
      });
      const region = page.getByRole('region', { name: jobs });
      const tab = (stage: string) => region.getByRole('tab', { name: new RegExp(`^${stage}`) });

      await region.getByRole('button', { name: `Show ${jobs} as a board`, exact: true }).click();
      await expect(tab('To do')).toHaveText('To do1');
      await expect(region.locator('[data-item-row]', { hasText: title })).toBeVisible();

      const started = answerTo(page, 'set_started');
      await region.locator('[data-item-row]', { hasText: title }).dragTo(tab('Interview'));
      expect((await started).status()).toBe(200);
      await expect(tab('To do')).toHaveText('To do');
      await expect(tab('Interview')).toHaveText('Interview1');
      await expect(region.locator('[data-item-row]', { hasText: title })).toHaveCount(0);
    });
  });

  /**
   * "Board view: a board in a narrow Panel or on a phone has no room for its
   * columns" (issue 1897). What each width draws and what a tab or a sheet
   * choice sends is F1 (StageBoard.test.tsx); what is only true here is that a
   * phone draws the tabs, the sheet moves a card in a real browser, and the tab
   * chosen is still the one after a reload. Phone only: a desk Panel wide
   * enough draws every column, walked above.
   */
  test.describe('on a phone a board shows one column at a time, and a card is moved from its row’s menu', () => {
    test.skip(({ isMobile }) => !isMobile, 'one column at a time is what a phone draws; at a desk the columns are tested above');

    test('moves a card to Interview from its row’s menu, and reopens on the Interview tab after a reload', async ({ page, isMobile }) => {
      const [jobs, title] = [uniqueTitle('Job search'), uniqueTitle('Acme')];
      const name = await ownDashboard(page, isMobile, [jobs], async (board) => {
        const panel = board.panels[0]!;
        const stages = ['Applied', 'Interview'].map((stage) => ({ id: randomUUID(), name: stage }));
        await arrange(page, 'set_panel_stages', { panelId: panel.id, stages: { use: 'own', listId: randomUUID(), stages } });
        await giveToAPanel(page, panel, [title]);
      });
      const region = page.getByRole('region', { name: jobs });
      const tab = (stage: string) => region.getByRole('tab', { name: new RegExp(`^${stage}`) });

      const switched = answerTo(page, 'set_panel_settings');
      await press(region.getByRole('button', { name: `Show ${jobs} as a board`, exact: true }), isMobile);
      expect((await switched).status()).toBe(200);
      await expect(tab('To do')).toHaveText('To do1');
      await expect(region.locator('[data-item-row]', { hasText: title })).toBeVisible();

      const started = answerTo(page, 'set_started');
      // The row's own menu: there is no separate Status sheet on a card.
      await press(region.locator('[data-item-row]', { hasText: title }).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
      await press(page.getByRole('menuitemradio', { name: 'Interview' }), isMobile);
      expect((await started).status()).toBe(200);
      await expect(region.locator('[data-item-row]', { hasText: title })).toHaveCount(0);
      await expect(tab('To do')).toHaveText('To do');
      await expect(tab('Interview')).toHaveText('Interview1');

      await press(tab('Interview'), isMobile);
      await expect(region.locator('[data-item-row]', { hasText: title })).toBeVisible();

      await page.reload();
      await openDashboard(page, name, isMobile);
      await expect(tab('Interview')).toHaveAttribute('aria-selected', 'true');
      await expect(region.locator('[data-item-row]', { hasText: title })).toBeVisible();
      await expectNoSidewaysScroll(page);
    });
  });

});

/**
 * F3: the + Panel window shows each kind of Panel with its picture and example
 * ("Getting started: the + Panel window's one-line descriptions do not show what each kind of Panel is for…", issue
 * 2191). What it shows is apps/web/tests/unit/components/DashboardBar.test.tsx;
 * that it fits the screen is a claim about where boxes land, which only a
 * browser answers. Run under both the desk and the phone project.
 */
test.describe('Panels', () => {
  test.describe('the + Panel window fits its four kinds', () => {
    test('puts them side by side on a desk and stacked on a phone, with the name box and Add on screen', async ({ page, isMobile }) => {
      await ownDashboard(page, isMobile);
      await showTheCards(page, isMobile);
      await press(addPanelButton(page, isMobile), isMobile);
      const dialog = page.getByRole('dialog', { name: 'What is the new panel called?' });
      const cards = ['Items', 'Filter', 'Whiteboard', 'Section'].map((kind) =>
        dialog.locator('label').filter({ has: page.getByRole('radio', { name: new RegExp(kind) }) }),
      );
      const boxes = await Promise.all(cards.map(async (card) => (await card.boundingBox())!));
      const view = page.viewportSize()!;
      const window = (await dialog.boundingBox())!;

      // Inside the screen, whichever it is.
      expect(window.x).toBeGreaterThanOrEqual(0);
      expect(window.x + window.width).toBeLessThanOrEqual(view.width);
      expect(window.y + window.height).toBeLessThanOrEqual(view.height);
      // The name box and Add are never scrolled out of the window.
      await expect(page.getByLabel('Name of the new panel')).toBeInViewport();
      await expect(dialog.getByRole('button', { name: 'Add' })).toBeInViewport();

      if (isMobile) {
        // Stacked: each below the one before.
        boxes.slice(1).forEach((box, at) => expect(box.y).toBeGreaterThan(boxes[at]!.y));
      } else {
        // Side by side on one line, and all four, with their examples, in view without scrolling.
        boxes.slice(1).forEach((box, at) => expect(box.x).toBeGreaterThan(boxes[at]!.x));
        expect(new Set(boxes.map((box) => Math.round(box.y))).size).toBe(1);
        for (const card of cards) await expect(card).toBeInViewport({ ratio: 1 });
        expect(await dialog.evaluate((box) => box.scrollHeight <= box.clientHeight + 1)).toBe(true);
      }
      await expectNoSidewaysScroll(page);
    });
  });
});

test.describe('Ordering', () => {
  /**
   * "Drag to nest: drag children to reorder them" (issue 1858): the drag exists
   * only in a browser. Which gap a position is, the order it comes to and what
   * a sorted Panel refuses are apps/web/tests/unit/nesting.test.ts's and
   * ItemList.test.tsx's; what is only true here is that a real drop reorders
   * what is drawn and the order is kept. Desktop only: a phone has no drag.
   */
  test.describe('a parent’s children are reordered by dragging one above another', () => {
    test.skip(({ isMobile }) => !!isMobile, 'a row is dragged with a pointer, which a phone has none of');

    test('draws the second child first when let go above the first, and still does after a reload', async ({ page, isMobile }) => {
      const panel = uniqueTitle('Falcon');
      const [chapter, first, second] = [uniqueTitle('Chapter 3'), uniqueTitle('Storm scene'), uniqueTitle('Ferry scene')];
      const name = await ownDashboard(page, isMobile, [panel], async (board) => {
        await giveToAPanel(page, board.panels[0]!, [chapter]);
        const children = await giveToTheInbox(page, [first, second]);
        await arrange(page, 'add_children', { parentId: board.panels[0]!.itemIds[0]!, childIds: children });
      });
      const inside = page.getByRole('region', { name: panel }).locator('[data-child-rows] [data-item-row]');
      await press(page.getByRole('button', { name: `Unfold ${chapter}` }), isMobile);
      await expect(inside).toHaveCount(2);
      await expect(inside.first()).toContainText(first);

      const target = inside.filter({ hasText: first });
      const to = await target.boundingBox();
      const put = answerTo(page, 'put_inside');
      // An eighth down: inside the top quarter, which is the gap above the row.
      await inside.filter({ hasText: second }).dragTo(target, { targetPosition: { x: to!.width / 2, y: to!.height / 8 } });
      expect((await put).status()).toBe(200);

      await expect(inside.first()).toContainText(second);
      await expect(inside.last()).toContainText(first);

      await page.reload();
      await openDashboard(page, name, isMobile);
      await press(page.getByRole('button', { name: `Unfold ${chapter}` }), isMobile);
      await expect(inside).toHaveCount(2);
      await expect(inside.first()).toContainText(second);
    });
  });
});

/**
 * "Keep the row you were looking at where it is when the Dashboard's width
 * changes" (issue 1923). Which row is held, and where the Dashboard scrolls to
 * hold it, are apps/web/tests/unit/panels/holding.test.ts's; what only a
 * browser can say is that the rewrap and the scroll are real. Every width
 * change reaches the hold through the board's one measured width, so the docked
 * form's is walked and the Inbox's, Center's and the window's are not.
 */
test.describe('Dashboards', () => {
  test.describe('opening and closing the docked form keeps the row you opened at the same height', () => {
    test.skip(({ isMobile }) => !!isMobile, 'the docked form does not exist on a phone');

    test('double-click a row low in a Dashboard of three Panels across, then Close', async ({ page, isMobile }) => {
      await page.setViewportSize({ width: 1500, height: 900 });
      const names = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((at) => uniqueTitle(`Panel ${at}`));
      const note = uniqueTitle('Row held in place');
      const opener = uniqueTitle('Row to dock the form on');
      await ownDashboard(page, isMobile, names, async (board) => {
        await giveToAPanel(page, board.panels[0]!, [opener]);
        // Split into columns, so the Panel deals its rows again a render after the Panels rewrap.
        await giveToAPanel(page, board.panels[6]!, [uniqueTitle('Above'), uniqueTitle('Beside'), note, uniqueTitle('Below')]);
        await arrange(page, 'set_panel_settings', { panelId: board.panels[6]!.id, columns: 'narrow' });
        await giveAnArrangement(
          page,
          board,
          [0, 3, 6, 9].map((from) => ({ panels: board.panels.slice(from, from + 3), height: 500 })),
        );
      });
      const row = page.getByRole('region', { name: names[6]! }).getByRole('listitem').filter({ hasText: note });
      const scroller = page.locator('[data-drag-scroll="dashboard"]');
      const topOf = async () => (await row.boundingBox())!.y;
      try {
        // The account's form is docked, and closed again, so that what is walked is a double-click opening it.
        await dockTheFormOn(page, names[0]!, opener);
        await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);

        await expect.poll(() => acrossOnTheFirstLine(page)).toBe(3);
        await stoodStill(page);
        const wanted = (await row.boundingBox())!.y - (await scroller.boundingBox())!.y - 300;
        await scroller.evaluate((box, by) => box.scrollBy({ top: by }), wanted);
        expect(await scroller.evaluate((box) => box.scrollTop)).toBeGreaterThan(300);
        const view = (await scroller.boundingBox())!;
        expect(await topOf()).toBeGreaterThan(view.y);
        expect(await topOf()).toBeLessThan(view.y + view.height - 60);
        const before = await topOf();

        await row.dblclick();
        await expect(page.getByRole('dialog')).toHaveAttribute('data-docked-form', '');
        await stoodStill(page);
        // Fewer across, so the Panels really did rewrap under the row.
        await expect.poll(() => acrossOnTheFirstLine(page)).toBeLessThan(3);
        expect(Math.abs((await topOf()) - before)).toBeLessThan(1);

        await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect.poll(() => acrossOnTheFirstLine(page)).toBe(3);
        await stoodStill(page);
        expect(Math.abs((await topOf()) - before)).toBeLessThan(1);
      } finally {
        await row.dblclick().catch(() => {});
        await putTheFormBackCentered(page);
      }
    });
  });
});

/** Waits until the Dashboard's scroll and height have not moved for a dozen frames, the Panels having finished dealing their rows. */
async function stoodStill(page: Page): Promise<void> {
  await page.locator('[data-drag-scroll="dashboard"]').evaluate(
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
}
