import type { Page, Response } from '@playwright/test';
import { arrange, giveADashboard, giveToAPanel } from './support/arrange';
import { ADA, expect, openDashboard, press, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: a Panel drawn as a board by due date ("Panels: tasks can't be seen or
 * planned by when they are due…", issue 2220). Which column a date falls in, what
 * the control and the card say and when the columns become tabs are F1
 * (packages/shared/tests/unit/domain/due-columns.test.ts,
 * apps/web/tests/unit/components/DueBoard.test.tsx); that the store keeps the
 * view is L2. **Only a browser shows the saved view surviving a reload.**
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
      const region = page.getByRole('region', { name: panel.name });

      const saved = answerToSettings(page);
      await press(region.getByRole('button', { name: `Show ${panel.name} as a board by due date`, exact: true }), isMobile);
      expect((await saved).status()).toBe(200);

      await page.reload();
      await openDashboard(page, board.name, isMobile);

      await expect(region.getByRole('group', { name: `${panel.name} as a board by due date` })).toBeVisible();
      await expect(region.getByRole('button', { name: `Show ${panel.name} as a board by due date`, exact: true })).toHaveAttribute('aria-pressed', 'true');
      // Seven columns of 220 px do not fit a Panel beside the Inbox at 1280 px, nor on a phone: the columns are tabs, opened on Overdue.
      await press(region.getByRole('tab', { name: /^Today/ }), isMobile);
      const card = region.locator('[data-column="today"]').locator('[data-item-row]', { hasText: title });
      await expect(card).toBeVisible();
      // The column says when, so the pill for how near the date is stays in the row but is not shown (the line with the date, worded differently on a phone, is F1's).
      await expect(card.locator('[data-due]')).toBeHidden();
    });
  });
});
