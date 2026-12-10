import { randomUUID } from 'node:crypto';
import { type Locator, type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveToAPanel, giveToTheInbox, type ArrangedDashboard, type ArrangedPanel } from './support/arrange';
import { ADA, expect, fileOnto, inbox, itemRow, openDashboard, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: a whiteboard Panel at a desk is the live board, worked in place like a
 * board Panel ("Whiteboard Panel: on a Dashboard it is a still picture you
 * cannot pick, unpick or drop on like other Panels", issue 2031). What the pick
 * is, what a kept view holds and forgets, and which of Open, Fit in window and
 * the picture each width draws are F1 (apps/web/tests/unit/boardView.test.ts,
 * components/WhiteboardPanel.test.tsx, whiteboard/boardSelection.test.ts).
 * **What is only true in a browser** is the pointer: that a click, a drag, a
 * wheel and a double-click land on the board's cards and blank space as agreed,
 * which element a wheel moves, what the cursor is, and that the view really
 * comes back after a Dashboard switch and a reload.
 */

/** A row in a Panel's list, or in the column beside the opened board. */
const rowOf = (page: Page, title: string) => page.locator('[data-panel-cell] li[data-item-row]').filter({ hasText: title });
/** The board drawn in its Panel on the Dashboard. */
const inPanelOf = (page: Page, plan: ArrangedPanel) => page.locator(`[data-whiteboard-in-panel="${plan.id}"]`);
/** What a card draws, on whichever board is given. */
const cardOn = (board: Locator, title: string) => board.locator(`[data-card="${title}"]`);
/** Waits for the server's answer to one change the page sends. */
const answerTo = (page: Page, command: string) =>
  page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === `/v1/commands/${command}`);
/** Where a board's view is: React Flow's own transform on its viewport. */
const viewOf = (board: Locator) => board.locator('.react-flow__viewport').evaluate((viewport) => (viewport as HTMLElement).style.transform);
const pickedRows = (page: Page) => page.locator('[data-panel-cell] li[data-item-row].row-picked');
const dashboardScroll = (page: Page) => page.evaluate(() => document.querySelector('[data-drag-scroll="dashboard"]')!.scrollTop);
/** A point on blank board space: the pane's corner, clear of the cards which are fitted inside a margin. */
const BLANK = { x: 16, y: 6 };

/**
 * A Dashboard of the walk's own with a Panel of items holding these titles and a
 * whiteboard Panel *Plan* after it, the first two Items placed as cards side by
 * side, with the page opened on it and Plan in view.
 */
async function aDashboardWithPlan(page: Page, isMobile: boolean, titles: string[]): Promise<{ board: ArrangedDashboard; plan: ArrangedPanel; inPanel: Locator }> {
  const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
  await giveToAPanel(page, board.panels[0]!, titles);
  const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
  const [firstId, secondId] = board.panels[0]!.itemIds;
  await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: firstId, boxId: null, x: 0, y: 0 });
  await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: secondId, boxId: null, x: 300, y: 0 });
  await page.reload();
  await openDashboard(page, board.name, isMobile);
  const inPanel = inPanelOf(page, plan);
  await inPanel.scrollIntoViewIfNeeded();
  await expect(cardOn(inPanel, titles[1]!)).toBeVisible();
  return { board, plan, inPanel };
}

/** Drags with the left button from one point of the page to another, in steps so the board sees a drag. */
async function dragBetween(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, button: 'left' | 'right' = 'left') {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up({ button });
}

/** The corners of a rectangle just round every card given, clear of the cards and inside the board. */
async function roundAbout(cards: Locator[]) {
  const boxes = await Promise.all(cards.map(async (card) => (await card.boundingBox())!));
  return {
    from: { x: Math.min(...boxes.map((box) => box.x)) - 12, y: Math.min(...boxes.map((box) => box.y)) - 12 },
    to: { x: Math.max(...boxes.map((box) => box.x + box.width)) + 12, y: Math.max(...boxes.map((box) => box.y + box.height)) + 12 },
  };
}

