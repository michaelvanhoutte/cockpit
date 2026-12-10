import { randomUUID } from 'node:crypto';
import { type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveToAPanel } from './support/arrange';
import { ADA, expect, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: every card on a whiteboard is one height ("Whiteboard cards: every card is one height", issue 2301). What a card holds
 * and the grid it snaps to are laid out only by a browser, so the heights are read off the drawn cards: the card a short title
 * makes and the card two lines, a *Next* line and a status make are the same height, a whole number of grid steps, and an
 * unfolded parent grows by whole grid steps. Where a card filed with no point lands is L1 (`card-placement.test.ts`).
 */

const GRID = 20;
const opened = (page: Page) => page.locator('[data-whiteboard]');
const card = (page: Page, title: string) => opened(page).locator('.react-flow__node').filter({ has: page.locator(`[data-card="${title}"]`) });
/** The drawn card's height in board points, whatever zoom the board is fitted to. */
const heightOf = (page: Page, title: string) =>
  card(page, title).evaluate((node) => (node as HTMLElement).offsetHeight);

test.describe('Whiteboard', () => {
  test.describe('every card is drawn one height', () => {
    test('a bare card and one with two title lines, a Next line and a status are the same height, a multiple of 20; an unfolded parent is taller by whole steps', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const bare = uniqueTitle('Bare');
      const full = `${uniqueTitle('Full')} with a title long enough to wrap onto a second line of the card for sure and then some more words`;
      const parent = uniqueTitle('Parent');
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      await giveToAPanel(page, board.panels[0]!, [bare, full, parent, uniqueTitle('One'), uniqueTitle('Two'), uniqueTitle('Three')]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      const [bareId, fullId, parentId, ...childIds] = board.panels[0]!.itemIds;
      const workspace = new URL(page.url()).pathname.split('/')[2];
      await arrange(page, 'set_next_action', { itemId: fullId, nextAction: 'Ring the harbour' });
      await arrange(page, 'add_children', { parentId, childIds });
      for (const [n, itemId] of [bareId, fullId, parentId].entries()) {
        await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId, boxId: null, x: n * 300, y: 0 });
      }
      await page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
      await expect(card(page, bare)).toBeVisible();

      const [bareHeight, fullHeight, folded] = [await heightOf(page, bare), await heightOf(page, full), await heightOf(page, parent)];
      expect(bareHeight).toBe(fullHeight);
      expect(fullHeight).toBe(folded);
      expect(bareHeight % GRID).toBe(0);

      await card(page, parent).getByRole('button', { name: `Unfold ${parent}` }).click();
      await expect(opened(page).getByRole('list', { name: `Inside ${parent}` })).toBeVisible();
      await expect.poll(() => heightOf(page, parent)).toBeGreaterThan(bareHeight);
      expect((await heightOf(page, parent)) % GRID).toBe(0);
    });
  });
});
