import { giveAnEmptyDashboard, giveAWorkspace, giveToTheInbox } from './support/arrange';
import {
  capture,
  captureBox,
  dashboardBar,
  expect,
  fileOnto,
  inbox,
  itemRow,
  openDashboard,
  openFirstWorkspace,
  openInbox,
  pastCapture,
  phoneBar,
  press,
  swipeRow,
  switchTo,
  test,
  uniqueTitle,
  whileSwipingRow,
} from './support/app';

/**
 * F3, and specifically on both projects, because the way this action is
 * reached differs by device: the menu opens under a mouse on the desktop and
 * under a finger on the phone, and a control that only answers to hover or to
 * a pointer event the phone never sends is unreachable in a way no test below
 * a real browser can see.
 *
 * What it does not do is re-prove what dismissing means. That an item is kept
 * rather than erased, and left out of the workspace's open items, is settled in
 * apps/api's tests against the real database; here the only question is
 * whether a person can actually do it.
 */
test.describe('Triage', () => {
  test.describe('dismissing an item takes it out of the inbox, by touch as by mouse', () => {
    test('leaves the inbox once dismissed', async ({ page, isMobile }) => {
      await openInbox(page, isMobile);
      const thought = uniqueTitle('Ignore me');
      await capture(page, thought, isMobile);

      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Dismiss' }), isMobile);

      await expect(itemRow(page, thought)).toHaveCount(0);
    });
  });
});

/**
 * F3, and specifically on both projects, for the same device-dependent-menu
 * reason as dismissing above ("Mark an item In progress, and see since when",
 * issue 568).
 *
 * What it does not do is re-prove the times an item's status is worked out
 * from: that is settled without a browser in
 * packages/shared/tests/unit/domain/item.test.ts, and that the two commands
 * write them the way that needs is
 * apps/api/tests/integration/http/item-changes.test.ts. What is only true
 * here is that a person can actually reach the menu entry, and see the pill
 * it turns on and off.
 */
test.describe('Triage', () => {
  test.describe('starting work on an item shows a pill on its row, and taking that back removes it', () => {
    test('wears a pill once started, and none once back to To do', async ({ page, isMobile }) => {
      // A Workspace of the walk's own, put back when it ends: a Panel filed onto
      // in the starting workspace would be a most-used Panel under Capture's
      // File on in every later walk, a row that pushes the Captured line down.
      await openFirstWorkspace(page, isMobile);
      const workspace = await giveAWorkspace(page, uniqueTitle('Pill walk'));
      await page.reload();
      await switchTo(page, workspace.name, isMobile);
      const board = await giveAnEmptyDashboard(page, uniqueTitle('Proposals'), ['Drafts']);
      await page.reload();
      if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
      await expect(inbox(page)).toBeVisible();
      const thought = uniqueTitle('Draft the proposal');
      await capture(page, thought, isMobile);

      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
      await press(page.getByRole('menuitemradio', { name: 'In progress' }), isMobile);

      await expect(itemRow(page, thought).getByText('In progress')).toBeVisible();

      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
      await press(page.getByRole('menuitemradio', { name: 'To do' }), isMobile);

      await expect(itemRow(page, thought).getByText('In progress')).toHaveCount(0);

      // The ✓ ("Mark an item done with a ✓ that appears on hover", issue 716)
      // is a hover and so a thing jsdom cannot show. A phone has no hover and
      // keeps the menu, so there the ✓ must never show. It is not drawn on an
      // Inbox row either ("Take the ✓ off Inbox rows", issue 880), so the row
      // is filed on a Panel first.
      if (!isMobile) {
        await itemRow(page, thought).hover();
        await expect(itemRow(page, thought).getByRole('button', { name: 'Mark done' })).toHaveCount(0);
      }

      await fileOnto(page, thought, 'Drafts', isMobile, { on: board.name });
      await openDashboard(page, board.name, isMobile);
      await expect(itemRow(page, thought)).toBeVisible();
      const mark = itemRow(page, thought).getByRole('button', { name: 'Mark done' });
      // Drawn but unseen, asked of the DOM because the role query skips what is
      // invisible: a ✓ missing altogether would pass toBeHidden too.
      await expect(itemRow(page, thought).locator('button[aria-label="Mark done"]')).toHaveCount(1);
      await expect(mark).toBeHidden();
      if (isMobile) return;
      await itemRow(page, thought).hover();
      await expect(mark).toBeVisible();

      await mark.click();

      await expect(itemRow(page, thought)).toHaveCount(0);
      await expect(page.getByRole('status')).toContainText('marked done');
    });
  });
});

