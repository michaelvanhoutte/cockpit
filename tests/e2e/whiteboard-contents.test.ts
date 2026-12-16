import { randomUUID } from 'node:crypto';
import { type Locator, type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveToAPanel } from './support/arrange';
import { BOX_PAD } from '../../apps/web/src/whiteboard/boxFit';
import { ADA, expect, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: a box holds what is in it ("Whiteboard: a card dropped over a box's edge…", issue 2295). Which box a drag will put
 * something in, the landing point, the grown frame and the smallest a box may be are F1
 * (apps/web/tests/unit/whiteboard/boxFit.test.ts). Only a browser shows the outline while a drag is in the air, the library's
 * preview of a left or top resize, and an edge that stops under the pointer.
 */

/** The width 'Places' is drawn with, which the zoom is read against. */
const PLACES_W = 480;
const opened = (page: Page) => page.locator('[data-whiteboard]');
const box = (page: Page, label: string) => opened(page).locator('.react-flow__node-box').filter({ has: page.locator(`[data-box="${label}"]`) });
const card = (page: Page, title: string) => opened(page).locator('.react-flow__node-card').filter({ has: page.locator(`[data-card="${title}"]`) });
const frameOf = async (node: Locator) => (await node.boundingBox())!;
const outlined = (page: Page) => opened(page).locator('[data-box][data-drop-into]');

/** An opened whiteboard: 'Places' with the card 'Shelf' and, where asked, the box 'Inner' inside it, and the card 'Pitch' on open space beside it. */
async function openABoard(page: Page, isMobile: boolean, inner: boolean) {
  await signIn(page, ADA, isMobile);
  const [shelf, pitch] = [uniqueTitle('Shelf'), uniqueTitle('Pitch')];
  const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
  await giveToAPanel(page, board.panels[0]!, [shelf, pitch]);
  const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
  const workspace = new URL(page.url()).pathname.split('/')[2];
  const places = randomUUID();
  const [shelfItem, pitchItem] = board.panels[0]!.itemIds;
  await arrange(page, 'draw_box', { boxId: places, panelId: plan.id, parentBoxId: null, label: 'Places', colour: null, x: 100, y: 100, w: PLACES_W, h: 320 });
  if (inner) await arrange(page, 'draw_box', { boxId: randomUUID(), panelId: plan.id, parentBoxId: places, label: 'Inner', colour: null, x: 260, y: 60, w: 180, h: 120 });
  await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: shelfItem, boxId: places, x: 20, y: 60 });
  await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: pitchItem, boxId: null, x: 700, y: 100 });
  await page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
  await expect(box(page, 'Places')).toBeVisible();
  await expect(card(page, shelf)).toBeVisible();
  return { shelf, pitch };
}

const resizeAnswered = (page: Page) => page.waitForResponse((answer) => answer.url().endsWith('/v1/commands/resize_box') && answer.request().method() === 'POST');
const read = (page: Page) => page.waitForResponse((answer) => answer.url().endsWith('/snapshot') && answer.request().method() === 'GET');
const drawn = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const select = async (page: Page, label: string) => {
  await box(page, label).click({ position: { x: 100, y: 20 } });
  await expect(box(page, label)).toHaveClass(/selected/);
};

