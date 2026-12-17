import type { Page } from '@playwright/test';
import {
  ADA,
  MICHAEL,
  STARTING_WORKSPACE,
  addressOf,
  captureBox,
  dashboardBar,
  expect,
  pastCapture,
  press,
  signIn,
  signInThroughGoogle,
  signInWith,
  somebodyNew,
  test,
  workspaceTab,
} from './support/app';

/** The window the users are managed in, over the workspace: Platform settings, whose first section is the users. */
const usersWindow = (page: Page) => page.getByRole('dialog', { name: 'Platform settings' });

/** Opens it from the profile menu - an admin is the only one offered the entry. */
async function openManageUsers(page: Page, isMobile: boolean) {
  await press(page.getByRole('button', { name: 'Profile' }), isMobile);
  await press(page.getByRole('menuitem', { name: 'Platform settings…' }), isMobile);
  await expect(usersWindow(page)).toBeVisible();
  await expect(usersWindow(page).getByRole('heading', { name: 'Users', exact: true })).toBeVisible();
}

/**
 * Adds somebody from the box above the list, and waits for their row.
 *
 * **`exact`, because the chrome above this page carries an *Add a workspace*
 * control** and a name match is a substring match: the two are one locator
 * without it, and which one a press finds depends on whether the workspace list
 * has landed yet. Three walks pressed it that way and passed until one did not.
 */
async function addSomebody(
  page: Page,
  who: { name: string; address: string },
  isMobile: boolean,
) {
  await page.getByLabel('Name').fill(who.name);
  await page.getByLabel('Signs in with').fill(who.address);
  await press(page.getByRole('button', { name: 'Add', exact: true }), isMobile);

  const row = usersWindow(page).getByRole('listitem').filter({ hasText: who.address });
  await expect(row).toHaveCount(1);
  return row;
}

/** Leaves as whoever is signed in. */
async function signOut(page: Page, isMobile: boolean) {
  // Platform settings is a modal, so it has to be put away before the menu behind
  // it can be reached.
  const done = usersWindow(page).getByRole('button', { name: 'Close', exact: true });
  if (await done.isVisible()) await press(done, isMobile);
  await press(page.getByRole('button', { name: 'Profile' }), isMobile);
  await press(page.getByRole('menuitem', { name: 'Sign out' }), isMobile);
}

/**
 * Signs in from the logon page and lands in the app.
 *
 * Separate from `signOutAndIn` because it is also how somebody signs in when
 * there is nobody to sign out: a refused sign-in leaves the browser on the
 * logon page, with no Profile menu to leave from.
 */
async function signInToTheApp(page: Page, address: string, isMobile: boolean) {
  await signInWith(page, address, isMobile);
  await dashboardBar(page).or(captureBox(page)).first().waitFor({ state: 'visible' });
  await pastCapture(page, isMobile);
}

/** Leaves as whoever is signed in and comes back as somebody else. */
async function signOutAndIn(page: Page, address: string, isMobile: boolean) {
  await signOut(page, isMobile);
  await signInToTheApp(page, address, isMobile);
}

/**
 * F3, because the claim is about a whole browser: that an admin is offered a way
 * in from the workspace's menu and lands on the list, and that a role taken away
 * takes the entry with it on the next sign-in. The refusal of an ordinary user is
 * the server's and is proved against a real register at the API suite; the
 * component suite proves the drawing.
 *
 * Michael is the seeded admin and Ada is not (`apps/api/seed.sql`).
 *
 * Every way the role can be read wrong is settled at
 * apps/api/tests/unit/auth/admin.test.ts, and what the list holds at
 * apps/api/tests/integration/http/user-management.test.ts. None of it is
 * re-proved here.
 */
