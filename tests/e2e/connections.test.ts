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
  itemsOn,
  makeWorkspace,
  openDashboard,
  openFirstWorkspace,
  press,
  switchTo,
  test,
  uniqueTitle,
} from './support/app';
import { giveADashboard, recordWorkspace } from './support/arrange';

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
/** Presses *Check now* for the connector's one connection in this Workspace, through the route the button uses, until the check is no longer running. */
async function checkNow(page: Page, connectorId: string): Promise<void> {
  const workspaceId = new URL(page.url()).pathname.split('/')[2]!;
  const listed = (await (await page.request.get(`/v1/workspaces/${workspaceId}/connections`)).json()) as {
    sourceAccounts: { id: string; connectorId: string }[];
  };
  const id = listed.sourceAccounts.find((one) => one.connectorId === connectorId)!.id;
  await expect
    .poll(async () => {
      const pressed = await page.request.post(`/v1/workspaces/${workspaceId}/connections/${id}/check-now`);
      return ((await pressed.json()) as { status: string }).status;
    })
    .not.toBe('running');
}

/** Labels a new conversation in the stand-in Gmail mailbox, as a person does in Gmail; `name` labels it with that label rather than Cockpit. */
async function labelInGmail(subject: string, name?: string): Promise<void> {
  const query = new URLSearchParams({ email: 'michael@example.com', subject, ...(name ? { name } : {}) });
  await fetch(`${issuer}/gmail-stub/label?${query}`, { method: 'POST' });
}
test.describe('Connector management', () => {
  // The walks of Connections are the desk's: a phone's Settings lists it (Layout.test.tsx), and the first run on a phone connects mail (getting-started.test.ts).
  test.skip(({ isMobile }) => !!isMobile, 'the connection walks are the desk’s, and the sections a phone lists are Layout.test.tsx’s');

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

  test.describe('a connector that asks one question on connecting can have its answer changed later', () => {
    test('asks it before the sign-in, names the answer on the row, and changes it without signing in again', async ({
      page,
      isMobile,
    }) => {
      // ("Ask a connection's one choice on connecting, and change it later",
      // issue 942), against the fake pulled connector the stack registers beside
      // the registry's own (apps/api/tests/e2e-worker.ts): the one place the
      // question, the redirect that carries the answer and the stored row meet
      // in a browser. What is stored, refused and handed to the connector is
      // held below (apps/api/tests/integration/connectors/connection-choice.test.ts).
      const { workspace, window } = await connectionsOfAWorkspaceOfItsOwn(page, isMobile);
      await press(window.getByRole('button', { name: 'Connect Fake Pages' }), isMobile);
      const asked = page.getByRole('dialog', { name: 'Connect Fake Pages' });
      await expect(asked.getByRole('radio', { name: 'Starred pages' })).toBeChecked();
      await press(asked.getByText('Every page'), isMobile);
      await press(asked.getByRole('button', { name: 'Connect' }), isMobile);
      await press(page.getByRole('link', { name: 'michael@example.com', exact: true }), isMobile);
      const pagesBack = page.getByRole('dialog', { name: 'Settings' });
      await expect(pagesBack.getByText('Every page', { exact: true })).toBeVisible();

      await chooseRowAction(page, 'michael@example.com', 'Change…', isMobile);
      const changing = page.getByRole('dialog', { name: 'Change michael@example.com' });
      await expect(changing.getByRole('radio', { name: 'Every page' })).toBeChecked();
      await press(changing.getByText('Starred pages'), isMobile);
      await press(changing.getByRole('button', { name: 'Save' }), isMobile);
      await expect(changing).toHaveCount(0);
      await expect(pagesBack.getByText('Starred pages', { exact: true })).toBeVisible();

      await closeSettings(page, isMobile);
      const pagesAgain = await openSettings(page, 'Connections', isMobile);
      await expect(pagesAgain.getByText('Starred pages', { exact: true })).toBeVisible();
      await disconnectMichael(page, isMobile);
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
      await expect(page.getByRole('link', { name: 'Open in Gmail' }).first()).toBeVisible();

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

  test.describe('Gmail by star brings in the conversations starred after connecting', () => {
    test('lands a conversation starred once the first check has read the mailbox', async ({ page, isMobile }) => {
      // ("Connect Gmail by star, and bring in conversations starred from then
      // on", issue 822.) Starred once the first check has read where the
      // mailbox stands, so the star comes after it; connecting the same mailbox
      // again is what checks it now rather than five minutes out.
      const { workspace } = await connectionsOfAWorkspaceOfItsOwn(page, isMobile);
      const gmailAsked = page.getByRole('dialog', { name: 'Connect Gmail' });
      const askedOf = async (email: string) =>
        (await (await fetch(`${issuer}/gmail-stub/asked?email=${encodeURIComponent(email)}`)).json()) as string[];
      const connectByStar = async (connected: boolean) => {
        const settings = page.getByRole('dialog', { name: 'Settings' });
        if (connected) {
          await press(settings.getByRole('button', { name: 'Add connection' }), isMobile);
          await press(page.getByRole('menuitem', { name: 'Connect Gmail' }), isMobile);
        } else await press(settings.getByRole('button', { name: 'Connect Gmail' }), isMobile);
        // The star is the card picked to start (issue 2211).
        await expect(gmailAsked.getByRole('radio', { name: /^Mail you star/ })).toBeChecked();
        await press(gmailAsked.getByRole('button', { name: 'Connect' }), isMobile);
        await press(page.getByRole('link', { name: 'michael@example.com', exact: true }), isMobile);
      };
      const askedBefore = (await askedOf('michael@example.com')).length;
      await connectByStar(false);
      const byStar = page.getByRole('dialog', { name: 'Settings' });
      await expect(byStar.getByText('Mail you star', { exact: true })).toBeVisible();
      await expect.poll(async () => (await askedOf('michael@example.com')).slice(askedBefore)).toContain('profile');
      await fetch(`${issuer}/gmail-stub/star?email=michael%40example.com&subject=Flagged%20in%20Outlook`, { method: 'POST' });
      await connectByStar(true);
      await closeSettings(page, isMobile);
      await expect(page.getByText('Flagged in Outlook')).toBeVisible();

      const starred = await openSettings(page, 'Connections', isMobile);
      await expect(starred.getByText('Mail you star', { exact: true })).toBeVisible();
      await expect(starred.getByText(/^Checked /)).toBeVisible();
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
      await expect(page.getByRole('link', { name: 'Open the latest email in Outlook' }).first()).toBeVisible();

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

  test.describe('a Gmail connection following labels that name a Panel files a labelled conversation on it', () => {
    test('connects by the second card, and a conversation labelled with the Panel’s name arrives on that Panel', async ({
      page,
      isMobile,
    }) => {
      // "Connecting mail: Connect asks the mark in words a newcomer can't
      // follow", issue 2211: the window, the sign-in trip and the check tied
      // together. What each card draws is ManageConnections.test.tsx's, and what
      // a check brings in and files is held by
      // apps/api/tests/integration/connectors/pulled-names.test.ts.
      const { workspace, window } = await connectionsOfAWorkspaceOfItsOwn(page, isMobile);
      const home = uniqueTitle('Home');
      await giveADashboard(page, home, ['Bills']);
      await page.reload();
      const settings = await openSettings(page, 'Connections', isMobile);
      await press(settings.getByRole('button', { name: 'Connect Gmail' }), isMobile);
      const gmailAsked = page.getByRole('dialog', { name: 'Connect Gmail' });
      await press(gmailAsked.getByText("Mail you label with a panel's name"), isMobile);
      await expect(gmailAsked.getByRole('radio', { name: /^Mail you label with a panel's name/ })).toBeChecked();
      await press(gmailAsked.getByRole('button', { name: 'Connect' }), isMobile);
      const askedOf = async () =>
        (await (await fetch(`${issuer}/gmail-stub/asked?email=michael%40example.com`)).json()) as string[];
      const askedBefore = (await askedOf()).length;
      await press(page.getByRole('link', { name: 'michael@example.com', exact: true }), isMobile);
      const connected = page.getByRole('dialog', { name: 'Settings' });
      await expect(connected.getByText("Mail you label with a panel's name", { exact: true })).toBeVisible();
      await expect(connected.getByText(/^Checked /)).toBeVisible();

      // Labelled once the first check has read where the mailbox stands, as a person labels a mail in Gmail: what is labelled before it does not count.
      await expect.poll(async () => (await askedOf()).slice(askedBefore)).toContain('profile');
      const subject = uniqueTitle('Invoice March');
      await labelInGmail(subject, 'Bills');
      await closeSettings(page, isMobile);
      await checkNow(page, 'gmail');
      await openDashboard(page, home, isMobile);
      await expect.poll(async () => itemsOn(page, 'Bills'), { timeout: 30_000 }).toContain(subject);

      await openSettings(page, 'Connections', isMobile);
      await disconnectMichael(page, isMobile);
      await putTheWorkspaceBack(page, workspace, isMobile);
    });
  });

  test.describe('a Gmail connection can give each Item it brings in a due date a set number of days after it arrives', () => {
    test('asks it on Connect, unticked, says it on the card, changes the days, and lands the Item with its deadline', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'the connection walks are the desk’s, and the sections a phone lists are Layout.test.tsx’s');
      // "Give each email a Gmail or Outlook connection brings in a due date a set
      // number of days out", issue 1409: the tick box and its number, the answer
      // riding the sign-in, the card's chip drawn at the click of Save, and the
      // Item the stand-in mailbox's first check brings in wearing the deadline
      // pill. What is stored, replaced and moved on a reopen is held by
      // apps/api/tests/integration/connectors/due-date-from-the-connection.test.ts,
      // and what the window draws and refuses by ManageConnections.test.tsx.
      const { workspace, window } = await connectionsOfAWorkspaceOfItsOwn(page, isMobile);
      await press(window.getByRole('button', { name: 'Connect Gmail' }), isMobile);
      const gmailAsked = page.getByRole('dialog', { name: 'Connect Gmail' });
      // Connect asks only the mode, the second card bringing in what is labelled Cockpit; the due date waits for Change… (issue 2211).
      await expect(gmailAsked.getByRole('checkbox', { name: 'Give it a due date' })).toHaveCount(0);
      await press(gmailAsked.getByText("Mail you label with a panel's name"), isMobile);
      await press(gmailAsked.getByRole('button', { name: 'Connect' }), isMobile);
      await press(page.getByRole('link', { name: 'michael@example.com', exact: true }), isMobile);
      const connected = page.getByRole('dialog', { name: 'Settings' });
      await expect(connected.getByText('Connected.')).toBeVisible();
      await expect(connected.getByText(/^Due \d+ days? after$/)).toHaveCount(0);

      // Given 3 days from Change…, the row says them at the click.
      const stored = connected;
      await chooseRowAction(page, 'michael@example.com', 'Change…', isMobile);
      const giving = page.getByRole('dialog', { name: 'Change michael@example.com' });
      await press(giving.getByRole('checkbox', { name: 'Give it a due date' }), isMobile);
      await expect(giving.getByRole('spinbutton', { name: 'Days after it arrives' })).toHaveValue('3');
      await press(giving.getByRole('button', { name: 'Save' }), isMobile);
      await expect(giving).toHaveCount(0);
      await expect(stored.getByText('Due 3 days after', { exact: true })).toBeVisible();

      // The Item the next check brings in arrives under the 3 days: a few days out, whatever zone the browser keeps.
      await closeSettings(page, isMobile);
      const fresh = uniqueTitle('Due date walk');
      await labelInGmail(fresh);
      await checkNow(page, 'gmail');
      const arrived = itemRow(page, fresh);
      await expect(arrived.getByText(/^Due (tomorrow|in [234]d)$/)).toBeVisible();

      // Changing the days afterwards leaves the date that Item has, and the row says the new number at the click.
      await openSettings(page, 'Connections', isMobile);
      await chooseRowAction(page, 'michael@example.com', 'Change…', isMobile);
      const changing = page.getByRole('dialog', { name: 'Change michael@example.com' });
      await expect(changing.getByRole('checkbox', { name: 'Give it a due date' })).toBeChecked();
      await expect(changing.getByRole('spinbutton', { name: 'Days after it arrives' })).toHaveValue('3');
      await changing.getByRole('spinbutton', { name: 'Days after it arrives' }).fill('7');
      await press(changing.getByRole('button', { name: 'Save' }), isMobile);
      await expect(changing).toHaveCount(0);
      await expect(stored.getByText('Due 7 days after', { exact: true })).toBeVisible();

      await closeSettings(page, isMobile);
      await expect(arrived.getByText(/^Due (tomorrow|in [234]d)$/)).toBeVisible();
      await openSettings(page, 'Connections', isMobile);
      await disconnectMichael(page, isMobile);
      await putTheWorkspaceBack(page, workspace, isMobile);
    });
  });

  test.describe('a second mailbox can be connected into a Workspace of its own', () => {
    test('makes the Workspace, signs in and lands on it with that mailbox, while the first keeps its own', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'the connection walks are the desk’s, and the sections a phone lists are Layout.test.tsx’s');
      // ("Getting started: connecting a second mailbox never asks whether it
      // belongs in a Workspace of its own", issue 2203.) What the window asks
      // and sends is ManageConnections.test.tsx's; that the trip ends with the
      // mailbox in the new Workspace is the one thing only the browser shows.
      const { workspace, window } = await connectionsOfAWorkspaceOfItsOwn(page, isMobile);
      await press(window.getByRole('button', { name: 'Connect Gmail' }), isMobile);
      const gmailAsked = page.getByRole('dialog', { name: 'Connect Gmail' });
      await expect(gmailAsked.getByText(/already has/)).toHaveCount(0);
      await press(gmailAsked.getByRole('button', { name: 'Connect' }), isMobile);
      await press(page.getByRole('link', { name: 'michael@example.com', exact: true }), isMobile);
      const first = page.getByRole('dialog', { name: 'Settings' });
      await expect(first.getByText('Connected.')).toBeVisible();

      const northwind = uniqueTitle('Northwind');
      await press(first.getByRole('button', { name: 'Add connection' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Connect Gmail' }), isMobile);
      await expect(gmailAsked.getByText(/already has michael@example.com/)).toBeVisible();
      await expect(gmailAsked.getByRole('radio', { name: `Into ${workspace}` })).toBeChecked();
      await press(gmailAsked.getByText('A new Workspace', { exact: true }), isMobile);
      await gmailAsked.getByLabel('Name of the new Workspace').fill(northwind);
      await press(gmailAsked.getByRole('button', { name: 'Connect' }), isMobile);
      await press(page.getByRole('link', { name: 'michael@example.com', exact: true }), isMobile);

      // Back on the new Workspace, with the mailbox connected there.
      const there = page.getByRole('dialog', { name: 'Settings' });
      await expect(there.getByText('Connected.')).toBeVisible();
      await expect(there.getByRole('combobox', { name: 'Workspace' }).locator('option:checked')).toHaveText(northwind);
      await expect(there.getByText('michael@example.com', { exact: true })).toBeVisible();
      const id = new URL(page.url()).pathname.match(/^\/w\/([^/?#]+)/)?.[1];
      expect(id, 'the page is not on a Workspace').toBeTruthy();
      recordWorkspace(page, id!);
      await disconnectMichael(page, isMobile);
      await closeSettings(page, isMobile);
      await deleteWorkspace(page, northwind, isMobile);

      // The first Workspace kept its own mailbox.
      await switchTo(page, workspace, isMobile);
      const kept = await openSettings(page, 'Connections', isMobile);
      await expect(kept.getByText('michael@example.com', { exact: true })).toBeVisible();
      await disconnectMichael(page, isMobile);
      await putTheWorkspaceBack(page, workspace, isMobile);
    });
  });

  test.describe('a phone is connected by typing back the code texted to it', () => {
    test('sends a code to a Belgian mobile, confirms the stand-in code, lists the phone with the number to text, and disconnects it', async ({
      page,
      isMobile,
    }) => {
      // "Connect a phone in Settings by confirming a code texted to it", issue
      // 1335: the one place the entry, the two requests and the stand-in
      // Verify (scripts/lib/stub-verify.mjs, which approves 123456) meet in a
      // browser. What is stored and refused is held by
      // apps/api/tests/integration/connectors/connecting-a-phone.test.ts, and
      // what the entry draws for each answer by ManageConnections.test.tsx.
      const { workspace, window } = await connectionsOfAWorkspaceOfItsOwn(page, isMobile);
      await press(window.getByRole('button', { name: 'Connect Text messages' }), isMobile);
      const asked = page.getByRole('dialog', { name: 'Connect a phone' });

      // A number that is not Belgian is said under the field and stays typed.
      await asked.getByLabel('Mobile number').fill('+31 6 12345678');
      await press(asked.getByRole('button', { name: 'Send code' }), isMobile);
      await expect(asked.getByRole('alert')).toContainText('Only Belgian mobile numbers');
      await expect(asked.getByLabel('Mobile number')).toHaveValue('+31 6 12345678');
      await expect(asked.getByLabel('Code')).toHaveCount(0);

      await asked.getByLabel('Mobile number').fill('0470 12 34 56');
      await press(asked.getByRole('button', { name: 'Send code' }), isMobile);
      await asked.getByLabel('Code').fill('123456');
      await press(asked.getByRole('button', { name: 'Confirm' }), isMobile);

      const connected = page.getByRole('dialog', { name: 'Connected' });
      await expect(connected.getByText(/\+32470123456 is connected\. Text \+32460000000/)).toBeVisible();
      await press(connected.getByRole('button', { name: 'Done' }), isMobile);
      const connections = page.getByRole('dialog', { name: 'Settings' });
      await expect(connections.getByText('+32470123456', { exact: true })).toBeVisible();
      await expect(connections.getByText('Text +32460000000 to add a note')).toBeVisible();

      await chooseRowAction(page, '+32470123456', 'Disconnect', isMobile);
      await press(page.getByRole('button', { name: 'Yes, disconnect +32470123456' }), isMobile);
      await expect(connections.getByText(/Nothing connected yet/)).toBeVisible();
      await putTheWorkspaceBack(page, workspace, isMobile);
    });
  });

  test.describe('Check now brings a pulled connection’s next check forward and its line into the open history', () => {
    test('pressed at the head of the history, its Check now line appears without a reload', async ({ page, isMobile }) => {
      test.skip(isMobile, 'the connection walks are the desk’s, and the sections a phone lists are Layout.test.tsx’s');
      await openFirstWorkspace(page, isMobile);
      const workspace = uniqueTitle('Check now');
      await makeWorkspace(page, workspace, isMobile);
      await switchTo(page, workspace, isMobile);

      // "Check a pulled connection now, from its row or its history", issue 1143:
      // only the alarm, the queue, the check and the stream together make the
      // line arrive. What the menu and the head offer is held by
      // ManageConnections.test.tsx, and the queueing by
      // apps/api/tests/integration/connectors/connection-check-now.test.ts.
      const window = await openSettings(page, 'Connections', isMobile);
      await press(window.getByRole('button', { name: 'Connect Gmail' }), isMobile);
      const gmailAsked = page.getByRole('dialog', { name: 'Connect Gmail' });
      await press(gmailAsked.getByRole('button', { name: 'Connect' }), isMobile);
      await press(page.getByRole('link', { name: 'michael@example.com', exact: true }), isMobile);
      const connections = page.getByRole('dialog', { name: 'Settings' });
      await expect(connections.getByText(/^Checked /)).toBeVisible();

      await chooseRowAction(page, 'michael@example.com', 'History…', isMobile);
      const history = connections.getByRole('region', { name: 'History of michael@example.com' });
      const today = history.getByRole('region', { name: 'Today' });
      await expect(today).toBeVisible();
      await expect(today.getByText(/Manual check/)).toHaveCount(0);

      await press(history.getByRole('button', { name: 'Check now' }), isMobile);

      await expect(history.getByRole('status')).toHaveText('Checking michael@example.com now.');
      await expect(today.getByText(/Manual check/)).toBeVisible();

      await press(history.getByRole('button', { name: '‹ Connections' }), isMobile);
      await chooseRowAction(page, 'michael@example.com', 'Disconnect', isMobile);
      await press(page.getByRole('button', { name: 'Yes, disconnect michael@example.com' }), isMobile);
      await expect(page.getByRole('dialog').getByText(/Nothing connected yet/)).toBeVisible();
      await closeSettings(page, isMobile);
      await deleteWorkspace(page, workspace, isMobile);
    });
  });
});

