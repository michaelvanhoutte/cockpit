import { arrange, giveADashboard, giveAnEmptyDashboard, giveToAPanel } from './support/arrange';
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

/**
 * F3: a card dragged between a board's columns under a Panel sorted by Category
 * ("Item categories: a Panel can't be grouped by category", issue 1998). What the
 * drop decides is F1 (apps/web/tests/unit/components/StageBoard.test.tsx and
 * categoryDrop.test.ts); **the drag only exists in a browser**, so this walk is
 * the one place a real pointer moves a card from a column to another.
 */
test.describe('Panels', () => {
  test.describe('a card dragged to another column lands under its own category’s heading there', () => {
    test('Hagel, dragged from In progress to To do, heads a Natuur of its own there and In progress keeps its', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a card is moved with a mouse; a phone moves one with Status in its menu');
      await signIn(page, ADA, isMobile);
      const [hagel, spiegel, gewoon] = [uniqueTitle('Hagel'), uniqueTitle('Spiegel'), uniqueTitle('Gewoon')];
      // Alone on its dashboard, so the board has the width of its columns and is not drawn one column at a time.
      const quiz = await giveAnEmptyDashboard(page, uniqueTitle('Quiz'), [uniqueTitle('Vragen')]);
      const panel = quiz.panels[0]!;
      await giveToAPanel(page, panel, [hagel, spiegel, gewoon]);
      const [hagelId, spiegelId] = panel.itemIds;
      for (const itemId of [hagelId, spiegelId]) {
        await arrange(page, 'set_item_category', { itemId, category: 'Natuur' });
        await arrange(page, 'set_started', { itemId, started: true });
      }
      await arrange(page, 'set_panel_sort', { panelId: panel.id, sort: [{ field: 'category', direction: 'asc' }] });
      await arrange(page, 'set_panel_settings', { panelId: panel.id, view: 'board' });
      await page.reload();
      await openDashboard(page, quiz.name, isMobile);

      const board = page.locator(`[data-board="${panel.id}"]`);
      const todo = board.locator('[data-column="to_do"]');
      const doing = board.locator('[data-column="in_progress"]');
      // Natuur heads In progress; To do holds one card with no category, so it draws no heading.
      await expect(doing.locator('[data-category-heading="natuur"]')).toContainText('2');
      await expect(todo.locator('[data-category-heading]')).toHaveCount(0);

      const card = doing.locator('[data-card]').filter({ hasText: hagel });
      const from = await card.boundingBox();
      const to = await todo.locator('[data-card]').first().boundingBox();
      if (!from || !to) throw new Error('the card or the column is not on screen');
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width / 2, to.y + to.height + 40, { steps: 12 });
      await page.mouse.move(to.x + to.width / 2 + 2, to.y + to.height + 40, { steps: 2 });
      await page.mouse.up();

      // It moved alone: To do now heads its own Natuur over it, above No category, and In progress keeps its Natuur over Spiegel.
      await expect(todo.locator('[data-category-heading]')).toHaveText([/^Natuur\s*1$/, /^No category\s*1$/]);
      await expect(doing.locator('[data-category-heading="natuur"]')).toContainText('1');
      await expect(doing.locator('[data-card]')).toHaveCount(1);
      await expect(doing.locator('[data-card]').first()).toContainText(spiegel);
      await expect(todo.locator('[data-card]').first()).toContainText(hagel);
    });
  });
});