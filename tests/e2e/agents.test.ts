import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { giveToTheInbox } from './support/arrange';
import {
  capture,
  closeSettings,
  closeTheFilterSheet,
  dashboardBar,
  expect,
  expectNoSidewaysScroll,
  fileOnto,
  itemRow,
  openFirstWorkspace,
  openSettings,
  phoneBar,
  press,
  test,
  uniqueTitle,
} from './support/app';

/**
 * Status ▸ the named state, from an open row menu. A mouse opens the submenu and
 * chooses with the keyboard: a mouse click on the choice lost the submenu under this
 * row's menu in this walk; a phone taps.
 */
async function chooseStatus(page: Page, state: string, isMobile: boolean): Promise<void> {
  await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
  const choice = page.getByRole('menuitemradio', { name: state });
  if (isMobile) return press(choice, isMobile);
  await choice.focus();
  await page.keyboard.press('Enter');
}

/**
 * Captures an item and files it on Panel 1, leaving the dashboard showing it -
 * a phone's Inbox and dashboard are screens of their own.
 */
async function anItemOnPanel1(page: Page, title: string, isMobile: boolean): Promise<void> {
  if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
  await capture(page, title, isMobile);
  await fileOnto(page, title, 'Panel 1', isMobile, { on: 'Dashboard 1' });
  if (isMobile) await press(phoneBar(page).getByRole('link', { name: /^Dashboard/ }), isMobile);
}

/**
 * F3, because only a real browser draws the shell, takes a real key press over
 * the page, and opens the row's menu and Settings over it ("Retire the agents'
 * dock and routines, keeping what each agent knew", issue 1165). What became of
 * each Agent is held against real stores one tier down
 * (apps/api/tests/integration/accounts/aged-store.test.ts), and a Run an Agent
 * started stays readable there too (agent-runs-retired.test.ts); this is only
 * that nothing of the dock is left for a person to meet.
 */
