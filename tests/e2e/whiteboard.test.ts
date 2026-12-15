import { randomUUID } from 'node:crypto';
import { type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveAThumbnail, giveToAPanel, giveToTheInbox, type ArrangedDashboard, type ArrangedPanel } from './support/arrange';
import { ADA, expect, expectNoSidewaysScroll, openDashboard, pressInSubmenu, signIn, test, uniqueTitle, showPanel } from './support/app';

/**
 * F3: a whiteboard ("Brainstorming: give every Dashboard a whiteboard of its
 * own", issue 1829), a Panel drawn as its working board on its Dashboard and opened to
 * draw beside a column of the Dashboard's Panels ("Whiteboard Panels: the
 * whiteboard is a pane every Dashboard carries…", issue 1917, whose stored
 * rules are apps/api/tests/integration/http/whiteboard.test.ts and whose
 * opened page is apps/web/tests/unit/pages/WhiteboardPage.test.tsx), with links and free lines
 * ("Brainstorming: the whiteboard can't show how Items connect", issue 1831,
 * whose stored rules are apps/api/tests/integration/http/item-links.test.ts and
 * whose drawing is apps/web/tests/unit/whiteboard/links.test.ts). What each change stores, the Inbox rule
 * and what Undo restores are proved against a real store
 * (apps/api/tests/integration/http/board.test.ts); what a card draws, the
 * toolbar's words and what the undo bar says are F1
 * (apps/web/tests/unit/whiteboard/, apps/web/tests/unit/cardsPutBack.test.tsx).
 * **What is only true in a browser** is that a row really drags onto the board,
 * that a box and a line are drawn by dragging, that a card's dot drags into a
 * link, that the pointer gestures select, toggle and open as agreed, that a
 * wheel scrolls the Dashboard over a Panel's board and pans an opened board, that
 * the opened board's address survives a reload and Back, and how the board
 * fits a desk and a phone.
 *
 * **Every walk arranges its rows through the API** and drives only the board.
 */

/** Waits for the server's answer to one change the page sends. */
function answerTo(page: Page, command: string) {
  return page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === `/v1/commands/${command}`);
}

/**
 * A Dashboard of the walk's own with a Panel of items after the one it arrives
 * with holding these titles, and a whiteboard Panel *Plan* after it: the
 * Dashboard, with the Items' ids on `panels[0]`, and Plan.
 */
async function aDashboardWith(page: Page, titles: string[]): Promise<{ board: ArrangedDashboard; plan: ArrangedPanel }> {
  const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
  await giveToAPanel(page, board.panels[0]!, titles);
  const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
  return { board, plan };
}

/** The Items on the walk's Panel of items, in the order given. */
const itemsOf = (board: ArrangedDashboard) => board.panels[0]!.itemIds;

/** Plan opened at its own address, as a reload or a link lands on it. */
async function openPlan(page: Page, board: ArrangedDashboard, plan: ArrangedPanel): Promise<void> {
  const workspace = new URL(page.url()).pathname.split('/')[2];
  await page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
  await expect(page.locator('[data-whiteboard]')).toBeVisible();
}

/** This many Items captured in tens and filed on the Panel one after the other, below any it holds; their ids. */
async function giveToAPanelInBulk(page: Page, panel: ArrangedPanel, count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, () => randomUUID());
  for (let n = 0; n < count; n += 10) {
    await Promise.all(ids.slice(n, n + 10).map((itemId, k) => arrange(page, 'capture_item', { itemId, message: `Card ${n + k + 1}` })));
  }
  for (const itemId of ids) {
    panel.itemIds.push(itemId);
    await arrange(page, 'add_item_to_panel', { itemId, panelId: panel.id, order: [...panel.itemIds] });
  }
  return ids;
}

