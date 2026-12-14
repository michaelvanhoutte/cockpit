import { type Page, type Route } from '@playwright/test';
import { arrange, giveToTheInbox } from './support/arrange';
import {
  dashboardBar,
  expect,
  itemRow,
  openFirstWorkspace,
  phoneBar,
  press,
  startEditingTheItem,
  test,
  uniqueTitle,
} from './support/app';

/**
 * F3: *Rewrite* on an Item's form works for a person ("Item form: a description can't be rewritten once words were added at its
 * end…", issue 2160). What the ask opens, what the job writes and when it refuses are proved against a real store in
 * apps/api/tests/integration/http/rewrite-a-description.test.ts; how the button reads, what the editor shows and what the bar
 * offers in apps/web/tests/unit/components/ItemForm.test.tsx. **What is only true in a browser** is that the button, the
 * queue and the read back tie together: pressed, it reads *Rewriting…* before the Worker has answered, the description then
 * changes by itself, and Undo puts the old words back.
 *
 * Claude is not asked in this stack: its rewrite is the stand-in's (`REWRITE_STAND_IN`, apps/api/src/ai/rewrite-stand-in.ts),
 * the same words under a line saying so. What the real model writes is the contract tier's question.
 */

/** Holds every ask of this name until `release` is called, so what is on screen before the Worker has answered can be read. */
async function holdAnswersTo(page: Page, change: string): Promise<{ release: () => Promise<void> }> {
  const held: Route[] = [];
  let open = false;
  await page.route(`**/v1/commands/${change}`, (route) => (open ? route.continue() : void held.push(route)));
  return {
    release: async () => {
      open = true;
      await Promise.all(held.splice(0).map((route) => route.continue()));
    },
  };
}

test.describe('Triage', () => {
  test.describe('Rewrite works end to end', () => {
    test('on an Item with words added at the end it reads Rewriting…, then the description changes, and Undo puts the old one back', async ({ page, isMobile }) => {
      const title = uniqueTitle('Skyscrapers partnership');
      const words = 'Skyscrapers partnership.\n\nThe founder wants a warm tone.\n\n## How to tell my story\n\nOpen with the 1962 shipyard photo.';
      await openFirstWorkspace(page, isMobile);
      const [itemId] = await giveToTheInbox(page, [title]);
      await arrange(page, 'set_description', { itemId, description: words });
      await page.reload();
      if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
      await startEditingTheItem(page, isMobile);
      const form = page.getByRole('dialog');
      const description = form.getByRole('textbox', { name: 'Description' });
      await expect(description).toContainText('Open with the 1962 shipyard photo.');

      // Reading Rewriting… at the press, before the Worker has answered.
      const ask = await holdAnswersTo(page, 'ask_for_a_rewrite');
      await press(form.getByRole('button', { name: 'Rewrite', exact: true }), isMobile);
      await expect(form.getByRole('button', { name: 'Rewriting…' })).toBeDisabled();
      const asked = page.waitForResponse((response) => response.url().endsWith('/v1/commands/ask_for_a_rewrite'));
      await ask.release();
      expect((await asked).status()).toBe(200);

      // The description changes by itself once the job has run, and the bar offers Undo.
      await expect(description).toContainText('Rewritten by the stand-in, keeping every word:');
      await expect(description).toContainText('Open with the 1962 shipyard photo.');
      await expect(form.getByRole('button', { name: 'Rewrite', exact: true })).toBeEnabled();
      const bar = page.getByRole('status').filter({ hasText: 'The description was rewritten' });
      await expect(bar).toBeVisible();

      // A press on the bar is a press outside the form, which closes it as it does for any Undo; the old words are written all the same.
      const undone = page.waitForResponse((response) => response.url().endsWith('/v1/commands/set_description'));
      await press(bar.getByRole('button', { name: 'Undo' }), isMobile);
      expect((await undone).status()).toBe(200);
      await page.reload();
      if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
      await startEditingTheItem(page, isMobile);
      await expect(form.getByRole('textbox', { name: 'Description' })).toContainText('The founder wants a warm tone.');
      await expect(form.getByRole('textbox', { name: 'Description' })).not.toContainText('Rewritten by the stand-in');
    });
  });
});
