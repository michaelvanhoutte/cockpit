import { randomUUID } from 'node:crypto';
import { type Locator, type Page } from '@playwright/test';
import { arrange, giveADashboard, giveAPanel, giveToAPanel } from './support/arrange';
import { ADA, expect, signIn, test, uniqueTitle } from './support/app';

/**
 * F3: a selected free line's grips move its held ends ("Whiteboard lines: a free
 * line drawn to a card's dot is left behind when the card moves…", issue 2066).
 * Where a held end is drawn and what a grip sends are F1
 * (apps/web/tests/unit/whiteboard/heldEnds.test.ts); what the store keeps is
 * apps/api/tests/integration/http/whiteboard-held-ends.test.ts. What only a
 * browser shows is here: the held dots lit and the grips on a selected line, a
 * grip dragged onto another dot moving that end in place, and the bar's Undo.
 */

const opened = (page: Page) => page.locator('[data-whiteboard]');
const card = (page: Page, title: string) => opened(page).locator('.react-flow__node').filter({ has: page.locator(`[data-card="${title}"]`) });
const box = (page: Page, label: string) => opened(page).locator('.react-flow__node-box').filter({ has: page.locator(`[data-box="${label}"]`) });
const centre = async (at: Locator) => {
  const frame = (await at.boundingBox())!;
  return { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
};
const dotOf = (node: Locator, side: 'top' | 'right' | 'bottom' | 'left') => centre(node.locator(`.react-flow__handle-${side}`).first());
/** Where the line labelled `label` has its two ends on screen, as drawn. */
const endsOf = (page: Page, label: string) =>
  opened(page)
    .locator(`[data-free-line="${label}"] > line`)
    .first()
    .evaluate((line: SVGLineElement) => {
      const matrix = line.getScreenCTM()!;
      const at = (x: number, y: number) => new DOMPoint(x, y).matrixTransform(matrix);
      const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map((name) => Number(line.getAttribute(name))) as [number, number, number, number];
      const [start, end] = [at(x1, y1), at(x2, y2)];
      return { start: { x: start.x, y: start.y }, end: { x: end.x, y: end.y } };
    });
/** Where a link has its two ends on screen, as drawn. */
const linkEndsOf = (page: Page, linkId: string) =>
  opened(page)
    .locator(`.react-flow__edge[data-id="${linkId}"] path.react-flow__edge-path`)
    .first()
    .evaluate((path: SVGPathElement) => {
      const matrix = path.getScreenCTM()!;
      const [x1, y1, x2, y2] = (path.getAttribute('d')!.match(/-?[\d.]+/g) ?? []).map(Number) as [number, number, number, number];
      const [from, to] = [new DOMPoint(x1, y1).matrixTransform(matrix), new DOMPoint(x2, y2).matrixTransform(matrix)];
      return { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y } };
    });
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 2;
const answerTo = (page: Page, command: string) =>
  page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === `/v1/commands/${command}`);