/** The opened board; the board in its Panel on the Dashboard is never it. */
const opened = (page: Page) => page.locator('[data-whiteboard]');
const card = (page: Page, title: string) => opened(page).locator('.react-flow__node').filter({ has: page.locator(`[data-card="${title}"]`) });
const isSelected = (page: Page, title: string) => card(page, title).evaluate((node) => node.classList.contains('selected'));
/** A card on the opened board itself, not one drawn inside a parent's unfolded card. */
const topCard = (page: Page, title: string) => opened(page).locator(`[data-card-id] > [data-card="${title}"]`);
/** A row in the column beside the opened board. */
const row = (page: Page, title: string) => page.locator('[data-panel-cell] li[data-item-row]').filter({ hasText: title });
/** The rows in the column beside the opened board that are picked, filled as a picked row is. */
const pickedRows = (page: Page) => page.locator('[data-panel-cell] li[data-item-row].row-picked');
/** The scroller the Dashboard and the opened board are drawn in, and the opened board's camera. */
const scrolled = (page: Page) =>
  page.evaluate(() => ({
    dashboard: document.querySelector('[data-drag-scroll="dashboard"]')!.scrollTop,
    column: document.querySelector('aside[aria-label^="Panels on"] [data-drag-scroll]')?.scrollTop ?? null,
    camera: (document.querySelector('[data-whiteboard] .react-flow__viewport') as HTMLElement | null)?.style.transform ?? null,
  }));

/** Drags a card by its title, in steps so the board sees a drag, and lets go at a point of the page. */
async function dragCardTo(page: Page, title: string, to: { x: number; y: number }) {
  const from = (await topCard(page, title).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height - 6);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}
const centre = (box: { x: number; y: number; width: number; height: number }) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

