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
      test.skip(isMobile, 'a card is drawn the same way on a phone');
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

    test('a Standard card with two title lines, a Next line, a long stage, a due pill, a held count and a source keeps its status line on one line inside the card', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a card is drawn the same way on a phone');
      await signIn(page, ADA, isMobile);
      const full = `${uniqueTitle('Full')} with a title long enough to wrap onto a second line of the card for sure and then some more words`;
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      const panel = board.panels[0]!;
      const stage = randomUUID();
      await arrange(page, 'set_panel_stages', { panelId: panel.id, stages: { use: 'own', listId: randomUUID(), stages: [{ id: stage, name: 'Researching the harbour archives' }] } });
      await giveToAPanel(page, panel, [full, uniqueTitle('Held')]);
      const [fullId, heldId] = panel.itemIds;
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      const workspace = new URL(page.url()).pathname.split('/')[2];
      await arrange(page, 'set_next_action', { itemId: fullId, nextAction: 'Ring the harbour' });
      await arrange(page, 'set_started', { itemId: fullId, started: true, stageId: stage });
      const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toLocaleDateString('en-CA'); // clock-ok: the due pill is read against the real clock
      await arrange(page, 'set_due_date', { itemId: fullId, dueDate: twoDaysAgo });
      await arrange(page, 'add_children', { parentId: fullId, childIds: [heldId] });
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: fullId, boxId: null, x: 0, y: 0 });
      await page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
      await expect(card(page, full)).toBeVisible();

      const drawn = await card(page, full).locator('[data-card]').evaluate((node) => {
        const line = node.querySelector('[data-card-status]')!;
        const parts = [...line.children].map((part) => part.getBoundingClientRect());
        const inside = node.getBoundingClientRect();
        return {
          oneLine: parts.every((part) => Math.abs(part.top - parts[0]!.top) < 1),
          bottomInside: line.getBoundingClientRect().bottom <= inside.bottom,
          rightInside: parts.every((part) => part.right <= inside.right),
          nothingClipped: node.scrollHeight <= node.clientHeight,
        };
      });
      expect(drawn).toEqual({ oneLine: true, bottomInside: true, rightInside: true, nothingClipped: true });
    });
  });
});
