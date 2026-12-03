import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { arrange, giveADashboard, giveToAPanel } from './support/arrange';
import { ADA, expect, openDashboard, press, signIn, test, uniqueTitle } from './support/app';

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

  /**
   * "A card on a board leaves the status out of its pill, and nothing runs under the ⋮" (issue 2167). What the pill says
   * is F1 (ItemRow.test.tsx, StageBoard.test.tsx); **only a browser lays out a pill with no room**, so these walks
   * measure one against the ⋮ at a desk and on a phone.
   */
  test.describe('nothing on a card or row runs under its ⋮', () => {
    /** One Item started at the *Researching* stage of a Panel, drawn as a list or as a board. */
    async function aStagedItem(page: Page, isMobile: boolean, view: 'list' | 'board') {
      await signIn(page, ADA, isMobile);
      const title = uniqueTitle('Sofico');
      const board = await giveADashboard(page, uniqueTitle('Hiring'), [uniqueTitle('Companies')]);
      const panel = board.panels[0]!;
      const researching = randomUUID();
      await arrange(page, 'set_panel_stages', { panelId: panel.id, stages: { use: 'own', listId: randomUUID(), stages: [{ id: researching, name: 'Researching' }] } });
      await giveToAPanel(page, panel, [title]);
      await arrange(page, 'set_started', { itemId: panel.itemIds[0], started: true, stageId: researching });
      await arrange(page, 'set_panel_settings', { panelId: panel.id, view });
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      // A board of a Panel this narrow is one column at a time, opened on To do: the card is under its stage's tab.
      if (view === 'board') await press(page.getByRole('tab', { name: /^Researching/ }), isMobile);
      const row = page.locator('[data-item-row]', { hasText: title }).first();
      await expect(row).toBeVisible();
      return row;
    }
    /** Where the pill ends against where the ⋮ starts, and whether the pill is cut short. */
    const measured = (row: Locator) =>
      row.evaluate((one) => {
        const pill = one.querySelector('.rounded-full.bg-accent-tint') as HTMLElement;
        const menu = one.querySelector('button[aria-label="Item actions"]') as HTMLElement;
        return { pillEnds: pill.getBoundingClientRect().right, menuStarts: menu.getBoundingClientRect().left, cutOff: pill.scrollWidth - pill.clientWidth > 1 };
      });
    const squeeze = (row: Locator, width: number) => row.evaluate((one, wide) => void ((one as HTMLElement).style.width = `${wide}px`), width);

    test('a list row too narrow for its pill cuts it off before the ⋮ and spells it out on hover; a pill that fits is drawn whole', async ({ page, isMobile }) => {
      const row = await aStagedItem(page, isMobile, 'list');
      const pill = row.locator('.rounded-full.bg-accent-tint').first();

      // Room for the pill: whole, and no hover text.
      expect((await measured(row)).cutOff).toBe(false);
      if (!isMobile) {
        await pill.hover();
        await expect(pill).not.toHaveAttribute('title', /.+/);
      }

      await squeeze(row, 150);
      const narrow = await measured(row);
      expect(narrow.cutOff).toBe(true);
      expect(narrow.pillEnds).toBeLessThanOrEqual(narrow.menuStarts + 0.5);
      if (!isMobile) {
        await pill.hover();
        await expect(pill).toHaveAttribute('title', /^Researching since \S/);
      }
    });

    test('a card too narrow for its pill does the same, and says only since when', async ({ page, isMobile }) => {
      const row = await aStagedItem(page, isMobile, 'board');
      const pill = row.locator('.rounded-full.bg-accent-tint').first();
      await expect(pill).toHaveText(/^since \S/);

      await squeeze(row, 120);
      const narrow = await measured(row);
      expect(narrow.cutOff).toBe(true);
      expect(narrow.pillEnds).toBeLessThanOrEqual(narrow.menuStarts + 0.5);
      if (!isMobile) {
        await pill.hover();
        await expect(pill).toHaveAttribute('title', /^since \S/);
      }
    });
  });
});
