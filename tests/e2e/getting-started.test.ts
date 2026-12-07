import type { Locator } from '@playwright/test';

import {
  captureBox,
  closeSettings,
  dashboardBar,
  expect,
  openCapture,
  press,
  pressInPlace,
  signInWith,
  somebodyNew,
  test,
} from './support/app';

/**
 * F3, because the claim is about a whole browser: that a person new to Cockpit
 * is walked through it on a computer, step by step, with what they really do
 * (a Panel, a note, a second note filed by hand, a mail brought in through the
 * trip out to Gmail and back), and that a second sign-in is left alone
 * ("Getting started: a new account on a computer is left to read the written
 * guide…", issue 2192). Each step's own check is
 * apps/web/tests/unit/tour/theTour.test.ts's, what finishing sends is
 * apps/api/tests/integration/http/finishing-the-core-tour.test.ts's, and none
 * of it is re-proved here. The reading of a note is not run here, so the tour
 * waits its twenty seconds and asks for the drag itself.
 *
 * A phone is not given the tour (issue 2193), so these walks are the desk's.
 */
test.describe('Onboarding', () => {
  test.describe('a new account on a computer walks the whole tour, and a second sign-in starts nothing', () => {
    test('reaches the end after a Panel, two notes, a second place and the mail', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone is not given the tour');
      test.setTimeout(240_000);
      const { name, address } = somebodyNew('Tourist');
      await signInWith(page, address, isMobile, name);
      await dashboardBar(page).waitFor({ state: 'visible' });
      const bubble = (title: string) => page.getByRole('region', { name: title });

      await expect(bubble('Welcome to Cockpit')).toBeVisible();
      await press(page.getByRole('button', { name: 'Show me →' }), isMobile);

      // A Panel called Home.
      await expect(bubble('Make a place for things')).toBeVisible();
      await press(page.getByRole('button', { name: '+ Panel' }), isMobile);
      await expect(bubble('Make a place for things')).toContainText('Call it Home and press Add.');
      await page.getByRole('textbox', { name: 'Name' }).fill('Home');
      await press(page.getByRole('button', { name: 'Add', exact: true }), isMobile);

      // A note of its own. Capture stays open until Escape, so the second can follow.
      await expect(bubble('Capture a note')).toBeVisible();
      await openCapture(page, isMobile);
      await captureBox(page).fill('dinner w steven fri, confirm, urgent');
      await captureBox(page).press('ControlOrMeta+Enter');
      await expect(bubble('Cockpit is reading it')).toBeVisible();
      await expect(captureBox(page)).toBeVisible();
      await page.keyboard.press('Escape');

      // Twenty seconds with no reading, then the slow wording.
      await expect(bubble('It makes sense of it')).toBeVisible({ timeout: 40_000 });
      await press(page.getByRole('button', { name: 'Next →' }), isMobile);
      await expect(bubble('Tell it where it goes')).toBeVisible();
      await openCapture(page, isMobile);
      await captureBox(page).fill('buy present for anna before the 12th for Home');
      await captureBox(page).press('ControlOrMeta+Enter');
      await page.keyboard.press('Escape');

      // Not filed by itself here, so after twenty seconds it asks for the drag.
      await expect(bubble('Tell it where it goes')).toContainText('Drag it onto Home yourself.', { timeout: 40_000 });
      const note = page.getByRole('listitem').filter({ hasText: 'buy present for anna' }).first();
      await note.dragTo(page.locator('[data-panel-cell]').filter({ hasText: 'Home' }).first());

      // Also shown on a second Panel.
      await expect(bubble('One thing, two places')).toBeVisible();
      await press(note.getByRole('button', { name: 'Item actions' }), isMobile);
      await pressInPlace(page, 'Also show on…', isMobile);
      await expect(bubble('One thing, two places')).toContainText('Pick Panel 1.');
      await press(page.getByRole('button', { name: 'Panel 1', exact: true }), isMobile);

      // The mail comes in through the trip out to Gmail and back, with the stack's stand-in mailbox.
      await expect(bubble('Now bring your mail in')).toBeVisible();
      await press(page.getByRole('button', { name: 'Connect Gmail or Outlook' }), isMobile);
      const settings = page.getByRole('dialog', { name: 'Settings' });
      await press(settings.getByRole('button', { name: 'Connect Gmail' }), isMobile);
      await press(page.getByRole('dialog', { name: 'Connect Gmail' }).getByRole('button', { name: 'Connect' }), isMobile);
      await page.getByPlaceholder('somebody@example.com').fill(address);
      await page.getByPlaceholder('Their name at Google').fill(name);
      await press(page.getByRole('button', { name: 'Continue' }), isMobile);
      await expect(settings.getByText('Connected.')).toBeVisible();
      await closeSettings(page, isMobile);

      // Mail is in, and filed by hand or by File all once Cockpit has grouped it.
      await expect(bubble('Sorted for you')).toBeVisible();
      await expect(page.getByText('Quarterly figures for the board')).toBeVisible();
      const fileAll = page.getByRole('button', { name: 'File all' }).first();
      if (await fileAll.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false)) {
        await press(fileAll, isMobile);
      } else {
        const mail = page.getByRole('listitem').filter({ hasText: 'Quarterly figures for the board' }).first();
        // Forced: the row is marked by the tour's ring and its list is still being sorted, so Playwright never sees it settle.
        await mail.dragTo(page.locator('[data-panel-cell]').filter({ hasText: 'Home' }).first(), { force: true });
      }

      await expect(bubble('That’s Cockpit')).toBeVisible();
      await press(page.getByRole('button', { name: 'Let’s go' }), isMobile);
      await expect(page.getByRole('region', { name: /./ }).filter({ hasText: 'Cockpit' })).toHaveCount(0);

      // The practice notes are gone; a second sign-in on this account starts nothing.
      await expect(page.getByText('buy present for anna')).toHaveCount(0);
      await page.reload();
      await dashboardBar(page).waitFor({ state: 'visible' });
      await expect(bubble('Welcome to Cockpit')).toHaveCount(0);
      await press(page.getByRole('button', { name: 'Profile' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Sign out' }), isMobile);
      await signInWith(page, address, isMobile, name);
      await dashboardBar(page).waitFor({ state: 'visible' });
      await expect(page.getByRole('button', { name: 'Tours' })).toBeVisible();
      await expect(bubble('Welcome to Cockpit')).toHaveCount(0);
    });
  });

  test.describe('a step that opens a window keeps its instruction beside it or above it, clear of what it says to type', () => {
    for (const [width, where] of [
      [1280, 'beside'],
      [774, 'above'],
    ] as const) {
      test(`puts the instruction ${where} Capture and clear of + Panel's window at ${width} wide`, async ({ page, isMobile }) => {
        test.skip(isMobile, 'a phone is not given the tour');
        await page.setViewportSize({ width, height: 1100 });
        const { name, address } = somebodyNew('Placer');
        await signInWith(page, address, isMobile, name);
        await dashboardBar(page).waitFor({ state: 'visible' });
        const bubble = (title: string) => page.getByRole('region', { name: title });
        // Polled: the bubble follows a window that is still opening, so the first measure is of a window part way there.
        const clearOf = (title: string, window: Locator, side?: 'beside' | 'above') =>
          expect
            .poll(async () => {
              const [one, other] = [(await bubble(title).boundingBox())!, (await window.boundingBox())!];
              const apart = {
                beside: one.x + one.width <= other.x + 1 || other.x + other.width <= one.x + 1,
                above: one.y + one.height <= other.y + 1,
              };
              return side ? apart[side] : apart.beside || apart.above;
            }, { message: `${title} stays clear of the window` })
            .toBe(true);

        await press(page.getByRole('button', { name: 'Show me →' }), isMobile);
        await press(page.getByRole('button', { name: '+ Panel' }), isMobile);
        const adding = page.getByRole('dialog');
        await expect(bubble('Make a place for things')).toContainText('Call it Home and press Add.');
        await clearOf('Make a place for things', adding);
        await page.getByRole('textbox', { name: 'Name' }).fill('Home');
        await press(page.getByRole('button', { name: 'Add', exact: true }), isMobile);

        await expect(bubble('Capture a note')).toBeVisible();
        await openCapture(page, isMobile);
        await expect(bubble('Capture a note')).toContainText('Type something like');
        await clearOf('Capture a note', page.getByRole('dialog', { name: 'Capture', exact: true }), where);
        await clearOf('Capture a note', captureBox(page));
      });
    }
  });
});
