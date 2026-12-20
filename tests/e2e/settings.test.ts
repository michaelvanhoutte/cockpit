import { expect, press, signIn, test, MICHAEL, dashboardBar } from './support/app';

/**
 * F3, because only the drawn window has a width: that the sections are listed
 * in order, that every name fits inside its highlight, and that a phone's
 * whole list is on the screen with Close at the left, are measured. It runs on
 * the phone too because the list is laid out and filled differently there.
 * What each section draws, and that its controls still work, is
 * apps/web/tests/unit/components/SettingsWindow.test.tsx and the walks of the
 * sections themselves.
 */
test.describe('Settings', () => {
  test.describe('the sections are listed in order and each name fits inside its highlight', () => {
    test('lists the sections this device has, every name inside its highlight, and all of them on a phone’s screen under Close', async ({ page, isMobile }) => {
      await signIn(page, MICHAEL, isMobile);
      await expect(dashboardBar(page)).toBeVisible();

      await press(page.getByRole('button', { name: 'Profile' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Settings…', exact: true }), isMobile);
      const settings = page.getByRole('dialog', { name: 'Settings' });
      const nav = settings.getByRole('navigation', { name: 'Settings' });
      const listed = isMobile
        ? ['Appearance', 'Connections', 'Android widget']
        : ['Appearance', 'Connections', 'Reading digest', 'MCP connections', 'Follow-ups', 'Android widget'];
      await expect(nav.getByRole('button')).toHaveText([...listed, 'Close']);
      // Opened from the profile menu: on Appearance on a phone, on Connections at a desk, the one selected.
      await expect(settings.getByRole('button', { name: isMobile ? 'Appearance' : 'Connections', exact: true })).toHaveAttribute('aria-current', 'true');

      // Every name is measured selected, since which one draws widest depends on the font, not on its letter count.
      for (const name of listed) {
        const entry = settings.getByRole('button', { name, exact: true });
        await press(entry, isMobile);
        await expect(settings.getByRole('heading', { name, exact: true })).toBeVisible();
        await expect(entry).toHaveAttribute('aria-current', 'true');
        const overrun = await entry.evaluate((button) => {
          const text = document.createRange();
          text.selectNodeContents(button);
          const style = getComputedStyle(button);
          const room = button.getBoundingClientRect().right - parseFloat(style.paddingRight);
          return text.getBoundingClientRect().right - room;
        });
        // A pixel of sub-pixel rounding still sits inside the button's own padding.
        expect(overrun, name).toBeLessThanOrEqual(1);
      }

      if (isMobile) {
        const width = page.viewportSize()!.width;
        for (const button of await nav.getByRole('button').all()) {
          const box = (await button.boundingBox())!;
          expect(box.x, await button.innerText()).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, await button.innerText()).toBeLessThanOrEqual(width);
        }
        // Close, at the left as on every phone form, shares the first row with the title; the sections are the second.
        const title = (await nav.getByText('Settings', { exact: true }).boundingBox())!;
        const close = (await nav.getByRole('button', { name: 'Close' }).boundingBox())!;
        const first = (await nav.getByRole('button', { name: 'Appearance' }).boundingBox())!;
        expect(close.x + close.width).toBeLessThanOrEqual(title.x);
        expect(first.y).toBeGreaterThan(close.y + close.height - 1);
        expect(first.y).toBeGreaterThan(title.y + title.height - 1);
        // The last section pressed is the Android widget, which this phone can install.
        await expect(settings.getByRole('link', { name: 'Download' })).toBeVisible();
      }
    });
  });
});
