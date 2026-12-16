import { arrange, giveADashboard, giveToAPanel } from './support/arrange';
import { ADA, expect, openDashboard, press, signIn, test, uniqueTitle } from './support/app';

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

test.describe('Panels', () => {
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
      // The column says when, so the word for how near the date is stays in the row but is not shown: only a browser applies the style that hides it.
      await expect(card.locator('[data-due]')).toBeHidden();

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
