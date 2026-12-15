import { expect, press, signIn, test, MICHAEL, dashboardBar } from './support/app';

/**
 * F3, because only the drawn window has a width: that the sections are listed
 * in order, and that every name fits inside its highlight, are measured.
 * What each section draws, and that its controls still work, is
 * apps/web/tests/unit/components/SettingsWindow.test.tsx and the walks of the
 * sections themselves.
 */
test.describe('Settings', () => {
  test.describe('the sections are listed in order and each name fits inside its highlight', () => {
    test('lists Appearance, Connections, MCP connections, Follow-ups and Android widget, and every name stays inside its highlight', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone lists Appearance, Connections and Android widget only, and opens on Appearance (phone test below, SettingsWindow.test.tsx)');
      await signIn(page, MICHAEL, isMobile);
      await expect(dashboardBar(page)).toBeVisible();

      await press(page.getByRole('button', { name: 'Profile' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Settings…', exact: true }), isMobile);
      const settings = page.getByRole('dialog', { name: 'Settings' });
      const sections = settings.getByRole('navigation', { name: 'Settings' }).getByRole('button');
      await expect(sections).toHaveText(['Appearance', 'Connections', 'MCP connections', 'Follow-ups', 'Android widget', 'Close']);
      // Opened from the profile menu on Connections, the one selected.
      await expect(settings.getByRole('button', { name: 'Connections', exact: true })).toHaveAttribute('aria-current', 'true');

      // Every name is measured selected, since which one draws widest depends on the font, not on its letter count.
      for (const name of ['Appearance', 'Connections', 'MCP connections', 'Follow-ups', 'Android widget']) {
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
    });

    test('on a phone, Close and every section name are on screen with no sideways scrolling', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'only the phone project has a phone-width window');
      await signIn(page, MICHAEL, isMobile);
      await expect(dashboardBar(page)).toBeVisible();

      await press(page.getByRole('button', { name: 'Profile' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Settings…', exact: true }), isMobile);
      const settings = page.getByRole('dialog', { name: 'Settings' });
      const nav = settings.getByRole('navigation', { name: 'Settings' });
      await expect(nav.getByRole('button')).toHaveText(['Appearance', 'Connections', 'Android widget', 'Close']);

      const width = page.viewportSize()!.width;
      for (const button of await nav.getByRole('button').all()) {
        const box = (await button.boundingBox())!;
        expect(box.x, await button.innerText()).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, await button.innerText()).toBeLessThanOrEqual(width);
      }
      expect(await nav.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      // Close, at the left as on every phone form, and the title share the first row; the sections are the second.
      const titleBox = (await nav.getByText('Settings', { exact: true }).boundingBox())!;
      const closeBox = (await nav.getByRole('button', { name: 'Close' }).boundingBox())!;
      const sectionBox = (await nav.getByRole('button', { name: 'Appearance' }).boundingBox())!;
      expect(Math.abs(titleBox.y - closeBox.y)).toBeLessThan(20);
      expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(titleBox.x);
      expect(sectionBox.y).toBeGreaterThan(closeBox.y + closeBox.height - 1);

      await press(nav.getByRole('button', { name: 'Android widget' }), isMobile);
      await expect(settings.getByRole('heading', { name: 'Android widget', exact: true })).toBeVisible();
      await expect(settings.getByRole('link', { name: 'Download' })).toBeVisible();
    });
  });
});
