import { randomUUID } from 'node:crypto';

import type { Locator } from '@playwright/test';

import {
  captureBox,
  closeSettings,
  dashboardBar,
  dashboardTab,
  expect,
  makeWorkspace,
  openCapture,
  openFirstWorkspace,
  panelInPicker,
  press,
  pressInPlace,
  signInWith,
  somebodyNew,
  swipeRow,
  switchTo,
  test,
  uniqueTitle,
} from './support/app';

/**
 * F3, because the claim is about a whole browser: that a person new to Cockpit
 * is walked through it on a computer, step by step, with what they really do
 * (two Panels on an account that starts with none, a note, a second note filed by hand, a mail brought in through the
 * trip out to Gmail and back), and that a second sign-in is left alone
 * ("Getting started: a new account on a computer is left to read the written
 * guide…", issue 2192). Each step's own check is
 * apps/web/tests/unit/tour/theTour.test.ts's, what finishing sends is
 * apps/api/tests/integration/http/finishing-the-core-tour.test.ts's, and none
 * of it is re-proved here. The reading of a note is not run here, so the tour
 * waits its twenty seconds and asks for the drag itself.
 *
 * A phone is given a first run of its own, the same guide ("Getting started on a phone: mail
 * cannot be connected there and nothing explains Capture or the Inbox…", issue 2193): its steps are
 * apps/web/tests/unit/tour/thePhoneTour.test.ts's, and its walk is the last one here, which is the
 * phone project's alone. The walks before it are the desk's.
 */
