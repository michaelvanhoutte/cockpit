import { captureBox, captureControl, expect, openFirstWorkspace, press, test } from './support/app';

/**
 * F3, because the tip is drawn over the Capture window a real mouse click
 * opens. Which control earns which tip, and how a tip comes and goes, is
 * apps/web/tests/unit/shortcutTip.test.tsx, and that a phone's shows none is
 * pages/Layout.test.tsx; this proves the shell shows it and Capture still opens.
 */
test.describe('Shortcuts', () => {
  test.describe('a mouse click on Capture names its key', () => {
    test('shows the tip, still opens Capture, and goes on ✕', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone has no keys to name, which Layout.test.tsx checks');
      await openFirstWorkspace(page, isMobile);
      const tip = page.getByText('Tip: press C to capture from anywhere');

      await press(captureControl(page), isMobile);
      await expect(captureBox(page)).toBeVisible();
      // By text: the open Capture window hides the rest of the page from the
      // accessibility tree, the tip included.
      await expect(tip).toBeVisible();
      // ✕ takes the tip and leaves Capture open: a press on the tip is not one
      // outside the window.
      await page.locator('[aria-label="Dismiss the tip"]').click();
      await expect(tip).toHaveCount(0);
      await expect(captureBox(page)).toBeVisible();
    });
  });
});
