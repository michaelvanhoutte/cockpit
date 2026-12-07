import { randomUUID } from 'node:crypto';
import { arrange, giveADashboard, giveAPanel, giveToAPanel } from './support/arrange';
import { dashboardBar, expect, openDashboard, signInWith, somebodyNew, test, uniqueTitle } from './support/app';

/**
 * F3, because the claim is about a whole browser: a person new to Cockpit meets the
 * hint on their first whiteboard once, and the line on their first "How did it end?"
 * once, and meets neither again after a reload ("Getting started: a first whiteboard
 * and a first "How did it end?" say nothing about what they are for…", issue 2204).
 * Who is due a hint, what *Got it* sends and a send that fails are
 * apps/web/tests/unit/tour/useHint.test.tsx's, the card and the line are
 * apps/web/tests/unit/pages/WhiteboardPage.test.tsx's and
 * apps/web/tests/unit/components/HowDidItEnd.test.tsx's, and the store taking the
 * two names is apps/api/tests/integration/http/settled-guides.test.ts's. A phone gets
 * no card and has no ✓ to ask the question with.
 */
test.describe('Onboarding', () => {
  test('a new account meets the whiteboard card once and the endings line once', async ({ page, isMobile }) => {
    test.skip(isMobile, 'a phone draws no card, and closes from the Status menu where the endings stand in place of Done');
    const { name, address } = somebodyNew('Hinter');
    await signInWith(page, address, isMobile, name);
    await dashboardBar(page).waitFor({ state: 'visible' });
    // The core tour is not what this walk is about.
    await arrange(page, 'settle_guide', { workspaceId: 'account', name: 'core', how: 'skipped' });

    const dashboard = uniqueTitle('Hints');
    const board = await giveADashboard(page, dashboard, ['Applications']);
    const panel = board.panels[0]!;
    const [first, second] = [uniqueTitle('Northwind'), uniqueTitle('Contoso')];
    await arrange(page, 'set_panel_stages', {
      panelId: panel.id,
      stages: {
        use: 'own',
        listId: randomUUID(),
        stages: [{ id: randomUUID(), name: 'Applied' }],
        endings: ['Not a fit', 'Withdrew'].map((ending) => ({ id: randomUUID(), name: ending })),
      },
    });
    await giveToAPanel(page, panel, [first, second]);
    const plan = await giveAPanel(page, board, 'Plan', 'whiteboard');

    // The whiteboard: the card once, closed by Got it, and not again after a reload.
    const workspace = new URL(page.url()).pathname.split('/')[2];
    const openPlan = async () => {
      await page.goto(`/w/${workspace}/d/${board.id}/whiteboard/${plan.id}`);
      await expect(page.locator('[data-whiteboard]')).toBeVisible();
    };
    const hint = page.getByRole('note', { name: 'Your first whiteboard' });
    await openPlan();
    await expect(hint).toContainText('A whiteboard is for thinking it through');
    const settled = page.waitForResponse((response) => new URL(response.url()).pathname === '/v1/commands/settle_guide');
    await hint.getByRole('button', { name: 'Got it' }).click();
    await expect(hint).toHaveCount(0);
    expect((await settled).status()).toBe(200);
    await page.reload();
    await expect(page.locator('[data-whiteboard]')).toBeVisible();
    await expect(hint).toHaveCount(0);
    await openPlan();
    await expect(hint).toHaveCount(0);

    // "How did it end?": the line the first time it is asked, not the second.
    await page.goto(`/w/${workspace}/d/${board.id}`);
    await openDashboard(page, dashboard, isMobile);
    const line = page.getByText('These are the Panel’s endings');
    const question = page.getByRole('dialog', { name: 'How did it end?' });
    const ask = async (title: string) => {
      const row = page.getByRole('region', { name: 'Applications' }).locator('[data-item-row]', { hasText: title });
      await row.hover();
      await row.getByRole('button', { name: 'Mark done' }).click();
      await expect(question).toBeVisible();
    };

    await ask(first);
    await expect(line).toBeVisible();
    await question.getByRole('button', { name: 'Withdrew' }).click();
    await expect(question).toHaveCount(0);

    await ask(second);
    await expect(line).toHaveCount(0);
    await question.getByRole('button', { name: 'Not a fit' }).click();
  });
});