test.describe('User management', () => {
  test.describe('Platform settings is offered to an admin and to nobody else', () => {
    // Not offered on a phone, by decision (Settings holds Appearance alone there).
    test.skip(({ isMobile }) => isMobile, 'a phone has no Platform settings');

    test('takes an admin from the menu to the list of everyone who can sign in', async ({
      page,
      isMobile,
    }) => {
      await signIn(page, MICHAEL, isMobile);

      await openManageUsers(page, isMobile);

      // Both seeded people, which is also the account boundary being crossed on
      // purpose: Ada's row is here while none of her work ever is.
      //
      // Found by the address rather than the name, because an account is named
      // after the person who owns it - so "Michael" is in his row twice, and a
      // locator for the name alone matches the Account column as well.
      // The address is matched whole: a person another walk added can end in "ada"
      // (tourist.bf544ada@example.com), and contains Ada's address as plain text.
      for (const { who, address } of [
        { who: MICHAEL, address: 'michael@example.com' },
        { who: ADA, address: 'ada@example.com' },
      ]) {
        const row = usersWindow(page).getByRole('listitem').filter({ has: page.getByText(address, { exact: true }) });
        await expect(row).toHaveCount(1);
        await expect(row).toContainText(who);
      }

      // Usage is beside it, for the same admin, and holds the sign-in that got
      // here (pps/api/tests/integration/http/usage.test.ts settles the rest).
      const usage = usersWindow(page);
      await press(usage.getByRole('button', { name: 'Usage', exact: true }), isMobile);
      await expect(usage.getByRole('heading', { name: 'Usage', exact: true })).toBeVisible();
      await expect(usage.getByRole('list', { name: 'Sign-ins of Michael' }).getByRole('listitem')).not.toHaveCount(0);
    });

    /**
     * The capability, end to end and only provable here: somebody who did not
     * exist when the page was opened signs in and lands in an account of their
     * own. Every rule about what a name derives and what an address folds to is
     * settled far more cheaply at apps/api/tests/unit/accounts/new-user.test.ts,
     * and the refusals at the integration tier; none of it is re-proved.
     */
    test('adds somebody who signs in to their own account, and turns them away once their access is taken', async ({
      page,
      isMobile,
    }) => {
      await signInThroughGoogle(page, MICHAEL, isMobile);
      await openManageUsers(page, isMobile);

      // Somebody this run has not added before: the stack rebuilds its storage
      // once and serves both projects from it, so a fixed address would meet
      // the row the other project just added.
      const anna = somebodyNew('Anna');
      const row = await addSomebody(page, anna, isMobile);
      await expect(row).toContainText('not yet');

      // Now hers: a person the register did not hold a minute ago signs in and
      // arrives in an account of her own.
      await signOut(page, isMobile);
      await signInWith(page, anna.address, isMobile);

      // Asserted here rather than inside the helper: that somebody added a
      // moment ago can get in at all is what this walk claims.
      await pastCapture(page, isMobile);
      await expect(dashboardBar(page)).toBeVisible();
      await expect(workspaceTab(page, STARTING_WORKSPACE)).toBeVisible();

      /**
       * And the register now says when, not only that she has ("Show when
       * each person last signed in, on the admin page", issue 342). Nothing
       * below this tier can prove that a real sign-in moves what a whole
       * browser reads on the admin page a moment later - the API suite proves
       * the column is written and the component suite proves the cell draws a
       * timestamp it is given, neither can say the one causes the other.
       */
      await signOutAndIn(page, addressOf(MICHAEL), isMobile);
      await openManageUsers(page, isMobile);
      // The row first, then the text: a locator scoped to a row that has not
      // drawn yet finds no text either, so "not yet" not being there would
      // pass against a page still loading - which is the one thing this is
      // meant to prove does not happen.
      await expect(row).toHaveCount(1);
      await expect(row).not.toContainText('not yet');

      // Her access taken away, and what she meets is the logon page telling
      // her which of the two refusals this is. Giving it back is the API's and
      // the component suite's (sign-in.test.ts, UsersAtOnce.test.tsx).
      await press(page.getByRole('button', { name: `Actions for ${anna.name}` }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Disable' }), isMobile);
      await expect(row.getByText('No access')).toBeVisible();
      await signOut(page, isMobile);
      await signInWith(page, anna.address, isMobile);
      await expect(page.getByRole('alert')).toContainText(/access to this Cockpit was removed/i);
    });

  });
});
