import { randomUUID } from 'node:crypto';
import { type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveToAPanel } from './support/arrange';
import { ADA, choosePanelAction, expect, openDashboard, signIn, test, uniqueTitle, showPanel } from './support/app';

/**
 * F3: a whiteboard's card size ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302). What is sent, drawn
 * ahead and put back by Undo is F1 (`PanelBoard.test.tsx`, `drawnAhead.test.ts`), what is stored L2 (`panel-settings.test.ts`).
 * **What is only true in a browser** is the drawn card: chosen in the Panel's menu, every card on the opened board is drawn the
 * wide width, in the place it had, and still is after a reload.
 */

const opened = (page: Page) => page.locator('[data-whiteboard]');
const card = (page: Page, title: string) => opened(page).locator('.react-flow__node').filter({ has: page.locator(`[data-card="${title}"]`) });
/** The drawn card's width in board points, whatever zoom the board is fitted to, and where the board puts it. */
const drawnAs = (page: Page, title: string) =>
  card(page, title).evaluate((node) => ({ width: (node as HTMLElement).offsetWidth, at: (node as HTMLElement).style.transform }));

test.describe('Whiteboard', () => {
  test.describe('a whiteboard\'s card size is set in its Panel\'s menu, for every card on it', () => {
    test('Card size Wide draws every card 340 wide in the place it had, and a reload keeps it', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const ferry = uniqueTitle('Ferry');
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      await giveToAPanel(page, board.panels[0]!, [ferry]);
      const plan = await giveAPanel(page, board, uniqueTitle('Plan'), 'whiteboard');
      const workspace = new URL(page.url()).pathname.split('/')[2];
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: board.panels[0]!.itemIds[0], boxId: null, x: 40, y: 60 });
      const openTheBoard = () => page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
      await openTheBoard();
      await expect(card(page, ferry)).toBeVisible();
      const standard = await drawnAs(page, ferry);
      expect(standard.width).toBe(220);

      await page.goto(`/w/${workspace}`);
      await openDashboard(page, board.name, isMobile);
      const saved = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/v1/commands/set_panel_settings');
      await showPanel(page, plan.name, isMobile);
      await choosePanelAction(page, plan.name, 'Card size: Wide', isMobile);
      expect((await saved).status()).toBe(200);

      await openTheBoard();
      await expect(card(page, ferry)).toBeVisible();
      expect(await drawnAs(page, ferry)).toEqual({ width: 340, at: standard.at });
    });
  });
});
