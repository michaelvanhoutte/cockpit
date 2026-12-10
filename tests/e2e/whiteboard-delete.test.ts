import { randomUUID } from 'node:crypto';
import { type Locator, type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveToAPanel, giveToTheInbox } from './support/arrange';
import { ADA, expect, inbox, openDashboard, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: Delete removes everything selected on a whiteboard at once ("Whiteboard:
 * Delete does nothing on several selected cards, boxes and lines…", issue
 * 2058). What each thing's removal and Undo store is
 * apps/api/tests/integration/http/whiteboard-delete.test.ts; the key's guard,
 * the change it builds and the line the bar says are F1
 * (apps/web/tests/unit/whiteboard/boardDelete.test.ts). **What is only true in
 * a browser** is that the key reaches a board with the keyboard on it after a
 * rectangle or a click, that a name being typed keeps it, and the bar's Undo.
 */

const opened = (page: Page) => page.locator('[data-whiteboard]');
const cardOn = (board: Locator, title: string) => board.locator('.react-flow__node-card').filter({ has: board.page().locator(`[data-card="${title}"]`) });
const arrowOn = (board: Locator, linkId: string) => board.locator(`.react-flow__edge[data-id="${linkId}"]`);
const freeLineOn = (board: Locator, label: string) => board.locator(`[data-free-line="${label}"]`);
const boxOn = (board: Locator, name: string) => board.locator('.react-flow__node-box').filter({ hasText: name });
const row = (page: Page, title: string) => page.locator('[data-panel-cell] li[data-item-row]').filter({ hasText: title });
const answerTo = (page: Page, command: string) =>
  page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === `/v1/commands/${command}`);

/** A rectangle dragged from the board's top left corner to just above its foot, taking in everything drawn on it. */
async function dragOverEverything(board: Locator) {
  const area = (await board.boundingBox())!;
  const page = board.page();
  await page.mouse.move(area.x + 6, area.y + 6);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width - 8, area.y + area.height - 90, { steps: 10 });
  await page.mouse.up();
}

