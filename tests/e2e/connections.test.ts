import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { isLinkedWorktree, portsFor } from '../../scripts/lib/ports.mjs';
import {
  chooseRowAction,
  closeSettings,
  openSettings,
  deleteWorkspace,
  expect,
  itemRow,
  makeWorkspace,
  openFirstWorkspace,
  press,
  switchTo,
  test,
  uniqueTitle,
} from './support/app';

const root = resolve(__dirname, '..', '..');
/** The stub the stack runs, which stands in for Gmail's mailbox and Graph's as well as for Google's sign-in. */
const issuer = `http://127.0.0.1:${portsFor(root, { linked: isLinkedWorktree(root), env: process.env }).e2eIssuer}`;

/**
 * F3, a walk per connector: connecting leaves the application entirely, signs
 * in at a second server and comes back, which is the one thing no level below
 * a real browser can do at all. Everything the walk finds on the
 * way back - the row, its name, its absence after disconnecting - is drawn from
 * a real store the browser really read.
 *
 * It is not re-proving what is stored, which
 * apps/api/tests/integration/http/connections.test.ts owns against a real
 * store, including that the credential is sealed and that disconnecting takes
 * it; nor what the window draws and sends, which
 * apps/web/tests/unit/components/ManageConnections.test.tsx owns.
 *
 * **The issuer it signs in at is the stub the stack runs**
 * (scripts/lib/stub-issuer.mjs), which stands in for Microsoft exactly as it
 * stands in for Google - one `OIDC_ISSUER` covering both flows
 * (apps/api/src/auth/issuer.ts). So the walk drives a real redirect, a real
 * code exchange and a real signature check, against the one server a test run
 * can reach.
 *
 * **It makes its own workspace and puts it back**, for the reason
 * workspace-management.test.ts records: the run shares one database across
 * both projects, so a connection left behind would be in the list the next
 * project's walk reads.
 */

/** Signs in, makes and opens a workspace of this walk's own, and opens Settings on its Connections. */
async function connectionsOfAWorkspaceOfItsOwn(page: Page, isMobile: boolean) {
  await openFirstWorkspace(page, isMobile);
  const workspace = uniqueTitle('Connected');
  await makeWorkspace(page, workspace, isMobile);
  await switchTo(page, workspace, isMobile);
  const window = await openSettings(page, 'Connections', isMobile);
  return { workspace, window };
}

/** Disconnects the one account every walk here connects, from the open Connections. */
async function disconnectMichael(page: Page, isMobile: boolean): Promise<void> {
  await chooseRowAction(page, 'michael@example.com', 'Disconnect', isMobile);
  await press(page.getByRole('button', { name: 'Yes, disconnect michael@example.com' }), isMobile);
  await expect(page.getByRole('dialog').getByText(/Nothing connected yet/)).toBeVisible();
}

async function putTheWorkspaceBack(page: Page, workspace: string, isMobile: boolean): Promise<void> {
  await closeSettings(page, isMobile);
  await deleteWorkspace(page, workspace, isMobile);
}

