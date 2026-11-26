import {
  STARTING_WORKSPACE,
  capture,
  captureBox,
  capturedLine,
  closeCapture,
  openCapture,
  expect,
  expectNoSidewaysScroll,
  inbox,
  itemRow,
  openInbox,
  makeWorkspace,
  press,
  switchTo,
  workspaceTab,
  test,
  uniqueTitle,
} from './support/app';
import type { Page } from '@playwright/test';
import { giveAWorkspace, giveAnEmptyDashboard, giveToAPanel } from './support/arrange';

/**
 * F3, because the whole of this rule is one item being in two workspaces at
 * once and then in one: switching workspace is a navigation, capture is a
 * screen of its own reached from the header, and neither the second Inbox nor
 * the first one losing the row exists below a real browser against a real
 * store.
 *
 * It is not re-proving what the row's menu offers (F1,
 * apps/web/tests/unit/components/ItemRow.test.tsx) nor which workspace a
 * settling gives an item (L1/L2, apps/api/tests/unit/domain/items.test.ts and
 * apps/api/tests/integration/http/panel-items.test.ts). It proves the walk.
 */

/**
 * The workspace every account starts with. Named rather than counted, because
 * every spec in a run shares one database and several of them make workspaces
 * of their own - so an index into the strip is a different workspace depending
 * on what else is running, and this name and the one below are the two a walk
 * can count on.
 */
const CAPTURED_FROM = STARTING_WORKSPACE;
/**
 * The second workspace these walks need, made by each walk rather than found:
 * an account starts with one now. Like any workspace a walk makes, it is put
 * back when the walk ends (`recordWorkspace`), so no other walk sees it. No
 * other spec uses this name.
 */
const ELSEWHERE = 'Elsewhere';

/**
 * Goes to the capture page by its address and writes a note there, without
 * saying which workspace it belongs to.
 *
 * **By its address rather than the tab**, because that is reaching Capture
 * from outside a workspace, which is what starts Where on *Any workspace*: the
 * tab and `C` start it on the workspace you are in ("Capture over the screen
 * you are on, and open it with C", issue 536).
 *
 * **It waits on what the page says it just did.** The page has no Inbox beside
 * it - it belongs to no workspace - so the row under the box is the only thing
 * on screen that can say the note landed, and going looking for it in an Inbox
 * before then is a race against the workspace's own snapshot.
 */
async function captureWithoutAWorkspace(
  page: Page,
  title: string,
  isMobile: boolean,
): Promise<void> {
  await page.goto('/capture');
  const box = captureBox(page);
  await expect(box).toBeVisible();

  // Where the button sits ("Keep the Capture button in reach on a phone", issue
  // 534): directly under the note on a phone, so the keyboard does not cover
  // it, and below the Where row at a desk. Asserted here because this is the
  // walk already on that page, and the area's walk ceiling has no room for one
  // of its own.
  const [noteBox, buttonBox, whereBox] = await Promise.all(
    [
      box,
      page.getByRole('button', { name: 'Capture', exact: true }),
      page.getByRole('group', { name: 'Where' }),
    ].map((one) => one.boundingBox()),
  );
  if (isMobile) {
    expect(buttonBox!.y).toBeGreaterThanOrEqual(noteBox!.y + noteBox!.height);
    expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(whereBox!.y);
  } else {
    // And the note stays first, above the chips: it once sorted last at a desk
    // because only the phone's ordering was undone for the other rows.
    expect(noteBox!.y + noteBox!.height).toBeLessThanOrEqual(whereBox!.y);
    expect(buttonBox!.y).toBeGreaterThanOrEqual(whereBox!.y + whereBox!.height);
  }

  await box.fill(title);
  // The button here and the shortcut in the walk below, so both ways in are
  // driven. Enter alone is a new line now, which is what a box of several lines
  // means.
  await press(page.getByRole('button', { name: 'Capture', exact: true }), isMobile);
  await expect(capturedLine(page, title)).toBeVisible();
  await expectNoSidewaysScroll(page);
}

