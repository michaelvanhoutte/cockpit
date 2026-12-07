import { closeSettings, dashboardBar, expect, inbox, press, signInWith, skipTheTour, somebodyNew, test } from './support/app';

/**
 * F3, because the claim is about a whole browser: somebody who skipped the tour is offered connecting mail once, on an
 * Inbox that has nothing in it, and the offer leads to a connected mailbox and is not there after ("Getting started:
 * someone who said Not now to connecting mail is never offered it again…", issue 2205). When the Inbox draws it is
 * apps/web/tests/unit/components/InboxPanel.test.tsx's and ConnectMailOffer.test.tsx's, what each button sends is
 * apps/web/tests/unit/components/ConnectMailOffer.test.tsx's, and the store taking the name is
 * apps/api/tests/integration/http/settled-guides.test.ts's. A phone connects mail in its tour and is offered nothing here.
 */
test.describe('Onboarding', () => {
  test.skip(({ isMobile }) => !!isMobile, 'a phone connects mail in its tour and is offered nothing on its Inbox');

  test('offers connecting mail once on an empty Inbox, leads to a connected mailbox, and is gone after', async ({ page, isMobile }) => {
    const { name, address } = somebodyNew('Offered');
    await signInWith(page, address, isMobile, name);
    await dashboardBar(page).waitFor({ state: 'visible' });
    await skipTheTour(page, isMobile);

    const offer = inbox(page).getByRole('note', { name: 'Connect mail' });
    await expect(inbox(page).getByText('Nothing to deal with.')).toBeVisible();
    await expect(offer).toBeVisible();

    // Connect mail opens Connections; the trip out to Gmail and back, through the stack's stand-in, comes back connected.
    await press(offer.getByRole('button', { name: 'Connect mail' }), isMobile);
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await press(settings.getByRole('button', { name: 'Connect Gmail' }), isMobile);
    await press(page.getByRole('dialog', { name: 'Connect Gmail' }).getByRole('button', { name: 'Connect' }), isMobile);
    await page.getByPlaceholder('somebody@example.com').fill(address);
    await page.getByPlaceholder('Their name at Google').fill(name);
    await press(page.getByRole('button', { name: 'Continue' }), isMobile);
    await expect(settings.getByText('Connected.')).toBeVisible();
    await closeSettings(page, isMobile);
    await expect(inbox(page).getByRole('note', { name: 'Connect mail' })).toHaveCount(0);
    await page.reload();
    await dashboardBar(page).waitFor({ state: 'visible' });
    await expect(inbox(page).getByRole('note', { name: 'Connect mail' })).toHaveCount(0);
  });

  test('Not now closes it at once, and it is not drawn again after a reload', async ({ page, isMobile }) => {
    const { name, address } = somebodyNew('Declined');
    await signInWith(page, address, isMobile, name);
    await dashboardBar(page).waitFor({ state: 'visible' });
    await skipTheTour(page, isMobile);

    const offer = inbox(page).getByRole('note', { name: 'Connect mail' });
    await expect(offer).toBeVisible();
    const settled = page.waitForResponse((response) => new URL(response.url()).pathname === '/v1/commands/settle_guide');
    await press(offer.getByRole('button', { name: 'Not now' }), isMobile);
    await expect(offer).toHaveCount(0);
    expect((await settled).status()).toBe(200);
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);

    await page.reload();
    await dashboardBar(page).waitFor({ state: 'visible' });
    await expect(inbox(page).getByText('Nothing to deal with.')).toBeVisible();
    await expect(inbox(page).getByRole('note', { name: 'Connect mail' })).toHaveCount(0);
  });
});