test.describe('Whiteboard', () => {
  test.describe('a selected free line or link lights the dots its ends are held to, and a grip moves one end as one change with one Undo', () => {
    test('a line held between two cards: both dots lit and two grips, its end dragged onto a box’s dot moves there with no new line, and Undo puts it back; a link’s end dragged to open space goes back, and onto another card moves the link there with its label, and Undo puts it back', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'a phone’s board is only to look at');
      await signIn(page, ADA, isMobile);
      const [ferry, storm, acme] = [uniqueTitle('Ferry scene'), uniqueTitle('Storm scene'), uniqueTitle('Acme')];
      const board = await giveADashboard(page, uniqueTitle('Novel'), [uniqueTitle('People')]);
      await giveToAPanel(page, board.panels[0]!, [ferry, storm, acme]);
      const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');
      const [ferryId, stormId, acmeId] = board.panels[0]!.itemIds;
      const workspace = new URL(page.url()).pathname.split('/')[2]!;
      const [ferryCard, stormCard] = [randomUUID(), randomUUID()];
      await arrange(page, 'place_card', { cardId: ferryCard, panelId: plan.id, itemId: ferryId, boxId: null, x: 0, y: 0 });
      await arrange(page, 'place_card', { cardId: stormCard, panelId: plan.id, itemId: stormId, boxId: null, x: 600, y: 0 });
      await arrange(page, 'place_card', { cardId: randomUUID(), panelId: plan.id, itemId: acmeId, boxId: null, x: 900, y: 300 });
      const linkId = randomUUID();
      await arrange(page, 'link_items', { linkId, fromItemId: ferryId, toItemId: stormId, kindId: `${workspace}:leads-to`, panelId: plan.id, fromSide: 'bottom', toSide: 'bottom' });
      await arrange(page, 'set_link_label', { linkId, label: 'sails to' });
      await arrange(page, 'draw_box', { boxId: randomUUID(), panelId: plan.id, parentBoxId: null, label: 'Places', colour: null, x: 100, y: 300, w: 400, h: 200 });
      // Stored at points away from both dots: where a held end is drawn comes from its dot.
      await arrange(page, 'draw_line', {
        lineId: randomUUID(),
        panelId: plan.id,
        x1: 0,
        y1: 600,
        x2: 900,
        y2: 600,
        label: 'Act two',
        start: { on: ferryCard, inside: null, side: 'right' },
        end: { on: stormCard, inside: null, side: 'left' },
      });
      await page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
      await expect(card(page, storm)).toBeVisible();
      await expect(box(page, 'Places')).toBeVisible();
      await expect.poll(async () => near((await endsOf(page, 'Act two')).end, await dotOf(card(page, storm), 'left'))).toBe(true);
      expect(near((await endsOf(page, 'Act two')).start, await dotOf(card(page, ferry), 'right'))).toBe(true);

      // Selected: the two dots its ends are held to are lit, and each end has a grip.
      await opened(page).locator('[data-line-label="Act two"]').click();
      await expect(opened(page).locator('[data-line-grip]')).toHaveCount(2);
      // A dot is hidden until lit or hovered, and the pointer is on the line between the cards.
      await expect(card(page, ferry).locator('.react-flow__handle-right')).toHaveCSS('opacity', '1');
      await expect(card(page, storm).locator('.react-flow__handle-left')).toHaveCSS('opacity', '1');
      await expect(card(page, ferry).locator('.react-flow__handle-left')).toHaveCSS('opacity', '0');

      // The end's grip dragged to beside the box's top dot: that end moves there, and no line is drawn.
      const drawnLines: string[] = [];
      page.on('request', (request) => request.url().endsWith('/v1/commands/draw_line') && drawnLines.push(request.url()));
      const [grip, onBox] = [await centre(opened(page).locator('[data-line-grip="end"]')), await dotOf(box(page, 'Places'), 'top')];
      const moved = answerTo(page, 'move_line_end');
      await page.mouse.move(grip.x, grip.y);
      await page.mouse.down();
      await page.mouse.move(onBox.x + 8, onBox.y - 8, { steps: 10 });
      await page.mouse.up();
      expect((await moved).status()).toBe(200);
      await expect.poll(async () => near((await endsOf(page, 'Act two')).end, await dotOf(box(page, 'Places'), 'top'))).toBe(true);
      await expect(opened(page).locator('[data-free-line="Act two"]')).toHaveCount(1);
      expect(drawnLines).toEqual([]);

      // One Undo puts the end back on Storm's dot.
      const undone = answerTo(page, 'move_line_end');
      await page.getByRole('button', { name: 'Undo' }).click();
      expect((await undone).status()).toBe(200);
      await expect.poll(async () => near((await endsOf(page, 'Act two')).end, await dotOf(card(page, storm), 'left'))).toBe(true);

      // A link held between Ferry's and Storm's bottom dots ("Whiteboard lines: a link ignores the dots it was drawn between…", issue 2067).
      await page.keyboard.press('Escape');
      await expect.poll(async () => near((await linkEndsOf(page, linkId)).from, await dotOf(card(page, ferry), 'bottom'))).toBe(true);
      expect(near((await linkEndsOf(page, linkId)).to, await dotOf(card(page, storm), 'bottom'))).toBe(true);

      // Selected: its two dots lit and a grip on each end.
      const { from: linkFrom, to: linkTo } = await linkEndsOf(page, linkId);
      await page.mouse.click((linkFrom.x + linkTo.x) / 2, (linkFrom.y + linkTo.y) / 2);
      await expect(opened(page).locator('[data-link-grip]')).toHaveCount(2);
      await expect(card(page, storm).locator('.react-flow__handle-bottom')).toHaveCSS('opacity', '1');

      // Its grip clicked, and its end dragged to open space, go back, and nothing is sent.
      const linkMoves: string[] = [];
      page.on('request', (request) => request.url().endsWith('/v1/commands/move_link_end') && linkMoves.push(request.url()));
      const toGrip = await centre(opened(page).locator('[data-link-grip="to"]'));
      await page.mouse.click(toGrip.x, toGrip.y);
      await expect(opened(page).locator('[data-link-grip]')).toHaveCount(2);
      await page.mouse.move(toGrip.x, toGrip.y);
      await page.mouse.down();
      await page.mouse.move(toGrip.x, toGrip.y + 160, { steps: 10 });
      await page.mouse.up();
      expect(near((await linkEndsOf(page, linkId)).to, await dotOf(card(page, storm), 'bottom'))).toBe(true);

      // Dragged beside Acme's top dot: the link moves to Acme, keeping its label, and one Undo brings it back to Storm.
      const [grip2, onAcme] = [await centre(opened(page).locator('[data-link-grip="to"]')), await dotOf(card(page, acme), 'top')];
      const linkMoved = answerTo(page, 'move_link_end');
      await page.mouse.move(grip2.x, grip2.y);
      await page.mouse.down();
      await page.mouse.move(onAcme.x + 8, onAcme.y - 8, { steps: 10 });
      await page.mouse.up();
      expect((await linkMoved).status()).toBe(200);
      // Only this move was sent: a request from the click or the drop in open space would have gone out before it.
      expect(linkMoves).toHaveLength(1);
      await expect.poll(async () => near((await linkEndsOf(page, linkId)).to, await dotOf(card(page, acme), 'top'))).toBe(true);
      await expect(opened(page).locator('[data-link-label="sails to"]')).toHaveCount(1);
      const linkUndone = answerTo(page, 'move_link_end');
      await page.getByRole('button', { name: 'Undo' }).click();
      expect((await linkUndone).status()).toBe(200);
      await expect.poll(async () => near((await linkEndsOf(page, linkId)).to, await dotOf(card(page, storm), 'bottom'))).toBe(true);
    });
  });
});
