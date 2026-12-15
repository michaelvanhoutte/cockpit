import { randomUUID } from 'node:crypto';
import { arrange, giveADashboard, giveAnEmptyDashboard, giveToAPanel, giveToTheInbox } from './support/arrange';
import { ADA, captureBox, expect, itemRow, openDashboard, press, pressInSubmenu, signIn, test, uniqueTitle, showPanel } from './support/app';

/**
 * F3, because Capture's window at a desk and its page on a phone, the row menu
 * that opens them, the hover that shows a heading's + and where the kept note
 * is drawn only tie together in a browser ("Panels: a new Item can't be added
 * straight inside another Item or under a category heading", issue 2088).
 * Which chips Capture shows, what it sends and what it draws ahead is F1
 * (apps/web/tests/unit/components/CaptureNote.test.tsx and drawnAhead.test.ts);
 * where the store puts it, and what it skips, is L2
 * (apps/api/tests/integration/http/capture-inside-and-under-heading.test.ts).
 */
test.describe('Panels', () => {
  test.describe('Add a child item… captures a note as the last child of a row, and Undo takes it away', () => {
    test('a row already holding two children gets a third, drawn under it with the parent unfolded, on a desk and on a phone', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const parent = uniqueTitle('Plan the offsite');
      const [first, second] = [uniqueTitle('Book the venue'), uniqueTitle('Send the invitations')];
      const added = uniqueTitle('Order the catering');
      const dashboard = await giveADashboard(page, uniqueTitle('Children'), [uniqueTitle('Tasks')]);
      const panel = dashboard.panels[0]!;
      await giveToAPanel(page, panel, [parent]);
      const children = await giveToTheInbox(page, [first, second]);
      await arrange(page, 'add_children', { parentId: panel.itemIds[0], childIds: children });
      await page.reload();
      await openDashboard(page, dashboard.name, isMobile);
      await showPanel(page, panel.name, isMobile);

      await press(itemRow(page, parent).getByRole('button', { name: 'Item actions' }), isMobile);
      await pressInSubmenu(page, /^Children/, 'Add a child item…', isMobile);
      // Capture holds the parent as a chip, with nothing under File on.
      await expect(page.getByText(`Child of ${parent}`)).toBeVisible();
      await expect(page.getByRole('button', { name: /^Do not file on/ })).toHaveCount(0);
      await captureBox(page).fill(added);
      await captureBox(page).press('ControlOrMeta+Enter');
      await expect(captureBox(page)).toBeHidden();

      // Last among its children, the parent unfolded and counting it.
      const children3 = page.locator(`[data-child-rows="${panel.itemIds[0]}"]`).getByRole('listitem');
      await expect(children3.last()).toContainText(added);
      await expect(children3.first()).toContainText(first);
      await expect(itemRow(page, parent).first()).toContainText('0 of 3 done');

      await press(page.getByRole('status').getByRole('button', { name: 'Undo' }), isMobile);
      await expect(itemRow(page, added)).toHaveCount(0);
      await expect(itemRow(page, parent).first()).toContainText('0 of 2 done');
    });
  });

  test.describe('a + on a named category heading captures a note under that heading', () => {
    /** A Panel showing categories, with an Item in Natuur and one in Wiskunde. */
    async function aPanelWithCategories(page: Parameters<typeof arrange>[0]) {
      const dashboard = await giveADashboard(page, uniqueTitle('Headings'), [uniqueTitle('Garden')]);
      const panel = dashboard.panels[0]!;
      const [natuur, wiskunde] = [uniqueTitle('Hagel in de zomer'), uniqueTitle('Breuken oefenen')];
      await giveToAPanel(page, panel, [natuur, wiskunde]);
      await arrange(page, 'set_item_category', { itemId: panel.itemIds[0], category: 'Natuur' });
      await arrange(page, 'set_item_category', { itemId: panel.itemIds[1], category: 'Wiskunde' });
      await arrange(page, 'set_panel_sort', { panelId: panel.id, sort: [{ field: 'title', direction: 'asc' }] });
      await arrange(page, 'set_panel_settings', { panelId: panel.id, showCategories: true });
      return { dashboard, panel };
    }

    test('in a list, the kept note is a row under NATUUR, and the + is on no No category heading', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a heading’s + shows on hover, which a phone has none of');
      await signIn(page, ADA, isMobile);
      const { dashboard, panel } = await aPanelWithCategories(page);
      const note = uniqueTitle('Vogels tellen');
      await page.reload();
      await openDashboard(page, dashboard.name, isMobile);
      const region = page.getByRole('region', { name: panel.name });
      const natuur = region.locator('[data-category-group="natuur"]');

      await natuur.locator('[data-category-heading]').hover();
      await natuur.getByRole('button', { name: 'Add an item under Natuur' }).click();
      await expect(page.getByText('Category Natuur')).toBeVisible();
      await expect(page.getByRole('button', { name: `Do not file on ${panel.name}` })).toBeVisible();
      await captureBox(page).fill(note);
      await captureBox(page).press('ControlOrMeta+Enter');
      await expect(captureBox(page)).toBeHidden();

      await expect(natuur.getByRole('listitem').filter({ hasText: note })).toBeVisible();
      await expect(region.locator('[data-category-group=""] [data-category-heading]').getByRole('button')).toHaveCount(0);
    });

    test('on a board, the kept note is a card in that column under NATUUR', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a heading’s + shows on hover, which a phone has none of');
      await signIn(page, ADA, isMobile);
      const dashboard = await giveAnEmptyDashboard(page, uniqueTitle('Board'), [uniqueTitle('Offsite')]);
      const panel = dashboard.panels[0]!;
      const stages = [{ id: randomUUID(), name: 'Idee' }, { id: randomUUID(), name: 'Beslist' }];
      const decided = uniqueTitle('Wandelpad kiezen');
      const note = uniqueTitle('Fietsroute afspreken');
      await giveToAPanel(page, panel, [decided]);
      await arrange(page, 'set_panel_stages', { panelId: panel.id, stages: { use: 'own', listId: randomUUID(), stages } });
      await arrange(page, 'set_started', { itemId: panel.itemIds[0], started: true, stageId: stages[1]!.id });
      await arrange(page, 'set_item_category', { itemId: panel.itemIds[0], category: 'Natuur' });
      await arrange(page, 'set_panel_sort', { panelId: panel.id, sort: [{ field: 'title', direction: 'asc' }] });
      await arrange(page, 'set_panel_settings', { panelId: panel.id, view: 'board', showCategories: true });
      await page.reload();
      await openDashboard(page, dashboard.name, isMobile);
      const column = page.getByRole('region', { name: 'Beslist' });
      const heading = column.locator('[data-category-heading="natuur"]');

      await heading.hover();
      await heading.getByRole('button', { name: 'Add an item to Beslist under Natuur' }).click();
      await expect(page.getByText('Category Natuur')).toBeVisible();
      await captureBox(page).fill(note);
      await captureBox(page).press('ControlOrMeta+Enter');
      await expect(captureBox(page)).toBeHidden();

      await expect(column.locator('[data-card]').filter({ hasText: note })).toBeVisible();
      await expect(column.locator('[data-card]').filter({ hasText: decided })).toBeVisible();
    });
  });
});
