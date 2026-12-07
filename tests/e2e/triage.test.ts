import type { Page, Response } from '@playwright/test';
import { ACCOUNT_WIDE } from '@cockpit/shared';
import { arrange, giveAnEmptyDashboard, giveAWorkspace, giveToTheInbox } from './support/arrange';
import {
  capture,
  captureBox,
  dashboardBar,
  expect,
  fileOnto,
  inbox,
  itemRow,
  openFirstWorkspace,
  openDashboard,
  openInbox,
  pastCapture,
  skipTheTour,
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
      if (isMobile) await press(dashboardBar(page).getByRole('link', { name: 'Inbox' }), isMobile);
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
 * F3, because an undo is a thing that appears, is pressed, and goes: what the
 * bar offers and when it stops offering it is settled without a browser in
 * apps/web/tests/unit/undo.test.tsx, and which change is sent in
 * apps/web/tests/unit/components/ItemRow.test.tsx. What is only true here is
 * that the offer is reachable from the row the change was made on, and that the
 * item really comes back.
 *
 * Both projects, for the reason dismissing is walked on both: a bar pinned to
 * the bottom of the screen is where a phone's own controls are.
 */
test.describe('Triage', () => {
  test.describe('what just happened can be put back, until the offer runs out', () => {
    test('brings back an item dismissed by mistake', async ({ page, isMobile }) => {
      await openInbox(page, isMobile);
      const thought = uniqueTitle('Dismissed by mistake');
      await capture(page, thought, isMobile);

      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Dismiss' }), isMobile);
      await expect(itemRow(page, thought)).toHaveCount(0);

      const offer = page.getByRole('status');
      await expect(offer).toContainText(thought);
      await press(offer.getByRole('button', { name: 'Undo' }), isMobile);

      // Back in the Inbox, and the offer gone, because an undo cannot itself be
      // undone. There is nothing else to check it came back as: undoing a
      // dismissal is the same change with the flag turned round, so there is no
      // previous state that could be put back wrongly ("An item is either yours
      // to deal with or finished with", issue 154).
      await expect(itemRow(page, thought)).toBeVisible();
      await expect(offer).toHaveCount(0);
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
  test.describe('a swipe that acts sends its change; one that stops short puts the row back', () => {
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
    });

    test('leaves the row alone when the swipe stops short', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'a swipe is a touch gesture, and this project has no touch');
      await openInbox(page, isMobile);
      const thought = uniqueTitle('Barely moved');
      await capture(page, thought, isMobile);

      await swipeRow(page, thought, -30);

      await expect(itemRow(page, thought)).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByRole('status')).toHaveCount(0);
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
 * F3, on both projects, because the question opens from a menu a finger and a
 * mouse each reach their own way, beside a row a phone lays out differently
 * ("Set an Item Waiting for reply, and wait again after chasing", issue 1463).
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
      const thought = uniqueTitle('Reply from Jan about the audit trail');
      await openFirstWorkspace(page, isMobile);
      await giveToTheInbox(page, [thought]);
      await page.reload();
      if (isMobile) await press(dashboardBar(page).getByRole('link', { name: 'Inbox' }), isMobile);
      await expect(inbox(page)).toBeVisible();

      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Wait for reply…' }), isMobile);
      await expect(page.getByLabel('Days to wait')).toBeFocused();
      await page.keyboard.press('Enter');

      await expect(itemRow(page, thought).getByText(since(), { exact: true })).toBeVisible();
      await expect(itemRow(page, thought).getByText('Due in 3d', { exact: true })).toBeVisible();

      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Wait again…' }), isMobile);
      await press(page.getByRole('button', { name: '14 days' }), isMobile);

      await expect(itemRow(page, thought).getByText(dueOn(14), { exact: true })).toBeVisible();
      await expect(itemRow(page, thought).getByText(since(), { exact: true })).toBeVisible();
      await expect(itemRow(page, thought).getByText('Due in 3d', { exact: true })).toHaveCount(0);
    });
  });
});

/**
 * F3, because it joins two screens through the account ("Choose in Settings
 * how many days to wait for a reply", issue 1465): the number typed into
 * Settings › Follow-ups, kept past a reload, is the one the row's question
 * starts on. At a desk only, since a phone's Settings holds Appearance alone.
 * What the section draws and refuses is ManageFollowUps.test.tsx, that the
 * question starts on what the tab holds is ItemRow.test.tsx, and what the
 * account keeps, and that it moves no due date given, is follow-ups.test.ts.
 */
