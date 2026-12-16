import type { Page } from '@playwright/test';
import { giveAnEmptyDashboard, giveToAPanel } from './support/arrange';
import {
  ADA,
  expect,
  itemRow,
  openDashboard,
  press,
  signIn,
  test,
  uniqueTitle,
} from './support/app';

/**
 * F3, and the one walk this capability gets: only a real browser proves that
 * the clipboard write from a real click and the link it holds resolving in a
 * fresh page belong together ("Copy an Item's link from its menu and its
 * form", issue 1247). What the form's Copy link writes and what the bar
 * says are F1, in apps/web/tests/unit/components/ItemForm.test.tsx.
 *
 * **In the second person's account**, like the filing walks: every spec in a
 * run shares one database.
 */
test.describe('Item editing', () => {
  // Reading the clipboard back is the walk's own act, so it is granted here
  // rather than for the whole suite.
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test.describe('a link copied from an Item’s form opens that Item in a fresh page', () => {
    test('copies from the form, says so, and the pasted address opens the Item’s form', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'the clipboard and the address are the same on a phone, so the desk’s run is enough');
      const title = uniqueTitle('Reply to Bart');
      await signIn(page, ADA, isMobile);
      const dashboard = await giveAnEmptyDashboard(page, uniqueTitle('Today'), [uniqueTitle('Falcon')]);
      await giveToAPanel(page, dashboard.panels[0]!, [title]);
      await page.reload();
      await openDashboard(page, dashboard.name, isMobile);

      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open', exact: true }), isMobile);
      await press(page.getByRole('dialog').getByRole('button', { name: 'Copy link' }), isMobile);
      await expect(page.getByText('Link copied')).toBeVisible();

      const link = await copiedLink(page);
      expect(new URL(link).pathname).toMatch(/^\/w\/[^/]+$/);

      const fresh = await page.context().newPage();
      await fresh.goto(link);
      await expect(fresh.getByRole('dialog').getByRole('textbox', { name: 'Title' })).toHaveValue(title);
      await fresh.close();
    });
  });
});

/** The address on the clipboard, and that its titled form is an anchor to it. */
async function copiedLink(page: Page): Promise<string> {
  const { plain, html } = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const text = async (type: string) => (await (await item!.getType(type)).text()) as string;
    return { plain: await text('text/plain'), html: await text('text/html') };
  });
  expect(html).toContain(`<a href="${plain}">`);
  return plain;
}
