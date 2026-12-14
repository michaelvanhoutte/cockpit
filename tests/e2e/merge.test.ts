import { type Page, type Route } from '@playwright/test';
import { arrange, giveToTheInbox } from './support/arrange';
import {
  dashboardBar,
  expect,
  inbox,
  itemRow,
  openFirstWorkspace,
  phoneBar,
  press,
  startEditingTheItem,
  test,
  uniqueTitle,
} from './support/app';

/**
 * F3: a merge through File…'s merge tab works for a person ("Merge: an Item merged into another…", issue 2090). What
 * the Item merged into keeps, and what Undo takes back, is proved against a real store in
 * apps/api/tests/integration/http/merge-into-an-item.test.ts; what the tickbox sends and what is drawn ahead in
 * apps/web/tests/unit/components/FilingWindow.test.tsx and apps/web/tests/unit/mergeDrawn.test.ts. **What is only true
 * in a browser** is that the window, the drawing ahead and the read after tie together: the note leaves the screen
 * before the server has answered, Undo brings it back the same way, and the Item merged into then shows its words at
 * the end of its description on the Item tab ("Merge into an Item: the merged words show only on the Details tab…",
 * issue 2159), and with the tickbox on the description then changes to the rewrite by itself ("Merge into an Item: a
 * ticked rewrite is skipped without a word…", issue 2161). What the bar says where a rewrite does not run is mergeDrawn's.
 *
 * The whiteboard's *Merge into <card>* is not walked here: the drop that asks it comes with "Panels: where an Item goes
 * is asked in four windows…" (issue 2087).
 */

/** Holds every change of this name until `release` is called, so what is on screen before the answer can be read. */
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

/** File… on the Inbox row of `note`, its merge tab, and the Item picked there, the tickbox off as it opens and then ticked or not. */
async function mergeThroughTheWindow(page: Page, note: string, into: string, isMobile: boolean, { ticked = false }: { ticked?: boolean } = {}): Promise<void> {
  await press(itemRow(page, note).getByRole('button', { name: 'Item actions' }), isMobile);
  await press(page.getByRole('menuitem', { name: 'File…' }), isMobile);
  const window = page.getByRole('dialog');
  await press(window.getByRole('tab', { name: 'Merge into an Item' }), isMobile);
  await expect(window.getByText('Its words are added below the description of the Item you pick.')).toBeVisible();
  const tickbox = window.getByRole('checkbox', { name: 'Let Claude rewrite that description to include them' });
  await expect(tickbox).not.toBeChecked();
  if (ticked) await press(tickbox, isMobile);
  await window.getByRole('searchbox').fill(into);
  await press(window.locator('[data-choice]', { hasText: into }), isMobile);
  await expect(window).toHaveCount(0);
}

test.describe('Triage', () => {
  test.describe('a merge through the window works end to end', () => {
    test('Fix gutter leaves at once, Undo brings it back at once, and merged again with the rewrite ticked Plant hedge shows its words at the end of the description, then the rewrite', async ({ page, isMobile }) => {
      const [hedge, gutter] = [uniqueTitle('Plant hedge'), uniqueTitle('Fix gutter')];
      // A note of real size, longer than the merge's own rewrite ever read ("Merge into an Item: a ticked rewrite is skipped without a word…", issue 2161).
      const gutterWords = 'The left downpipe leaks onto the terrace. '.repeat(64).trim();
      await openFirstWorkspace(page, isMobile);
      const [hedgeId, gutterId] = await giveToTheInbox(page, [hedge, gutter]);
      await arrange(page, 'set_item_category', { itemId: hedgeId, category: 'Natuur' });
      await arrange(page, 'set_description', { itemId: hedgeId, description: 'Beech, along the back fence.' });
      await arrange(page, 'set_description', { itemId: gutterId, description: gutterWords });
      await page.reload();
      if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
      await expect(itemRow(page, gutter)).toBeVisible();

      // Gone before the server has answered, and Plant hedge still there.
      const merge = await holdAnswersTo(page, 'merge_items');
      await mergeThroughTheWindow(page, gutter, hedge, isMobile);
      await expect(inbox(page).getByText(gutter, { exact: true })).toHaveCount(0);
      await expect(itemRow(page, hedge)).toBeVisible();
      const merged = page.waitForResponse((response) => response.url().endsWith('/v1/commands/merge_items'));
      await merge.release();
      expect((await merged).status()).toBe(200);

      // Back before the server has answered the Undo.
      const unmerge = await holdAnswersTo(page, 'unmerge_items');
      await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
      await expect(itemRow(page, gutter)).toBeVisible();
      const undone = page.waitForResponse((response) => response.url().endsWith('/v1/commands/unmerge_items'));
      await unmerge.release();
      expect((await undone).status()).toBe(200);

      // Merged again with the rewrite ticked, and left merged: Plant hedge keeps its category, and shows the words it gained
      // at the end of its description on the Item tab, where you read it, as well as on Details; then the rewrite, here
      // the stand-in's, which keeps every word under a line saying so (`REWRITE_STAND_IN`). It may land before the form opens.
      await mergeThroughTheWindow(page, gutter, hedge, isMobile, { ticked: true });
      await expect(inbox(page).getByText(gutter, { exact: true })).toHaveCount(0);
      await press(itemRow(page, hedge).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
      await startEditingTheItem(page, isMobile);
      const form = page.getByRole('dialog');
      await expect(form.getByText('Natuur').first()).toBeVisible();
      const description = form.getByRole('textbox', { name: 'Description' });
      const said = gutterWords.replaceAll('.', '\\.').replaceAll(' ', '\\s*');
      await expect(description).toHaveText(new RegExp(`^(Rewritten by the stand-in, keeping every word:\\s*)?Beech, along the back fence\\.\\s*${gutter}\\s*${said}$`));
      await expect(description).toContainText('Rewritten by the stand-in, keeping every word:');
      await press(form.getByRole('tab', { name: 'Details' }), isMobile);
      // Twice: what Fix gutter captured, and the description it had of its own.
      await expect(form.getByRole('tabpanel').getByText(`Added from ${gutter}`)).toHaveCount(2);
    });
  });
});
