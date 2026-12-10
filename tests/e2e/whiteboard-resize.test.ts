import { randomUUID } from 'node:crypto';
import { type Locator, type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveToAPanel } from './support/arrange';
import { ADA, expect, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: a selected box resizes from its whole border ("Whiteboard: resizing a box
 * is hit-and-miss…", issue 2294). The band
 * is drawn by the library and sized on the page, and hit-testing, pointer
 * capture and the computed cursor exist only in a browser. The minimum size,
 * the snapping and the `resize_box` sent are already proven by the walks that
 * resize a box, so a resize here is read off the box's drawn frame.
 */

const opened = (page: Page) => page.locator('[data-whiteboard]');
const box = (page: Page, label: string) => opened(page).locator('.react-flow__node-box').filter({ has: page.locator(`[data-box="${label}"]`) });
const frameOf = async (node: Locator) => (await node.boundingBox())!;
const cursorAt = (page: Page, at: { x: number; y: number }) =>
  page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)!).cursor, at);
const dotOf = async (node: Locator, side: 'top' | 'right' | 'bottom' | 'left') => {
  const at = (await node.locator(`.react-flow__handle-${side}`).first().boundingBox())!;
  return { x: at.x + at.width / 2, y: at.y + at.height / 2 };
};

/** An opened whiteboard with one box, 'Places', and a card beside it; the box selected where `selected`. */
async function openABoard(page: Page, isMobile: boolean, selected: boolean) {
  await signIn(page, ADA, isMobile);
  const ferry = uniqueTitle('Ferry scene');
  const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
  await giveToAPanel(page, board.panels[0]!, [ferry]);
  const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
  const workspace = new URL(page.url()).pathname.split('/')[2];
  await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: board.panels[0]!.itemIds[0], boxId: null, x: 700, y: 0 });
  await arrange(page, 'draw_box', { boxId: randomUUID(), panelId: plan.id, parentBoxId: null, label: 'Places', colour: null, x: 100, y: 100, w: 400, h: 300 });
  await page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
  await expect(box(page, 'Places')).toBeVisible();
  if (selected) await selectIt(page);
  return { ferry };
}

const selectIt = async (page: Page) => {
  await box(page, 'Places').click({ position: { x: 100, y: 150 } });
  await expect(box(page, 'Places')).toHaveClass(/selected/);
};

/** Zooms the board out with Ctrl+wheel over its blank corner, and waits until the box is drawn smaller. */
const zoomOut = async (page: Page) => {
  const first = (await frameOf(box(page, 'Places'))).width;
  const board = (await opened(page).boundingBox())!;
  await page.mouse.move(board.x + 8, board.y + board.height - 8);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 300);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await frameOf(box(page, 'Places'))).width).toBeLessThan(first * 0.9);
};

const resizeAnswered = (page: Page) =>
  page.waitForResponse((answer) => answer.url().endsWith('/v1/commands/resize_box') && answer.request().method() === 'POST');

