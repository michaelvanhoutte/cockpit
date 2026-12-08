import { randomUUID } from 'node:crypto';
import { type Locator, type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveToAPanel } from './support/arrange';
import { ADA, expect, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: a line's ends snap to a dot ("Whiteboard lines: ends don't snap to dots
 * and boxes and nested Items have none…", issue 2065). Which dot is nearest,
 * the point sent and which change a drag makes are F1
 * (apps/web/tests/unit/whiteboard/snapping.test.ts); what a browser alone
 * shows is here: that Draw line's ends land on the dots they were let go
 * beside, that a line is drawn over a box's fill and under a card, and that a
 * drag from a dot of a box, or of an Item inside an unfolded card, is drawn.
 */

const opened = (page: Page) => page.locator('[data-whiteboard]');
const card = (page: Page, title: string) => opened(page).locator('.react-flow__node').filter({ has: page.locator(`[data-card="${title}"]`) });
const box = (page: Page, label: string) => opened(page).locator('.react-flow__node-box').filter({ has: page.locator(`[data-box="${label}"]`) });
const dotOf = async (node: Locator, side: 'top' | 'right' | 'bottom' | 'left') => {
  const at = (await node.locator(`.react-flow__handle-${side}`).first().boundingBox())!;
  return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
};
/** The drawn lines, as the page has them: where each end is on screen. */
const linesDrawn = (page: Page) =>
  opened(page)
    .locator('[data-free-line] > line:first-child')
    .evaluateAll((lines) =>
      lines.map((line) => {
        const at = line.getBoundingClientRect();
        const [x1, x2, y1, y2] = ['x1', 'x2', 'y1', 'y2'].map((name) => Number(line.getAttribute(name)));
        // A line running down and to the right has its start at the top left of its box, and its end at the bottom right.
        return { x1: at.left, y1: at.top, x2: at.right, y2: at.bottom, rises: (x2! - x1!) * (y2! - y1!) < 0 };
      }),
    );

test.describe('Whiteboard', () => {
  test.describe('a line’s ends snap onto a dot in reach, and lines draw above a box’s fill and under a card', () => {
    test('Draw line from beside a card’s dot to beside a box’s dot lands on both dots, a drag from a box’s dot draws a line, and a line is over a box and under a card', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at, and its dots cannot be dragged');
      await signIn(page, ADA, isMobile);
      const [ferry, storm] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene')];
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      await giveToAPanel(page, board.panels[0]!, [ferry, storm]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      const [ferryId, stormId] = board.panels[0]!.itemIds;
      const workspace = new URL(page.url()).pathname.split('/')[2];
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: ferryId, boxId: null, x: 0, y: 0 });
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: stormId, boxId: null, x: 600, y: 0 });
      await arrange(page, 'draw_box', { boxId: randomUUID(), panelId: plan.id, parentBoxId: null, label: 'Places', colour: null, x: 100, y: 260, w: 400, h: 240 });
      // One line across the box, one across the Storm card.
      await arrange(page, 'draw_line', { lineId: randomUUID(), panelId: plan.id, x1: 60, y1: 330, x2: 540, y2: 330, label: 'Through the box' });
      await arrange(page, 'draw_line', { lineId: randomUUID(), panelId: plan.id, x1: 560, y1: 30, x2: 900, y2: 30, label: 'Through the card' });
      await page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
      await expect(card(page, storm)).toBeVisible();
      await expect(box(page, 'Places')).toBeVisible();
      await expect(opened(page).locator('[data-free-line="Through the card"]')).toBeAttached();

      // A box has dots, as a card has: four, shown on hover. Hovered near its top, clear of the line drawn across it 70 units down,
      // which at the board's fitted zoom can land under a point lower in the box and take the pointer.
      await box(page, 'Places').hover({ position: { x: 30, y: 20 } });
      await expect(box(page, 'Places').locator('.board-dot')).toHaveCount(4);
      await expect(box(page, 'Places').locator('.react-flow__handle-left')).toHaveCSS('opacity', '1');

      // Stacking: the line is over the box's fill and under the card, as what each is drawn in front of.
      const order = (at: { x: number; y: number }) =>
        page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).map((el) => (el.closest('.react-flow__node-card') ? 'card' : el.closest('.react-flow__node-box') ? 'box' : el.closest('[data-free-line]') ? 'line' : 'other')), at);
      const over = async (title: string) => {
        const hit = opened(page).locator(`[data-free-line="${title}"] > line`).nth(1);
        const at = (await hit.boundingBox())!;
        return order({ x: at.x + at.width * 0.5, y: at.y + at.height / 2 });
      };
      const throughBox = await over('Through the box');
      expect(throughBox.indexOf('line')).toBeGreaterThanOrEqual(0);
      expect(throughBox.indexOf('line')).toBeLessThan(throughBox.indexOf('box'));
      const throughCard = await over('Through the card');
      expect(throughCard.indexOf('card')).toBeGreaterThanOrEqual(0);
      expect(throughCard.indexOf('line')).toBeGreaterThan(throughCard.indexOf('card'));

      // Draw line, from 9 px beside Ferry's right dot to 9 px beside the box's top dot: both ends on the dots.
      const [start, end] = [await dotOf(card(page, ferry), 'right'), await dotOf(box(page, 'Places'), 'top')];
      const before = (await linesDrawn(page)).length;
      const drawn = page.waitForResponse((answer) => answer.url().endsWith('/v1/commands/draw_line') && answer.request().method() === 'POST');
      await page.getByRole('button', { name: 'Draw line' }).click();
      await page.mouse.move(start.x + 9, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x - 9, end.y - 9, { steps: 10 });
      // The dot it will snap to is lit.
      await expect(box(page, 'Places').locator('.react-flow__handle-top')).toHaveClass(/board-dot-snap/);
      await page.mouse.up();
      expect((await drawn).status()).toBe(200);
      await page.keyboard.press('Escape');
      await expect.poll(async () => (await linesDrawn(page)).length).toBe(before + 1);
      const made = (await linesDrawn(page)).at(-1)!;
      expect(made.rises).toBe(false);
      expect(Math.abs(made.x1 - start.x)).toBeLessThan(1.5);
      expect(Math.abs(made.y1 - start.y)).toBeLessThan(1.5);
      expect(Math.abs(made.x2 - end.x)).toBeLessThan(1.5);
      expect(Math.abs(made.y2 - end.y)).toBeLessThan(1.5);

      // A drag from a box's dot to a card's dot draws a free line, not a link: a box is no Item.
      const fromBox = await dotOf(box(page, 'Places'), 'right');
      const onStorm = await dotOf(card(page, storm), 'bottom');
      await box(page, 'Places').hover({ position: { x: 30, y: 20 } });
      const line = page.waitForResponse((answer) => answer.url().endsWith('/v1/commands/draw_line') && answer.request().method() === 'POST');
      await page.mouse.move(fromBox.x, fromBox.y);
      await page.mouse.down();
      await page.mouse.move(onStorm.x + 6, onStorm.y + 6, { steps: 10 });
      await page.mouse.up();
      expect((await line).status()).toBe(200);
      await page.keyboard.press('Escape');
      await expect.poll(async () => (await linesDrawn(page)).length).toBe(before + 2);
    });
  });
});
