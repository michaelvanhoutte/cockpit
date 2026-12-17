import { captureBox, captureControl, dashboardBar, expect, inbox, press, signInWith, somebodyNew, test, uniqueTitle } from './support/app';

/**
 * F3, because the claim is about a whole browser: a new account's empty screens each say the next step and change after
 * what the person does ("Getting started: a new account's empty Inbox and board say nothing about what to do…", issue
 * 2239). The empty Inbox, the line at its foot, the Dashboard's two messages at both widths, the Panel's empty line and
 * when "Filed" is due and settled are apps/web/tests/unit/components/InboxPanel.test.tsx's, EmptyDashboard.test.tsx's and
 * PanelBoard.test.tsx's, what the drawing of how Cockpit is organised says at each level is ShowMe.test.tsx's, and the store taking the name is apps/api/tests/integration/http/settled-guides.test.ts's. What
 * only a browser shows is the drag onto the Panel and the screens following one another. A phone has no Inbox beside the
 * Dashboard to drag from.
 */
test.describe('Onboarding', () => {
  test('a new account is told the next step by each empty screen, and Filed shows once after the first filing', async ({ page, isMobile }) => {
    test.skip(isMobile, 'the Inbox and the Dashboard are not on one screen here');
    const { name, address } = somebodyNew('Stepper');
    await signInWith(page, address, isMobile, name);
    await dashboardBar(page).waitFor({ state: 'visible' });
    const [first, second] = [uniqueTitle('Renew the domain'), uniqueTitle('Call the plumber')];

    // A Google account nobody added is in an account of its own, called what Google calls them.
    await press(page.getByRole('button', { name: 'Profile' }), isMobile);
    await expect(page.getByText(`Signed in as ${name}`)).toBeVisible();
    await page.keyboard.press('Escape');

    // Nothing is laid over a new account, and the screens say what to do: the Inbox says what lands here, and the Dashboard says to make a Panel, with the organisation drawn lit on Panels.
    await expect(page.getByRole('region', { name: 'Welcome to Cockpit' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Tours' })).toHaveCount(0);
    await expect(inbox(page).getByText('Everything that needs you lands here')).toBeVisible();
    await expect(page.getByText('This Dashboard has no Panels yet')).toBeVisible();
    const says = page.locator('[data-concept-says]');
    await expect(says).toContainText('Panels are how the work inside one Dashboard is sorted');
    // A click on another level of the drawing lights it and swaps the sentence, in a box of a fixed 80 px: the
    // sentences wrap to as many lines at this width, so comparing two of them would prove nothing.
    await press(page.getByRole('button', { name: 'Workspace: Work' }), isMobile);
    await expect(says).toContainText('Workspaces are');
    expect((await says.boundingBox())!.height).toBe(80);

    // Capture, above the Inbox, opens Capture; once the note is in, the Dashboard asks for a Panel for it and the Inbox ends in the connect line.
    await press(captureControl(page), isMobile);
    await captureBox(page).fill(first);
    await captureBox(page).press('ControlOrMeta+Enter');
    await page.keyboard.press('Escape');
    await expect(captureBox(page)).toBeHidden();
    await expect(inbox(page).getByText(first)).toBeVisible();
    await expect(page.getByText('Make a Panel for your note')).toBeVisible();
    await expect(inbox(page).getByRole('button', { name: '+ Connect mail or Teams' })).toBeVisible();

    // + Add a Panel opens the + Panel window; Home's own line says what it holds.
    await press(page.getByRole('button', { name: '+ Add a Panel' }), isMobile);
    await page.getByRole('textbox', { name: 'Name' }).fill('Home');
    await press(page.getByRole('button', { name: 'Add', exact: true }), isMobile);
    const home = page.getByRole('region', { name: 'Home', exact: true });
    await expect(home.getByText('Nothing here yet. A Panel holds one kind of thing, like Home or a project. Drag something from the Inbox onto it.')).toBeVisible();

    // Drag the note onto Home : the Inbox is empty again and says Filed, once.
    await inbox(page).getByRole('listitem').filter({ hasText: first }).dragTo(page.locator('[data-panel-cell]').filter({ hasText: 'Home' }).first());
    await expect(home.getByText(first)).toBeVisible();
    await expect(inbox(page).getByText('Filed', { exact: true })).toBeVisible();

    // Capturing another: Filed is gone, and is not drawn again when the Inbox next empties.
    const settled = page.waitForResponse((response) => new URL(response.url()).pathname === '/v1/commands/settle_guide');
    await press(captureControl(page), isMobile);
    await captureBox(page).fill(second);
    await captureBox(page).press('ControlOrMeta+Enter');
    await page.keyboard.press('Escape');
    await expect(inbox(page).getByText(second)).toBeVisible();
    expect((await settled).status()).toBe(200);
    await expect(inbox(page).getByText('Filed', { exact: true })).toHaveCount(0);
    await page.reload();
    await dashboardBar(page).waitFor({ state: 'visible' });
    await expect(inbox(page).getByText(second)).toBeVisible();
    await expect(inbox(page).getByText('Filed', { exact: true })).toHaveCount(0);
  });
});
