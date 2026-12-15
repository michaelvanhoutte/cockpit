import { type Page } from '@playwright/test';
import { giveADashboard, giveToAPanel, giveToTheInbox } from './support/arrange';
import {
  ADA,
  choosePanelAction,
  dashboardBar,
  expect,
  holdRow,
  inbox,
  itemRow,
  itemsOn,
  openDashboard,
  phoneBar,
  press,
  signIn,
  tapRow,
  test,
  uniqueTitle,
  showPanel,
} from './support/app';

/**
 * F3: the walk that says picking several rows out of the Inbox and filing them
 * together works for a person ("Select several items, and file them all in one
 * go", issue 169; "Start a selection with a long press, so a phone can do it
 * too", issue 170; "Pick a row by ctrl/shift-click instead of aiming for a
 * checkbox, and suspend single-row actions while a selection is held", issue
 * 438).
 *
 * What a click on a row *means* is proved in
 * apps/web/tests/unit/components/ItemRow.test.tsx, which rows a shift-click's
 * span covers is apps/web/tests/unit/selection.test.ts's, what counts as
 * holding still is apps/web/tests/unit/hold.test.ts's, the orders a filing of
 * several carries is apps/web/tests/unit/filing.test.ts's, and what choosing a
 * panel sends is apps/web/tests/unit/components/ItemList.test.tsx's. **What is
 * only true in a browser** is that a real ctrl/cmd- or shift-click on a real
 * row reaches the row as the modifier it is, that a real touch reaches it as a
 * `touch` pointer, and that three rows really do leave one list and arrive on
 * another together.
 *
 * **Both projects, by different doors.** From the first row on the two are the
 * same gesture: a long press starts a selection on either, and every later
 * pick is a ctrl/cmd-click on desktop or a tap on a phone. The range stays
 * desktop-only, because a shift-click is not something a phone can make.
 *
 * **Every walk arranges its rows and panels through the API** and drives only
 * selection through the UI (`./support/arrange`); the page is opened after, so
 * it reads them. That the Inbox and the dashboard show what was given is what
 * these walks stand on, and they would not start without it.
 */

/**
 * A dashboard of this walk's own with one panel on it, and `inInbox` given to
 * the Inbox, all arranged through the API and then read by opening the page,
 * with the dashboard on screen. This walk is about selecting, so what it
 * selects is not made through the capture box.
 */
async function ownDashboardWithAPanel(
  page: Page,
  isMobile: boolean,
  inInbox: string[],
): Promise<{ dashboard: string; panel: string }> {
  await signIn(page, ADA, isMobile);
  const board = await giveADashboard(page, uniqueTitle('Today'), [uniqueTitle('Falcon')]);
  await giveToTheInbox(page, inInbox);
  await page.reload();
  await goToTheDashboard(page, board.name, isMobile);
  const panel = board.panels[0]!.name;
  await showPanel(page, panel, isMobile);
  await expect(page.getByRole('region', { name: panel })).toBeVisible();
  return { dashboard: board.name, panel };
}

/** The Inbox's rows put in front of the page: arranged, the page opened afterwards, the Inbox on screen. */
async function signedInWithInboxRows(page: Page, isMobile: boolean, titles: string[]): Promise<void> {
  await signIn(page, ADA, isMobile);
  await giveToTheInbox(page, titles);
  await page.reload();
  await goToTheInbox(page, isMobile);
}

/**
 * Where the Inbox and the dashboard are: two columns of one screen with a
 * mouse, two screens with a finger. The same two helpers filing.test.ts keeps,
 * because the walk has to get to both lists to say an item moved between them.
 */
async function goToTheInbox(page: Page, isMobile: boolean): Promise<void> {
  if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
  await expect(inbox(page)).toBeVisible();
}

async function goToTheDashboard(page: Page, dashboard: string, isMobile: boolean): Promise<void> {
  // From the Inbox a phone's bar goes straight back to the Dashboard it left: no sheet, so the undo offer is still up.
  if (isMobile && (await phoneBar(page).isVisible()) && !(await dashboardBar(page).isVisible()))
    await press(phoneBar(page).getByRole('link', { name: /^Dashboard/ }), isMobile);
  await openDashboard(page, dashboard, isMobile);
  await expect(page.getByRole('heading', { name: dashboard, level: 2 })).toBeVisible();
}