test.describe('Whiteboard', () => {
  test.describe('a selected box resizes from a band along its whole border, the same size on screen at any zoom', () => {
    for (const zoomed of [false, true]) {
      test(`${zoomed ? 'zoomed out, ' : ''}a drag from 3 px outside a selected box’s left border makes it about 60 px wider (to the grid) with its right edge unmoved`, async ({ page, isMobile }) => {
        test.skip(isMobile, 'a phone’s board is only to look at');
        await openABoard(page, isMobile, true);
        if (zoomed) await zoomOut(page);
        const before = await frameOf(box(page, 'Places'));
        // The pointer is on the band, 3 px outside the edge, a quarter of the way down, clear of the corner and of the dot at the middle.
        const y = before.y + before.height * 0.25;
        // The press starts on the side's band, not a corner grip, at whatever zoom the wheel reached.
        expect(await cursorAt(page, { x: before.x - 3, y })).toBe('ew-resize');
        const answered = resizeAnswered(page);
        await page.mouse.move(before.x - 3, y);
        await page.mouse.down();
        await page.mouse.move(before.x - 63, y, { steps: 8 });
        await page.mouse.up();
        expect((await answered).status()).toBe(200);
        const after = await frameOf(box(page, 'Places'));
        expect(Math.abs(after.width - before.width - 60)).toBeLessThan(14); // the new edge snaps to the grid
        expect(Math.abs(after.x + after.width - (before.x + before.width))).toBeLessThan(1.5);
      });
    }

    test('a drag from 3 px inside the bottom border makes the box taller', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      await openABoard(page, isMobile, true);
      const first = await frameOf(box(page, 'Places'));
      const bottom = resizeAnswered(page);
      await page.mouse.move(first.x + first.width * 0.25, first.y + first.height - 3);
      await page.mouse.down();
      await page.mouse.move(first.x + first.width * 0.25, first.y + first.height + 77, { steps: 8 });
      await page.mouse.up();
      expect((await bottom).status()).toBe(200);
      const taller = await frameOf(box(page, 'Places'));
      expect(taller.height).toBeGreaterThan(first.height + 40);
      expect(Math.abs(taller.width - first.width)).toBeLessThan(1.5);
    });

    test('a drag from a corner grows both sides', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      await openABoard(page, isMobile, true);
      const first = await frameOf(box(page, 'Places'));
      const corner = resizeAnswered(page);
      const [cx, cy] = [first.x + first.width + 2, first.y + first.height + 2];
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + 80, cy + 80, { steps: 8 });
      await page.mouse.up();
      expect((await corner).status()).toBe(200);
      const grown = await frameOf(box(page, 'Places'));
      expect(grown.width).toBeGreaterThan(first.width + 40);
      expect(grown.height).toBeGreaterThan(first.height + 40);
    });
  });

  test.describe('the cursor over a selected box says what a drag will do', () => {
    test('a border shows the resize arrows of its side, a corner the diagonal, a dot the crosshair, and the body no resize cursor', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      await openABoard(page, isMobile, true);
      const at = await frameOf(box(page, 'Places'));
      const [midX, midY, quarterX, quarterY] = [at.x + at.width / 2, at.y + at.height / 2, at.x + at.width * 0.25, at.y + at.height * 0.25];
      await page.mouse.move(midX, midY);
      expect(await cursorAt(page, { x: quarterX, y: at.y + 2 })).toBe('ns-resize');
      expect(await cursorAt(page, { x: quarterX, y: at.y + at.height - 2 })).toBe('ns-resize');
      expect(await cursorAt(page, { x: at.x + 2, y: quarterY })).toBe('ew-resize');
      expect(await cursorAt(page, { x: at.x + at.width + 2, y: quarterY })).toBe('ew-resize');
      expect(await cursorAt(page, { x: at.x + 1, y: at.y + 1 })).toBe('nwse-resize');
      expect(await cursorAt(page, { x: at.x + at.width - 1, y: at.y + at.height - 1 })).toBe('nwse-resize');
      expect(await cursorAt(page, { x: at.x + at.width - 1, y: at.y + 1 })).toBe('nesw-resize');
      expect(await cursorAt(page, await dotOf(box(page, 'Places'), 'left'))).toBe('crosshair');
      expect(await cursorAt(page, await dotOf(box(page, 'Places'), 'top'))).toBe('crosshair');
      expect(await cursorAt(page, { x: midX, y: midY })).not.toMatch(/resize/);
    });
  });

  test.describe('a side’s dot wins over the border only within its own circle', () => {
    test('a drag from the middle of the left dot draws a line and leaves the box’s size, and one from the border above it resizes', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      await openABoard(page, isMobile, true);
      const first = await frameOf(box(page, 'Places'));
      const dot = await dotOf(box(page, 'Places'), 'left');
      const drawn = page.waitForResponse((a) => a.url().endsWith('/v1/commands/draw_line') && a.request().method() === 'POST');
      await page.mouse.move(dot.x, dot.y);
      await page.mouse.down();
      await page.mouse.move(dot.x - 120, dot.y + 60, { steps: 8 });
      await page.mouse.up();
      expect((await drawn).status()).toBe(200);
      await page.keyboard.press('Escape');
      await expect(opened(page).locator('[data-free-line]')).toHaveCount(1);
      // The view may refit around the new line, so only the size is compared.
      const kept = await frameOf(box(page, 'Places'));
      expect(Math.abs(kept.width - first.width)).toBeLessThan(1.5);
      expect(Math.abs(kept.height - first.height)).toBeLessThan(1.5);

      // 15 px above the dot is outside its circle, so the border resizes.
      await selectIt(page);
      const dot2 = await dotOf(box(page, 'Places'), 'left');
      const answered = resizeAnswered(page);
      await page.mouse.move(dot2.x + 1, dot2.y - 15);
      await page.mouse.down();
      await page.mouse.move(dot2.x - 59, dot2.y - 15, { steps: 8 });
      await page.mouse.up();
      expect((await answered).status()).toBe(200);
      expect((await frameOf(box(page, 'Places'))).width).toBeGreaterThan(kept.width + 50);
      await expect(opened(page).locator('[data-free-line]')).toHaveCount(1);
    });
  });

  test.describe('an unselected box does not resize from its border', () => {
    test('a drag from the left border of a box nothing has selected moves it and leaves its size', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      await openABoard(page, isMobile, false);
      const first = await frameOf(box(page, 'Places'));
      await page.mouse.move(first.x + 1, first.y + first.height * 0.25);
      await page.mouse.down();
      await page.mouse.move(first.x - 59, first.y + first.height * 0.25, { steps: 8 });
      await page.mouse.up();
      await expect.poll(async () => (await frameOf(box(page, 'Places'))).x).toBeLessThan(first.x - 40);
      const moved = await frameOf(box(page, 'Places'));
      expect(Math.abs(moved.width - first.width)).toBeLessThan(1.5);
      expect(Math.abs(moved.height - first.height)).toBeLessThan(1.5);
    });
  });
});
