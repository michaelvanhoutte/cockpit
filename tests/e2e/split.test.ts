import { type Locator, type Page } from '@playwright/test';
import { giveADashboard, giveToTheInbox } from './support/arrange';
import {
  ADA,
  dashboardBar,
  expect,
  inbox,
  itemRow,
  openDashboard,
  phoneBar,
  press,
  signIn,
  test,
  uniqueTitle,
} from './support/app';

/**
 * F3: the walks that say taking one Item apart works for a person ("Brainstorming: a note holding several ideas can't
 * be taken apart", issue 1828; "Split: the window shows every paragraph twice and is unusable on a long note", issue
 * 2118). What a Split writes and what Undo puts back is apps/api/tests/integration/http/split.test.ts; what the window
 * draws, keeps and sends is apps/web/tests/unit/components/SplitDialog.test.tsx. **What is only true in a browser** is
 * that the window keeps its size however the note is cut, that a paragraph and a cut really drag, and that a Split from
 * it makes Items the Item's form then lists.
 *
 * **Every walk arranges its rows through the API** and drives only the window through the UI (`./support/arrange`).
 * Claude cannot be asked in this stack, so its proposal is stood in for at the route, with the parts it would answer.
 */

/** A note of twelve blocks: four paragraphs, a heading line over a three-line list, and four more paragraphs. */
function aLongNote(first: string) {
  return [
    first,
    'The rent reference is the flat number, 4B.',
    'Book the ferry to Texel for the 07:45 boat.',
    'The ferry takes bikes for an extra 6 euro.',
    'Bring:\n- Passport\n- Insurance\n- Garden key',
    'Ask Sam whether the roofing quote is final.',
    'The roofing quote was 4,200 euro.',
    'Send Bart a summary of the call.',
    'Plan the offsite for March.',
  ].join('\n\n');
}

/** The parts Claude would cut that note into, by block: the original, the ferry, the quote, the offsite. */
const CLAUDES_PARTS = [
  { title: 'Pay the rent', blockIds: ['b0', 'b1'] },
  { title: 'Book the ferry', blockIds: ['b2', 'b3', 'b4', 'b5', 'b6'] },
  { title: 'Ask Sam about the quote', blockIds: ['b7', 'b8'] },
  { title: 'Plan the offsite', blockIds: ['b9', 'b10', 'b11'] },
];

/** A dashboard of this walk's own, the note given to the Inbox, and the Split window opened on it from the row's menu once Claude has answered. */
async function splitOpenOn(page: Page, isMobile: boolean, first: string): Promise<Locator> {
  await page.route('**/split-proposal', (route) => route.fulfill({ json: { cards: CLAUDES_PARTS } }));
  await signIn(page, ADA, isMobile);
  const board = await giveADashboard(page, uniqueTitle('Gather'), [uniqueTitle('Falcon')]);
  await giveToTheInbox(page, [aLongNote(first)]);
  await page.reload();
  await openDashboard(page, board.name, isMobile);
  if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
  await expect(inbox(page)).toBeVisible();
  await press(itemRow(page, first).getByRole('button', { name: 'Item actions' }), isMobile);
  await press(page.getByRole('menuitem', { name: 'Split…' }), isMobile);
  const split = page.getByRole('dialog');
  await expect(split.getByRole('heading', { name: /^Split “/ })).toBeVisible();
  // The note is drawn at once; Claude's cuts land when its answer does.
  await expect(split.locator('[data-para]')).toHaveCount(12);
  await expect(split.locator('[data-cut]')).toHaveCount(3);
  return split;
}

const block = (split: Locator, text: string) => split.locator('[data-para]').filter({ hasText: text });
const part = (split: Locator, n: number) => split.locator(`[data-part="${n}"]`);

test.describe('Triage', () => {
  test.describe('one note is taken apart', () => {
    test('desk: the window keeps its height as Claude’s cuts land and a paragraph is dragged onto the next part’s title field', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a paragraph is dragged with a pointer, which a phone has none of');
      const split = await splitOpenOn(page, isMobile, uniqueTitle('Pay the rent'));
      const height = (await split.boundingBox())!.height;

      // Dropped on the title field of the part below it, the paragraph opens that part, and the field keeps its own words.
      await block(split, 'The rent reference').dragTo(split.getByRole('textbox', { name: 'Title of new Item 1' }));

      await expect(part(split, 1).locator('[data-para]').first()).toContainText('The rent reference');
      await expect(part(split, 0).locator('[data-para]')).toHaveCount(1);
      await expect(split.getByRole('textbox', { name: 'Title of new Item 1' })).toHaveValue('Book the ferry');
      expect((await split.boundingBox())!.height).toBe(height);
    });

    test('desk: dragging a cut down one paragraph gives that paragraph to the part above', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a cut is dragged with a pointer, which a phone has none of');
      const split = await splitOpenOn(page, isMobile, uniqueTitle('Pay the rent'));
      const next = part(split, 1).locator('[data-para]').first();
      const box = (await next.boundingBox())!;

      // Let go on the lower half of the first paragraph of the part below (clear of the gap under it): the nearest gap is the one after it.
      await split.locator('[data-cut]').first().dragTo(next, { targetPosition: { x: box.width / 2, y: box.height * 0.7 } });

      await expect(part(split, 0).locator('[data-para]')).toHaveCount(3);
      await expect(part(split, 0).locator('[data-para]').last()).toContainText('Book the ferry to Texel');
      await expect(split.getByRole('textbox', { name: 'Title of new Item 1' })).toHaveValue('Book the ferry');
    });

    test('Split off 3 Items with the tickbox ticked makes them the original’s children, under the titles the window showed', async ({ page, isMobile }) => {
      const first = uniqueTitle('Pay the rent');
      const split = await splitOpenOn(page, isMobile, first);
      await split.getByRole('textbox', { name: 'Title of new Item 2' }).fill('Ask Sam');
      // Beside is the default; children are asked for.
      await split.getByRole('checkbox', { name: /^Make the new Items children of/ }).check();

      await press(split.getByRole('button', { name: 'Split off 3 Items' }), isMobile);

      await expect(page.getByRole('status').filter({ hasText: 'split into 3 Items' })).toBeVisible();
      await expect(itemRow(page, first)).toContainText('0 of 3 done');
      // Opened, the original lists them as its children, as titled in the window and left as cut: no clean-up rewrote them.
      await press(itemRow(page, first).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
      await press(page.getByRole('dialog').getByRole('tab', { name: /^Relations/ }), isMobile);
      const children = page.getByRole('dialog').getByRole('region', { name: 'Relations' });
      for (const title of ['Book the ferry', 'Ask Sam', 'Plan the offsite']) await expect(children.getByRole('button', { name: title, exact: true })).toBeVisible();
    });
  });
});