/**
 * A dashboard of this walk's own with three panels - Falcon holding two rows,
 * Reading one and Done none - and a fourth row left in the Inbox, with the
 * dashboard on screen. All of it is given through the API, Falcon's two in the
 * order every walk after it reads them back in.
 */
async function picksOnTwoPanels(page: Page, isMobile: boolean) {
  const [first, second, third, inInbox] = [
    uniqueTitle('Reply to Bart'),
    uniqueTitle('Renew the domain'),
    uniqueTitle('Chase the purchase order'),
    uniqueTitle('Left in the Inbox'),
  ] as const;
  await signIn(page, ADA, isMobile);
  const board = await giveADashboard(page, uniqueTitle('Today'), [
    uniqueTitle('Falcon'),
    uniqueTitle('Reading'),
    uniqueTitle('Done'),
  ]);
  const [falconPanel, readingPanel, donePanel] = [board.panels[0]!, board.panels[1]!, board.panels[2]!];
  await giveToAPanel(page, falconPanel, [first, second]);
  await giveToAPanel(page, readingPanel, [third]);
  await giveToTheInbox(page, [inInbox]);
  await page.reload();
  await goToTheDashboard(page, board.name, isMobile);
  const [falcon, reading, done] = [falconPanel.name, readingPanel.name, donePanel.name];
  for (const panel of [falcon, reading, done]) {
    await showPanel(page, panel, isMobile);
    await expect(page.getByRole('region', { name: panel })).toBeVisible();
    if (panel === falcon) await expect.poll(() => itemsOn(page, falcon)).toEqual([first, second]);
    if (panel === reading) await expect.poll(() => itemsOn(page, reading)).toEqual([third]);
  }
  // A phone draws one Panel at a time: Falcon is the one left open.
  await showPanel(page, falcon, isMobile);
  // Beside the dashboard at a desk: the row left in the Inbox is there, and the filed three are not.
  if (!isMobile) {
    await expect(inbox(page).getByText(inInbox)).toBeVisible();
    for (const title of [first, second, third]) await expect(inbox(page).getByText(title)).toHaveCount(0);
  }
  return { dashboard: board.name, falcon, reading, done, first, second, third, inInbox };
}

/**
 * The first row picked, by whichever door this device has: a finger rests on
 * the row to start a selection, a pointer ctrl/cmd-clicks it - from anywhere on
 * the row, since the checkbox that used to carry this is gone.
 */
async function startSelecting(
  page: Page,
  title: string,
  isMobile: boolean,
  nearTheTop = false,
): Promise<void> {
  if (isMobile) {
    await holdRow(page, title, nearTheTop);
    return;
  }
  await itemRow(page, title).click({ modifiers: ['ControlOrMeta'] });
}

/**
 * A later row added to a selection already held: a tap on a phone, which is
 * what it has instead of a ctrl/cmd-click; a ctrl/cmd-click on a pointer,
 * unless `withShift` reaches back across the rows between.
 */
async function addToSelection(
  page: Page,
  title: string,
  isMobile: boolean,
  withShift = false,
): Promise<void> {
  if (isMobile) {
    await tapRow(page, title);
    return;
  }
  await itemRow(page, title).click({ modifiers: withShift ? ['Shift'] : ['ControlOrMeta'] });
}

/**
 * Edit ▾ ▸ a field ▸ an option, the way each device chooses: a finger taps its
 * way down, a pointer travels from the field to the option in steps - a few
 * pixels at a time, as a hand does, rather than jumping - because a submenu
 * that closes as the pointer crosses the next field's trigger is exactly what
 * a real pointer would meet and a jump never does.
 */