test.describe('Agents', () => {
  test.describe('the agents’ dock and Agent settings are gone, and a row hands its item to Claude', () => {
    test('draws no dock, does nothing on A, lists no Agent settings, and offers Send to Claude… and no Agent on a row', async ({
      page,
      isMobile,
    }) => {
      await openFirstWorkspace(page, isMobile);
      const title = uniqueTitle('Plan the offsite');
      await anItemOnPanel1(page, title, isMobile);
      const dock = page.getByRole('toolbar', { name: 'Agents' });
      const strip = page.getByRole('button', { name: 'Show the agents’ dock' });

      await expect(itemRow(page, title)).toBeVisible();
      await expect(dock).toHaveCount(0);
      await expect(strip).toHaveCount(0);
      if (!isMobile) {
        // A used to hide and show the dock; now it does nothing at all.
        await page.locator('body').press('a');
        await expect(dock).toHaveCount(0);
        await expect(strip).toHaveCount(0);
      }

      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await expect(page.getByRole('menuitem', { name: /^Status/ })).toBeVisible();
      // A phone has no Send to Claude…: `claude://` has no app to open there.
      await expect(page.getByRole('menuitem', { name: 'Send to Claude…' })).toHaveCount(isMobile ? 0 : 1);
      await expect(page.getByRole('menuitem', { name: /Agent/ })).toHaveCount(0);
      await page.keyboard.press('Escape');

      if (!isMobile) {
        const settings = await openSettings(page, 'Connections', isMobile);
        await expect(settings.getByRole('button', { name: 'MCP connections', exact: true })).toBeVisible();
        await expect(settings.getByRole('button', { name: 'Agent settings' })).toHaveCount(0);
        await closeSettings(page, isMobile);
      }

      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Dismiss/ }), isMobile);
      await expect(itemRow(page, title)).toHaveCount(0);
    });
  });

  test.describe('an item Claude is on is found by the Agent running filter until its Status ends the run', () => {
    test('is found by the Agent running filter until a status of To do ends its run', async ({
      page,
      isMobile,
    }) => {
      await openFirstWorkspace(page, isMobile);
      const asked = uniqueTitle('Chase the invoice');
      await anItemOnPanel1(page, asked, isMobile);
      // Sent through the command the window sends, since a phone has no window
      // to send it from; what Open sends is the walk below's.
      await expect(itemRow(page, asked)).toBeVisible();
      const itemId = await itemRow(page, asked).getAttribute('data-item-id');
      expect(itemId).not.toBeNull();
      const workspaceId = new URL(page.url()).pathname.split('/')[2]!;
      const sent = await page.request.post('/v1/commands/send_item_to_claude', {
        data: {
          commandId: randomUUID(),
          issuedAt: new Date().toISOString(),
          workspaceId,
          runId: randomUUID(),
          itemId,
          destination: 'cowork',
        },
      });
      expect(sent.status()).toBe(200);
      await expect(itemRow(page, asked).getByText('Sent to Cowork')).toBeVisible();

      // The dashboard filter's Agent running toggle shows this row, and lets it
      // go the moment the run is over, until × clears it.
      await press(page.getByRole('button', { name: 'Filter this dashboard' }), isMobile);
      await press(page.getByRole('button', { name: 'Agent running' }), isMobile);
      // A phone's filter is a sheet over the page, which hides the rows from a role query until it is closed.
      if (isMobile) await closeTheFilterSheet(page);
      await expect(itemRow(page, asked)).toBeVisible();

      // In progress leaves the run open; To do ends it - the chip goes, and the row stays unless filtered.
      await press(itemRow(page, asked).getByRole('button', { name: 'Item actions' }), isMobile);
      await chooseStatus(page, 'In progress', isMobile);
      await expect(itemRow(page, asked).getByText('Sent to Cowork')).toBeVisible();
      await press(itemRow(page, asked).getByRole('button', { name: 'Item actions' }), isMobile);
      await chooseStatus(page, 'To do', isMobile);
      await expect(itemRow(page, asked)).toHaveCount(0);
      await press(page.getByRole('button', { name: 'Clear the filter', exact: true }), isMobile);
      await expect(itemRow(page, asked).getByText('Sent to Cowork')).toHaveCount(0);
      await expect(itemRow(page, asked)).toBeVisible();
      // The bar stays open after ×, so the funnel closes it; a phone's summary went with the ×.
      if (!isMobile) await press(page.getByRole('button', { name: 'Clear the filter and close it' }), isMobile);
      await expectNoSidewaysScroll(page);

      await press(itemRow(page, asked).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Dismiss/ }), isMobile);
      await expect(itemRow(page, asked)).toHaveCount(0);
    });
  });

  test.describe('an item is sent to Claude from its row, and the row says it went', () => {
    // F3, because the menu entry, the window over the screen and the chip are
    // drawn only in a real browser. The address, the prompt and the Run's rules
    // are not re-proved here: they are claude-send.test.ts's and
    // claude-sends.test.ts's. Opening Claude's desktop app is outside the
    // browser, so the walk stops at the chip.
    test('offers Send to Claude… at a desk, opens the window, sends the edited prompt, and shows Sent to Cowork; a phone has no entry', async ({
      page,
      isMobile,
    }) => {
      await openFirstWorkspace(page, isMobile);
      // A phone's Inbox is a screen of its own, reached from this workspace.
      if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
      const title = uniqueTitle('Pay the invoice');
      await capture(page, title, isMobile);

      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      if (isMobile) {
        await expect(page.getByRole('menuitem', { name: 'Open', exact: true })).toBeVisible();
        await expect(page.getByRole('menuitem', { name: 'Send to Claude…' })).toHaveCount(0);
        await page.keyboard.press('Escape');
        return;
      }

      await press(page.getByRole('menuitem', { name: 'Send to Claude…' }), isMobile);
      const review = page.getByRole('dialog', { name: `Send “${title}” to Claude` });
      await expect(review).toBeVisible();
      const prompt = review.getByLabel('Prompt');
      await expect(prompt).toHaveValue(new RegExp(`^${title}`));
      await prompt.fill(`${title}\n\nWho do we pay first?`);
      // No folder to type: the line beside the buttons says where it opens, and with no start that is on, that Claude asks (issue 2146).
      await expect(review.getByLabel('Folder')).toHaveCount(0);
      await expect(review.getByText('Choose the repository in Claude')).toBeVisible();
      // Code is what it opens on; Cowork is still offered, and a line says the row may not follow it (this stack has no app that captures connected, which says it already).
      await expect(review.getByRole('radio', { name: 'Code' })).toBeChecked();
      await press(review.getByRole('radio', { name: 'Cowork' }), isMobile);
      await expect(review.getByRole('status')).toContainText(/follow the work/);
      await expect(review.getByText('Choose the folder in Claude')).toBeVisible();

      // Open records the Run first; the `claude://` navigation after it has no app to open here.
      const sent = page.waitForResponse(
        (response) => response.request().method() === 'POST' && /\/v1\/commands\/send_item_to_claude$/.test(response.url()),
      );
      await press(review.getByRole('button', { name: /Open in Cowork/ }), isMobile);
      expect((await sent).status()).toBe(200);

      await expect(review).toHaveCount(0);
      await expect(itemRow(page, title).getByText('Sent to Cowork')).toBeVisible();
      // Claude is on it, so the row offers no second send.
      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await expect(page.getByRole('menuitem', { name: 'Send to Claude…' })).toHaveCount(0);
      await page.keyboard.press('Escape');

      // Dismiss ends the Run, as it ends any.
      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Dismiss/ }), isMobile);
      await expect(itemRow(page, title)).toHaveCount(0);
    });
  });

  test.describe('the window opens on the Item restated, with nothing else in the prompt', () => {
    /**
     * This stack has no model key (scripts/e2e-stack.mjs): the words are the stand-in's
     * (`RESTATE_STAND_IN`), which restates an Item as its own words with a mark that it did.
     * The request that carries them is held for a moment at the network boundary, as a slow
     * model would hold it, so the wait can be seen. That the real model restates without adding
     * anything is the contract tier's (apps/api/tests/contract/restate-an-item.v2.test.ts); what
     * the request answers where Claude cannot be asked is
     * apps/api/tests/integration/http/send-plan.test.ts's.
     */
    test('shows Reading the item…, then the restated words and the closing, and sends them', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone has no Send to Claude…');
      await openFirstWorkspace(page, isMobile);
      const title = uniqueTitle('Theeset kopen voor kerst oma');
      await giveToTheInbox(page, [title]);
      await page.route('**/v1/workspaces/*/items/*/send-plan', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 600));
        await route.continue();
      });

      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Send to Claude…' }), isMobile);
      const review = page.getByRole('dialog', { name: `Send “${title}” to Claude` });
      await expect(review.getByLabel('Prompt')).toHaveAttribute('placeholder', 'Reading the item…');
      await expect(review.getByRole('button', { name: 'Reading the item…' })).toBeDisabled();

      const prompt = review.getByLabel('Prompt');
      await expect(prompt).toHaveValue(new RegExp(`^${title} \\(restated by the stand-in\\)`));
      // The Item's words, then the closing naming the run: nothing between them, nothing proposed above them.
      const text = await prompt.inputValue();
      expect(text.split('\n\n')).toHaveLength(2);
      expect(text).toMatch(/Stop before anything that sends, posts, buys or confirms, and ask me first\. When you are done, or need me, report back to Cockpit through its connection, naming this run: [0-9a-f-]{36}$/);
      await expect(review.getByText(/Cockpit proposes|Learned from you/)).toHaveCount(0);
      await expect(review.getByRole('button', { name: /Open in Code/ })).toBeEnabled();

      const sent = page.waitForResponse(
        (response) => response.request().method() === 'POST' && /\/v1\/commands\/send_item_to_claude$/.test(response.url()),
      );
      await press(review.getByRole('button', { name: /Open in Code/ }), isMobile);
      expect((await sent).status()).toBe(200);
      // Nothing is offered after the send: the window closes at once.
      await expect(review).toHaveCount(0);
      await expect(itemRow(page, title).getByText('Sent to Code')).toBeVisible();

      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Dismiss/ }), isMobile);
      await expect(itemRow(page, title)).toHaveCount(0);
    });
  });

  test.describe('a first line typed on two sends is offered as a start, and the window then turns it on by itself', () => {
    /**
     * The ask is named by the stand-in (`LABEL_STAND_IN`) on this stack, as the restated words are: a line
     * about scoping is *Scope*. That the real model gives two wordings of one ask one label is the contract
     * tier's (apps/api/tests/contract/label-an-ask.v1.test.ts); what the offer and its answers do to the
     * store is apps/api/tests/integration/http/claude-offer.test.ts's.
     */
    test('asks after the second send, saves on Yes, and opens the next Item with the start picked, its reason on hover', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone has no Send to Claude…');
      await openFirstWorkspace(page, isMobile);
      const first = uniqueTitle('Plan the garden');
      const second = uniqueTitle('Plan the shed');
      const third = uniqueTitle('Plan the fence');
      await giveToTheInbox(page, [first, second, third]);

      const sendWithLine = async (title: string) => {
        await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
        await press(page.getByRole('menuitem', { name: 'Send to Claude…' }), isMobile);
        const window = page.getByRole('dialog', { name: `Send “${title}” to Claude` });
        const prompt = window.getByLabel('Prompt');
        await expect(prompt).toHaveValue(new RegExp(`^${title}`));
        await prompt.fill(`run scoping on:\n\n${await prompt.inputValue()}`);
        await press(window.getByRole('button', { name: /Open in Code/ }), isMobile);
        return window;
      };

      // The first send asks nothing: there is no earlier one to match.
      await expect(await sendWithLine(first)).toHaveCount(0);
      await expect(itemRow(page, first).getByText('Sent to Code')).toBeVisible();

      // The second asks the same, so the window stays to ask.
      await sendWithLine(second);
      const offer = page.getByRole('dialog', { name: 'Sent to Claude' });
      await expect(offer).toContainText('You asked Claude to scope twice now. Start items like these with “run scoping on:” from now on?');
      await press(offer.getByRole('button', { name: 'Yes' }), isMobile);
      await expect(offer).toHaveCount(0);

      // A third Item, filed like the two the start was kept from, opens with the start picked by Cockpit: on, with why on hover.
      await press(itemRow(page, third).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Send to Claude…' }), isMobile);
      const review = page.getByRole('dialog', { name: `Send “${third}” to Claude` });
      const toggle = review.getByRole('button', { name: 'Scope', exact: true });
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect(toggle).toHaveAttribute('title', /^Picked by Cockpit: /);
      await expect(review.getByLabel('Prompt')).toHaveValue(/^run scoping on:\n\n/);
      await expect(review.getByRole('button', { name: 'Scope in Code ↗' })).toBeVisible();
      // Clicking it takes the line out of the prompt, and it is no longer Cockpit's pick that is on once it is clicked back on.
      await press(toggle, isMobile);
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await expect(review.getByRole('button', { name: 'Open in Code ↗' })).toBeVisible();
      await press(toggle, isMobile);
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect(toggle).not.toHaveAttribute('title', /.+/);
      await page.keyboard.press('Escape');

      for (const title of [first, second]) {
        await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
        // Exact: notes this alike can be flagged as duplicates, which adds *Dismiss as duplicate* to the menu.
        await press(page.getByRole('menuitem', { name: 'Dismiss', exact: true }), isMobile);
        await expect(itemRow(page, title)).toHaveCount(0);
      }
    });
  });
});
