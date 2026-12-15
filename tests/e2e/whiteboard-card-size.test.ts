import { randomUUID } from 'node:crypto';
import { type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveToAPanel } from './support/arrange';
import { ADA, expect, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: a whiteboard's card size ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302). What is sent, drawn
 * ahead and put back by Undo is F1 (`cardSize.test.ts`, `BoardToolbar.test.tsx`, `drawnAhead.test.ts`), what is stored L2
 * (`panel-settings.test.ts`). **What is only true in a browser** is the drawn card: switched with the toolbar's card-size button on
 * the opened board, every card is drawn the wide width, in the place it had, and still is after a reload. A desk only, since a
 * phone's board is view-only and has no tools.
 */

const opened = (page: Page) => page.locator('[data-whiteboard]');
const card = (page: Page, title: string) => opened(page).locator('.react-flow__node').filter({ has: page.locator(`[data-card="${title}"]`) });
/** The drawn card's width in board points, whatever zoom the board is fitted to, and where the board puts it. */
const drawnAs = (page: Page, title: string) =>
  card(page, title).evaluate((node) => ({ width: (node as HTMLElement).offsetWidth, at: (node as HTMLElement).style.transform }));

test.describe('Whiteboard', () => {
  test.describe('a whiteboard\'s card size is switched with a button in the opened board\'s toolbar, for every card on it', () => {
    test('Cards: Standard draws every card 340 wide in the place it had, and a reload keeps it', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone\'s board is view-only and has no tools');
      await signIn(page, ADA, isMobile);
      const ferry = uniqueTitle('Ferry');
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      await giveToAPanel(page, board.panels[0]!, [ferry]);
      const plan = await giveAPanel(page, board, uniqueTitle('Plan'), 'whiteboard');
      const workspace = new URL(page.url()).pathname.split('/')[2];
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: board.panels[0]!.itemIds[0], boxId: null, x: 40, y: 60 });
      await page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
      await expect(card(page, ferry)).toBeVisible();
      const standard = await drawnAs(page, ferry);
      expect(standard.width).toBe(220);

      // All of the tools fit in the bar's one row, the card size last.
      const tools = page.getByRole('toolbar', { name: 'Whiteboard tools' });
      expect((await tools.boundingBox())!.height).toBeLessThan(48);
      const saved = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/v1/commands/set_panel_settings');
      await tools.getByRole('button', { name: 'Cards: Standard' }).click();
      await expect(tools.getByRole('button', { name: 'Cards: Wide' })).toBeVisible();
      expect(await drawnAs(page, ferry)).toEqual({ width: 340, at: standard.at });
      expect((await saved).status()).toBe(200);

      await page.reload();
      await expect(card(page, ferry)).toBeVisible();
      await expect(tools.getByRole('button', { name: 'Cards: Wide' })).toBeVisible();
      expect(await drawnAs(page, ferry)).toEqual({ width: 340, at: standard.at });
    });
  });
});