/**
 * F3, and only under the phone project: a swipe is a touch gesture and the
 * desktop project has no touch at all. What the rules are is
 * apps/web/tests/unit/swipe.test.ts, and that the handlers hand their numbers
 * to them is apps/web/tests/unit/components/ItemRow.test.tsx. What is only true
 * here is that a real finger, against a real `touch-action` and a real list that
 * scrolls under the same thumb, reaches them.
 */
test.describe('Triage', () => {
  test.describe('a swipe that acts sends its change', () => {
    test('dismisses on a swipe left, and offers it back', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'a swipe is a touch gesture, and this project has no touch');
      await openInbox(page, isMobile);
      const thought = uniqueTitle('Swiped away');
      await capture(page, thought, isMobile);

      await swipeRow(page, thought, -160);

      await expect(itemRow(page, thought)).toHaveCount(0);
      // The same way back the menu's Dismiss offers, because it is the same
      // change ("Undo what just happened", issue 144).
      await expect(page.getByRole('status')).toContainText(thought);
    });

    test('opens the picker for that row on a swipe right', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'a swipe is a touch gesture, and this project has no touch');
      await openInbox(page, isMobile);
      const thought = uniqueTitle('Swiped into a panel');
      await capture(page, thought, isMobile);

      await swipeRow(page, thought, 160);

      // The same window File… opens, and open on the row that was swiped, so
      // filing is one gesture on a phone and the same question either way. What
      // choosing a panel in it then does is the filing walk's own claim
      // (tests/e2e/filing.test.ts), not this one's.
      const picker = page.getByRole('dialog');
      await expect(picker).toBeVisible();
      await expect(picker).toContainText(thought);
      // And it is the whole window, not a stub of one: the search and this
      // workspace's dashboards, the same as from the menu.
      await expect(picker.getByRole('searchbox')).toBeVisible();
      await expect(picker.getByRole('heading', { level: 3 }).first()).toBeVisible();
      // On the screen, not shifted off it: a phone form fills the viewport from its corner.
      const box = await picker.boundingBox();
      const viewport = page.viewportSize();
      expect(box).toEqual({ x: 0, y: 0, width: viewport?.width, height: viewport?.height });
    });
  });

  /**
   * What the row says at each distance is apps/web/tests/unit/swipe.test.ts,
   * and that the handlers draw it is
   * apps/web/tests/unit/components/ItemRow.test.tsx. What is only true here is
   * that the band a swipe uncovers is really on screen under a moving thumb -
   * a strip of floor the row's own width has left bare, which jsdom lays out
   * as nothing at all.
   */
  test.describe('a thumb can read what letting go will do, before letting go', () => {
    for (const { situation, across, says } of [
      { situation: 'swiping right, towards the picker', across: 160, says: 'File…' },
      { situation: 'swiping left, towards dismissing', across: -160, says: 'Dismiss' },
    ]) {
      test(situation, async ({ page, isMobile }) => {
        test.skip(!isMobile, 'a swipe is a touch gesture, and this project has no touch');
        await openInbox(page, isMobile);
        const thought = uniqueTitle('Read me mid-swipe');
        await capture(page, thought, isMobile);

        await whileSwipingRow(page, thought, across, async () => {
          await expect(itemRow(page, thought).getByText(says, { exact: true })).toBeVisible();
        });
      });
    }
  });
});

/**
 * F3, at a desk ("Set an Item Waiting for reply, and wait again after chasing", issue 1463).
 * What a wait writes is apps/api/tests/integration/http/waiting-for-reply.test.ts,
 * which entry asks for what is apps/web/tests/unit/components/ItemRow.test.tsx,
 * and which line the pill is on is the same file's. What is only true here is
 * that a person can ask it from the row and see the row answer.
 *
 * In UTC and en-GB, so the days the row writes can be written here the same way.
 */
