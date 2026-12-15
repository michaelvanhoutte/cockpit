import type { Page, Response } from '@playwright/test';
import { arrange, giveADashboard, giveToAPanel } from './support/arrange';
import { ADA, expect, openDashboard, press, signIn, test, uniqueTitle, showPanel } from './support/app';

/**
 * F3: a Panel drawn as a board by due date ("Panels: tasks can't be seen or
 * planned by when they are due…", issue 2220). Which column a date falls in, what
 * the control and the card say and how many columns are drawn at each width are F1
 * (packages/shared/tests/unit/domain/due-columns.test.ts,
 * apps/web/tests/unit/components/DueBoard.test.tsx); that the store keeps the
 * view is L2. **Only a browser shows the saved view surviving a reload, and the
 * drag of a card onto another column** ("Due-date board: a task's due date
 * can't be changed by dragging it…", issue 2222): what the drop decides, the day
 * menu and the selection are F1.
 */

/** The server's answer to a change the page sends, awaited rather than guessed at. */
function answerToSettings(page: Page): Promise<Response> {
  return page.waitForResponse(
    (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/v1/commands/set_panel_settings',
  );
}

test.describe('Panels', () => {
  test.describe('a Panel drawn as a board by due date is drawn so again after a reload', () => {
    test('a task due today is under Today after the Panel is switched to the board by due date and the page reloaded', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const board = await giveADashboard(page, uniqueTitle('Plan'), [uniqueTitle('Tasks')]);
      const panel = board.panels[0]!;
      const title = uniqueTitle('Book the dentist');
      await giveToAPanel(page, panel, [title]);
      // Today where the person is: the app reads the real clock, on the local day.
      const today = new Date().toLocaleDateString('en-CA'); // clock-ok: the board is measured from the real clock's local day
      await arrange(page, 'set_due_date', { itemId: panel.itemIds[0], dueDate: today });
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      await showPanel(page, panel.name, isMobile);
      const region = page.getByRole('region', { name: panel.name });

      const saved = answerToSettings(page);
      await press(region.getByRole('button', { name: `Show ${panel.name} as a board by due date`, exact: true }), isMobile);
      expect((await saved).status()).toBe(200);

      await page.reload();
      await openDashboard(page, board.name, isMobile);
      await showPanel(page, panel.name, isMobile);

      await expect(region.getByRole('group', { name: `${panel.name} as a board by due date` })).toBeVisible();
      await expect(region.getByRole('button', { name: `Show ${panel.name} as a board by due date`, exact: true })).toHaveAttribute('aria-pressed', 'true');
      // Seven columns of 220 px do not fit a Panel beside the Inbox at 1280 px, nor on a phone: four are drawn, with no tabs, and today is in the first.
      await expect(region.getByRole('tablist')).toHaveCount(0);
      const card = region.locator('[data-column="today"]').locator('[data-item-row]', { hasText: title });
      await expect(card).toBeVisible();
      // The column says when, so the pill for how near the date is stays in the row but is not shown (the line with the date, worded differently on a phone, is F1's).
      await expect(card.locator('[data-due]')).toBeHidden();
    });
  });

  test.describe('a card let go on another column of the board by due date takes that column’s date', () => {
    test.skip(({ isMobile }) => !!isMobile, 'a card is dragged with a pointer, which a phone has none of');

    test('a task dragged from Today onto No date is under No date with no date, after a reload too', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const board = await giveADashboard(page, uniqueTitle('Plan'), [uniqueTitle('Tasks')]);
      const panel = board.panels[0]!;
      const title = uniqueTitle('Book the dentist');
      await giveToAPanel(page, panel, [title]);
      const today = new Date().toLocaleDateString('en-CA'); // clock-ok: the board is measured from the real clock's local day
      await arrange(page, 'set_due_date', { itemId: panel.itemIds[0], dueDate: today });
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      const region = page.getByRole('region', { name: panel.name });
      await press(region.getByRole('button', { name: `Show ${panel.name} as a board by due date`, exact: true }), isMobile);
      // Beside the Inbox at 1280 px four columns are drawn, which fold Tomorrow away, so the drop is on a column that is always there.
      const card = region.locator('[data-column="today"]').locator('[data-item-row]', { hasText: title });
      await expect(card).toBeVisible();

      const saved = page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/v1/commands/set_due_date');
      await card.dragTo(region.locator('[data-column="none"]'));
      expect((await saved).status()).toBe(200);

      await expect(region.locator('[data-column="none"]').locator('[data-item-row]', { hasText: title })).toBeVisible();
      await expect(region.locator('[data-column="today"]').locator('[data-item-row]', { hasText: title })).toHaveCount(0);

      await page.reload();
      await openDashboard(page, board.name, isMobile);
      await expect(region.locator('[data-column="none"]').locator('[data-item-row]', { hasText: title })).toBeVisible();
    });
  });
});