async function chooseFromEdit(
  page: Page,
  field: string,
  option: string,
  isMobile: boolean,
): Promise<void> {
  await press(page.getByRole('button', { name: 'Edit ▾' }), isMobile);
  const trigger = page.getByRole('menuitem', { name: new RegExp(`^${field}`) });
  const target = page.getByRole('menuitemradio', { name: option, exact: true });
  if (isMobile) {
    await trigger.tap();
    await target.tap();
    return;
  }
  await trigger.hover();
  await expect(target).toBeVisible();
  const from = (await trigger.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await expect(target).toBeVisible();
  await target.click();
}

test.describe('Selection', () => {
  test.describe('rows picked out of the Inbox are filed together, and can be put back together', () => {
    test('picks three out and files them onto a panel, then takes it back', async ({
      page,
      isMobile,
    }) => {
      const first = uniqueTitle('Reply to Bart');
      const second = uniqueTitle('Renew the domain');
      const third = uniqueTitle('Chase the purchase order');
      const { dashboard, panel } = await ownDashboardWithAPanel(page, isMobile, [first, second, third]);
      await goToTheInbox(page, isMobile);

      // With a pointer one picked row is highlighted and draws no bar, and the
      // second brings it; a phone's long press brings it at once.
      await startSelecting(page, first, isMobile);
      await expect(itemRow(page, first)).toHaveClass(/row-picked/);
      await expect(inbox(page).getByText(/ selected$/)).toHaveCount(isMobile ? 1 : 0);

      // A range is a shift-click, which a phone cannot make; there, each row is
      // one more tap.
      await addToSelection(page, second, isMobile);
      await expect(inbox(page).getByText('2 selected')).toBeVisible();
      await addToSelection(page, third, isMobile, true);
      await expect(inbox(page).getByText('3 selected')).toBeVisible();
      // On a phone the Inbox is a screen of its own, and the bar is held to the
      // screen there too.
      await expect(inbox(page).getByText('3 selected')).toBeInViewport();
      await expect(inbox(page).getByRole('button', { name: 'Move to…' })).toBeInViewport();

      await page.getByRole('button', { name: 'Move to…' }).click();
      const picker = page.getByRole('dialog');
      await expect(picker.getByRole('heading', { name: 'Move 3 Items' })).toBeVisible();
      await picker.getByRole('button', { name: panel, exact: true }).click();
      await expect(picker).toHaveCount(0);

      // All three left the Inbox, and arrived on the panel in the order the
      // Inbox was showing them.
      for (const title of [first, second, third]) {
        await expect(inbox(page).getByText(title)).toHaveCount(0);
      }
      await goToTheDashboard(page, dashboard, isMobile);
      await expect.poll(() => itemsOn(page, panel)).toEqual([first, second, third]);

      // One way back for the whole filing, not three.
      await expect(page.getByText(`3 items moved to ${panel}`)).toBeVisible();
      await page.getByRole('button', { name: 'Undo' }).click();

      await expect.poll(() => itemsOn(page, panel)).toEqual([]);
      await goToTheInbox(page, isMobile);
      for (const title of [first, second, third]) {
        await expect(inbox(page).getByText(title)).toBeVisible();
      }
    });

    test('keeps the bar in view when the panel’s rows scroll', async ({ page, isMobile }) => {
      // A panel's rows scroll inside a box of a fixed height, so a bar placed
      // below them is one you have to scroll to - and what scrolls it away is
      // the row you just picked. A Dashboard's bar is the board's, stuck to the
      // foot of its column. Only true in a browser, because nothing below it
      // lays anything out.
      //
      // **On a phone the page scrolls too**, so the bar is held to the screen
      // rather than to the panel: a panel taller than what is left of the
      // screen otherwise puts the bar below the fold. The screen is cut short
      // here to make the panel that tall.
      const titles = [uniqueTitle('Reply to Bart'), uniqueTitle('Renew the domain')];
      const { dashboard, panel } = await ownDashboardWithAPanel(page, isMobile, titles);
      await goToTheInbox(page, isMobile);
      // Cut short before the filing rather than after it, so as little as
      // possible stands between the undo offer appearing and it being read
      // below: it goes after ten seconds.
      if (isMobile) {
        const { width } = page.viewportSize()!;
        await page.setViewportSize({ width, height: 320 });
      }

      await startSelecting(page, titles[0]!, isMobile);
      await addToSelection(page, titles[1]!, isMobile);
      await page.getByRole('button', { name: 'Move to…' }).click();
      const picker = page.getByRole('dialog');
      await picker.getByRole('button', { name: panel, exact: true }).click();
      await expect(picker).toHaveCount(0);

      await goToTheDashboard(page, dashboard, isMobile);
      const onThePanel = page.getByRole('region', { name: panel });
      await expect(onThePanel.getByText(titles[0]!)).toBeVisible();
      // Placed mid-screen: the offer is two lines tall and covers the bottom of
      // a 320-px screen, and a minimal scroll leaves the row at that bottom edge,
      // under it, so a press on the row lands on the offer. Centred, the row is
      // clear of it and of the sticky header at the top.
      if (isMobile) await onThePanel.getByText(titles[0]!).evaluate((el) => el.scrollIntoView({ block: 'center' }));
      // Near its top edge, so that even a row that sits lower than that stays
      // clear of the offer drawn over this short a screen.
      await startSelecting(page, titles[0]!, isMobile, true);
      // A long press brings the bar at one row; a pointer's one row is only
      // highlighted, so it takes a second.
      if (!isMobile) await addToSelection(page, titles[1]!, isMobile);
      const count = isMobile ? '1 selected' : '2 selected';

      await expect(page.getByText(count)).toBeInViewport();
      await expect(page.getByRole('button', { name: 'Move to…' })).toBeInViewport();
      if (!isMobile) return;

      // The filing above is still on offer to undo, drawn at the same edge:
      // the bar's actions and the offer must not cover one another. Read
      // before anything slow, since the offer goes after ten seconds.
      const moveTo = page.getByRole('button', { name: 'Move to…' });
      const undo = page.getByRole('button', { name: 'Undo' });
      await expect(undo).toBeVisible();
      const offer = (await undo.locator('..').boundingBox())!;
      const actions = (await moveTo.boundingBox())!;
      expect(offer.y + offer.height).toBeLessThanOrEqual(actions.y);

      // Scrolled as far as it goes, the last row clears the bar rather than
      // ending under it.
      const lastRow = itemRow(page, titles[1]!);
      await lastRow.evaluate((row) => {
        for (let up: Element | null = row; up; up = up.parentElement) up.scrollTop = up.scrollHeight;
      });
      const row = (await lastRow.boundingBox())!;
      const bar = (await page.getByText(count).locator('xpath=../..').boundingBox())!;
      expect(row.y + row.height).toBeLessThanOrEqual(bar.y);
    });
  });

  test.describe('rows picked across a dashboard’s panels share one selection and one bar', () => {
    test('picks on two panels, under one bar at the foot of the dashboard and clear of the Inbox', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'a phone draws one Panel at a time, so a pick across two Panels has no one screen to be made on');
      const { first, third } = await picksOnTwoPanels(page, isMobile);
      await startSelecting(page, first, isMobile);
      await addToSelection(page, third, isMobile);
      await expect(page.getByText('2 selected')).toHaveCount(1);
      await expect(page.getByText('2 selected')).toBeInViewport();
      await expect(page.getByRole('button', { name: 'Move to…' })).toHaveCount(1);
      if (!isMobile) {
        const bar = (await page.getByText('2 selected').locator('xpath=../..').boundingBox())!;
        const column = (await inbox(page).boundingBox())!;
        expect(bar.x + bar.width <= column.x || column.x + column.width <= bar.x).toBe(true);
      }
    });

    test('selects all of a panel, and all of the dashboard from its own menu', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws one Panel at a time, so a pick across two Panels has no one screen to be made on');
      const { dashboard, falcon, first, third } = await picksOnTwoPanels(page, isMobile);
      await startSelecting(page, first, isMobile);
      await addToSelection(page, third, isMobile);
      // Select all on a panel adds its rows to what the other holds.
      await choosePanelAction(page, falcon, 'Select all', isMobile);
      await expect(page.getByText('3 selected')).toBeVisible();

      // And so does the dashboard's own menu, from a fresh start.
      await page.getByRole('button', { name: 'Clear' }).click();
      await expect(page.getByText(/ selected$/)).toHaveCount(0);
      await press(dashboardBar(page).getByRole('link', { name: dashboard }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Select all items' }), isMobile);
      await expect(page.getByText('3 selected')).toBeVisible();
    });

    test('ends the dashboard’s selection when one starts in the Inbox beside it', async ({ page, isMobile }) => {
      // A phone shows one or the other, so there is nothing beside it to end.
      test.skip(isMobile, 'a phone shows the Inbox or the dashboard, never both');
      const { first, third, inInbox } = await picksOnTwoPanels(page, isMobile);
      await startSelecting(page, first, isMobile);
      await addToSelection(page, third, isMobile);
      await startSelecting(page, inInbox, isMobile);
      // The Dashboard's bar is gone with its selection, and one row has none.
      await expect(itemRow(page, inInbox)).toHaveClass(/row-picked/);
      await expect(page.getByText(/ selected$/)).toHaveCount(0);
    });

    test('moves every pick with Move to…, and one Undo puts each back where it was', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws one Panel at a time, so a pick across two Panels has no one screen to be made on');
      const { falcon, reading, done, first, second, third } = await picksOnTwoPanels(page, isMobile);
      await startSelecting(page, first, isMobile);
      await addToSelection(page, third, isMobile);
      await page.getByRole('button', { name: 'Move to…' }).click();
      const picker = page.getByRole('dialog');
      await expect(picker.getByRole('heading', { name: 'Move 2 Items' })).toBeVisible();
      await picker.getByRole('button', { name: done, exact: true }).click();
      await expect(picker).toHaveCount(0);
      await expect.poll(() => itemsOn(page, done)).toEqual([first, third]);
      await expect.poll(() => itemsOn(page, falcon)).toEqual([second]);
      await expect(page.getByText(/ selected$/)).toHaveCount(0);

      await expect(page.getByText(`2 items moved to ${done}`)).toBeVisible();
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect.poll(() => itemsOn(page, done)).toEqual([]);
      await expect.poll(() => itemsOn(page, falcon)).toEqual([first, second]);
      await expect.poll(() => itemsOn(page, reading)).toEqual([third]);
    });

    test('drags one picked row onto a third panel, and all three go there in the order shown, until Undo', async ({
      page,
      isMobile,
    }) => {
      // The drag is the browser's own, and there is no row drag on a phone,
      // where the same movement is a swipe ("Drag a selection, and drop it on
      // the Dashboard it was picked on", issue 1217).
      test.skip(isMobile, 'a row is swiped on a phone, not dragged');
      const { falcon, reading, done, first, second, third } = await picksOnTwoPanels(page, isMobile);
      await startSelecting(page, first, isMobile);
      await addToSelection(page, second, isMobile);
      await addToSelection(page, third, isMobile);
      await expect(page.getByText('3 selected')).toHaveCount(1);

      const target = page.getByRole('region', { name: done });
      const to = (await target.boundingBox())!;
      await itemRow(page, first).dragTo(target, { targetPosition: { x: to.width / 2, y: to.height / 2 } });

      // One question for all three, not one each.
      const question = page.getByRole('alertdialog');
      await expect(question).toContainText('Move these 3 items to');
      await question.getByRole('button', { name: 'Move them here' }).click();

      await expect.poll(() => itemsOn(page, done)).toEqual([first, second, third]);
      await expect.poll(() => itemsOn(page, falcon)).toEqual([]);
      await expect.poll(() => itemsOn(page, reading)).toEqual([]);
      await expect(page.getByText(/ selected$/)).toHaveCount(0);
      await expect(page.getByText(`3 items moved to ${done}`)).toBeVisible();

      await page.getByRole('button', { name: 'Undo' }).click();
      await expect.poll(() => itemsOn(page, done)).toEqual([]);
      await expect.poll(() => itemsOn(page, falcon)).toEqual([first, second]);
      await expect.poll(() => itemsOn(page, reading)).toEqual([third]);
    });

    test('edits a field on every pick, the offer clear of the bar, and one Undo puts both back', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'a phone draws one Panel at a time, so a pick across two Panels has no one screen to be made on');
      const { first, third } = await picksOnTwoPanels(page, isMobile);
      // Both rows take the priority, the selection is still held, and the
      // field now reads what both share.
      const high = (title: string) => itemRow(page, title).getByRole('img', { name: 'High priority' });
      await startSelecting(page, first, isMobile);
      await addToSelection(page, third, isMobile);

      // The offer an edit makes stays clear of the bar, and of the menu the
      // next edit is made from: a second field is set straight after the first,
      // while the offer is still up, and a click on a choice it covered would
      // fail here as intercepted.
      await chooseFromEdit(page, 'Status', 'In progress', isMobile);
      await expect(page.getByText('Status set to In progress on 2 items')).toBeVisible();
      const offer = page.getByRole('status').filter({ hasText: 'Status set to' }).locator(':scope > div');
      const bar = (await page.getByText('2 selected').locator('xpath=../..').boundingBox())!;
      const offered = (await offer.boundingBox())!;
      expect(offered.y + offered.height <= bar.y || bar.y + bar.height <= offered.y).toBe(true);
      await chooseFromEdit(page, 'Priority', 'High', isMobile);
      await expect(high(first)).toBeVisible();
      await expect(high(third)).toBeVisible();
      await expect(page.getByText('2 selected')).toBeVisible();
      await press(page.getByRole('button', { name: 'Edit ▾' }), isMobile);
      await expect(page.getByRole('menuitem', { name: /^Priority/ })).toContainText('High');
      await page.keyboard.press('Escape');

      // One Undo puts both back.
      await expect(page.getByText('Priority set to High on 2 items')).toBeVisible();
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect(high(first)).toHaveCount(0);
      await expect(high(third)).toHaveCount(0);
    });

    test('dismisses every pick after a question, and one Undo brings all three back', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws one Panel at a time, so a pick across two Panels has no one screen to be made on');
      const { falcon, reading, first, second, third } = await picksOnTwoPanels(page, isMobile);
      await startSelecting(page, first, isMobile);
      await addToSelection(page, second, isMobile);
      await addToSelection(page, third, isMobile);
      await expect(page.getByText('3 selected')).toBeVisible();

      // Dismiss is the last button on the bar, after Move to…, Edit ▾ and Clear, in one row.
      const buttons = page.getByRole('button', { name: /^(Move to…|Edit ▾|Clear|Dismiss)$/ });
      await expect(buttons).toHaveText(['Move to…', 'Edit ▾', 'Clear', 'Dismiss']);
      const boxes = await buttons.evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON()));
      for (const box of boxes) expect(Math.abs(box.y - boxes[0]!.y)).toBeLessThan(4);
      expect(boxes[3]!.x).toBeGreaterThan(boxes[2]!.x);

      // The question sends nothing: Cancel leaves all three on their Panels and picked.
      await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
      const question = page.getByRole('alertdialog');
      await expect(question).toContainText('Dismiss 3 items?');
      await question.getByRole('button', { name: 'Cancel' }).click();
      await expect(question).toHaveCount(0);
      await expect(page.getByText('3 selected')).toBeVisible();
      await expect.poll(() => itemsOn(page, falcon)).toEqual([first, second]);

      await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
      await question.getByRole('button', { name: 'Dismiss 3 items' }).click();
      await expect(question).toHaveCount(0);
      await expect.poll(() => itemsOn(page, falcon)).toEqual([]);
      await expect.poll(() => itemsOn(page, reading)).toEqual([]);
      await expect(page.getByText(/ selected$/)).toHaveCount(0);

      await expect(page.getByText('3 items dismissed')).toBeVisible();
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect.poll(() => itemsOn(page, falcon)).toEqual([first, second]);
      await expect.poll(() => itemsOn(page, reading)).toEqual([third]);
    });

    test('offers Dismiss on the Inbox’s bar, pinned to the foot of the screen on a phone', async ({ page, isMobile }) => {
      const inInbox = uniqueTitle('Left in the Inbox');
      const alongside = uniqueTitle('Also in the Inbox');
      await signedInWithInboxRows(page, isMobile, [inInbox, alongside]);
      await startSelecting(page, inInbox, isMobile);
      await addToSelection(page, alongside, isMobile);
      await expect(page.getByText('2 selected')).toBeVisible();
      const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true });
      await expect(dismiss).toBeVisible();
      await expect(dismiss).toBeInViewport();
      if (isMobile) {
        const bar = (await page.getByText('2 selected').locator('xpath=../..').boundingBox())!;
        const viewport = page.viewportSize()!;
        expect(bar.y + bar.height).toBeGreaterThan(viewport.height - 40);
      }
    });

    test('offers the same Edit from the Inbox’s bar', async ({ page, isMobile }) => {
      const inInbox = uniqueTitle('Left in the Inbox');
      const alongside = uniqueTitle('Also in the Inbox');
      await signedInWithInboxRows(page, isMobile, [inInbox, alongside]);
      await startSelecting(page, inInbox, isMobile);
      await addToSelection(page, alongside, isMobile);
      await chooseFromEdit(page, 'Priority', 'High', isMobile);
      await expect(itemRow(page, inInbox).getByRole('img', { name: 'High priority' })).toBeVisible();
    });
  });

  test.describe('a selection suspends what a row would otherwise do on its own', () => {
    // Desktop only: the case is a plain click on a mouse specifically - a
    // phone has no such click, a tap while selecting extends it instead,
    // already proved above.
    test('a plain click picks a row alone, replacing a selection, and a single pick keeps its own menu', async ({
      page,
      isMobile,
    }) => {
      // A plain click picks the row and opens nothing ("Pick a row with a
      // plain click, and keep a single pick's own actions", issue 1236); a
      // double-click still opens it.
      test.skip(isMobile, 'a plain click picking a row is a mouse-only gesture');

      const first = uniqueTitle('Reply to Bart');
      const second = uniqueTitle('Renew the domain');
      const third = uniqueTitle('Chase the purchase order');
      await signedInWithInboxRows(page, isMobile, [first, second, third]);

      await itemRow(page, first).click();
      await expect(itemRow(page, first)).toHaveClass(/row-picked/);
      await expect(inbox(page).getByText(/ selected$/)).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await addToSelection(page, second, isMobile);
      await expect(inbox(page).getByText('2 selected')).toBeVisible();

      await itemRow(page, third).click();
      await expect(itemRow(page, third)).toHaveClass(/row-picked/);
      await expect(itemRow(page, first)).not.toHaveClass(/row-picked/);
      await expect(itemRow(page, second)).not.toHaveClass(/row-picked/);
      await expect(inbox(page).getByText(/ selected$/)).toHaveCount(0);

      // Its own menu works on the one picked, and marks it done.
      await itemRow(page, third).getByRole('button', { name: 'Item actions' }).click();
      const status = page.getByRole('menuitem', { name: /^Status/ });
      await status.focus();
      await page.keyboard.press('ArrowRight');
      await page.getByRole('menuitemradio', { name: 'Done' }).click();
      await expect(inbox(page).getByText(third)).toHaveCount(0);

      await itemRow(page, second).dblclick();
      await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Title' })).toHaveValue(
        second,
      );
    });

    test('a picked row’s own menu does not open while several are picked', async ({
      page,
      isMobile,
    }) => {
      const title = uniqueTitle('Reply to Bart');
      const other = uniqueTitle('Renew the domain');
      await signedInWithInboxRows(page, isMobile, [title, other]);

      await startSelecting(page, title, isMobile);
      await addToSelection(page, other, isMobile);
      await expect(inbox(page).getByText('2 selected')).toBeVisible();

      const menu = itemRow(page, title).getByRole('button', { name: 'Item actions' });
      await expect(menu).toBeDisabled();
      // Pressed, not merely found disabled: a disabled button can still be
      // pressed in a browser, and what matters is that pressing it opens
      // nothing, not that the attribute is there (found in review - this
      // assertion passed even before the press was added, since nothing had
      // opened a menu for it to find). `force` because it is `aria-disabled`
      // rather than natively `disabled` - reachable on purpose, so Playwright's
      // own actionability check refuses the press unless told the control is
      // meant to be pressed anyway.
      if (isMobile) await menu.tap({ force: true });
      else await menu.click({ force: true });
      await expect(page.getByRole('menuitem', { name: /^Status/ })).toHaveCount(0);
    });
  });

  test.describe('picking rows moves none of them', () => {
    test('keeps every row’s title and ⋯ where they were, and shows no ✓, while two rows are picked', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'a touch pointer never draws the ✓, so a phone has no slot to lose');
      const { first, second, third } = await picksOnTwoPanels(page, isMobile);
      const titles = [first, second, third];
      const places = async () =>
        Promise.all(
          titles.map(async (title) => {
            const row = itemRow(page, title);
            const [title_, menu] = await Promise.all([
              row.getByText(title, { exact: true }).boundingBox(),
              row.getByRole('button', { name: 'Item actions' }).boundingBox(),
            ]);
            return { titleRight: title_!.x + title_!.width, menu: menu!.x };
          }),
        );
      const before = await places();

      await startSelecting(page, first, isMobile);
      await addToSelection(page, second, isMobile);
      await expect(page.getByText('2 selected')).toBeVisible();

      expect(await places()).toEqual(before);

      // Over an unpicked row the ✓ would show on hover; there is none to see.
      await itemRow(page, third).hover();
      await expect(itemRow(page, third).locator('button:visible[aria-label="Mark done"]')).toHaveCount(0);
      expect(await places()).toEqual(before);

      await page.keyboard.press('Escape');
      await expect(page.getByText('2 selected')).toHaveCount(0);
      expect(await places()).toEqual(before);
    });
  });
});