/** Back into a workspace's Inbox, which is a screen of its own on a phone. */
async function openTheInboxOf(page: Page, name: string, isMobile: boolean): Promise<void> {
  await switchTo(page, name, isMobile);
  if (isMobile) await press(page.getByRole('link', { name: 'Inbox' }).first(), isMobile);
}

/**
 * The second workspace, made for each walk. Every walk below needs an
 * Inbox that is not the one a note was captured from, and an account starts
 * with a single workspace - so this is arrangement rather than something to
 * find.
 */
test.beforeEach(async ({ page, isMobile }) => {
  await openInbox(page, isMobile);
  if (await workspaceTab(page, ELSEWHERE).count()) return;
  await makeWorkspace(page, ELSEWHERE, isMobile);
  await switchTo(page, CAPTURED_FROM, isMobile);
});

test.describe('Capture', () => {
  test.describe('a note captured without a workspace waits in every workspace until you say where it belongs', () => {
    test('is in both inboxes, and in one only once it has been put there', async ({
      page,
      isMobile,
    }) => {
      await openInbox(page, isMobile);

      const note = uniqueTitle('Where does this go');
      await captureWithoutAWorkspace(page, note, isMobile);

      // In the workspace it was captured from. Captured *from* it because that
      // is where this walk had open when it went to the page
      // (apps/web/src/lastVisited.ts).
      await openTheInboxOf(page, CAPTURED_FROM, isMobile);
      await expect(itemRow(page, note)).toBeVisible();
      await expectNoSidewaysScroll(page);

      // And in another workspace, which is the whole point of it.
      //
      // **Named, not the second tab along.** Every spec in a run shares one
      // database and several of them make workspaces, so an index into the
      // strip is a different workspace depending on what else is running. The
      // one an account starts with and the one this walk made before it are
      // the two names it can count on until it ends.
      await openTheInboxOf(page, ELSEWHERE, isMobile);
      await expect(inbox(page).getByText(note)).toBeVisible();

      // Said here, it belongs here - and it stops being everybody's.
      await press(itemRow(page, note).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Move to this workspace' }), isMobile);
      // Waited for, so the move has landed before the Inbox is left: a row that
      // belongs here no longer offers to be moved here.
      await press(itemRow(page, note).getByRole('button', { name: 'Item actions' }), isMobile);
      await expect(page.getByRole('menuitem', { name: 'Move to…' })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: 'Move to this workspace' })).toHaveCount(0);
      await page.keyboard.press('Escape');

      // Waited for here too, for a different reason: what follows is a
      // negative assertion, and one of those is answered by any moment the
      // rows are not drawn - a page part way through a navigation among them.
      // The note is still in Atlas Copco's Inbox at this point, as its own
      // rather than everybody's, so it is Work's Inbox that has to be on screen
      // before "it is not there" says anything.
      await openTheInboxOf(page, CAPTURED_FROM, isMobile);
      await expect(inbox(page).getByText(note)).toHaveCount(0);
      await expectNoSidewaysScroll(page);
    });

  });

  test.describe('a note can say which workspace it belongs to as it is captured', () => {
    test('goes straight to the workspace named on the page, and is that workspace’s own', async ({
      page,
      isMobile,
    }) => {
      await openInbox(page, isMobile);

      const note = uniqueTitle('Book the venue deposit');
      await openCapture(page, isMobile);
      await press(page.getByRole('button', { name: ELSEWHERE }), isMobile);
      const box = captureBox(page);
      await box.fill(note);
      // The shortcut rather than the button, which is the other way in.
      await box.press('ControlOrMeta+Enter');
      await expect(capturedLine(page, note)).toBeVisible();
      await closeCapture(page, isMobile);

      await openTheInboxOf(page, ELSEWHERE, isMobile);
      await expect(itemRow(page, note)).toBeVisible();
      // Somebody said where it belongs, so it is not waiting in everybody's.
      await openTheInboxOf(page, CAPTURED_FROM, isMobile);
      await expect(inbox(page).getByText(note)).toHaveCount(0);

      // And a Panel's + on its header opens Capture holding that Panel, so the
      // note skips the Inbox ("Add an Item to a Panel from a + on its header,
      // through Capture", issue 1105). Only a browser proves the + on a real
      // header opens the window at a desk and the page on a phone, set to the
      // Panel, and that the capture is a row on it and none in the Inbox.
      const filed = uniqueTitle('Renew the venue contract');
      await switchTo(page, ELSEWHERE, isMobile);
      // A phone opens a workspace on its Inbox, with the Dashboard a tab away.
      if (isMobile) await press(page.getByRole('link', { name: 'Dashboard 1' }), isMobile);
      const panel = page.getByRole('region', { name: 'Panel 1' });
      await expect(panel).toBeVisible();
      await press(panel.getByRole('button', { name: 'Add an item to Panel 1' }), isMobile);
      await expect(page.getByRole('button', { name: ELSEWHERE })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('button', { name: 'Do not file on Panel 1' })).toBeVisible();
      await expectNoSidewaysScroll(page);
      await captureBox(page).fill(filed);
      await captureBox(page).press('ControlOrMeta+Enter');
      // Opened from a Panel it came to add one note, so it goes once that is
      // kept, without closing it: the window at a desk, and on a phone the page,
      // back to the Dashboard the + was on ("Close Capture after one note when a Panel's + opened it", issue 1320).
      await expect(captureBox(page)).toBeHidden();
      await expect(panel).toBeVisible();

      await expect(panel.getByRole('listitem').first()).toContainText(filed);
      await openTheInboxOf(page, ELSEWHERE, isMobile);
      await expect(inbox(page).getByText(filed)).toHaveCount(0);

      // And a Panel that does not exist yet can be made from the same line
      // ("Make a new Panel from Capture's File on", issue 1103): the last
      // option of the search makes it where the text says, and the capture
      // lands on it. Only a browser proves the made Panel is really drawn on
      // its Dashboard with the row on it.
      const fresh = uniqueTitle('Venue contracts');
      const onFresh = uniqueTitle('Sign the venue contract');
      await openCapture(page, isMobile);
      await press(page.getByRole('button', { name: ELSEWHERE }), isMobile);
      await press(page.getByRole('textbox', { name: 'Find a Panel to file on' }), isMobile);
      await page.getByRole('searchbox', { name: 'Find a Panel to file on' }).fill(`Dashboard 1 ▸ ${fresh}`);
      await press(page.getByRole('button', { name: `+ New panel “${fresh}”` }), isMobile);
      await expect(page.getByRole('button', { name: `Do not file on ${fresh}` })).toBeVisible();
      await captureBox(page).fill(onFresh);
      await captureBox(page).press('ControlOrMeta+Enter');
      await expect(capturedLine(page, onFresh)).toBeVisible();
      await closeCapture(page, isMobile);

      await switchTo(page, ELSEWHERE, isMobile);
      if (isMobile) await press(page.getByRole('link', { name: 'Dashboard 1' }), isMobile);
      await expect(page.getByRole('region', { name: fresh }).getByText(onFresh)).toBeVisible();
    });

  });

  test.describe('Capture starts on the workspace you are in, and C opens it at a desk', () => {
    test('makes the note that workspace’s own, without a choice being made', async ({
      page,
      isMobile,
    }) => {
      await openInbox(page, isMobile);

      await openCapture(page, isMobile);
      await expect(
        page.getByRole('group', { name: 'Where' }).getByRole('button', { name: CAPTURED_FROM }),
      ).toHaveAttribute('aria-pressed', 'true');
      await closeCapture(page, isMobile);

      const note = uniqueTitle('Reply to Bart');
      await capture(page, note, isMobile);

      await expect(itemRow(page, note)).toBeVisible();
      // Its own, so not waiting in every workspace's Inbox.
      await openTheInboxOf(page, ELSEWHERE, isMobile);
      await expect(inbox(page).getByText(note)).toHaveCount(0);

      // And `C` does the same at a desk, with the note in the Inbox beside the
      // window before it closes and Escape putting you back where you were. A
      // phone has no screen to leave visible: there `C` opens the page, which
      // is everything above.
      if (isMobile) return;
      const where = page.url();
      const second = uniqueTitle('Call the plumber');
      await page.keyboard.press('c');
      await expect(page.getByRole('dialog', { name: 'Capture', exact: true })).toBeVisible();
      await expect(captureBox(page)).toBeFocused();
      await captureBox(page).fill(second);
      await captureBox(page).press('ControlOrMeta+Enter');
      // Asked of the column by its element rather than its role: the window
      // makes it inert to one.
      await expect(page.locator('aside', { hasText: second })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: 'Capture', exact: true })).toBeHidden();
      expect(page.url()).toBe(where);
      await expect(itemRow(page, second)).toBeVisible();
    });
  });

  test.describe('opening Capture from an address that names a Workspace and a Panel behaves as that Panel’s own +', () => {
    test('opens on that Workspace and Panel whatever Workspace was last open, keeps one note at the top of the Panel and closes to its Dashboard', async ({
      page,
      isMobile,
    }) => {
      // What an installed widget's + opens (`/capture?workspace=…&panel=…`, issue
      // 1445). Only a browser proves the address is read on arriving, that it
      // beats the Workspace remembered from the last visit, and that the note
      // kept from it is a row at the top of the Panel on the Dashboard Capture
      // closes to.
      //
      // The Panel is on Elsewhere, which is put back when the walk ends: filed
      // onto in the starting workspace, it would be a most-used Panel under
      // File on in every later walk's Capture, a row that pushes the Captured
      // line below a desk's window.
      await switchTo(page, ELSEWHERE, isMobile);
      const workspaceId = new URL(page.url()).pathname.match(/^\/w\/([^/]+)/)![1]!;
      const board = await giveAnEmptyDashboard(page, uniqueTitle('Widget'), ['Falcon']);
      const falcon = board.panels[0]!;
      const already = uniqueTitle('Already on it');
      await giveToAPanel(page, falcon, [already]);
      await switchTo(page, CAPTURED_FROM, isMobile);

      await page.goto(`/capture?workspace=${workspaceId}&panel=${falcon.id}`);

      await expect(captureBox(page)).toBeVisible();
      await expect(
        page.getByRole('group', { name: 'Where' }).getByRole('button', { name: ELSEWHERE }),
      ).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('button', { name: 'Do not file on Falcon' })).toBeVisible();
      await expectNoSidewaysScroll(page);

      const note = uniqueTitle('Book the venue');
      await captureBox(page).fill(note);
      await captureBox(page).press('ControlOrMeta+Enter');

      await expect(captureBox(page)).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`/d/${board.id}`));
      const panel = page.getByRole('region', { name: 'Falcon' });
      await expect(panel.getByRole('listitem').first()).toContainText(note);
      await expect(panel.getByRole('listitem').nth(1)).toContainText(already);
    });
  });

  test.describe('each most-used Panel’s button names its Dashboard above its Panel, and three fit one row', () => {
    test('draws the three in equal thirds of one row, the Dashboard small above the Panel, a long name ending in “…”', async ({
      page,
      isMobile,
    }) => {
      // Only a real layout wraps, truncates and stacks; which three are offered
      // is apps/web/tests/unit/mostUsedPanels.test.ts. A Workspace of the walk's
      // own, so no other walk's filings count among its Panels.
      await openInbox(page, isMobile);
      const workspace = await giveAWorkspace(page, uniqueTitle('Most used'));
      await page.reload();
      await switchTo(page, workspace.name, isMobile);
      const LONG = 'Admin & money: receipts, invoices, the bank, the accountants';
      const filed: [string, string, number][] = [
        ['Falcon', 'Tasks', 3],
        ['Atlas', 'Tasks', 2],
        ['Day to day', LONG, 1],
      ];
      for (const [dashboard, panel, count] of filed) {
        const board = await giveAnEmptyDashboard(page, dashboard, [panel]);
        await giveToAPanel(page, board.panels[0]!, Array.from({ length: count }, () => uniqueTitle('Filed')));
      }
      await page.reload();

      await openCapture(page, isMobile);

      const buttons = page.getByRole('group', { name: 'Most used Panels' }).getByRole('button');
      await expect(buttons).toHaveCount(3);
      const paths = filed.map(([dashboard, panel]) => `${dashboard} ▸ ${panel}`);
      for (const [at, path] of paths.entries()) await expect(buttons.nth(at)).toHaveAttribute('title', path);
      const drawn = await buttons.evaluateAll((all) =>
        all.map((button) => {
          const [dashboard, panel] = [...button.children] as HTMLElement[];
          const box = button.getBoundingClientRect();
          return {
            top: Math.round(box.top),
            width: Math.round(box.width),
            dashboardAbove: dashboard!.getBoundingClientRect().bottom <= panel!.getBoundingClientRect().top + 1,
            dashboardSmaller: parseFloat(getComputedStyle(dashboard!).fontSize) < parseFloat(getComputedStyle(panel!).fontSize),
            cutWithDots: panel!.scrollWidth > panel!.clientWidth && getComputedStyle(panel!).textOverflow === 'ellipsis',
          };
        }),
      );
      expect(new Set(drawn.map((one) => one.top)).size, 'the three wrap onto more than one row').toBe(1);
      expect(Math.max(...drawn.map((one) => one.width)) - Math.min(...drawn.map((one) => one.width))).toBeLessThanOrEqual(1);
      expect(drawn.map((one) => [one.dashboardAbove, one.dashboardSmaller])).toEqual(drawn.map(() => [true, true]));
      expect(drawn.map((one) => one.cutWithDots)).toEqual([false, false, true]);
      await expectNoSidewaysScroll(page);
      await expect(buttons.locator('[aria-hidden="true"]')).toHaveCount(0);

      // Under Any workspace the buttons span Workspaces and each gains a dot on
      // the Dashboard's line. Which three is the ranking's unit test: other
      // walks' filings count here, so only the row's shape is asserted.
      await page.getByRole('group', { name: 'Where' }).getByRole('button', { name: 'Any workspace' }).click();
      await expect(buttons).toHaveCount(3);
      const withDots = await buttons.evaluateAll((all) =>
        all.map((button) => {
          const [dashboard] = [...button.children] as HTMLElement[];
          const dot = dashboard!.querySelector('[aria-hidden="true"]') as HTMLElement | null;
          const box = button.getBoundingClientRect();
          const text = dashboard!.querySelector(':scope > span:not([aria-hidden])') as HTMLElement;
          return {
            top: Math.round(box.top),
            width: Math.round(box.width),
            dotBeforeName: !!dot && dot.getBoundingClientRect().right <= text.getBoundingClientRect().left + 1,
            sameLine: !!dot && Math.abs(dot.getBoundingClientRect().top - text.getBoundingClientRect().top) < text.getBoundingClientRect().height,
            inside: !!dot && dot.getBoundingClientRect().right <= box.right,
          };
        }),
      );
      expect(new Set(withDots.map((one) => one.top)).size, 'the three wrap onto more than one row').toBe(1);
      expect(Math.max(...withDots.map((one) => one.width)) - Math.min(...withDots.map((one) => one.width))).toBeLessThanOrEqual(1);
      expect(withDots.map((one) => [one.dotBeforeName, one.sameLine, one.inside])).toEqual(withDots.map(() => [true, true, true]));
      await expectNoSidewaysScroll(page);
    });
  });


  test.describe('Capture holds its form whole, and the Panel list floats over it', () => {
    const LONG_A = 'Capture, Dashboards, Panels & Items';
    const LONG_B = 'Recurring items and their Panels';

    /** A Workspace of its own whose Capture shows its most-used Panels, each filed on so it ranks. */
    async function openCaptureOnAWorkspaceWith(page: Page, isMobile: boolean, panels: string[]) {
      await openInbox(page, isMobile);
      const workspace = await giveAWorkspace(page, uniqueTitle('Floating list'));
      await page.reload();
      await switchTo(page, workspace.name, isMobile);
      const board = await giveAnEmptyDashboard(page, 'Cockpit', panels);
      for (const panel of board.panels.slice(0, 4)) await giveToAPanel(page, panel, [uniqueTitle('Filed'), uniqueTitle('Filed')]);
      await page.reload();
      await openCapture(page, isMobile);
      // Measured only once the row of most-used Panels has come, which grows the window.
      await expect(page.getByRole('group', { name: 'Most used Panels' })).toBeVisible();
    }

    const fieldOf = (page: Page) => page.getByRole('textbox', { name: 'Find a Panel to file on' }).or(page.getByRole('searchbox', { name: 'Find a Panel to file on' }));
    const listOf = (page: Page) => page.getByRole('list', { name: 'Panels to file on' });
    const windowOf = (page: Page) => page.getByRole('dialog').filter({ has: captureBox(page) });
    /** Whether the window's scrolling part holds more than it shows, which is what draws a bar. */
    const scrolls = (page: Page) =>
      windowOf(page).locator('.overflow-y-auto').first().evaluate((node) => node.scrollHeight > node.clientHeight);
    const whereRow = (page: Page) => page.getByRole('group', { name: 'Where' });

    test('with up to two Panels chosen at a desk there is no scroll bar, the window grows a row for each and stays centred, and the Panel list opens over the rows below without changing it', async ({ page, isMobile }) => {
      test.skip(isMobile, 'the phone Capture page is a page of its own, and scrolls by design');
      await page.setViewportSize({ width: 1280, height: 950 });
      await openCaptureOnAWorkspaceWith(page, isMobile, [LONG_A, LONG_B]);
      const most = page.getByRole('group', { name: 'Most used Panels' });
      const shape = async () => ({ window: await windowOf(page).boundingBox(), where: await whereRow(page).boundingBox() });
      const centred = async () => {
        const box = (await windowOf(page).boundingBox())!;
        expect(Math.abs(box.y + box.height / 2 - 475), 'the window stays centred').toBeLessThanOrEqual(2);
        return box;
      };

      // Nothing chosen: no bar, and the list floats.
      expect(await scrolls(page), 'a bar before anything is chosen').toBe(false);
      const before = await centred();
      const nothing = await shape();
      await press(fieldOf(page), isMobile);
      await expect(listOf(page)).toBeVisible();
      expect(await shape(), 'opening the list moved the window or the Where row').toEqual(nothing);
      expect(await scrolls(page), 'opening the list put a bar on the window').toBe(false);
      // The note box takes the cursor back, which closes the list.
      await press(captureBox(page), isMobile);
      await expect(listOf(page)).toHaveCount(0);

      // One chosen, its name long enough to take two lines: the window grows and the list still floats.
      await press(most.getByRole('button', { name: `Cockpit ▸ ${LONG_A}` }), isMobile);
      await expect(page.getByRole('button', { name: `Do not file on ${LONG_A}` })).toBeVisible();
      expect(await scrolls(page), 'a bar with one Panel chosen').toBe(false);
      const one = await centred();
      expect(one.height, 'the window grew for the chosen Panel').toBeGreaterThan(before.height);
      const chosen = await shape();
      await press(fieldOf(page), isMobile);
      await expect(listOf(page)).toBeVisible();
      expect(await shape(), 'Add another Panel… moved the window or the Where row').toEqual(chosen);
      expect(await scrolls(page)).toBe(false);
      await press(captureBox(page), isMobile);

      // A second.
      await press(most.getByRole('button', { name: `Cockpit ▸ ${LONG_B}` }), isMobile);
      await expect(page.getByRole('button', { name: `Do not file on ${LONG_B}` })).toBeVisible();
      expect(await scrolls(page), 'a bar with two Panels chosen').toBe(false);
      expect((await centred()).height).toBeGreaterThanOrEqual(one.height);
    });

    test('on a short screen the whole Panel list shows, and a list held shorter than its Panels scrolls to the end and its last option can be picked', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a short desk screen');
      await page.setViewportSize({ width: 1280, height: 950 });
      await openCaptureOnAWorkspaceWith(page, isMobile, Array.from({ length: 14 }, (_, at) => `Shelf ${at + 1}`));
      const closed = await windowOf(page).boundingBox();

      // Room: more Panels than the list holds scroll inside it, and the window is as it was.
      await press(fieldOf(page), isMobile);
      await expect(listOf(page)).toBeVisible();
      expect(await listOf(page).evaluate((node) => node.scrollHeight > node.clientHeight), 'the list does not scroll').toBe(true);
      expect(await windowOf(page).boundingBox(), 'the list changed the window').toEqual(closed);
      expect(await scrolls(page)).toBe(false);
      await press(captureBox(page), isMobile);

      // A laptop's 720px, then a window so short that neither side of the field holds the list's 14rem.
      for (const height of [720, 420]) {
        await page.setViewportSize({ width: 1280, height });
        await press(fieldOf(page), isMobile);
        const list = listOf(page);
        await expect(list).toBeVisible();
        const box = (await list.boundingBox())!;
        expect(box.y, `at ${height}px the list starts above the screen`).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height, `at ${height}px the list runs past the screen`).toBeLessThanOrEqual(height);
        if (height === 420) expect(box.height, 'the list was not held shorter than its Panels').toBeLessThan(224);
        // Scrolled to the end and left there: the box holding it is not to move the position back.
        await list.evaluate((node) => (node.scrollTop = node.scrollHeight));
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        expect(
          await list.evaluate((node) => node.scrollTop + node.clientHeight >= node.scrollHeight - 1),
          `at ${height}px the list was moved back from its end`,
        ).toBe(true);
        const last = list.getByRole('button').last();
        const name = (await last.locator('span').first().innerText()).trim();
        await press(last, isMobile);
        await expect(page.getByRole('button', { name: `Do not file on ${name}` })).toBeVisible();
      }
    });

    test('on a phone the list opens over the rows below it and a tapped option is chosen', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'the phone Capture page');
      await openCaptureOnAWorkspaceWith(page, isMobile, [LONG_A, LONG_B]);
      const button = page.getByRole('button', { name: 'Capture', exact: true });
      const before = await button.boundingBox();
      // The File on line grows when the list is drawn in it, and pushes the rows below it down.
      const fileOn = page.getByRole('group', { name: 'File on' });
      const line = await fileOn.boundingBox();
      await press(fieldOf(page), isMobile);
      await expect(listOf(page)).toBeVisible();
      expect(await button.boundingBox(), 'opening the list moved the rows below it').toEqual(before);
      expect(await fileOn.boundingBox(), 'the File on line grew for the list').toEqual(line);
      const first = listOf(page).getByRole('button').first();
      const name = (await first.locator('span').first().innerText()).trim();
      await press(first, isMobile);
      await expect(page.getByRole('button', { name: `Do not file on ${name}` })).toBeVisible();
      await expectNoSidewaysScroll(page);
    });
  });
});