test.describe('Whiteboard', () => {
  test.describe('the box a dragged card will be let go in is outlined, the innermost one only', () => {
    test('a card dragged over Inner inside Places outlines Inner alone, over Places outside Inner outlines Places, and over open space nothing', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      const { pitch } = await openABoard(page, isMobile, true);
      const from = await frameOf(card(page, pitch));
      const places = await frameOf(box(page, 'Places'));
      const inner = await frameOf(box(page, 'Inner'));
      await page.mouse.move(from.x + from.width / 2, from.y + from.height - 6);
      await page.mouse.down();
      const grabbed = { x: from.width / 2, y: from.height - 6 };
      const holdTopLeftAt = (x: number, y: number) => page.mouse.move(x + grabbed.x, y + grabbed.y, { steps: 6 });

      await holdTopLeftAt(inner.x + 30, inner.y + 50);
      await expect(outlined(page)).toHaveCount(1);
      await expect(box(page, 'Inner').locator('[data-box="Inner"]')).toHaveAttribute('data-drop-into', '');

      await holdTopLeftAt(places.x + 20, places.y + 220);
      await expect(outlined(page)).toHaveCount(1);
      await expect(box(page, 'Places').locator('[data-box="Places"]')).toHaveAttribute('data-drop-into', '');

      await holdTopLeftAt(places.x + places.width + 120, places.y);
      await expect(outlined(page)).toHaveCount(0);
      await page.mouse.up();
      await expect(outlined(page)).toHaveCount(0);
    });
  });

  test.describe('what a box holds moves with its left and top edges while it is resized, nothing jumps when it is let go, and it can’t be made smaller than what it holds', () => {
    test('a drag of the left edge, then of the top edge, takes the card and the box inside with it, during the drag and after the read; a right edge dragged in stops at what the box holds and its padding', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      const { shelf } = await openABoard(page, isMobile, true);
      await select(page, 'Places');
      const frames = async () => ({ box: await frameOf(box(page, 'Places')), card: await frameOf(card(page, shelf)), inner: await frameOf(box(page, 'Inner')) });
      const letGo = async () => {
        const [answered, refreshed] = [resizeAnswered(page), read(page)];
        await page.mouse.up();
        expect((await answered).status()).toBe(200);
        await refreshed;
        await drawn(page);
      };
      const start = await frames();
      // The board's zoom, from the box's drawn width against the 480 it was drawn with.
      const zoom = start.box.width / PLACES_W;

      // The left edge, 100 px out: what it holds keeps its distance from that edge, during the drag and after the read.
      const leftAt = start.box.y + start.box.height * 0.8;
      await page.mouse.move(start.box.x + 1, leftAt);
      await page.mouse.down();
      await page.mouse.move(start.box.x - 100, leftAt, { steps: 10 });
      await drawn(page);
      const wider = await frames();
      expect(wider.box.x).toBeLessThan(start.box.x - 60);
      for (const held of ['card', 'inner'] as const) {
        expect(Math.abs(wider[held].x - wider.box.x - (start[held].x - start.box.x))).toBeLessThan(1.5);
        expect(Math.abs(wider[held].y - start[held].y)).toBeLessThan(1.5);
      }
      await letGo();
      const wide = await frames();
      for (const drawnAt of ['card', 'inner', 'box'] as const) expect(Math.abs(wide[drawnAt].x - wider[drawnAt].x)).toBeLessThan(1.5);

      // The top edge, 80 px up: the same.
      const topAt = wide.box.x + wide.box.width * 0.8;
      await page.mouse.move(topAt, wide.box.y + 1);
      await page.mouse.down();
      await page.mouse.move(topAt, wide.box.y - 80, { steps: 10 });
      await drawn(page);
      const taller = await frames();
      for (const held of ['card', 'inner'] as const) expect(Math.abs(taller[held].y - taller.box.y - (wide[held].y - wide.box.y))).toBeLessThan(1.5);
      await letGo();
      const tall = await frames();
      expect(tall.box.y).toBeLessThan(wide.box.y - 40);
      for (const held of ['card', 'inner'] as const) expect(Math.abs(tall[held].y - tall.box.y - (wide[held].y - wide.box.y))).toBeLessThan(1.5);

      // The right edge dragged in past what it holds: it stops at Inner, the furthest right, and its padding, and nothing inside moves.
      const rightAt = tall.box.y + tall.box.height * 0.8;
      await page.mouse.move(tall.box.x + tall.box.width - 1, rightAt);
      await page.mouse.down();
      await page.mouse.move(tall.box.x + 40, rightAt, { steps: 12 });
      await drawn(page);
      const narrow = await frames();
      expect(Math.abs(narrow.box.x + narrow.box.width - (tall.inner.x + tall.inner.width + BOX_PAD * zoom))).toBeLessThan(1.5);
      expect(Math.abs(narrow.card.x - tall.card.x)).toBeLessThan(1.5);
      const answered = resizeAnswered(page);
      await page.mouse.up();
      expect((await answered).status()).toBe(200);
    });
  });
});