test.describe('Onboarding', () => {
  test.describe('a new account on a computer walks the whole tour, and a second sign-in starts nothing', () => {
    test('reaches the end after two Panels, two notes, a second place and the mail', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone is not given the tour');
      test.setTimeout(240_000);
      const { name, address } = somebodyNew('Tourist');
      await signInWith(page, address, isMobile, name);
      await dashboardBar(page).waitFor({ state: 'visible' });
      const bubble = (title: string) => page.getByRole('region', { name: title });

      await expect(bubble('Welcome to Cockpit')).toBeVisible();
      // A new account starts with no Panel ("Getting started: a new account opens on an empty Panel 1 it did not make…", issue 2206).
      await expect(page.locator('[data-panel-cell]')).toHaveCount(0);
      await press(page.getByRole('button', { name: 'Show me →' }), isMobile);

      // A Panel called Home.
      await expect(bubble('Make a place for things')).toBeVisible();
      await press(page.getByRole('button', { name: '+ Panel' }), isMobile);
      await expect(bubble('Make a place for things')).toContainText('Call it Home and press Add.');
      await page.getByRole('textbox', { name: 'Name' }).fill('Home');
      await press(page.getByRole('button', { name: 'Add', exact: true }), isMobile);

      // And a second, called Birthdays, which Also show on… names later.
      await expect(bubble('Make a second place')).toBeVisible();
      await press(page.getByRole('button', { name: '+ Panel' }), isMobile);
      await expect(bubble('Make a second place')).toContainText('Call it Birthdays and press Add.');
      await page.getByRole('textbox', { name: 'Name' }).fill('Birthdays');
      await press(page.getByRole('button', { name: 'Add', exact: true }), isMobile);

      // A note of its own. The tour closes Capture once it has the note, as the proof of concept does.
      await expect(bubble('Capture a note')).toBeVisible();
      await openCapture(page, isMobile);
      await captureBox(page).fill('dinner w steven fri, confirm, urgent');
      await captureBox(page).press('ControlOrMeta+Enter');
      await expect(bubble('Cockpit is reading it')).toBeVisible();
      await expect(captureBox(page)).toBeHidden();

      // Twenty seconds with no reading, then the slow wording.
      await expect(bubble('It makes sense of it')).toBeVisible({ timeout: 40_000 });
      await press(page.getByRole('button', { name: 'Next →' }), isMobile);
      await expect(bubble('Tell it where it goes')).toBeVisible();
      await openCapture(page, isMobile);
      await captureBox(page).fill('buy present for anna before the 12th for Home');
      await captureBox(page).press('ControlOrMeta+Enter');
      await expect(captureBox(page)).toBeHidden();

      // Not filed by itself here, so after twenty seconds it asks for the drag.
      await expect(bubble('Tell it where it goes')).toContainText('Drag it onto Home yourself.', { timeout: 40_000 });
      const note = page.getByRole('listitem').filter({ hasText: 'buy present for anna' }).first();
      await note.dragTo(page.locator('[data-panel-cell]').filter({ hasText: 'Home' }).first());

      // Also shown on a second Panel.
      await expect(bubble('One thing, two places')).toBeVisible();
      await press(note.getByRole('button', { name: 'Item actions' }), isMobile);
      await pressInPlace(page, 'Also show on…', isMobile);
      await expect(bubble('One thing, two places')).toContainText('Pick Birthdays.');
      await press(page.getByRole('button', { name: 'Birthdays', exact: true }), isMobile);
      await expect(page.getByRole('region', { name: 'Birthdays', exact: true }).getByText('buy present for anna')).toBeVisible();

      // The mail comes in through the trip out to Gmail and back, with the stack's stand-in mailbox.
      await expect(bubble('Now bring your mail in')).toBeVisible();
      await press(page.getByRole('button', { name: 'Connect Gmail or Outlook' }), isMobile);
      const settings = page.getByRole('dialog', { name: 'Settings' });
      await press(settings.getByRole('button', { name: 'Connect Gmail' }), isMobile);
      // The star is the card picked to start, and the stand-in mailbox holds no starred mail; the second card brings in what it has labelled Cockpit.
      const asked = page.getByRole('dialog', { name: 'Connect Gmail' });
      await press(asked.getByText("Mail you label with a panel's name"), isMobile);
      await press(asked.getByRole('button', { name: 'Connect' }), isMobile);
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
        await expect(bubble('Make a second place')).toBeVisible();
        await press(page.getByRole('button', { name: '+ Panel' }), isMobile);
        await page.getByRole('textbox', { name: 'Name' }).fill('Birthdays');
        await press(page.getByRole('button', { name: 'Add', exact: true }), isMobile);

        await expect(bubble('Capture a note')).toBeVisible();
        await openCapture(page, isMobile);
        await expect(bubble('Capture a note')).toContainText('Type something like');
        await clearOf('Capture a note', page.getByRole('dialog', { name: 'Capture', exact: true }), where);
        await clearOf('Capture a note', captureBox(page));
      });
    }
  });

  test.describe('Show me in a + window opens a drawing of how Cockpit is organised that is clicked, and the naming carries on after it', () => {
    test('lights Workspaces on a click, then returns to the Panel being named with its name still typed', async ({ page, isMobile }) => {
      // Its own Workspace, so the Panel it adds is not left in a seeded one for whatever runs next.
      const workspace = uniqueTitle('Bookkeeping');
      await openFirstWorkspace(page, isMobile);
      await makeWorkspace(page, workspace, isMobile);
      await switchTo(page, workspace, isMobile);
      const dashboard = uniqueTitle('Allotment');
      await press(page.getByRole('button', { name: 'Add a dashboard' }), isMobile);
      await page.getByLabel('Name of the new dashboard').fill(dashboard);
      await page.getByLabel('Name of the new dashboard').press('Enter');
      await expect(dashboardTab(page, dashboard)).toBeVisible();

      const name = uniqueTitle('Beds');
      await press(page.getByRole('button', { name: '+ Panel' }), isMobile);
      await page.getByLabel('Name of the new panel').fill(name);
      await press(page.getByRole('button', { name: /Show me how Cockpit is organised/ }), isMobile);

      // The window steps aside and the drawing opens over the screen, lit on what is being added.
      const drawing = page.getByRole('dialog', { name: 'How Cockpit is organised' });
      await expect(drawing).toBeVisible();
      await expect(page.getByLabel('Name of the new panel')).toBeHidden();
      const says = drawing.locator('[data-concept-says]');
      await expect(says).toContainText('Panels are');
      const height = (await says.boundingBox())!.height;

      // A click on a level lights it and swaps the sentence, and the box does not change height.
      await press(drawing.getByRole('button', { name: 'Workspace: Work' }), isMobile);
      await expect(says).toContainText('Workspaces are');
      await expect(drawing.getByRole('button', { name: 'Workspace: Private' })).toHaveAttribute('aria-pressed', 'true');
      await expect(drawing.getByRole('button', { name: 'Panel: Guests' })).toHaveAttribute('aria-pressed', 'false');
      expect((await says.boundingBox())!.height).toBe(height);

      // Back to the window, the name as it was, and adding still makes the Panel.
      await press(drawing.getByRole('button', { name: 'Back to naming' }), isMobile);
      await expect(drawing).toBeHidden();
      await expect(page.getByLabel('Name of the new panel')).toHaveValue(name);
      await page.getByLabel('Name of the new panel').press('Enter');
      await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
    });
  });

  test.describe('a new account on a phone walks the first run, with its mail, a note and a swipe, and a computer then starts nothing', () => {
    test('reaches the end with the card clear of the keyboard, the File window and the Undo bar', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'the first run on a phone is the phone project’s: a swipe is a touch gesture');
      test.setTimeout(240_000);
      const { name, address } = somebodyNew('Phoner');
      await signInWith(page, address, isMobile, name);
      const card = (title: string) => page.getByRole('region', { name: title });

      await expect(card('Welcome to Cockpit')).toBeVisible();
      await press(page.getByRole('button', { name: 'Show me →' }), isMobile);

      // The mail comes in through the trip out to Gmail and back, with the stack's stand-in mailbox. The card is the form:
      // Connect Gmail, Connect Outlook and Not now, and Settings is never opened.
      await expect(card('Bring your mail in')).toBeVisible();
      await expect(card('Bring your mail in').getByRole('button')).toHaveText(['Skip', 'Connect Gmail', 'Connect Outlook', 'Not now']);
      await press(card('Bring your mail in').getByRole('button', { name: 'Connect Gmail' }), isMobile);
      await page.getByPlaceholder('somebody@example.com').fill(address);
      await page.getByPlaceholder('Their name at Google').fill(name);
      await press(page.getByRole('button', { name: 'Continue' }), isMobile);

      // Back in the first run, not in Settings, with what to do and a Next at once.
      await expect(card('Your mail, in Cockpit')).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
      await expect(card('Your mail, in Cockpit')).toContainText('Gmail is connected. Star a mail in Gmail and it turns up here within a few minutes.');
      await expect(page.getByRole('button', { name: 'Next →' })).toBeVisible();

      // Gmail follows the star, and the stand-in mailbox holds no starred mail, so none comes in: the person is not made to
      // wait for it. The card changing when mail does arrive is apps/web/tests/unit/components/Tour.test.tsx's.
      await press(page.getByRole('button', { name: 'Next →' }), isMobile);

      // One note of its own, on Capture, on a screen 640 high: the whole card at the foot reaches up over Capture's button
      // there. The card keeps to its instruction, at the top, as soon as the box has the keyboard, typed or not, and clear of
      // the box and its button.
      const tall = page.viewportSize()!;
      await page.setViewportSize({ width: 360, height: 640 });
      await expect(card('Write down one thing')).toBeVisible();
      await expect(card('Write down one thing')).toContainText('This is where anything in your head goes');
      await captureBox(page).tap();
      await expect(card('Write down one thing')).not.toContainText('This is where anything in your head goes');
      await expect(card('Write down one thing')).toContainText('Your turn:');
      const capture = page.locator('form').filter({ has: captureBox(page) }).getByRole('button', { name: 'Capture', exact: true });
      await captureBox(page).fill('dinner w steven fri, confirm, urgent');
      await expect(card('Write down one thing')).not.toContainText('This is where anything in your head goes');
      const clearOfTheForm = async () => {
        const [above, box, button] = [(await card('Write down one thing').boundingBox())!, (await captureBox(page).boundingBox())!, (await capture.boundingBox())!];
        return above.y + above.height <= box.y && above.y + above.height <= button.y;
      };
      await expect.poll(clearOfTheForm, { message: 'the card is above the box and its button' }).toBe(true);

      // Pressing Capture takes the keyboard from the box, and a card that came back whole on that would be under the finger
      // before it lifts: nothing was captured and the text stayed. So down, a moment, up, which a press with no gap between
      // them would hide by landing before the card was drawn again.
      const button = (await capture.boundingBox())!;
      await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(300);
      expect(await clearOfTheForm(), 'the card is still above the box and its button with the finger down').toBe(true);
      await page.mouse.up();
      await expect(card('Cockpit is reading it')).toBeVisible();
      await page.setViewportSize(tall);

      // Twenty seconds with no reading, then the slow wording.
      await expect(card('It makes sense of it')).toBeVisible({ timeout: 40_000 });
      await press(page.getByRole('button', { name: 'Next →' }), isMobile);
      await expect(card('Clear it')).toBeVisible();
      // A new account has no Panel to file on, so the card asks only for the swipe left; given one, it asks for either.
      await expect(card('Clear it')).toContainText('Swipe the row left if it’s not for you. Swiping right puts it on a Panel, once you have one.');
      const made = await page.request.post('/v1/commands/add_panel', {
        data: { commandId: randomUUID(), issuedAt: new Date().toISOString(), workspaceId: 'ws-1', dashboardId: 'ws-1-dashboard-1', panelId: randomUUID(), name: 'Home', kind: 'items' }, // clock-ok: a command's own stamp, as the browser sends it
      });
      expect(made.ok()).toBe(true);
      await expect(card('Clear it')).toContainText('Swipe the row right to put it somewhere');

      // A swipe right opens the File window, and the card steps out of its way. Filing there ends the step.
      await swipeRow(page, 'dinner w steven', 160);
      const picker = page.getByRole('dialog');
      await expect(picker).toBeVisible();
      await expect(card('Clear it')).toHaveCount(0);
      // After a finger's touch a tap no longer lands (support/app.ts, `touchARowAcross`), so what follows is clicked.
      await panelInPicker(picker, 'Dashboard 1', 'Home').click();

      // The Undo bar is up, and the card sits above it with its button free to press.
      await expect(card('More on a computer')).toBeVisible();
      const undo = page.getByRole('status').filter({ hasText: 'dinner w steven' });
      await expect(undo).toBeVisible();
      // Polled: the card slides up as it arrives, so the first measure is of one part way there.
      await expect
        .poll(async () => {
          const [above, bar] = [(await card('More on a computer').boundingBox())!, (await undo.boundingBox())!];
          return above.y + above.height <= bar.y;
        }, { message: 'the card sits above the Undo bar' })
        .toBe(true);
      await page.getByRole('button', { name: 'Let’s go' }).click();
      await expect(card('More on a computer')).toHaveCount(0);

      // The guide is settled for every device: the same account at a computer's width starts nothing.
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.reload();
      await dashboardBar(page).waitFor({ state: 'visible' });
      await expect(page.getByRole('button', { name: 'Tours' })).toBeVisible();
      await expect(card('Welcome to Cockpit')).toHaveCount(0);
    });
  });
});
