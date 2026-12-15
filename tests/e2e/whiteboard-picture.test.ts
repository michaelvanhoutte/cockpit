import { randomUUID } from 'node:crypto';
import { arrange, giveADashboard, giveAPanel, giveToAPanel } from './support/arrange';
import { ADA, expect, openDashboard, signIn, test, uniqueTitle, showPanel } from './support/app';

/**
 * F3: the still picture of a whiteboard on its Dashboard (in a window narrower
 * than the Inbox breakpoint) and the board in its Panel at a desk draw the links the
 * opened board draws ("Guest demo: a board card can show no title, and a
 * whiteboard's still picture draws no links", issue 1970). Which links are
 * drawn is F1 (apps/web/tests/unit/whiteboard/links.test.ts and
 * pictureLinks.test.ts); **only a browser scales the picture**, so this walk
 * proves the arrows sit between the same cards in the picture, in the Panel's
 * board and on the opened board.
 */
test.describe('Whiteboard', () => {
  test.describe('the picture, the Panel’s board and the opened board draw the same links', () => {
    test('an arrow with its own label joins the same two cards in the picture, in the Panel’s board and on the opened board', async ({ page, isMobile }) => {
      test.skip(isMobile, 'the picture is scaled the same way at either width; a phone only looks at the opened board');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const board = await giveADashboard(page, uniqueTitle('Storyline'), [uniqueTitle('People')]);
      await giveToAPanel(page, board.panels[0]!, [ferry, storm]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      const [ferryId, stormId] = board.panels[0]!.itemIds;
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: ferryId, boxId: null, x: 0, y: 0 });
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: stormId, boxId: null, x: 500, y: 0 });
      const workspace = new URL(page.url()).pathname.split('/')[2];
      await arrange(page, 'link_items', { linkId: randomUUID(), fromItemId: ferryId, toItemId: stormId, kindId: `${workspace}:leads-to` });
      const labelled = randomUUID();
      await arrange(page, 'link_items', { linkId: labelled, fromItemId: stormId, toItemId: ferryId, kindId: `${workspace}:related` });
      await arrange(page, 'set_link_label', { linkId: labelled, label: 'Echoes' });
      await page.setViewportSize({ width: 700, height: 900 });
      await page.reload();
      // Below the line the shell is a phone's, so the Dashboard is opened from its sheet.
      await openDashboard(page, board.name, true);
      await showPanel(page, plan.name, true);

      const picture = page.locator(`[data-whiteboard-picture="${plan.id}"]`);
      await picture.scrollIntoViewIfNeeded();
      await expect(picture.locator(`[data-card="${storm}"]`)).toBeVisible();
      await expect(picture.locator('.react-flow__edge')).toHaveCount(2);
      await expect(picture.locator('[data-link-label="Echoes"]')).toBeVisible();
      // The Leads to link wears an arrowhead; the labelled Related one does not.
      await expect(picture.locator('.react-flow__edge-path[marker-end]')).toHaveCount(1);

      // The arrow ends where the opened board's does: at the Storm card's left side, to its own side of the picture's scale.
      const endsAt = async (frame: typeof picture) => {
        const card = (await frame.locator(`[data-card="${storm}"]`).boundingBox())!;
        const other = (await frame.locator(`[data-card="${ferry}"]`).boundingBox())!;
        const path = (await frame.locator('.react-flow__edge-path').first().boundingBox())!;
        return { towardsStorm: Math.abs(path.x + path.width - card.x) < card.width / 2, startsAtFerry: Math.abs(path.x - (other.x + other.width)) < other.width / 2 };
      };
      expect(await endsAt(picture)).toEqual({ towardsStorm: true, startsAtFerry: true });

      // Widened to a desk, the Panel holds the live board, which draws the same.
      await page.setViewportSize({ width: 1280, height: 900 });
      const inPanel = page.locator(`[data-whiteboard-in-panel="${plan.id}"]`);
      await inPanel.scrollIntoViewIfNeeded();
      await expect(inPanel.locator('.react-flow__edge')).toHaveCount(2);
      await expect(inPanel.locator('[data-link-label="Echoes"]')).toBeVisible();
      expect(await endsAt(inPanel)).toEqual({ towardsStorm: true, startsAtFerry: true });

      await page.getByRole('button', { name: 'Open Plan' }).click();
      const opened = page.locator('[data-whiteboard]');
      await expect(opened.locator('.react-flow__edge')).toHaveCount(2);
      await expect(opened.locator('[data-link-label="Echoes"]')).toBeVisible();
      expect(await endsAt(opened)).toEqual({ towardsStorm: true, startsAtFerry: true });
    });
  });
});
