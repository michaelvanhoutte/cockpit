import {
  openAddDashboard,
  dashboardTab,
  expect,
  makeWorkspace,
  openFirstWorkspace,
  press,
  switchTo,
  test,
  uniqueTitle,
  addPanelButton,
  showTheCards,
} from './support/app';

/**
 * F3, because the claim is about a whole browser: that "Show me how Cockpit is organised", in the window that names a
 * new Panel, opens one still drawing over the screen and comes back to the name as it was typed ("Getting started: Show me opens a clickable example app that is too much to take in: show one still drawing of how
 * Cockpit is organised instead", issue 2238). What the drawing says at each level is
 * apps/web/tests/unit/components/ShowMe.test.tsx's and is not re-proved here.
 */
test.describe('Onboarding', () => {
  test.describe('Show me in a + window opens a drawing of how Cockpit is organised that is clicked, and the naming carries on after it', () => {
    test('lights Workspaces on a click, then returns to the Panel being named with its name still typed', async ({ page, isMobile }) => {
      // Its own Workspace, so the Panel it adds is not left in a seeded one for whatever runs next.
      const workspace = uniqueTitle('Bookkeeping');
      await openFirstWorkspace(page, isMobile);
      await makeWorkspace(page, workspace, isMobile);
      await switchTo(page, workspace, isMobile);
      const dashboard = uniqueTitle('Allotment');
      await openAddDashboard(page, isMobile);
      await page.getByLabel('Name of the new dashboard').fill(dashboard);
      await page.getByLabel('Name of the new dashboard').press('Enter');
      await expect(dashboardTab(page, dashboard)).toBeVisible();

      const name = uniqueTitle('Beds');
      await showTheCards(page, isMobile); // a walk about the new Panel's name, from the card that adds it
      await press(addPanelButton(page, isMobile), isMobile);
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
});
