import { randomUUID } from 'node:crypto';
import { type Locator, type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveToAPanel } from './support/arrange';
import { ADA, expect, openDashboard, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: one selection for the Dashboard, shown wherever the Item is drawn, with
 * keyboard focus landing on it when the view changes ("Whiteboard: an Item
 * picked on a Panel isn't marked on the whiteboard and opening or closing the
 * board drops the pick: keep it picked and focused across both", issue 2025).
 * What the pick is, which cards a selection on the board picks and where focus
 * goes first are F1 (apps/web/tests/unit/selection.test.ts,
 * selectionAcrossViews.test.tsx, focusLastPicked.test.ts and
 * whiteboard/boardSelection.test.ts). **What is only true in a browser** is
 * that the fill shows on the board in its Panel and on the canvas the opened
 * board is drawn on, that a click on a card there picks its Item and opens
 * nothing, and that focus really lands on the card or the row once the view is
 * drawn.
 */

/** A row in a Panel's list, or in the column beside the opened board. */
const rowOf = (page: Page, title: string) => page.locator('[data-panel-cell] li[data-item-row]').filter({ hasText: title });
/** The card of an Item on the opened board, which is what holds focus. */
const cardOnTheBoard = (page: Page, title: string) =>
  page.locator('[data-whiteboard] .react-flow__node').filter({ has: page.locator(`[data-card="${title}"]`) });
/** The card of an Item on the board in its Panel on the Dashboard. */
const cardInThePicture = (picture: Locator, title: string) => picture.locator(`[data-card="${title}"]`);
/** Waits for the server's answer to one change the page sends. */
const answerTo = (page: Page, command: string) =>
  page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === `/v1/commands/${command}`);
/** What fills a card: a picked one wears the picked fill, an unpicked one its own field. */
const filled = (card: Locator) => card.evaluate((element) => getComputedStyle(element).backgroundColor);

test.describe('Whiteboard', () => {
  test.describe('an Item picked on the Panels is filled on the whiteboard, and stays picked and focused through opening and closing it', () => {
    test('a row picked fills its card on the Panel’s board, which a click on that card keeps, Ctrl-click adds to and Open opens with the card and its row filled and the card focused; a card selected there picks its row, and Close leaves that row picked and focused', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at, and its tap is tested in whiteboard.test.ts');
      await signIn(page, ADA, isMobile);
      const [ferry, storm, harbour] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene'), uniqueTitle('Harbour scene')];
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      await giveToAPanel(page, board.panels[0]!, [ferry, storm, harbour]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      const [ferryId, stormId] = board.panels[0]!.itemIds;
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: ferryId, boxId: null, x: 0, y: 0 });
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: stormId, boxId: null, x: 300, y: 0 });
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      const picture = page.locator(`[data-whiteboard-in-panel="${plan.id}"]`);
      await picture.scrollIntoViewIfNeeded();
      await expect(cardInThePicture(picture, storm)).toBeVisible();

      // Nothing picked: no card is filled. Picked on the Panels: its card on the Panel’s board is, and the other is not.
      const plain = await filled(cardInThePicture(picture, ferry));
      await expect(cardInThePicture(picture, ferry)).not.toHaveAttribute('data-picked');
      await rowOf(page, ferry).click();
      await expect(cardInThePicture(picture, ferry)).toHaveAttribute('data-picked');
      expect(await filled(cardInThePicture(picture, ferry))).not.toBe(plain);
      expect(await filled(cardInThePicture(picture, storm))).toBe(plain);

      // A click on its card picks that Item alone and opens nothing.
      await cardInThePicture(picture, ferry).click();
      await expect(page).not.toHaveURL(/\/whiteboard\//);
      await expect(rowOf(page, ferry)).toHaveClass(/row-picked/);
      await expect(rowOf(page, storm)).not.toHaveClass(/row-picked/);

      // Ctrl adds another card's Item to the pick, and takes it out again. The Panel has no drawing tools: the opened board has them.
      await cardInThePicture(picture, storm).click({ modifiers: ['ControlOrMeta'] });
      await expect(rowOf(page, storm)).toHaveClass(/row-picked/);
      await expect(page.getByText('2 selected')).toBeVisible();
      await cardInThePicture(picture, storm).click({ modifiers: ['ControlOrMeta'] });
      await expect(rowOf(page, storm)).not.toHaveClass(/row-picked/);
      await expect(rowOf(page, ferry)).toHaveClass(/row-picked/);
      await expect(page.getByRole('toolbar', { name: 'Whiteboard tools' })).toHaveCount(0);

      // Open keeps the pick, so the card and its row in the column are filled, and the card has focus.
      await page.getByRole('button', { name: 'Open Plan' }).click();
      await expect(page).toHaveURL(/\/whiteboard\//);
      await expect(cardOnTheBoard(page, ferry)).toBeFocused();
      await expect(cardOnTheBoard(page, ferry).locator('[data-card]')).toHaveAttribute('data-picked');
      await expect(rowOf(page, ferry)).toHaveClass(/row-picked/);
      await expect(page.locator('[data-panel-cell] li[data-item-row].row-picked')).toHaveCount(1);

      // A card selected on the board picks its Item, so its row in the column is filled and the last one's is not.
      await cardOnTheBoard(page, storm).click();
      await expect(rowOf(page, storm)).toHaveClass(/row-picked/);
      await expect(rowOf(page, ferry)).not.toHaveClass(/row-picked/);

      // Close keeps it: the row is picked, focus is on it, and Enter opens it.
      await page.getByRole('link', { name: 'Close' }).click();
      await expect(page).not.toHaveURL(/\/whiteboard\//);
      await expect(rowOf(page, storm)).toHaveClass(/row-picked/);
      await expect(rowOf(page, storm)).toBeFocused();
      await expect(cardInThePicture(picture, storm)).toHaveAttribute('data-picked');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toBeVisible();
    });
  });
});

