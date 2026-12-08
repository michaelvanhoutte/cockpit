import {
  capture,
  dashboardBar,
  expect,
  expectNoSidewaysScroll,
  expectNothingSpillsOutOfTheInbox,
  inbox,
  openFirstWorkspace,
  press,
  test,
  uniqueTitle,
} from './support/app';

/**
 * F3, and it can be nowhere else: this is a claim about how much room a screen
 * has and what fits in it. jsdom has no layout engine and reports every width
 * as zero, so the level below can prove which shape the app *chose* - which it
 * does, in apps/web/tests/unit/router.test.tsx - and nothing about whether the
 * two columns actually fit beside each other.
 *
 * One walk, under both projects, because the answer is meant to differ by
 * device: 1280px has room for the Inbox beside the dashboards, 480px does not.
 */
test.describe('Triage', () => {
  test.describe('the Inbox is beside the dashboards where there is room, and a view of its own where there is not', () => {
    test('fits both on the screen they share, without scrolling sideways', async ({
      page,
      isMobile,
    }) => {
      // The workspace that is already there, deliberately: this walk only
      // looks, so it needs no workspace of its own - and one more workspace is
      // one more row in the workspaces window every later spec in the run then
      // pays for.
      await openFirstWorkspace(page, isMobile);

      const column = page.getByRole('complementary', { name: 'Inbox' });
      // The tab you are on, not the dashboard's heading. The heading was the
      // anchor until the name stopped being drawn twice - once in the tab and
      // again over the board a centimetre below it ("Modernise the app shell",
      // issue 125) - and a heading only a screen reader can reach is in no
      // viewport. The tab is the visible thing that says which dashboard this
      // is, and it sits in the dashboard's own column, so it answers the same
      // question this walk was asking.
      const dashboard = dashboardBar(page).getByRole('link', { name: 'Dashboard 1' });

      if (isMobile) {
        // No room for a column, so the Inbox is what it was: a tab at the left
        // of the bar, opening a screen of its own.
        await expect(column).toHaveCount(0);
        const tab = dashboardBar(page).getByRole('link', { name: 'Inbox' });
        await expect(tab).toBeVisible();
        await press(tab, isMobile);
        await expect(inbox(page)).toBeInViewport();
        await expectNoSidewaysScroll(page);
        return;
      }

      // Room for both, so both are on the screen at once - the dashboard the
      // workspace opened on, and the Inbox beside it - and neither pushed the
      // other off.
      await expect(column).toBeInViewport();
      await expect(dashboard).toBeInViewport();
      await expectNoSidewaysScroll(page);

      // And nothing inside the column spills out of it, with an item in it
      // whose title is far longer than the column is wide. The page-level
      // check above cannot see this: the column scrolls inside itself.
      const tooLong = uniqueTitle('A title far longer than this column is ever going to be');
      await capture(page, tooLong, isMobile);
      await expectNothingSpillsOutOfTheInbox(page);

      // And, being cut, it spells the whole thing out on hover. This case and
      // no other: what only a real browser can say is that the text is cut at
      // this width at all. Which answer a given pair of widths deserves, and
      // that a label drawn whole is left alone, are decided a level down
      // (apps/web/tests/unit/cutOff.test.ts and
      // apps/web/tests/unit/components/ItemRow.test.tsx).
      const cutLabel = inbox(page).getByText(tooLong);
      await cutLabel.hover();
      await expect(cutLabel).toHaveAttribute('title', tooLong);
      // Collapsed to a chip, the dashboard takes the whole width, the bar is no
      // taller than it was, and the column comes back at the width it had.
      // Layout, so only a browser can say so; that the chip and the key are
      // there at all is apps/web/tests/unit/router.test.tsx.
      const band = dashboardBar(page).locator('xpath=..');
      const dashboardColumn = page.locator('[data-drag-scroll="dashboard"]');
      const [barHeight, dashboardWidth, columnWidth] = await Promise.all([
        band.boundingBox().then((box) => box?.height),
        dashboardColumn.boundingBox().then((box) => box?.width),
        column.boundingBox().then((box) => box?.width),
      ]);
      await page.getByRole('button', { name: 'Collapse the Inbox' }).click();
      await expect(column).toHaveCount(0);
      const chip = page.getByRole('button', { name: /^Inbox/ });
      await expect(chip).toBeVisible();
      expect((await band.boundingBox())?.height).toBe(barHeight);
      // The folded Inbox keeps a narrow strip (with Capture in it), so the
      // dashboard gains the column's width less that strip.
      expect((await dashboardColumn.boundingBox())?.width).toBeGreaterThan(
        (dashboardWidth ?? 0) + (columnWidth ?? 0) - 64,
      );
      await expectNoSidewaysScroll(page);
      await page.keyboard.press('i');
      await expect(column).toBeVisible();
      expect((await column.boundingBox())?.width).toBe(columnWidth);
      expect((await band.boundingBox())?.height).toBe(barHeight);

      // Not one of the views to switch between any more: it is not somewhere
      // you go, it is somewhere you are.
      await expect(dashboardBar(page).getByRole('link', { name: 'Inbox' })).toHaveCount(0);

      // Gone from the screen reached without a workspace, which has no Inbox
      // to show. Capture is that screen: it is deliberately in no workspace
      // ("Capture something before you know which workspace it belongs to",
      // issue 165).
      await page.goto('/capture');
      await expect(page.getByRole('heading', { name: 'Capture' })).toBeVisible();
      await expect(column).toHaveCount(0);
    });
  });
});
