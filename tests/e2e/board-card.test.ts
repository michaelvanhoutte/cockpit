import { arrange, giveADashboard, giveToAPanel } from './support/arrange';
import { ADA, expect, openDashboard, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: a card on a Panel's board always shows its title ("Guest demo: a board
 * card can show no title, and a whiteboard's still picture draws no links",
 * issue 1970). That the title is cut short and the deadline pill gives way first is
 * F1 (apps/web/tests/unit/components/ItemRow.test.tsx); **only a browser lays
 * out a narrow column**, so this walk measures the title in one.
 */
test.describe('Panels', () => {
  test.describe('a board card shows its title whatever the column’s width', () => {
    test('a long title, overdue, with a priority, keeps room beside its badge in a narrow column and on a phone', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const title = uniqueTitle('A very long card title that cannot possibly fit in a narrow column');
      const board = await giveADashboard(page, uniqueTitle('Cards'), [uniqueTitle('Tasks')]);
      await giveToAPanel(page, board.panels[0]!, [title]);
      const [itemId] = board.panels[0]!.itemIds;
      await arrange(page, 'set_priority', { itemId, priority: 'high' });
      // Two days ago, so the pill reads as it did the day it was written: the app reads the real clock.
      const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toLocaleDateString('en-CA'); // clock-ok: the pill is read against the real clock, on the local day
      await arrange(page, 'set_due_date', { itemId, dueDate: twoDaysAgo });
      await arrange(page, 'set_panel_settings', { panelId: board.panels[0]!.id, view: 'board' });
      await page.reload();
      await openDashboard(page, board.name, isMobile);

      const card = page.locator(`[data-board="${board.panels[0]!.id}"] [data-item-row]`).first();
      await expect(card).toBeVisible();
      const titleWidth = (narrow: number) =>
        card.evaluate((row, width) => {
          (row as HTMLElement).style.width = `${width}px`;
          return (row.querySelector('.truncate') as HTMLElement).getBoundingClientRect().width;
        }, narrow);
      // A column far narrower than a card is drawn in: the title keeps room for a few letters, cut short.
      expect(await titleWidth(160)).toBeGreaterThanOrEqual(40);
      expect(await titleWidth(420)).toBeGreaterThan(100);
      await expect(card.getByText(/^Overdue/)).toBeVisible();
    });
  });
});