test.describe('Whiteboard', () => {
  test.describe('a picked row with no card, placed on the opened board, stays picked and gets its card filled, and focus is not pulled to a card', () => {
    test('dragging a picked row onto the board draws its card filled, keeps its row picked, and does not pull focus to a card', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      await giveToAPanel(page, board.panels[0]!, [ferry, storm]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: board.panels[0]!.itemIds[1], boxId: null, x: 300, y: 0 });
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      const picture = page.locator(`[data-whiteboard-in-panel="${plan.id}"]`);
      await picture.scrollIntoViewIfNeeded();
      await expect(cardInThePicture(picture, storm)).toBeVisible();

      // Picked, and opened: no card of it to focus.
      await rowOf(page, ferry).click();
      await page.getByRole('button', { name: 'Open Plan' }).click();
      await expect(cardOnTheBoard(page, storm)).toBeVisible();
      await expect(rowOf(page, ferry)).toHaveClass(/row-picked/);

      // Placed on the board: the new card is filled, the pick is still held and focus is on neither card.
      const area = (await page.locator('[data-whiteboard]').boundingBox())!;
      const placed = answerTo(page, 'add_item_to_panel');
      await rowOf(page, ferry).dragTo(page.locator('[data-whiteboard]'), { targetPosition: { x: area.width * 0.2, y: area.height / 2 } });
      await page.getByRole('button', { name: 'Add it here as well' }).click();
      expect((await placed).status()).toBe(200);
      await expect(cardOnTheBoard(page, ferry)).toBeVisible();
      await expect(cardOnTheBoard(page, ferry).locator('[data-card]')).toHaveAttribute('data-picked');
      await expect(rowOf(page, ferry)).toHaveClass(/row-picked/);
      await expect(cardOnTheBoard(page, ferry)).not.toBeFocused();
      await expect(cardOnTheBoard(page, storm)).not.toBeFocused();
    });
  });
});

test.describe('Selection', () => {
  test.describe('switching a Panel between list and board moves keyboard focus from the switch to the last picked Item there', () => {
    test('a picked row’s Panel switched to a board focuses its card, and back to the list focuses its row, the pick kept throughout', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone has no keyboard to land focus for');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const panelName = uniqueTitle('People');
      const board = await giveADashboard(page, uniqueTitle('Novel'), [panelName]);
      await giveToAPanel(page, board.panels[0]!, [ferry, storm]);
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      const panel = page.getByRole('region', { name: panelName });
      await rowOf(page, storm).click();
      await expect(rowOf(page, storm)).toHaveClass(/row-picked/);

      await panel.getByRole('button', { name: `Show ${panelName} as a board`, exact: true }).click();
      const card = panel.locator('[data-board] li[data-item-row]').filter({ hasText: storm });
      await expect(card).toBeFocused();
      await expect(card).toHaveClass(/row-picked/);

      await panel.getByRole('button', { name: `Show ${panelName} as a list`, exact: true }).click();
      await expect(panel.locator('li[data-item-row]').filter({ hasText: storm })).toBeFocused();
      await expect(panel.locator('li[data-item-row]').filter({ hasText: storm })).toHaveClass(/row-picked/);
    });
  });
});