test.describe('Triage', () => {
  test.describe('waiting for a reply puts Waiting since and a due date on the row', () => {
    test.use({ timezoneId: 'UTC', locale: 'en-GB' });

    const dayOn = (days: number) => {
      const day = new Date(); // clock-ok: the row counts from the browser's own today, which the walk cannot inject
      day.setUTCDate(day.getUTCDate() + days);
      return day;
    };
    const since = () => `Waiting since ${new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(dayOn(0))}`;
    const dueOn = (days: number) => `Due ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(dayOn(days))}`;

    test('waits three days from the row’s menu, then fourteen from Wait again…', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone asks the same question from the same menu');
      const thought = uniqueTitle('Reply from Jan about the audit trail');
      await openFirstWorkspace(page, isMobile);
      await giveToTheInbox(page, [thought]);
      await page.reload();
      await expect(inbox(page)).toBeVisible();

      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Wait for reply…' }), isMobile);
      await expect(page.getByLabel('Days to wait')).toBeFocused();
      await page.keyboard.press('Enter');

      await expect(itemRow(page, thought).getByText(since(), { exact: true })).toBeVisible();
      await expect(itemRow(page, thought).getByText('In 3 days', { exact: true })).toBeVisible();

      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Wait again…' }), isMobile);
      await press(page.getByRole('button', { name: '14 days' }), isMobile);

      await expect(itemRow(page, thought).getByTitle(dueOn(14))).toBeVisible();
      await expect(itemRow(page, thought).getByText(since(), { exact: true })).toBeVisible();
      await expect(itemRow(page, thought).getByText('In 3 days', { exact: true })).toHaveCount(0);
    });
  });
});

/**
 * "Draw the Inbox's other rows under an Other heading" (issue 1769). In the
 * guest's account, the one that arrives with proposals (no model is reached in
 * this tier): Halcyon Health's Inbox holds two rows proposed for one Panel and
 * the one that is shown in every Workspace, proposed for none. What the heading says and when it is drawn is
 * apps/web/tests/unit/components/ItemList.test.tsx; layout and stickiness
 * need a real browser, at both widths.
 */
test.describe('Triage', () => {
  test.describe('the Other heading separates the last proposal group from the rows after it, and stays pinned', () => {
    test('pins Other · 1 at the top of the Inbox once the list is scrolled past the group', async ({ page, isMobile }) => {
      await page.goto('/signin');
      await press(page.getByRole('link', { name: 'Continue as guest' }), isMobile);
      await dashboardBar(page).or(captureBox(page)).first().waitFor({ state: 'visible' });
      await pastCapture(page, isMobile);
      await switchTo(page, 'Halcyon Health', isMobile);
      if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
      const other = inbox(page).getByRole('heading', { level: 4, name: /^Other/ });
      await expect(other).toHaveText(/Other\s*·\s*1/);
      await expect(inbox(page).getByRole('button', { name: 'File all' })).toHaveCount(1);

      // Short enough that the three rows no longer fit, and the one after Other can scroll that heading to the top.
      await page.setViewportSize({ width: page.viewportSize()!.width, height: isMobile ? 160 : 230 });
      const seen = await other.evaluate(async (heading) => {
        const group = [...document.querySelectorAll('h4')].find((h) => h.querySelector('[title="Select this group"]'))!;
        let scroller: Element | null = heading.parentElement;
        while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        const scrolling = scroller ?? document.scrollingElement!;
        scrolling.scrollTop = scrolling.scrollHeight;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const at = heading.getBoundingClientRect();
        const middle = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
        return {
          scrolled: scrolling.scrollTop,
          top: at.top,
          floor: scroller ? scroller.getBoundingClientRect().top : 0,
          onTop: heading.contains(middle),
          groupBottom: group.getBoundingClientRect().bottom,
        };
      });
      expect(seen.scrolled).toBeGreaterThan(0);
      // Pinned: at the top of what scrolls rather than where it sits in the list, and nothing over it.
      expect(seen.onTop).toBe(true);
      expect(seen.top - seen.floor).toBeLessThan(8);
      // The group's own header has left, rather than sitting above rows that are no part of the group.
      expect(seen.groupBottom).toBeLessThanOrEqual(seen.top + 1);
    });
  });
});