test.describe('Whiteboard', () => {
  test.describe('Delete removes everything selected on the board at once, with one Undo, and not what is being typed', () => {
    test('on the opened board a rectangle over cards, a box and arrow and a line, then Delete, removes all of it and Undo brings all of it back; Delete typed into a box name removes nothing', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      await signIn(page, ADA, isMobile);
      const [ferry, storm, harbour] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene'), uniqueTitle('Harbour scene')];
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      await giveToAPanel(page, board.panels[0]!, [ferry, storm, harbour]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      const [ferryId, stormId, harbourId] = board.panels[0]!.itemIds;
      const workspace = new URL(page.url()).pathname.split('/')[2];
      const [linkId, boxId] = [randomUUID(), randomUUID()];
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: ferryId, boxId: null, x: 0, y: 0 });
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: stormId, boxId: null, x: 380, y: 0 });
      await arrange(page, 'draw_box', { boxId, panelId: plan.id, parentBoxId: null, label: 'Places', colour: null, x: 0, y: 220, w: 520, h: 220 });
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: harbourId, boxId, x: 20, y: 60 });
      await arrange(page, 'link_items', { linkId, fromItemId: ferryId, toItemId: stormId, kindId: `${workspace}:leads-to` });
      await arrange(page, 'draw_line', { lineId: randomUUID(), panelId: plan.id, x1: 0, y1: 140, x2: 340, y2: 140, label: 'Act two' });
      await page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
      const on = opened(page);
      await expect(cardOn(on, harbour)).toBeVisible();
      await expect(arrowOn(on, linkId)).toBeAttached();
      await expect(freeLineOn(on, 'Act two')).toBeAttached();

      // Delete typed into a box's name edits the name and removes nothing, though the box is selected.
      await boxOn(on, 'Places').click({ position: { x: 300, y: 12 } });
      await page.keyboard.press('F2');
      const name = on.getByRole('textbox').first();
      await expect(name).toBeFocused();
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Delete');
      await expect(name).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(cardOn(on, harbour)).toBeVisible();
      await expect(boxOn(on, 'Places')).toBeVisible();

      // A rectangle over all of it, then Delete: everything goes at once, and the Items stay in the column.
      await dragOverEverything(on);
      const removed = answerTo(page, 'remove_from_board');
      await page.keyboard.press('Delete');
      for (const title of [ferry, storm, harbour]) await expect(cardOn(on, title)).toHaveCount(0);
      await expect(boxOn(on, 'Places')).toHaveCount(0);
      await expect(arrowOn(on, linkId)).toHaveCount(0);
      await expect(freeLineOn(on, 'Act two')).toHaveCount(0);
      expect((await removed).status()).toBe(200);
      await expect(page.getByRole('status')).toContainText('1 box deleted, 3 cards taken off, 2 lines removed');
      await expect(row(page, ferry)).toBeVisible();

      // One Undo brings all of it back, a card inside its box.
      const restored = answerTo(page, 'restore_to_board');
      await page.getByRole('button', { name: 'Undo' }).click();
      for (const title of [ferry, storm, harbour]) await expect(cardOn(on, title)).toBeVisible();
      await expect(boxOn(on, 'Places')).toBeVisible();
      const [inBox, around] = [(await cardOn(on, harbour).boundingBox())!, (await boxOn(on, 'Places').boundingBox())!];
      expect(inBox.x).toBeGreaterThanOrEqual(around.x);
      expect(inBox.y + inBox.height).toBeLessThanOrEqual(around.y + around.height);
      await expect(arrowOn(on, linkId)).toBeAttached();
      await expect(freeLineOn(on, 'Act two')).toBeAttached();
      expect((await restored).status()).toBe(200);
    });

    test('on the whiteboard Panel on the Dashboard a selected card goes with Backspace, and Undo puts it back', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws the still picture, which cannot be selected on');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      await giveToAPanel(page, board.panels[0]!, [ferry, storm]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      const [ferryId, stormId] = board.panels[0]!.itemIds;
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: ferryId, boxId: null, x: 0, y: 0 });
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: stormId, boxId: null, x: 300, y: 0 });
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      const inPanel = page.locator(`[data-whiteboard-in-panel="${plan.id}"]`);
      await inPanel.scrollIntoViewIfNeeded();
      await expect(cardOn(inPanel, storm)).toBeVisible();

      await cardOn(inPanel, ferry).click();
      const removed = answerTo(page, 'remove_from_board');
      await page.keyboard.press('Backspace');
      await expect(cardOn(inPanel, ferry)).toHaveCount(0);
      await expect(cardOn(inPanel, storm)).toBeVisible();
      expect((await removed).status()).toBe(200);
      await expect(page.getByRole('status')).toContainText('1 card taken off');
      // The Item is still on its Panel.
      await expect(row(page, ferry)).toBeVisible();

      await page.getByRole('button', { name: 'Undo' }).click();
      await expect(cardOn(inPanel, ferry)).toBeVisible();
    });
  });

  test.describe('a card files its Item: a row dragged from the Inbox onto the board is filed, and Delete on its only card puts it back', () => {
    test('drops an Inbox row on the whiteboard Panel, which takes it out of the Inbox, and Delete on its card says it is back in the Inbox, Undo filing it again', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone draws the still picture, which takes no drop');
      await signIn(page, ADA, isMobile);
      const ferry = uniqueTitle('Ferry scene');
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      await giveToTheInbox(page, [ferry]);
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      const inboxRow = inbox(page).getByRole('listitem').filter({ hasText: ferry });
      await expect(inboxRow).toBeVisible();
      const inPanel = page.locator(`[data-whiteboard-in-panel="${plan.id}"]`);
      await inPanel.scrollIntoViewIfNeeded();

      // From the Inbox there is nothing to leave, so it is filed without a question.
      const placed = answerTo(page, 'move_item_to_panel');
      const area = (await inPanel.boundingBox())!;
      await inboxRow.dragTo(inPanel, { targetPosition: { x: area.width / 2, y: area.height / 3 } });
      expect((await placed).status()).toBe(200);
      await expect(cardOn(inPanel, ferry)).toBeVisible();
      await expect(inboxRow).toHaveCount(0);

      await cardOn(inPanel, ferry).click();
      const removed = answerTo(page, 'remove_from_board');
      await page.keyboard.press('Delete');
      expect((await removed).status()).toBe(200);
      await expect(page.getByRole('status')).toContainText(`1 card taken off, “${ferry}” back in the Inbox`);
      await expect(inboxRow).toBeVisible();

      await page.getByRole('button', { name: 'Undo' }).click();
      await expect(cardOn(inPanel, ferry)).toBeVisible();
      await expect(inboxRow).toHaveCount(0);
    });
  });
});