test.describe('Connector management', () => {
  // The walks of Connections are the desk's: a phone's Settings lists it (Layout.test.tsx).
  test.skip(({ isMobile }) => !!isMobile, 'the connection tests are the desk’s, and the sections a phone lists are Layout.test.tsx’s');

  test.describe('a source account connected to a workspace is listed there until it is disconnected', () => {
    test('connects one, lists it once however often it is connected, and disconnects it', async ({
      page,
      isMobile,
    }) => {
      const { workspace, window } = await connectionsOfAWorkspaceOfItsOwn(page, isMobile);
      await expect(window.getByRole('combobox', { name: /Workspace/ })).toHaveValue(/.+/);
      await expect(window.getByText(/Nothing connected yet/)).toBeVisible();

      // Out to the issuer, choose an account there, and back - the whole page
      // leaves, which is why the window has to be reopened by what comes back
      // rather than by anything this walk does.
      await press(window.getByRole('button', { name: 'Connect Microsoft Teams' }), isMobile);
      await press(page.getByRole('link', { name: 'michael@example.com', exact: true }), isMobile);

      // Reopened by the return, on Connections, saying it connected.
      const back = page.getByRole('dialog', { name: 'Settings' });
      await expect(back.getByRole('heading', { name: 'Connections', exact: true })).toBeVisible();
      await expect(back.getByText('Connected.')).toBeVisible();
      await expect(back.getByText('michael@example.com')).toBeVisible();
      expect(new URL(page.url()).search).toBe('');
      await expect(back.getByText(/Nothing was stored/)).toHaveCount(0);

      // The same account again is the same row, not a second one - the rule the
      // store keeps, seen here as what a person is shown. With something
      // connected, adding is Add connection, then the source, then its Connect
      // window (issue 1349).
      await press(back.getByRole('button', { name: 'Add connection' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Connect Microsoft Teams' }), isMobile);
      await press(page.getByRole('dialog', { name: 'Connect Microsoft Teams' }).getByRole('button', { name: 'Connect' }), isMobile);
      await press(page.getByRole('link', { name: 'michael@example.com', exact: true }), isMobile);
      await expect(page.getByRole('dialog').getByText('michael@example.com')).toHaveCount(1);

      await disconnectMichael(page, isMobile);

      // Reopened from scratch, which is the claim the issue makes about this
      // window: what it shows is what is stored, never what the last press
      // guessed.
      await closeSettings(page, isMobile);
      const again = await openSettings(page, 'Connections', isMobile);
      await expect(again.getByText(/Nothing connected yet/)).toBeVisible();
      await putTheWorkspaceBack(page, workspace, isMobile);
    });
  });

  test.describe('Gmail brings in the conversations labelled Cockpit, and Done takes the label off', () => {
    test('connects through the generic sign-in, lands them as Tasks, unlabels one done, and follows the star instead', async ({
      page,
      isMobile,
    }) => {
      // A registered connector like the rest ("Switch Gmail onto the generic
      // host, and take it out of the core", issue 944): its one question before
      // Google, which Cancel leaves without going anywhere, and then the same
      // trip out and back through the generic sign-in.
      const { workspace, window } = await connectionsOfAWorkspaceOfItsOwn(page, isMobile);
      await press(window.getByRole('button', { name: 'Connect Gmail' }), isMobile);
      const gmailAsked = page.getByRole('dialog', { name: 'Connect Gmail' });
      // Two cards, the star picked to start (issue 2211); the second brings in what is labelled Cockpit as well.
      await expect(gmailAsked.getByRole('radio', { name: /^Mail you star/ })).toBeChecked();
      await press(gmailAsked.getByRole('button', { name: 'Cancel' }), isMobile);
      await expect(gmailAsked).toHaveCount(0);
      await press(window.getByRole('button', { name: 'Connect Gmail' }), isMobile);
      await press(gmailAsked.getByText("Mail you label with a panel's name"), isMobile);
      await press(gmailAsked.getByRole('button', { name: 'Connect' }), isMobile);
      await press(page.getByRole('link', { name: 'michael@example.com', exact: true }), isMobile);

      const backFromGoogle = page.getByRole('dialog', { name: 'Settings' });
      await expect(backFromGoogle.getByText('Connected.')).toBeVisible();
      await expect(backFromGoogle.getByText("Mail you label with a panel's name", { exact: true })).toBeVisible();
      await expect(backFromGoogle.getByText("Label it in Gmail itself; Outlook can't label Gmail mail.")).toBeVisible();

      // The check connecting queued, run by the generic host, brings the
      // conversations labelled Cockpit in the stack's stand-in mailbox into
      // this workspace's Inbox: Tasks from Gmail, openable there - and the row
      // then says when it checked.
      await closeSettings(page, isMobile);
      await expect(page.getByText('Quarterly figures for the board')).toBeVisible();
      await expect(page.getByText('Lunch on Thursday?')).toBeVisible();
      await expect(page.getByText(/Gmail · Anna Peeters/)).toBeVisible();
      await expect(page.locator('a[title^="Open in Gmail"]').first()).toBeVisible();

      // Done on one takes it off the list, and within seconds the label off
      // its conversation in that mailbox ("Take the Cockpit label off in Gmail
      // when its task is done in Cockpit", issue 728).
      const lunch = itemRow(page, 'Lunch on Thursday?');
      await press(lunch.getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
      await press(page.getByRole('menuitemradio', { name: 'Done' }), isMobile);
      await expect(lunch).toHaveCount(0);
      await expect
        .poll(async () => {
          const held = await fetch(`${issuer}/gmail-stub/thread?email=michael%40example.com&thread=18f0a1b2c3d4e5f2`);
          return ((await held.json()) as { labelled: boolean }).labelled;
        })
        .toBe(false);

      const checked = await openSettings(page, 'Connections', isMobile);
      await expect(checked.getByText("Mail you label with a panel's name", { exact: true })).toBeVisible();
      await expect(checked.getByText(/^Checked /)).toBeVisible();

      // Its history ("See when a pulled connection was checked, and why it
      // failed, from its row's History…", issue 1140): the checks it has had
      // worked, under Today, one of them naming the two conversations it
      // brought in and the one it sent back when Lunch was done (issue 1141),
      // and ‹ Connections goes back to the row. What each line says is held by
      // ManageConnections.test.tsx.
      await chooseRowAction(page, 'michael@example.com', 'History…', isMobile);
      const history = checked.getByRole('region', { name: 'History of michael@example.com' });
      await expect(
        history.getByRole('region', { name: 'Today' }).getByText(/^(Scheduled check · finished .*worked|Checked \d+ times, nothing new)$/).first(),
      ).toBeVisible();
      const today = history.getByRole('region', { name: 'Today' });
      await expect(today.getByText(/New: .*Quarterly figures for the board/)).toBeVisible();
      await expect(today.getByText(/New: .*Lunch on Thursday\?/)).toBeVisible();
      await expect(today.getByText('Sent back: Lunch on Thursday?')).toBeVisible();
      await press(history.getByRole('button', { name: '‹ Connections' }), isMobile);
      await expect(checked.getByText("Mail you label with a panel's name", { exact: true })).toBeVisible();

      // Switched to the star without signing in again: the row names it.
      await chooseRowAction(page, 'michael@example.com', 'Change…', isMobile);
      const following = page.getByRole('dialog', { name: 'Change michael@example.com' });
      await press(following.getByText('Mail you star', { exact: true }), isMobile);
      await press(following.getByRole('button', { name: 'Save' }), isMobile);
      await expect(following).toHaveCount(0);
      await expect(checked.getByText('Mail you star', { exact: true })).toBeVisible();

      await disconnectMichael(page, isMobile);
      await putTheWorkspaceBack(page, workspace, isMobile);
    });
  });

  test.describe('Outlook brings in the messages flagged there, and Done completes the flag', () => {
    test('says what to know about the organisation, connects with your Cockpit alias, lands them as Tasks, completes one done and changes the alias', async ({
      page,
      isMobile,
    }) => {
      // A registered connector like the rest ("Connect Outlook from Settings,
      // wherever the Microsoft client is set", issue 1048): its question, with
      // what to know about the organisation before leaving, and the trip out and
      // back through the same generic sign-in.
      const { workspace, window } = await connectionsOfAWorkspaceOfItsOwn(page, isMobile);
      await expect(window.getByText(/Your organisation may have to approve Cockpit first/)).toBeVisible();
      await press(window.getByRole('button', { name: 'Connect Outlook' }), isMobile);
      const outlookAsked = page.getByRole('dialog', { name: 'Connect Outlook' });
      // The flag is the card picked to start, and the window asks nothing else
      // (issue 2211): the alias is given from Change… below.
      await expect(outlookAsked.getByRole('radio', { name: /^Mail you flag/ })).toBeChecked();
      await expect(outlookAsked.getByRole('textbox', { name: 'Your Cockpit alias' })).toHaveCount(0);
      await press(outlookAsked.getByRole('button', { name: 'Connect' }), isMobile);
      await press(page.getByRole('link', { name: 'michael@example.com', exact: true }), isMobile);
      const backFromMicrosoft = page.getByRole('dialog', { name: 'Settings' });
      await expect(backFromMicrosoft.getByText('Connected.')).toBeVisible();
      await expect(backFromMicrosoft.getByText('Mail you flag', { exact: true })).toBeVisible();

      // Your Cockpit alias, given from Change… ("Outlook capture: a mail you Cc
      // to your Cockpit alias arrives To do…", issue 1760), which the card names
      // at the click. What is stored, refused and handed to the check is held by
      // apps/api/tests/integration/connectors/own-alias-on-the-connection.test.ts.
      await chooseRowAction(page, 'michael@example.com', 'Change…', isMobile);
      const giving = page.getByRole('dialog', { name: 'Change michael@example.com' });
      await giving.getByRole('textbox', { name: 'Your Cockpit alias' }).fill('cockpit@conselit.be');
      await press(giving.getByRole('button', { name: 'Save' }), isMobile);
      await expect(giving).toHaveCount(0);
      await expect(backFromMicrosoft.getByText('Alias cockpit@conselit.be', { exact: true })).toBeVisible();

      // The first check reads where the mailbox stands and brings nothing in
      // ("Connecting mail: Outlook's flag and category count from connecting",
      // issue 2208), so what the walk needs is flagged after it, as a person
      // flags a message in Outlook, and the next check brings those in as Tasks
      // from Outlook, openable there; Done on one completes its flag in that mailbox.
      await expect(backFromMicrosoft.getByText(/^Checked /)).toBeVisible();
      const inOutlook = async (what: string, query: Record<string, string>) =>
        (await (
          await fetch(`${issuer}/graph-stub/${what}?${new URLSearchParams({ email: 'michael@example.com', ...query })}`, {
            method: 'POST',
          })
        ).json()) as { id: string };
      const askedBefore = ((await (await fetch(`${issuer}/graph-stub/asked?email=michael%40example.com`)).json()) as string[]).length;
      await inOutlook('flag', { subject: 'Supplier contract to review', text: 'Can you send me the Q3 figures before Friday?' });
      const lunch = await inOutlook('flag', { subject: 'Offsite dates for November', text: 'Which November dates suit you for the offsite?' });
      await closeSettings(page, isMobile);
      const workspaceId = new URL(page.url()).pathname.split('/')[2]!;
      const listed = (await (await page.request.get(`/v1/workspaces/${workspaceId}/connections`)).json()) as {
        sourceAccounts: { id: string; connectorId: string }[];
      };
      const outlookId = listed.sourceAccounts.find((one) => one.connectorId === 'outlook')!.id;
      await expect
        .poll(async () => {
          const pressed = await page.request.post(`/v1/workspaces/${workspaceId}/connections/${outlookId}/check-now`);
          return ((await pressed.json()) as { status: string }).status;
        })
        .not.toBe('running');
      // The check that reads the flags lists Deleted Items too, so one that did has run since the flags.
      await expect
        .poll(async () => {
          const asked = (await (await fetch(`${issuer}/graph-stub/asked?email=michael%40example.com`)).json()) as string[];
          return asked.slice(askedBefore).includes('GET mailFolders/deleteditems');
        })
        .toBe(true);
      await expect(page.getByText('Supplier contract to review')).toBeVisible();
      // Each flagged message is the Item of its conversation (issue 1707), so the row says who wrote last.
      await expect(page.getByText(/Outlook · Anna wrote/).first()).toBeVisible();
      await expect(page.locator('a[title^="Open the latest email in Outlook"]').first()).toBeVisible();

      const offsite = itemRow(page, 'Offsite dates for November');
      await press(offsite.getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Status/ }), isMobile);
      await press(page.getByRole('menuitemradio', { name: 'Done' }), isMobile);
      await expect(offsite).toHaveCount(0);
      await expect
        .poll(async () => {
          const held = await fetch(`${issuer}/graph-stub/message?email=michael%40example.com&id=${lunch.id}`);
          return ((await held.json()) as { flagStatus: string }).flagStatus;
        })
        .toBe('complete');

      const outlookChecked = await openSettings(page, 'Connections', isMobile);
      await expect(outlookChecked.getByText('Mail you flag', { exact: true })).toBeVisible();
      await expect(outlookChecked.getByText(/^Checked /)).toBeVisible();

      // Change… changes the alias, and the card names the new one at the click.
      await chooseRowAction(page, 'michael@example.com', 'Change…', isMobile);
      const changing = page.getByRole('dialog', { name: 'Change michael@example.com' });
      const alias = changing.getByRole('textbox', { name: 'Your Cockpit alias' });
      await expect(alias).toHaveValue('cockpit@conselit.be');
      await alias.fill('inbox@conselit.be');
      await press(changing.getByRole('button', { name: 'Save' }), isMobile);
      await expect(changing).toHaveCount(0);
      await expect(outlookChecked.getByText('Alias inbox@conselit.be', { exact: true })).toBeVisible();
      await disconnectMichael(page, isMobile);
      await putTheWorkspaceBack(page, workspace, isMobile);
    });
  });
});