test.describe('Triage', () => {
  test.describe('Wait for reply… starts on the days chosen in Settings, under Follow-ups', () => {
    test('starts on 7 once Follow-ups is set to 7, after a reload', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone holds Appearance alone');
      const thought = uniqueTitle('Reply from Jan about the invoice');
      await openFirstWorkspace(page, isMobile);
      await giveToTheInbox(page, [thought]);
      try {
        await page.reload();
        await press(page.getByRole('button', { name: 'Profile' }), isMobile);
        await press(page.getByRole('menuitem', { name: 'Settings…', exact: true }), isMobile);
        await press(page.getByRole('button', { name: 'Follow-ups', exact: true }), isMobile);
        const days = page.getByRole('spinbutton', { name: 'Days after you set it' });
        await days.fill('7');
        const saved = answerTo(page, 'set_follow_up_days');
        await days.press('Tab');
        expect((await saved).ok()).toBe(true);

        await page.reload();
        await expect(inbox(page)).toBeVisible();
        await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
        await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
        await press(page.getByRole('menuitem', { name: 'Wait for reply…' }), isMobile);
        await expect(page.getByLabel('Days to wait')).toHaveValue('7');
      } finally {
        // The account is shared by every walk in the run: put it back on 3.
        await arrange(page, 'set_follow_up_days', { workspaceId: ACCOUNT_WIDE, days: 3 }).catch(() => {});
      }
    });
  });
});

/**
 * F3, because it joins Settings to a row through the account ("Waiting for
 * reply: ending a wait, or their reply in a followed conversation, leaves the
 * wrong due date", issue 1952): the days typed under *Answer a reply within*
 * reach the Workspace a row draws from, and *Stop waiting* on that row makes it
 * due that many days on. At a desk only, since a phone's Settings holds
 * Appearance alone. What the section saves and refuses is
 * ManageFollowUps.test.tsx, what each Stop waiting sends and draws is
 * ItemRow.test.tsx and drawnAhead.test.ts, and the date the account keeps is
 * waiting-for-reply.test.ts.
 */
test.describe('Triage', () => {
  test.describe('Stop waiting makes the Item due the days to answer a reply chosen in Settings, under Follow-ups', () => {
    test('is due in 2d once Answer a reply within is set to 2', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone holds Appearance alone');
      const thought = uniqueTitle('Reply from Patricia about the lease');
      await openFirstWorkspace(page, isMobile);
      const [itemId] = await giveToTheInbox(page, [thought]);
      // Counted on the browser's own calendar, the one the row's Due in 7d is read on.
      const timeZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
      await arrange(page, 'wait_for_reply', { itemId, days: 7, timeZone });
      try {
        await page.reload();
        await expect(itemRow(page, thought).getByText('Due in 7d', { exact: true })).toBeVisible();
        await press(page.getByRole('button', { name: 'Profile' }), isMobile);
        await press(page.getByRole('menuitem', { name: 'Settings…', exact: true }), isMobile);
        await press(page.getByRole('button', { name: 'Follow-ups', exact: true }), isMobile);
        const days = page.getByRole('spinbutton', { name: 'Days to answer a reply' });
        await days.fill('2');
        const saved = answerTo(page, 'set_reply_days');
        await days.press('Tab');
        expect((await saved).ok()).toBe(true);
        await page.keyboard.press('Escape');
        // Stopped at once, whether or not the Workspace has been read back yet: the number just chosen is drawn over the tab's copy.

        // The row menu's own Stop waiting, under Status ("Waiting for reply: the wait is set and ended from the Status menu though it is not a status", issue 1953).
        await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
        await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
        await press(page.getByRole('menuitem', { name: 'Stop waiting' }), isMobile);

        await expect(itemRow(page, thought).getByText(/^Waiting since/)).toHaveCount(0);
        await expect(itemRow(page, thought).getByText('Due in 2d', { exact: true })).toBeVisible();
      } finally {
        // The account is shared by every walk in the run: put it back on 1.
        await arrange(page, 'set_reply_days', { workspaceId: ACCOUNT_WIDE, days: 1 }).catch(() => {});
      }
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
      await skipTheTour(page, isMobile);
      await switchTo(page, 'Halcyon Health', isMobile);
      if (isMobile) await press(dashboardBar(page).getByRole('link', { name: 'Inbox' }), isMobile);
      const other = inbox(page).getByRole('heading', { level: 4, name: /^Other/ });
      await expect(other).toHaveText(/Other\s*·\s*1/);
      await expect(inbox(page).getByRole('button', { name: 'File all' })).toHaveCount(1);

      // Short enough that the three rows no longer fit, and the one after Other can scroll that heading to the top.
      await page.setViewportSize({ width: page.viewportSize()!.width, height: 160 });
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

/** The server's answer to a change, which is what a walk waits on rather than on what is drawn. */
function answerTo(page: Page, change: string): Promise<Response> {
  return page.waitForResponse(
    (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === `/v1/commands/${change}`,
  );
}