import { giveToTheInbox } from './support/arrange';
import {
  expect,
  itemRow,
  openFirstWorkspace,
  press,
  test,
  uniqueTitle,
} from './support/app';

test.describe('Agents', () => {
  test.describe('an item is sent to Claude from its row, and the row says it went', () => {
    // F3, because the menu entry, the window over the screen and the chip are
    // drawn only in a real browser. The address, the prompt and the Run's rules
    // are not re-proved here: they are claude-send.test.ts's and
    // claude-sends.test.ts's. Opening Claude's desktop app is outside the
    // browser, so the walk stops at the chip.
    test('offers Send to Claude… at a desk, opens the window, sends the edited prompt, and shows Sent to Cowork', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'a phone has no Send to Claude…');
      await openFirstWorkspace(page, isMobile);
      const title = uniqueTitle('Pay the invoice');
      await giveToTheInbox(page, [title]);

      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Send to Claude…' }), isMobile);
      const review = page.getByRole('dialog', { name: `Send “${title}” to Claude` });
      await expect(review).toBeVisible();
      const prompt = review.getByLabel('Prompt');
      await expect(prompt).toHaveValue(new RegExp(`^${title}`));
      await prompt.fill(`${title}\n\nWho do we pay first?`);
      // No folder to type: the line beside the buttons says where it opens, and with no start that is on, that Claude asks (issue 2146).
      await expect(review.getByLabel('Folder')).toHaveCount(0);
      await expect(review.getByText('Choose the repository in Claude')).toBeVisible();
      // Code is what it opens on; Cowork is still offered, and a line says the row may not follow it (this stack has no app that captures connected, which says it already).
      await expect(review.getByRole('radio', { name: 'Code' })).toBeChecked();
      await press(review.getByRole('radio', { name: 'Cowork' }), isMobile);
      await expect(review.getByRole('status')).toContainText(/follow the work/);
      await expect(review.getByText('Choose the folder in Claude')).toBeVisible();

      // Open records the Run first; the `claude://` navigation after it has no app to open here.
      const sent = page.waitForResponse(
        (response) => response.request().method() === 'POST' && /\/v1\/commands\/send_item_to_claude$/.test(response.url()),
      );
      await press(review.getByRole('button', { name: /Open in Cowork/ }), isMobile);
      expect((await sent).status()).toBe(200);

      await expect(review).toHaveCount(0);
      await expect(itemRow(page, title).getByText('Sent to Cowork')).toBeVisible();
      // Claude is on it, so the row offers no second send.
      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await expect(page.getByRole('menuitem', { name: 'Send to Claude…' })).toHaveCount(0);
      await page.keyboard.press('Escape');

      // Dismiss ends the Run, as it ends any.
      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Dismiss/ }), isMobile);
      await expect(itemRow(page, title)).toHaveCount(0);
    });
  });

  test.describe('a first line typed on two sends is offered as a start, and the window then turns it on by itself', () => {
    /**
     * The ask is named by the stand-in (`LABEL_STAND_IN`) on this stack, as the restated words are: a line
     * about scoping is *Scope*. That the real model gives two wordings of one ask one label is the contract
     * tier's (apps/api/tests/contract/label-an-ask.v1.test.ts); what the offer and its answers do to the
     * store is apps/api/tests/integration/http/claude-offer.test.ts's.
     */
    test('asks after the second send, saves on Yes, and opens the next Item with the start picked, its reason on hover', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone has no Send to Claude…');
      await openFirstWorkspace(page, isMobile);
      const first = uniqueTitle('Plan the garden');
      const second = uniqueTitle('Plan the shed');
      const third = uniqueTitle('Plan the fence');
      await giveToTheInbox(page, [first, second, third]);

      const sendWithLine = async (title: string) => {
        await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
        await press(page.getByRole('menuitem', { name: 'Send to Claude…' }), isMobile);
        const window = page.getByRole('dialog', { name: `Send “${title}” to Claude` });
        const prompt = window.getByLabel('Prompt');
        await expect(prompt).toHaveValue(new RegExp(`^${title}`));
        await prompt.fill(`run scoping on:\n\n${await prompt.inputValue()}`);
        await press(window.getByRole('button', { name: /Open in Code/ }), isMobile);
        return window;
      };

      // The first send asks nothing: there is no earlier one to match.
      await expect(await sendWithLine(first)).toHaveCount(0);
      await expect(itemRow(page, first).getByText('Sent to Code')).toBeVisible();

      // The second asks the same, so the window stays to ask.
      await sendWithLine(second);
      const offer = page.getByRole('dialog', { name: 'Sent to Claude' });
      await expect(offer).toContainText('You asked Claude to scope twice now. Start items like these with “run scoping on:” from now on?');
      await press(offer.getByRole('button', { name: 'Yes' }), isMobile);
      await expect(offer).toHaveCount(0);

      // A third Item, filed like the two the start was kept from, opens with the start picked by Cockpit: on, with why on hover.
      await press(itemRow(page, third).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Send to Claude…' }), isMobile);
      const review = page.getByRole('dialog', { name: `Send “${third}” to Claude` });
      const toggle = review.getByRole('button', { name: 'Scope', exact: true });
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect(toggle).toHaveAttribute('title', /^Picked by Cockpit: /);
      await expect(review.getByLabel('Prompt')).toHaveValue(/^run scoping on:\n\n/);
      await expect(review.getByRole('button', { name: 'Scope in Code ↗' })).toBeVisible();
      // Clicking it takes the line out of the prompt, and it is no longer Cockpit's pick that is on once it is clicked back on.
      await press(toggle, isMobile);
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await expect(review.getByRole('button', { name: 'Open in Code ↗' })).toBeVisible();
      await press(toggle, isMobile);
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect(toggle).not.toHaveAttribute('title', /.+/);
      await page.keyboard.press('Escape');

      for (const title of [first, second]) {
        await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
        // Exact: notes this alike can be flagged as duplicates, which adds *Dismiss as duplicate* to the menu.
        await press(page.getByRole('menuitem', { name: 'Dismiss', exact: true }), isMobile);
        await expect(itemRow(page, title)).toHaveCount(0);
      }
    });
  });
});