test.describe('Whiteboard', () => {
  test.describe('at a desk a whiteboard Panel’s board is picked and unpicked like any Panel', () => {
    test('a click on a card picks its Item alone, Ctrl adds another, a click on blank space ends the pick and a row picked fills its card; the Panel offers no drawing tools until it is opened', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws the still picture, which is only to look at and open');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const { board, inPanel } = await aDashboardWithPlan(page, isMobile, [ferry, storm]);
      const empty = await giveAPanel(page, board, 'Empty', 'whiteboard');
      await page.reload();
      await inPanel.scrollIntoViewIfNeeded();

      await cardOn(inPanel, ferry).click();
      await expect(rowOf(page, ferry)).toHaveClass(/row-picked/);
      await expect(rowOf(page, storm)).not.toHaveClass(/row-picked/);
      await expect(cardOn(inPanel, ferry)).toHaveAttribute('data-picked');
      await expect(cardOn(inPanel, storm)).not.toHaveAttribute('data-picked');

      await cardOn(inPanel, storm).click({ modifiers: ['ControlOrMeta'] });
      await expect(pickedRows(page)).toHaveCount(2);
      await expect(page.getByText('2 selected')).toBeVisible();

      await inPanel.locator('.react-flow__pane').click({ position: BLANK });
      await expect(pickedRows(page)).toHaveCount(0);
      await expect(inPanel.locator('[data-picked]')).toHaveCount(0);

      await rowOf(page, storm).click();
      await expect(cardOn(inPanel, storm)).toHaveAttribute('data-picked');
      await expect(cardOn(inPanel, ferry)).not.toHaveAttribute('data-picked');

      // No drawing tools in the Panel, and an empty one says where to start; the opened board has the tools.
      const plan = page.getByRole('region', { name: 'Plan' });
      await expect(plan.getByRole('toolbar', { name: 'Whiteboard tools' })).toHaveCount(0);
      await expect(plan.getByRole('button', { name: 'Draw box' })).toHaveCount(0);
      await expect(page.getByRole('region', { name: empty.name }).getByText('Drag a row here to place it as a card. Open the board to draw a box.')).toBeVisible();
      await plan.getByRole('button', { name: 'Open Plan' }).click();
      await expect(page.getByRole('toolbar', { name: 'Whiteboard tools' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Draw box' })).toBeVisible();
    });
  });

  test.describe('on either board a left-drag on blank space draws a selection box that picks the cards it touches', () => {
    test('a box round both cards in the Panel picks both Items and leaves the board where it was; one round them on the opened board picks both again', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws the still picture, which is only to look at and open');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const { inPanel, plan } = await aDashboardWithPlan(page, isMobile, [ferry, storm]);

      const viewBefore = await viewOf(inPanel);
      const { from, to } = await roundAbout([cardOn(inPanel, ferry), cardOn(inPanel, storm)]);
      await dragBetween(page, from, to);
      await expect(pickedRows(page)).toHaveCount(2);
      await expect(cardOn(inPanel, ferry)).toHaveAttribute('data-picked');
      await expect(cardOn(inPanel, storm)).toHaveAttribute('data-picked');
      expect(await viewOf(inPanel)).toBe(viewBefore);

      // Ended with a click on blank space, then drawn again on the opened board.
      await inPanel.locator('.react-flow__pane').click({ position: BLANK });
      await expect(pickedRows(page)).toHaveCount(0);
      await page.getByRole('region', { name: plan.name }).getByRole('button', { name: 'Open Plan' }).click();
      const opened = page.locator('[data-whiteboard]');
      await expect(cardOn(opened, storm)).toBeVisible();
      const round = await roundAbout([cardOn(opened, ferry), cardOn(opened, storm)]);
      await dragBetween(page, round.from, round.to);
      await expect(pickedRows(page)).toHaveCount(2);
      await expect(page.getByText('2 selected')).toBeVisible();
    });
  });

  test.describe('a double-click on a card of a whiteboard Panel opens its Item, and one on blank space opens the full board keeping the pick', () => {
    test('a double-click on a card opens the Item’s form and not the board, and a double-click on blank board space opens the board', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a double-click needs a mouse');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const { inPanel } = await aDashboardWithPlan(page, isMobile, [ferry, storm]);

      await cardOn(inPanel, ferry).dblclick();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page).not.toHaveURL(/\/whiteboard\//);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // With a card picked, the double-click's first click ends the pick as any blank-space click does; opening puts it back.
      await cardOn(inPanel, ferry).click();
      await expect(rowOf(page, ferry)).toHaveClass(/row-picked/);
      await inPanel.locator('.react-flow__pane').dblclick({ position: BLANK });
      await expect(page).toHaveURL(/\/whiteboard\//);
      const opened = page.locator('[data-whiteboard]');
      await expect(cardOn(opened, ferry)).toHaveAttribute('data-picked');
      await expect(rowOf(page, ferry)).toHaveClass(/row-picked/);
      await expect(cardOn(opened, storm)).not.toHaveAttribute('data-picked');
    });
  });

  test.describe('cards change in place on a whiteboard Panel’s board, and a row dropped there from another Panel becomes a card', () => {
    test('a card dragged on the Panel’s board moves there and on the opened board while the Panel stays put, and a row dropped on blank space gets a card and stays on its list Panel', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone has no drag');
      await signIn(page, ADA, isMobile);
      const [ferry, storm, harbour] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene'), uniqueTitle('Harbour scene')];
      const { inPanel, plan } = await aDashboardWithPlan(page, isMobile, [ferry, storm, harbour]);
      const panel = page.getByRole('region', { name: plan.name });

      // Both cards start level; ferry is dragged down by hand and the Panel does not move with it.
      const [panelBefore, ferryBefore, stormBefore] = [(await panel.boundingBox())!, (await cardOn(inPanel, ferry).boundingBox())!, (await cardOn(inPanel, storm).boundingBox())!];
      expect(ferryBefore.y).toBeCloseTo(stormBefore.y, 0);
      const moved = answerTo(page, 'move_card');
      await dragBetween(page, { x: ferryBefore.x + ferryBefore.width / 2, y: ferryBefore.y + ferryBefore.height - 6 }, { x: ferryBefore.x + ferryBefore.width / 2, y: ferryBefore.y + ferryBefore.height + 24 });
      expect((await moved).status()).toBe(200);
      expect((await cardOn(inPanel, ferry).boundingBox())!.y).toBeGreaterThan(ferryBefore.y + 10);
      expect(await panel.boundingBox()).toEqual(panelBefore);

      // A row from the list Panel, let go on blank space, becomes a card there, and the row stays on its list.
      const area = (await inPanel.boundingBox())!;
      const placed = answerTo(page, 'add_item_to_panel');
      await rowOf(page, harbour).dragTo(inPanel, { targetPosition: { x: area.width * 0.15, y: area.height * 0.8 } });
      await page.getByRole('button', { name: 'Add it here as well' }).click();
      expect((await placed).status()).toBe(200);
      await expect(cardOn(inPanel, harbour)).toBeVisible();
      await expect(rowOf(page, harbour)).toBeVisible();

      // The opened board draws the same: the moved card lower than its neighbour, and the new one there.
      await panel.getByRole('button', { name: 'Open Plan' }).click();
      const opened = page.locator('[data-whiteboard]');
      await expect(cardOn(opened, harbour)).toBeVisible();
      expect((await cardOn(opened, ferry).boundingBox())!.y).toBeGreaterThan((await cardOn(opened, storm).boundingBox())!.y + 10);
    });
  });

  test.describe('only a right-drag, a middle-drag or a Space-drag pans a board, and a left-drag never does', () => {
    test('a right-drag pans the Panel’s board with no browser menu, a Space-drag pans it and picks nothing, and a left-drag on blank space moves nothing; the cursor is an arrow, an open hand with Space held and a closed hand while panning', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws the still picture, which is only to look at and open');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const { inPanel } = await aDashboardWithPlan(page, isMobile, [ferry, storm]);
      const pane = inPanel.locator('.react-flow__pane');
      const cursor = () => pane.evaluate((element) => getComputedStyle(element).cursor);
      await page.evaluate(() => {
        (window as unknown as { menuPrevented: boolean[] }).menuPrevented = [];
        window.addEventListener('contextmenu', (event) => (window as unknown as { menuPrevented: boolean[] }).menuPrevented.push(event.defaultPrevented));
      });
      // The Dashboard is still settling as it loads, which moves the board with the Panel: wait for it to rest.
      await expect(async () => {
        const [was, size] = [await viewOf(inPanel), await pane.boundingBox()];
        await page.waitForTimeout(300);
        expect([await viewOf(inPanel), await pane.boundingBox()]).toEqual([was, size]);
      }).toPass();
      const box = (await pane.boundingBox())!;
      // Clear of every edge, which a box dragged against would scroll, and right of the one row of cards the board fits to.
      const at = { x: box.x + box.width - 140, y: box.y + box.height / 2 };

      // A left-drag on blank space draws a box and moves nothing; the cursor is an arrow.
      expect(await cursor()).toBe('default');
      const start = await viewOf(inPanel);
      await dragBetween(page, at, { x: at.x + 60, y: at.y - 20 });
      expect(await viewOf(inPanel)).toBe(start);

      // A right-drag pans, with the hand closed while it does, and the browser's own menu is stopped.
      await page.mouse.move(at.x, at.y);
      await page.mouse.down({ button: 'right' });
      await page.mouse.move(at.x + 50, at.y - 30, { steps: 6 });
      expect(await cursor()).toBe('grabbing');
      await page.mouse.up({ button: 'right' });
      await expect.poll(() => viewOf(inPanel)).not.toBe(start);
      await expect.poll(() => page.evaluate(() => (window as unknown as { menuPrevented: boolean[] }).menuPrevented)).toEqual([true]);

      // Space held: an open hand, and a left-drag pans, picking nothing.
      const afterRight = await viewOf(inPanel);
      await page.keyboard.down('Space');
      await expect.poll(cursor).toBe('grab');
      // Below the cards, which the right-drag has moved up: a drag that starts on a card would move the card.
      const below = { x: at.x, y: box.y + box.height - 60 };
      await dragBetween(page, below, { x: below.x + 40, y: below.y - 20 });
      await page.keyboard.up('Space');
      await expect.poll(() => viewOf(inPanel)).not.toBe(afterRight);
      await expect(pickedRows(page)).toHaveCount(0);
      await expect.poll(cursor).toBe('default');
    });

    test('over the Panel’s board the plain wheel scrolls the Dashboard and leaves the board, and Ctrl+wheel zooms the board and leaves the Dashboard', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws the still picture, which is only to look at and open');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      await page.setViewportSize({ width: 1280, height: 440 });
      const { inPanel } = await aDashboardWithPlan(page, isMobile, [ferry, storm]);
      await page.evaluate(() => document.querySelector('[data-drag-scroll="dashboard"]')!.scrollTo(0, 0));
      await inPanel.scrollIntoViewIfNeeded();
      await page.evaluate(() => document.querySelector('[data-drag-scroll="dashboard"]')!.scrollBy(0, -40));
      const box = (await inPanel.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, Math.min(box.y + box.height / 2, 420));

      const [scrolledBefore, viewBefore] = [await dashboardScroll(page), await viewOf(inPanel)];
      await page.mouse.wheel(0, 120);
      await expect.poll(() => dashboardScroll(page)).not.toBe(scrolledBefore);
      expect(await viewOf(inPanel)).toBe(viewBefore);

      const scrolledNow = await dashboardScroll(page);
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, -200);
      await page.keyboard.up('Control');
      await expect.poll(() => viewOf(inPanel)).not.toBe(viewBefore);
      expect(await dashboardScroll(page)).toBe(scrolledNow);
    });
  });

  test.describe('the Panel’s board comes back where you left it in this browser, Fit in window shows the whole board, and the opened board fits the whole board', () => {
    test('a panned board is where it was left after a Dashboard switch and after a reload, Fit in window brings every card into view, and the opened board shows every card', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws the still picture, which is only to look at and open');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const { board, plan, inPanel } = await aDashboardWithPlan(page, isMobile, [ferry, storm]);
      const other = await giveADashboard(page, uniqueTitle('Elsewhere'), [uniqueTitle('Shelf')]);
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      await inPanel.scrollIntoViewIfNeeded();
      const everyCardIn = (frame: Locator) =>
        expect
          .poll(() =>
            frame.evaluate((root) => {
              const room = root.getBoundingClientRect();
              const cards = [...root.querySelectorAll('.react-flow__node-card')];
              return cards.length > 0 && cards.every((one) => {
                const at = one.getBoundingClientRect();
                return at.left >= room.left - 1 && at.right <= room.right + 1 && at.top >= room.top - 1 && at.bottom <= room.bottom + 1;
              });
            }),
          )
          .toBe(true);
      await everyCardIn(inPanel);
      // Fitting the first time is not the person leaving it anywhere.
      expect(await page.evaluate((id) => localStorage.getItem(`cockpit.board-view.${id}`), plan.id)).toBeNull();

      // Pan it a long way, and wait for the view to be kept.
      const box = (await inPanel.locator('.react-flow__pane').boundingBox())!;
      const from = { x: box.x + box.width / 2, y: box.y + box.height - 20 };
      await dragBetween(page, from, { x: from.x - 150, y: from.y - 60 }, 'right');
      const panned = await viewOf(inPanel);
      await expect.poll(() => page.evaluate((id) => localStorage.getItem(`cockpit.board-view.${id}`), plan.id)).not.toBeNull();

      await openDashboard(page, other.name, isMobile);
      await expect(inPanel).toHaveCount(0);
      await openDashboard(page, board.name, isMobile);
      await inPanel.scrollIntoViewIfNeeded();
      await expect.poll(() => viewOf(inPanel)).toBe(panned);
      await page.reload();
      await inPanel.scrollIntoViewIfNeeded();
      await expect.poll(() => viewOf(inPanel)).toBe(panned);

      // Fit in window shows the whole board again, and the opened board fits the whole board whatever the Panel's view was.
      await page.getByRole('button', { name: `Fit ${plan.name} in its Panel` }).click();
      await everyCardIn(inPanel);
      // Fitted, it is forgotten: a reload fits the whole board and keeps nothing.
      await expect.poll(() => page.evaluate((id) => localStorage.getItem(`cockpit.board-view.${id}`), plan.id)).toBeNull();
      await page.reload();
      await inPanel.scrollIntoViewIfNeeded();
      await everyCardIn(inPanel);
      expect(await page.evaluate((id) => localStorage.getItem(`cockpit.board-view.${id}`), plan.id)).toBeNull();
      await dragBetween(page, from, { x: from.x - 150, y: from.y - 60 }, 'right');
      await page.getByRole('region', { name: plan.name }).getByRole('button', { name: 'Open Plan' }).click();
      await everyCardIn(page.locator('[data-whiteboard]'));
    });
  });
  // "Whiteboard Panels: a drop on a whiteboard always adds a card where other Panels ask Move or Add" (issue 2282): which question a
  // drop asks, which key answers it and what Undo puts back are F1 (apps/web/tests/unit/dragKeys.test.ts, whiteboard/filingOnABoard.test.ts)
  // and what the store writes is the API's (apps/api/tests/integration/http/whiteboard.test.ts).
  test.describe('a drop on a whiteboard Panel files its Item as on any Panel', () => {
    test('a row dragged from a list Panel onto the live board with Shift held is moved: its card is drawn there, the row leaves the list, and Undo puts both back', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone has no drag');
      await signIn(page, ADA, isMobile);
      const [ferry, storm, harbour] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene'), uniqueTitle('Harbour scene')];
      const { inPanel } = await aDashboardWithPlan(page, isMobile, [ferry, storm, harbour]);
      const area = (await inPanel.boundingBox())!;

      // Shift answers the question: the row is moved, and nothing is asked. Held as it is let go, which is when the keys are read.
      const row = (await rowOf(page, harbour).boundingBox())!;
      const drop = { x: area.x + area.width * 0.15, y: area.y + area.height * 0.8 };
      const moved = answerTo(page, 'move_item_to_panel');
      await page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
      await page.mouse.down();
      await page.mouse.move(drop.x, drop.y, { steps: 12 });
      await page.keyboard.down('Shift');
      await page.mouse.move(drop.x + 2, drop.y, { steps: 2 });
      await page.mouse.up();
      await page.keyboard.up('Shift');
      expect((await moved).status()).toBe(200);
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(cardOn(inPanel, harbour)).toBeVisible();
      await expect(rowOf(page, harbour)).toHaveCount(0);

      // Filed by its card alone, it is not in the Inbox, and Undo puts the row back and takes the card off.
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect(rowOf(page, harbour)).toBeVisible();
      await expect(cardOn(inPanel, harbour)).toHaveCount(0);
    });

    test('a card dragged off the live board onto another Panel asks Move or Add, and Move takes the card off the board', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone has no drag');
      await signIn(page, ADA, isMobile);
      const [ferry, shelved] = [uniqueTitle('Ferry scene'), uniqueTitle('Shelved scene')];
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People'), uniqueTitle('Shelf')]);
      const shelf = board.panels[1]!;
      await giveToAPanel(page, shelf, [shelved]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      // An Item that lives on the board alone: its card is the only place it has.
      const itemId = randomUUID();
      await arrange(page, 'capture_item', { itemId, message: ferry });
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId, boxId: null, x: 0, y: 0 });
      await page.setViewportSize({ width: 1280, height: 1100 });
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      const inPanel = inPanelOf(page, plan);
      await inPanel.scrollIntoViewIfNeeded();
      await expect(cardOn(inPanel, ferry)).toBeVisible();

      const target = page.locator(`[data-panel-cell="${shelf.id}"]`);
      const from = (await cardOn(inPanel, ferry).boundingBox())!;
      const into = (await target.boundingBox())!;
      await dragBetween(page, { x: from.x + from.width / 2, y: from.y + from.height - 6 }, { x: into.x + into.width / 2, y: into.y + into.height - 20 });
      await expect(page.getByRole('alertdialog')).toContainText(`Move “${ferry}” to`);

      const moved = answerTo(page, 'move_item_to_panel');
      await page.getByRole('button', { name: 'Move it here' }).click();
      expect((await moved).status()).toBe(200);
      await expect(cardOn(inPanel, ferry)).toHaveCount(0);
      await expect(rowOf(page, ferry)).toBeVisible();

      // Undo puts the card back before it takes the Item off the Panel.
      await page.getByRole('button', { name: 'Undo' }).click();
      await expect(cardOn(inPanel, ferry)).toBeVisible();
      await expect(rowOf(page, ferry)).toHaveCount(0);
    });
  });
  // "Whiteboard Panels: File…, Capture and connected apps can't file onto a whiteboard" (issue 2283): what each picker lists is F1
  // (apps/web/tests/unit/components/FilingWindow.test.tsx), where the card goes is the shared rule's (packages/shared/tests/unit/domain/card-placement.test.ts)
  // and the store's (apps/api/tests/integration/http/whiteboard.test.ts). **Only a browser** shows the whole gesture reaching the live board.
  test.describe('File… offers a whiteboard, and the Item it files there is a card on the live board', () => {
    test('File… on an Inbox row onto Plan draws its card on Plan’s board, takes the row out of the Inbox, and the card is still there after a reload', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws the board as a still picture, with no live board to see the card on');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      const plan = await giveAPanel(page, board, uniqueTitle('Plan'), 'whiteboard');
      await giveToTheInbox(page, [ferry, storm]);
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      const inPanel = inPanelOf(page, plan);
      await inPanel.scrollIntoViewIfNeeded();
      await expect(inbox(page).getByText(ferry)).toBeVisible();

      for (const title of [ferry, storm]) {
        const filed = answerTo(page, 'move_item_to_panel');
        await fileOnto(page, title, plan.name, isMobile);
        expect((await filed).status()).toBe(200);
        await expect(cardOn(inPanel, title)).toBeVisible();
        await expect(inbox(page).getByText(title)).toHaveCount(0);
      }

      // The second is placed right of the first's column, under it: the cards share a left edge and the second is lower.
      const [first, second] = [(await cardOn(inPanel, ferry).boundingBox())!, (await cardOn(inPanel, storm).boundingBox())!];
      expect(Math.abs(first.x - second.x)).toBeLessThan(2);
      expect(second.y).toBeGreaterThan(first.y + first.height);

      await page.reload();
      await openDashboard(page, board.name, isMobile);
      await inPanelOf(page, plan).scrollIntoViewIfNeeded();
      await expect(cardOn(inPanelOf(page, plan), ferry)).toBeVisible();
      await expect(itemRow(page, ferry)).toHaveCount(0);
    });
  });
  // "Whiteboard Panels: splitting or merging an Item that lives only on a whiteboard sends its pieces to the Inbox" (issue 2284): what a
  // Split writes onto each board is L2 (apps/api/tests/integration/http/whiteboard.test.ts). **Only a browser** shows the card's own menu
  // reaching the Split window and the pieces drawn as cards on the live board, with nothing falling into the Inbox.
  test.describe('Split on a card whose Item lives on the whiteboard alone puts the pieces on that whiteboard', () => {
    test('Split… from the card’s menu draws each piece as a card on the live board, and none of them is in the Inbox', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws the board as a still picture, with no card to open a menu from');
      const [first, ferry, quote] = [uniqueTitle('Pay the rent'), uniqueTitle('Book the ferry'), uniqueTitle('Ask Sam')];
      await page.route('**/split-proposal', (route) =>
        route.fulfill({ json: { cards: [{ title: first, blockIds: ['b0'] }, { title: ferry, blockIds: ['b1'] }, { title: quote, blockIds: ['b2'] }] } }),
      );
      await signIn(page, ADA, isMobile);
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      const itemId = randomUUID();
      await arrange(page, 'capture_item', { itemId, message: `${first}\n\nBook the ferry to Texel.\n\nAsk Sam whether the quote is final.` });
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId, boxId: null, x: 0, y: 0 });
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      const inPanel = inPanelOf(page, plan);
      await inPanel.scrollIntoViewIfNeeded();
      // Until it is cleaned up its card is titled by the whole note.
      const original = inPanel.locator('[data-card]').filter({ hasText: first });
      await expect(original).toBeVisible();

      await original.hover();
      await original.getByRole('button', { name: /^Actions for / }).click();
      await page.getByRole('menuitem', { name: 'Children' }).click();
      await page.getByRole('menuitem', { name: 'Split…' }).click();
      const split = page.getByRole('dialog');
      await expect(split.getByRole('heading', { name: /^Split “/ })).toBeVisible();
      await expect(split.locator('[data-cut]')).toHaveCount(2);

      const made = answerTo(page, 'split_item');
      await split.getByRole('button', { name: 'Split off 2 Items' }).click();
      expect((await made).status()).toBe(200);

      for (const title of [ferry, quote]) await expect(cardOn(inPanel, title)).toBeVisible();
      await expect(inPanel.locator('[data-card]').filter({ hasText: first })).toBeVisible();
      await expect(inbox(page).getByText(ferry)).toHaveCount(0);
      await expect(inbox(page).getByText(quote)).toHaveCount(0);

      await page.reload();
      await openDashboard(page, board.name, isMobile);
      await inPanelOf(page, plan).scrollIntoViewIfNeeded();
      for (const title of [ferry, quote]) await expect(cardOn(inPanelOf(page, plan), title)).toBeVisible();
      await expect(inPanelOf(page, plan).locator('[data-card]')).toHaveCount(3);
    });
  });
});
