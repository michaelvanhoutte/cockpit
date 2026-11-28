import { randomUUID } from 'node:crypto';
import { type Locator, type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveToAPanel } from './support/arrange';
import { ADA, expect, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: an arrow and a free line are selected as a card is, and their menu opens
 * on a right-click or the menu key ("Whiteboard lines: a click on an arrow or
 * free line opens its menu instead of selecting it", issue 2057). What a click
 * and a rectangle select, the accent they are drawn in and a context menu are
 * browser events on the board library, so only a browser shows them; how the
 * lines join the Dashboard's pick is F1
 * (apps/web/tests/unit/whiteboard/boardSelection.test.ts). A long press on a
 * touch screen is checked on a real device and is not walked here.
 */

const opened = (page: Page) => page.locator('[data-whiteboard]');
const card = (page: Page, title: string) => opened(page).locator('.react-flow__node').filter({ has: page.locator(`[data-card="${title}"]`) });
const isSelected = (page: Page, title: string) => card(page, title).evaluate((node) => node.classList.contains('selected'));
const arrow = (page: Page, linkId: string) => opened(page).locator(`.react-flow__edge[data-id="${linkId}"]`);
const freeLine = (page: Page, label: string) => opened(page).locator(`[data-free-line="${label}"]`);
/** The middle of what a locator draws, where a click lands on a straight horizontal line. */
async function middleOf(target: Locator) {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
const row = (page: Page, title: string) => page.locator('[data-panel-cell] li[data-item-row]').filter({ hasText: title });
/** A click with Ctrl held, which toggles what it lands on in the selection. */
async function ctrlClick(page: Page, at: { x: number; y: number }) {
  await page.keyboard.down('Control');
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up('Control');
}

test.describe('Whiteboard', () => {
  test.describe('an arrow and a free line are selected by a click, a Ctrl-click and the drag rectangle, and open their menu on a right-click or the menu key', () => {
    test('a click selects an arrow or a free line alone and opens no menu, Ctrl-click toggles it beside cards, a rectangle takes the arrow in, a click on open space or Escape lets go, and a right-click or the menu key opens the menu', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at, and its lines cannot be selected');
      await signIn(page, ADA, isMobile);
      const [ferry, storm, harbour] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene'), uniqueTitle('Harbour scene')];
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      await giveToAPanel(page, board.panels[0]!, [ferry, storm, harbour]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      const [ferryId, stormId, harbourId] = board.panels[0]!.itemIds;
      const workspace = new URL(page.url()).pathname.split('/')[2];
      const [ferryToStorm, stormToHarbour] = [randomUUID(), randomUUID()];
      for (const [n, itemId] of [ferryId, stormId, harbourId].entries()) {
        await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId, boxId: null, x: n * 380, y: 0 });
      }
      await arrange(page, 'link_items', { linkId: ferryToStorm, fromItemId: ferryId, toItemId: stormId, kindId: `${workspace}:leads-to` });
      await arrange(page, 'link_items', { linkId: stormToHarbour, fromItemId: stormId, toItemId: harbourId, kindId: `${workspace}:leads-to` });
      await arrange(page, 'draw_line', { lineId: randomUUID(), panelId: plan.id, x1: 0, y1: 220, x2: 400, y2: 220, label: 'Act two' });
      await page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
      await expect(card(page, harbour)).toBeVisible();
      await expect(arrow(page, ferryToStorm)).toBeAttached();
      await expect(freeLine(page, 'Act two')).toBeAttached();
      // A fifth of the way along, clear of the label at its middle.
      const lineAt = async () => {
        const box = (await freeLine(page, 'Act two').locator('line').nth(1).boundingBox())!;
        return { x: box.x + box.width * 0.2, y: box.y + box.height / 2 };
      };
      const arrowAt = async () => middleOf(arrow(page, ferryToStorm).locator('.react-flow__edge-interaction'));
      const noMenu = () => expect(page.getByRole('menu')).toHaveCount(0);

      // A click on an arrow selects it alone, lets a selected card go and ends the pick it made, and opens no menu.
      await card(page, ferry).click();
      await expect(row(page, ferry)).toHaveClass(/row-picked/);
      await page.mouse.click((await arrowAt()).x, (await arrowAt()).y);
      await expect(arrow(page, ferryToStorm)).toHaveClass(/selected/);
      expect(await isSelected(page, ferry)).toBe(false);
      await expect(row(page, ferry)).not.toHaveClass(/row-picked/);
      await noMenu();

      // A click on a free line selects it alone, and lets the arrow go.
      await page.mouse.click((await lineAt()).x, (await lineAt()).y);
      await expect(freeLine(page, 'Act two')).toHaveAttribute('data-selected');
      await expect(arrow(page, ferryToStorm)).not.toHaveClass(/selected/);
      await noMenu();

      // Ctrl-click adds an arrow to two selected cards, and again takes it out.
      await card(page, storm).click();
      await ctrlClick(page, centreOf(await card(page, ferry).boundingBox()));
      await ctrlClick(page, await arrowAt());
      await expect(arrow(page, ferryToStorm)).toHaveClass(/selected/);
      expect([await isSelected(page, ferry), await isSelected(page, storm)]).toEqual([true, true]);
      await ctrlClick(page, await arrowAt());
      await expect(arrow(page, ferryToStorm)).not.toHaveClass(/selected/);
      expect([await isSelected(page, ferry), await isSelected(page, storm)]).toEqual([true, true]);

      // A rectangle over two cards and the arrow between them selects all three, and not the card beyond.
      const [first, second] = [(await card(page, ferry).boundingBox())!, (await card(page, storm).boundingBox())!];
      await page.mouse.click(first.x - 30, first.y - 30);
      await expect(arrow(page, ferryToStorm)).not.toHaveClass(/selected/);
      await page.mouse.move(first.x - 30, first.y - 30);
      await page.mouse.down();
      await page.mouse.move(second.x + second.width + 15, second.y + second.height + 30, { steps: 8 });
      await page.mouse.up();
      await expect(arrow(page, ferryToStorm)).toHaveClass(/selected/);
      expect([await isSelected(page, ferry), await isSelected(page, storm), await isSelected(page, harbour)]).toEqual([true, true, false]);

      // A click on open board space lets all of it go.
      await page.mouse.click(first.x - 30, first.y - 30);
      await expect(arrow(page, ferryToStorm)).not.toHaveClass(/selected/);
      expect(await isSelected(page, ferry)).toBe(false);

      // A plain click on the one card selected lets a selected arrow go, though the card's own selection does not change.
      await card(page, harbour).click();
      await ctrlClick(page, await arrowAt());
      await expect(arrow(page, ferryToStorm)).toHaveClass(/selected/);
      await page.waitForTimeout(400); // past a double-click's window, which would open the Item
      await card(page, harbour).click();
      await expect(arrow(page, ferryToStorm)).not.toHaveClass(/selected/);
      expect(await isSelected(page, harbour)).toBe(true);
      await page.mouse.click(first.x - 30, first.y - 30);

      // Escape lets a selected line go.
      await page.mouse.click((await arrowAt()).x, (await arrowAt()).y);
      await expect(arrow(page, ferryToStorm)).toHaveClass(/selected/);
      await page.keyboard.press('Escape');
      await expect(arrow(page, ferryToStorm)).not.toHaveClass(/selected/);

      // A right-click on an arrow opens its menu at the pointer, with its kind, its label and Remove.
      const at = await arrowAt();
      await page.mouse.click(at.x, at.y, { button: 'right' });
      const linkMenu = page.getByRole('menu', { name: 'Link' });
      await expect(linkMenu).toBeVisible();
      await expect(linkMenu.getByRole('textbox', { name: 'Label of this link' })).toBeVisible();
      await expect(linkMenu.getByRole('menuitem', { name: 'Remove link' })).toBeVisible();
      const menuBox = (await linkMenu.boundingBox())!;
      expect(Math.abs(menuBox.x - at.x)).toBeLessThan(40);
      expect(Math.abs(menuBox.y - at.y)).toBeLessThan(40);
      await expect(arrow(page, ferryToStorm)).toHaveClass(/selected/);
      // Escape closes the menu and leaves the arrow selected; the next one lets it go.
      await page.keyboard.press('Escape');
      await noMenu();
      await expect(arrow(page, ferryToStorm)).toHaveClass(/selected/);
      await page.keyboard.press('Escape');
      await expect(arrow(page, ferryToStorm)).not.toHaveClass(/selected/);

      // A right-click on a free line opens the line's menu.
      const on = await lineAt();
      await page.mouse.click(on.x, on.y, { button: 'right' });
      await expect(page.getByRole('menu', { name: 'Line' }).getByRole('menuitem', { name: 'Remove line' })).toBeVisible();
      await page.keyboard.press('Escape');
      await noMenu();

      // The menu key on a selected arrow, and on a selected free line, opens its menu.
      await page.mouse.click((await arrowAt()).x, (await arrowAt()).y);
      await noMenu();
      await page.keyboard.press('ContextMenu');
      await expect(page.getByRole('menu', { name: 'Link' })).toBeVisible();
      await page.keyboard.press('Escape');
      await page.mouse.click((await lineAt()).x, (await lineAt()).y);
      await noMenu();
      await page.keyboard.press('ContextMenu');
      await expect(page.getByRole('menu', { name: 'Line' })).toBeVisible();
    });
  });
});

function centreOf(box: { x: number; y: number; width: number; height: number } | null) {
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}