test.describe('Whiteboard', () => {
  test.describe('a whiteboard Panel is added and drawn as its board, opened to draw beside the Dashboard’s Panels, and only looked at on a phone', () => {
    test('adds Plan from + Panel and draws its board, opens it to drag a row on, draw a box, link two cards and draw a line, pans and scrolls apart, and keeps its address; on a phone a tap opens it to look at', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];

      if (isMobile) {
        const { board, plan } = await aDashboardWith(page, [ferry, storm]);
        await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: itemsOf(board)[0], boxId: null, x: 40, y: 40 });
        await page.reload();
        await openDashboard(page, board.name, isMobile);
        // A card on the Dashboard; open, a picture of the board, and no view icons or Panels | Whiteboard toggle.
        await showPanel(page, plan.name, isMobile);
        const picture = page.locator(`[data-whiteboard-picture="${plan.id}"]`);
        await picture.scrollIntoViewIfNeeded();
        await expect(picture.locator(`[data-card="${ferry}"]`)).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Whiteboard' })).toHaveCount(0);
        await picture.tap();
        await expect(card(page, ferry)).toBeVisible();
        // Only to look at: no tools, no column, nothing spilling sideways, and a tap opens the Item.
        await expect(page.getByRole('toolbar', { name: 'Whiteboard tools' })).toHaveCount(0);
        await expect(page.getByRole('complementary', { name: /^Panels on/ })).toHaveCount(0);
        await expectNoSidewaysScroll(page);
        await card(page, ferry).tap();
        await expect(page.getByRole('dialog')).toBeVisible();
        await page.goBack();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await page.getByRole('link', { name: 'Back', exact: true }).tap();
        await expect(page).not.toHaveURL(/\/whiteboard\//);
        return;
      }

      // Eight Panels of items beside the board, so the column has to scroll to its last.
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People'), ...Array.from({ length: 7 }, (_, n) => uniqueTitle(`Shelf ${n + 1}`))]);
      await giveToAPanel(page, board.panels[0]!, [ferry, storm]);
      for (const shelf of board.panels.slice(1)) await giveToAPanel(page, shelf, [uniqueTitle('Book'), uniqueTitle('Book')]);
      await page.reload();
      await openDashboard(page, board.name, isMobile);

      const added = answerTo(page, 'add_panel');
      await page.getByRole('button', { name: 'Add Panel' }).click();
      await page.getByRole('radio', { name: /Whiteboard/ }).check({ force: true });
      await page.getByLabel('Name of the new panel').fill('Plan');
      await page.getByRole('button', { name: 'Add' }).click();
      expect((await added).status()).toBe(200);
      const plan = page.getByRole('region', { name: 'Plan' });
      await expect(plan.getByText('Drag a row here to place it as a card. Open the board to draw a box.')).toBeVisible();

      await plan.getByRole('button', { name: 'Open Plan' }).click();
      await expect(page).toHaveURL(/\/whiteboard\//);
      const whiteboard = opened(page);
      await expect(whiteboard).toBeVisible();
      await expect(page.getByRole('link', { name: `Back to ${board.name}` })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Plan' })).toBeVisible();
      // The tools are in the bar above the board, in one row, and come onto the board in full screen, which covers the bar.
      expect((await page.getByRole('toolbar', { name: 'Whiteboard tools' }).boundingBox())!.height).toBeLessThan(48);
      await page.getByRole('button', { name: 'Full screen' }).click();
      await page.getByRole('button', { name: 'Draw box' }).click();
      await expect(page.getByRole('button', { name: 'Draw box' })).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: 'Select' }).click();
      await page.getByRole('button', { name: 'Exit full screen' }).click();

      const area = (await whiteboard.boundingBox())!;
      for (const [title, at] of [[storm, 0.3], [ferry, 0.7]] as const) {
        // A row from a Panel of items asks Move or Add as on any Panel; the Item stays where it is filed, so Add.
        const placed = answerTo(page, 'add_item_to_panel');
        await row(page, title).dragTo(whiteboard, { targetPosition: { x: area.width * at, y: area.height / 3 } });
        await page.getByRole('button', { name: 'Add it here as well' }).click();
        expect((await placed).status()).toBe(200);
        await expect(card(page, title)).toBeVisible();
      }
      // A selected card picks its row in the column.
      await card(page, ferry).click();
      await expect(pickedRows(page)).toHaveCount(1);

      const drawn = answerTo(page, 'draw_box');
      await page.getByRole('button', { name: 'Draw box' }).click();
      await page.mouse.move(area.x + 40, area.y + area.height / 2);
      await page.mouse.down();
      await page.mouse.move(area.x + 260, area.y + area.height / 2 + 160, { steps: 6 });
      await page.mouse.up();
      await page.keyboard.type('Places');
      await page.keyboard.press('Enter');
      expect((await drawn).status()).toBe(200);

      // A dot on the side of a card, shown on hover, dragged to another card links the two ("Brainstorming: the whiteboard can't show how Items connect", issue 1831).
      await topCard(page, ferry).hover();
      const dot = (await card(page, ferry).locator('.board-dot.react-flow__handle-top').boundingBox())!;
      await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
      await page.mouse.down();
      const onStorm = centre((await topCard(page, storm).boundingBox())!);
      await page.mouse.move(onStorm.x, onStorm.y, { steps: 10 });
      const linked = answerTo(page, 'link_items');
      await page.mouse.up();
      expect((await linked).status()).toBe(200);
      await expect(whiteboard.locator('.react-flow__edge')).toHaveCount(1);

      const line = answerTo(page, 'draw_line');
      await page.getByRole('button', { name: 'Draw line' }).click();
      await page.mouse.move(area.x + area.width - 300, area.y + area.height - 80);
      await page.mouse.down();
      await page.mouse.move(area.x + area.width - 60, area.y + area.height - 120, { steps: 6 });
      await page.mouse.up();
      expect((await line).status()).toBe(200);
      const labelled = answerTo(page, 'set_line_label');
      await page.getByRole('textbox', { name: 'Label this line' }).fill('Act two');
      await page.keyboard.press('Enter');
      expect((await labelled).status()).toBe(200);

      // A wheel over the board pans it and moves nothing else; one over the column scrolls the column alone, to its last Panel.
      const before = await scrolled(page);
      await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
      await page.mouse.wheel(0, 200);
      await expect.poll(async () => (await scrolled(page)).camera).not.toBe(before.camera);
      expect(await scrolled(page)).toMatchObject({ dashboard: before.dashboard, column: before.column });
      const column = page.getByRole('complementary', { name: `Panels on ${board.name}` });
      const columnAt = centre((await column.boundingBox())!);
      const panned = await scrolled(page);
      await page.mouse.move(columnAt.x, columnAt.y);
      for (let n = 0; n < 12; n += 1) await page.mouse.wheel(0, 400);
      await expect.poll(async () => (await scrolled(page)).column).toBeGreaterThan(0);
      expect(await scrolled(page)).toMatchObject({ dashboard: panned.dashboard, camera: panned.camera });
      await expect(column.getByRole('heading', { name: board.panels.at(-1)!.name, exact: true })).toBeInViewport();

      // Its own address: a reload lands on it, Close and Back leave it, and Back returns to it.
      await page.reload();
      await expect(card(page, ferry)).toBeVisible();
      await expect(page.locator('[data-box="Places"]')).toBeVisible();
      await expect(whiteboard.locator('.react-flow__edge')).toHaveCount(1);
      await expect(whiteboard.locator('[data-line-label="Act two"]')).toBeVisible();
      await page.getByRole('link', { name: 'Close' }).click();
      await expect(page).not.toHaveURL(/\/whiteboard\//);
      await page.goBack();
      await expect(card(page, ferry)).toBeVisible();
      await page.goBack();
      await expect(page).not.toHaveURL(/\/whiteboard\//);

      // On the Dashboard, the board in its Panel: a wheel over it scrolls the Dashboard and leaves the board where it is.
      const inPanel = page.locator('[data-whiteboard-in-panel]');
      await expect(inPanel.locator(`[data-card="${ferry}"]`)).toBeVisible();
      await page.setViewportSize({ width: 1280, height: 560 });
      await inPanel.scrollIntoViewIfNeeded();
      await page.evaluate(() => document.querySelector('[data-drag-scroll="dashboard"]')!.scrollTo(0, 0));
      const at = centre((await inPanel.boundingBox())!);
      const cameraInPanel = () => inPanel.locator('.react-flow__viewport').evaluate((viewport) => (viewport as HTMLElement).style.transform);
      const cameraBefore = await cameraInPanel();
      await page.mouse.move(at.x, Math.min(at.y, 540));
      await page.mouse.wheel(0, 200);
      await expect.poll(async () => (await scrolled(page)).dashboard).toBeGreaterThan(0);
      expect(await cameraInPanel()).toBe(cameraBefore);
      // A double-click on its blank space opens it.
      await inPanel.locator('.react-flow__pane').dblclick({ position: { x: 6, y: 6 } });
      await expect(card(page, ferry)).toBeVisible();
    });

    test('scales a board of 100 cards and a free line far past them to show every one in its picture', async ({ page, isMobile }) => {
      test.skip(isMobile, 'the picture fits the same way at either width; the phone’s tap is walked above');
      await signIn(page, ADA, isMobile);
      const { board, plan } = await aDashboardWith(page, []);
      const items = await giveToAPanelInBulk(page, board.panels[0]!, 100);
      for (let n = 0; n < items.length; n += 10) {
        await Promise.all(
          items.slice(n, n + 10).map((itemId, k) =>
            arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId, boxId: null, x: ((n + k) % 10) * 260, y: Math.floor((n + k) / 10) * 120 }),
          ),
        );
      }
      await arrange(page, 'draw_line', { lineId: randomUUID(), panelId: plan.id, x1: 4000, y1: 2000, x2: 4400, y2: 2200, label: 'Far out' });
      // In a window narrower than the Inbox breakpoint the Panel draws the still picture, which a desk's live board replaces.
      await page.setViewportSize({ width: 700, height: 900 });
      await page.reload();
      // Below the line the shell is a phone's, so the Dashboard is opened from its sheet.
      await openDashboard(page, board.name, true);
      await showPanel(page, plan.name, true);
      const picture = page.locator(`[data-whiteboard-picture="${plan.id}"]`);
      await picture.scrollIntoViewIfNeeded();
      await expect(picture.locator('.react-flow__node-card')).toHaveCount(100);
      await expect
        .poll(() =>
          picture.evaluate((frame) => {
            const room = frame.getBoundingClientRect();
            return [...frame.querySelectorAll('.react-flow__node-card')].filter((one) => {
              const at = one.getBoundingClientRect();
              return at.left < room.left - 1 || at.right > room.right + 1 || at.top < room.top - 1 || at.bottom > room.bottom + 1;
            }).length;
          }),
        )
        .toBe(0);
      await expect
        .poll(() =>
          picture.evaluate((frame) => {
            const room = frame.getBoundingClientRect();
            const at = frame.querySelector('[data-free-line="Far out"]')!.getBoundingClientRect();
            return at.width > 0 && at.left >= room.left - 1 && at.right <= room.right + 1 && at.top >= room.top - 1 && at.bottom <= room.bottom + 1;
          }),
        )
        .toBe(true);
    });
  });

  test.describe('clicks select, toggle or open as agreed, a modifier never opens, a click on a selected title renames, and rows picked beside the board are kept by a pan and dropped by a click on its open space', () => {
    test('a click selects, Shift-click adds, a double-click opens, a row clicked in the column selects its card, a second click on its title or F2 renames it, and two picked rows are kept by a pan, a click on a card or a Shift-drag rectangle picks that card’s Item alone, and a plain click on open space drops it', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at, and its tap is walked above');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const { board, plan } = await aDashboardWith(page, [ferry, storm]);
      const [ferryId, stormId] = itemsOf(board);
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: ferryId, boxId: null, x: 0, y: 0 });
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: stormId, boxId: null, x: 300, y: 0 });
      await openPlan(page, board, plan);
      await expect(card(page, storm)).toBeVisible();

      await card(page, ferry).click();
      await card(page, storm).click();
      expect([await isSelected(page, ferry), await isSelected(page, storm)]).toEqual([false, true]);
      await card(page, ferry).click({ modifiers: ['Shift'] });
      expect([await isSelected(page, ferry), await isSelected(page, storm)]).toEqual([true, true]);
      await expect(pickedRows(page)).toHaveCount(2);

      await card(page, ferry).dblclick({ modifiers: ['Shift'] });
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await card(page, ferry).dblclick();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await row(page, storm).click();
      await expect.poll(() => isSelected(page, storm)).toBe(true);
      await expect.poll(() => isSelected(page, ferry)).toBe(false);

      // Rename in place: the second click on the title of what is selected, a card's after the double-click has had its chance.
      await card(page, ferry).click();
      await expect.poll(() => isSelected(page, ferry)).toBe(true);
      // Two clicks on one card inside the board's double-click window open it, so the second waits it out, as a hand does.
      await page.waitForTimeout(450);
      const retitled = answerTo(page, 'set_title');
      await topCard(page, ferry).getByText(ferry).click();
      const crossing = uniqueTitle('Ferry crossing');
      await page.getByRole('textbox', { name: 'Title' }).fill(crossing);
      await page.keyboard.press('Enter');
      expect((await retitled).status()).toBe(200);
      await expect(topCard(page, crossing)).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // F2 on a selected box, and Escape leaves the name as it was.
      await arrange(page, 'draw_box', { boxId: randomUUID(), panelId: plan.id, parentBoxId: null, label: 'Places', colour: null, x: 0, y: 200, w: 400, h: 200 });
      await page.reload();
      await page.locator('[data-box="Places"]').getByText('Places').click();
      await page.keyboard.press('F2');
      await page.getByRole('textbox', { name: 'Name this box' }).fill('Dropped');
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-box="Places"]')).toBeVisible();
      await page.keyboard.press('F2');
      const renamed = answerTo(page, 'rename_box');
      await page.getByRole('textbox', { name: 'Name this box' }).fill('Harbour');
      await page.keyboard.press('Enter');
      expect((await renamed).status()).toBe(200);
      await expect(page.locator('[data-box="Harbour"]')).toBeVisible();

      // Rows picked in the column beside the board: a right-drag pan keeps them; a card or a rectangle selects its Item as the pick; a plain click on its open space drops it.
      await page.reload();
      await expect(card(page, storm)).toBeVisible();
      await row(page, crossing).click({ modifiers: ['ControlOrMeta'] });
      await row(page, storm).click({ modifiers: ['ControlOrMeta'] });
      await expect(page.getByText('2 selected')).toBeVisible();
      const area = (await opened(page).boundingBox())!;
      const from = { x: area.x + area.width - 150, y: area.y + area.height / 2 };
      const cameraBefore = (await scrolled(page)).camera;
      await page.mouse.move(from.x, from.y);
      await page.mouse.down({ button: 'right' });
      await page.mouse.move(from.x - 60, from.y + 40, { steps: 10 });
      await page.mouse.up({ button: 'right' });
      // The camera moved, and any click the browser fires after the drag did not drop the rows.
      await expect.poll(async () => (await scrolled(page)).camera).not.toBe(cameraBefore);
      await expect(page.getByText('2 selected')).toBeVisible();
      // A Shift-drag rectangle round the Storm card selects it, so its Item alone is picked, and the click that ends the drag does not drop it.
      const stormAt = (await card(page, storm).boundingBox())!;
      await page.keyboard.down('Shift');
      await page.mouse.move(stormAt.x - 30, stormAt.y - 30);
      await page.mouse.down();
      await page.mouse.move(stormAt.x + stormAt.width + 30, stormAt.y + stormAt.height + 30, { steps: 10 });
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await expect(row(page, storm)).toHaveClass(/row-picked/);
      await expect(row(page, crossing)).not.toHaveClass(/row-picked/);
      await expect(page.getByText(/ selected$/)).toHaveCount(0);
      // A click on a card picks its Item alone, as a click on a row does.
      await card(page, crossing).click();
      await expect(row(page, crossing)).toHaveClass(/row-picked/);
      await expect(row(page, storm)).not.toHaveClass(/row-picked/);
      await page.mouse.click(area.x + area.width - 40, area.y + 120);
      await expect(row(page, crossing)).not.toHaveClass(/row-picked/);
    });
  });

  test.describe('a card dragged on the board lands where it is let go, and one let go on a card asks Child of or Merge into', () => {
    test('moves a card into a box and back out without filing it, then makes one a child of a card and merges a row into it', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      await signIn(page, ADA, isMobile);
      const [chapter, storm, ferry, waves] = [uniqueTitle('Chapter 3'), uniqueTitle('Storm scene'), uniqueTitle('Ferry scene'), uniqueTitle('Waves')];
      const { board, plan } = await aDashboardWith(page, [chapter, storm, ferry, waves]);
      const [chapterId, stormId, ferryId] = itemsOf(board);
      await arrange(page, 'draw_box', { boxId: randomUUID(), panelId: plan.id, parentBoxId: null, label: 'Act one', colour: null, x: 0, y: 260, w: 560, h: 260 });
      for (const [itemId, x, y] of [[chapterId, 0, 0], [stormId, 300, 0], [ferryId, 600, 0]] as const) {
        await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId, boxId: null, x, y });
      }
      await openPlan(page, board, plan);
      await expect(topCard(page, ferry)).toBeVisible();

      // Into the box, then out onto open space; the Panel's rows never change.
      const box = page.locator('[data-box="Act one"]');
      const into = answerTo(page, 'move_card');
      await dragCardTo(page, storm, centre((await box.boundingBox())!));
      expect((await into).status()).toBe(200);
      await page.reload();
      await expect(topCard(page, storm)).toBeVisible();
      const inside = (await box.boundingBox())!;
      const stormAt = (await topCard(page, storm).boundingBox())!;
      expect(stormAt.y).toBeGreaterThan(inside.y);
      expect(stormAt.y + stormAt.height).toBeLessThan(inside.y + inside.height + 1);
      const out = answerTo(page, 'move_card');
      await dragCardTo(page, storm, { x: stormAt.x + stormAt.width / 2, y: inside.y - 60 });
      expect((await out).status()).toBe(200);
      await expect(row(page, storm)).toBeVisible();

      // Let go on a card: asked, and nothing moves until it is answered.
      const chapterAt = (await topCard(page, chapter).boundingBox())!;
      await dragCardTo(page, ferry, centre(chapterAt));
      const question = page.getByRole('menu', { name: 'Dropped on an Item' });
      await expect(question.getByRole('menuitem')).toHaveText([`Child of ${chapter}`, `Merge into ${chapter}`]);
      const added = answerTo(page, 'put_inside');
      await question.getByRole('menuitem', { name: `Child of ${chapter}` }).click();
      expect((await added).status()).toBe(200);
      const whiteboard = opened(page);
      const panels = page.locator('[data-panel-cell]');
      await expect(whiteboard.getByRole('list', { name: `Inside ${chapter}` }).getByText(ferry)).toBeVisible();
      await expect(topCard(page, ferry)).toHaveCount(0);
      // Moved, as Child of an Item moves it ("Panels: Items put inside a parent stay where they were", issue 1876): the column shows it once, inside Chapter.
      const onlyInside = async (title: string) => {
        await expect(panels.locator('[data-child-rows]').getByText(title, { exact: true })).toBeVisible();
        await expect(panels.getByText(title, { exact: true })).toHaveCount(1);
      };
      await onlyInside(ferry);

      // A row from the column let go on a card is asked the same; one whose Item has a card of its own loses it when put inside.
      await row(page, storm).dragTo(topCard(page, chapter));
      await page.getByRole('menuitem', { name: `Child of ${chapter}` }).click();
      await expect(whiteboard.getByRole('list', { name: `Inside ${chapter}` }).getByText(storm)).toBeVisible();
      await expect(topCard(page, storm)).toHaveCount(0);
      await onlyInside(storm);

      // Merge into adds the dropped row's words to the card's Item, which keeps its title: the row is gone, and Undo brings it back.
      await row(page, waves).dragTo(topCard(page, chapter));
      const merged = answerTo(page, 'merge_items');
      await page.getByRole('menuitem', { name: `Merge into ${chapter}` }).click();
      expect((await merged).status()).toBe(200);
      // What the board then draws for the merged Item is "Merge: an Item merged into another shows nothing…" (issue 2090).
      await expect(row(page, waves)).toHaveCount(0);
      const unmerged = answerTo(page, 'unmerge_items');
      await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
      expect((await unmerged).status()).toBe(200);
      await expect(row(page, waves)).toBeVisible();
    });
  });
  test.describe('taking a card off removes only the card, and a whiteboard deleted elsewhere closes where it is open', () => {
    test('comes off from its menu and Undo puts it back, with the Item still on its Panel; Plan deleted from another tab takes this one back to the Dashboard', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      await signIn(page, ADA, isMobile);
      const ferry = uniqueTitle('Ferry scene');
      const { board, plan } = await aDashboardWith(page, [ferry]);
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: itemsOf(board)[0], boxId: null, x: 40, y: 40 });
      await openPlan(page, board, plan);
      await expect(topCard(page, ferry)).toBeVisible();

      await topCard(page, ferry).hover();
      await page.getByRole('button', { name: `Actions for ${ferry}` }).click();
      const off = answerTo(page, 'take_card_off');
      await pressInSubmenu(page, /^Place/, 'Remove from this panel', isMobile);
      expect((await off).status()).toBe(200);
      await expect(topCard(page, ferry)).toHaveCount(0);
      await expect(row(page, ferry)).toBeVisible();

      const back = answerTo(page, 'put_cards_back');
      await page.getByRole('button', { name: 'Undo' }).click();
      expect((await back).status()).toBe(200);
      await page.reload();
      await expect(topCard(page, ferry)).toBeVisible();

      // Another tab deletes Plan: this one hears of it, reads, and is back on the Dashboard.
      await arrange(page, 'delete_panel', { panelId: plan.id });
      await expect(page).not.toHaveURL(/\/whiteboard\//);
      await expect(page.getByRole('region', { name: board.panels[0]!.name })).toBeVisible();
    });
  });

  // "Whiteboard card menu: Move to…, Also show on… and Add a child item…" (issue 2324): the menu's entries and what each sends are
  // F1 (apps/web/tests/unit/components/ItemList.test.tsx, apps/web/tests/unit/cardsPutBack.test.tsx); only a drawn board has a card to press.
  test.describe('a card’s menu moves its Item to another Panel, and Undo puts the card back where it stood', () => {
    test('Move to… from a right-clicked card takes the card off and shows the row on the Panel, and Undo puts the same card back at its place, with Add a child item… in Children ▸', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      await signIn(page, ADA, isMobile);
      const storm = uniqueTitle('Storm scene');
      const { board, plan } = await aDashboardWith(page, []);
      const [stormId] = await giveToTheInbox(page, [storm]);
      // Its card is the Item's only place: it is on no Panel's rows.
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: stormId, boxId: null, x: 120, y: 80 });
      await openPlan(page, board, plan);
      await expect(topCard(page, storm)).toBeVisible();
      const before = (await topCard(page, storm).boundingBox())!;

      await topCard(page, storm).click({ button: 'right' });
      await page.getByRole('menuitem', { name: /^Children/ }).click();
      await expect(page.getByRole('menuitem', { name: 'Add a child item…' })).toBeVisible();
      await page.keyboard.press('ArrowLeft');
      const moved = answerTo(page, 'move_item_to_panel');
      await pressInSubmenu(page, /^Place/, 'Move to…', isMobile);
      await page.getByRole('dialog').getByRole('button', { name: board.panels[0]!.name }).click();
      expect((await moved).status()).toBe(200);
      await expect(topCard(page, storm)).toHaveCount(0);
      await expect(row(page, storm)).toBeVisible();

      const back = answerTo(page, 'put_cards_back');
      await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
      expect((await back).status()).toBe(200);
      await expect(topCard(page, storm)).toBeVisible();
      await expect(row(page, storm)).toHaveCount(0);
      const after = (await topCard(page, storm).boundingBox())!;
      expect(Math.abs(after.x - before.x) + Math.abs(after.y - before.y)).toBeLessThan(2);
    });
  });

  test.describe('a card of an Item with a thumbnail draws it at its left, as part of the card', () => {
    /**
     * "Whiteboard: cards stay text only even when an Item has a thumbnail"
     * (issue 1864). What a card draws is
     * apps/web/tests/unit/whiteboard/BoardCard.test.tsx; **only a browser** lays
     * it out: 56 px wider and no taller, loaded from the small copy, a click on
     * the picture selecting its card, and the phone's view-only board showing it.
     */
    test('is 56 px wider and as tall as a card without one, loads the small copy, and a click on the picture selects the card and opens no image; a phone’s board shows it too', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const [anna, storm] = [uniqueTitle('Anna'), uniqueTitle('Storm scene')];
      const { board, plan } = await aDashboardWith(page, [anna, storm]);
      const attachmentId = await giveAThumbnail(page, itemsOf(board)[0]!);
      for (const [n, itemId] of itemsOf(board).entries()) {
        // A card with a *Next:* line, as a card in use has, is already taller than the picture.
        await arrange(page, 'set_next_action', { itemId, nextAction: 'Ring the harbour' });
        await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId, boxId: null, x: 40 + n * 320, y: 40 });
      }
      const copyAsked = page.waitForResponse((response) => new URL(response.url()).pathname === `/v1/attachments/${attachmentId}/thumbnail`);
      await openPlan(page, board, plan);
      expect((await copyAsked).status()).toBe(200);

      const picture = topCard(page, anna).locator('img[data-thumbnail]');
      await expect(picture).toBeVisible();
      expect(await picture.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1);
      await expect(topCard(page, storm).locator('img')).toHaveCount(0);
      if (isMobile) return;

      const [withPicture, without] = [(await topCard(page, anna).boundingBox())!, (await topCard(page, storm).boundingBox())!];
      // The board is zoomed to fit, so the 56 px is read as a share of the plain card's 220.
      expect((withPicture.width - without.width) / without.width).toBeCloseTo(56 / 220, 2);
      expect(withPicture.height).toBeCloseTo(without.height, 0);
      const square = (await picture.boundingBox())!;
      expect(square.width).toBeCloseTo(square.height, 0);
      expect(square.width / without.width).toBeCloseTo(48 / 220, 2);
      expect(square.x - withPicture.x).toBeLessThan(withPicture.width / 10);

      const popups: unknown[] = [];
      page.on('popup', (popup) => popups.push(popup));
      await picture.click();
      await expect.poll(() => isSelected(page, anna)).toBe(true);
      expect(await isSelected(page, storm)).toBe(false);
      expect(popups).toEqual([]);
    });
  });
});
