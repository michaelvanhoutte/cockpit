import { randomUUID } from 'node:crypto';
import type { BrowserContext, Page } from '@playwright/test';
import {
  addressOf,
  expect,
  inbox,
  itemsOn,
  MICHAEL,
  openDashboard,
  openFirstWorkspace,
  openInbox,
  press,
  STARTING_WORKSPACE,
  switchTo,
  test,
  uniqueTitle,
  closeSettings,
  openSettings,
  showPanel,
  openItemTab,
} from './support/app';
import { arrange, giveADashboard, giveAPanel, giveAWorkspace, giveToAPanel, giveToTheInbox } from './support/arrange';

/**
 * F3, the walks this capability gets: an app connecting to Cockpit and
 * capturing through it, with everything real between them - the stub issuer
 * standing in for Google, the consent page, the code exchange, `/mcp`, and the
 * Item in the Inbox ("Connect Claude to Cockpit, and capture an item from it",
 * issue 599). Who may consent, as whom an app acts and what a capture writes
 * are proved below this, in apps/api/tests/integration/http/connected-apps.test.ts;
 * what this alone can show is that a browser gets through the pages between
 * them, signing in on the way, and that the row then says which app it was -
 * and, from the settings window ("See the apps connected to your Cockpit, and
 * disconnect one", issue 600), that the app is listed there, and that
 * disconnecting it cuts it off while its Item stays.
 *
 * **The app is played by the walk itself**, registering and trading its code
 * over HTTP the way Claude Code does, because there is no Claude to drive. Its
 * redirect address is answered locally, so nothing on the internet is reached.
 */
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

/**
 * Connects Claude as the app does - registering, signing in, consenting, trading the code - and answers its access token.
 * The stack's storage is shared by every walk, so one that must tell its connection from the others' names it.
 */
async function connectClaude(page: Page, context: BrowserContext, isMobile: boolean, name = 'Claude'): Promise<{ token: string }> {
  const registered = await page.request.post('/oauth/register', {
    data: {
      client_name: name,
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
  });
  expect(registered.status()).toBe(201);
  const { client_id: clientId } = (await registered.json()) as { client_id: string };

  const verifier = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const challenge = Buffer.from(digest).toString('base64url');
  // The app's own address is somewhere this walk never goes: the browser
  // is sent there with the code, and the code is all the walk needs.
  await context.route((url) => url.href.startsWith(CALLBACK), (route) => route.abort());
  // In a tab of its own, closed once the code is in, so the aborted address never interrupts what the walk opens next.
  const consent = await context.newPage();

  // Not signed in: through the issuer standing in for Google, and back on
  // the consent page rather than in the app.
  await consent.goto(
    `/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: CALLBACK,
      state: 'walk',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })}`,
  );
  await press(consent.getByRole('link', { name: addressOf(MICHAEL), exact: true }), isMobile);
  await expect(consent.getByRole('heading', { name: `Allow ${name} to create, read and change items in your Cockpit?` })).toBeVisible();
  await expect(consent.getByText('It can change your items: their title, next action, description, priority, due date, status, the Panels they are filed on and their files')).toBeVisible();
  const sentBack = consent.waitForRequest((request) => request.url().startsWith(CALLBACK));
  await press(consent.getByRole('button', { name: 'Allow' }), isMobile);
  const code = new URL((await sentBack).url()).searchParams.get('code');
  expect(code).toBeTruthy();
  await consent.close();

  const traded = await page.request.post('/oauth/token', {
    form: {
      grant_type: 'authorization_code',
      code: code!,
      redirect_uri: CALLBACK,
      client_id: clientId,
      code_verifier: verifier,
    },
  });
  expect(traded.status()).toBe(200);
  const { access_token: token } = (await traded.json()) as { access_token: string };
  return { token };
}
/** What a tool answers, the walk standing in for Claude calling it. Fails when the app refuses. */
async function callTool(page: Page, token: string, name: string, args: Record<string, unknown>): Promise<string> {
  const answer = await page.request.post('/mcp', {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  expect(answer.status()).toBe(200);
  const { result } = (await answer.json()) as { result: { isError?: boolean; content: { text: string }[] } };
  expect(result.isError ?? false).toBe(false);
  return result.content[0]!.text;
}

/**
 * Connects Claude through the browser, has it capture an Item, and opens the
 * Inbox on its row. Most walks below start here (the Panel and Agents walks
 * arrange their own), each connecting itself rather than sharing one, since walks run in any order and on different shards.
 */
async function connectedWithACapture(page: Page, context: BrowserContext, isMobile: boolean, name = 'Claude') {
  const { token } = await connectClaude(page, context, isMobile, name);
  const said = uniqueTitle('Pick up the dry cleaning');
  const text = await callTool(page, token, 'create_item', { message: said, workspace: STARTING_WORKSPACE });
  expect(text).toContain(said);
  const itemId = new URL(/Open it: (\S+)/.exec(text)![1]!).searchParams.get('item')!;
  await openInbox(page, isMobile);
  const row = inbox(page).getByRole('listitem').filter({ hasText: said });
  await expect(row).toBeVisible();
  return { token, said, itemId, row };
}

test.describe('MCP connections', () => {
  test.describe('an app somebody allows captures into their Inbox, and the item says which app it was', () => {
    test('connects Claude through sign-in and the consent page, and its capture shows in the Inbox as from Claude', async ({
      page,
      context,
      isMobile,
    }) => {
      const { row } = await connectedWithACapture(page, context, isMobile);
      await expect(row.getByText(/Claude/)).toBeVisible();
    });
  });

  // What Claude changes while the Inbox is open ("MCP changes and deletes: …
  // add delete_item and restore_item, dismissing as a swipe does", issue 1810;
  // "MCP changes and deletes: … add update_item for the texts, priority, due date
  // and status", issue 1811; "MCP changes and deletes: … add and remove files in
  // create_item and update_item", issue 1813). Which Item is touched, what is written, the
  // limits and the refusals are proved in delete-item.test.ts, update-item.test.ts,
  // files.test.ts and update-item-files.test.ts; what only a browser shows is
  // the open screen following each change with no reload.
  test.describe('what Claude changes on an Item shows on the open Inbox with no reload', () => {
    test('Claude deletes what it captured and the row leaves, and restoring it brings the row back', async ({
      page,
      context,
      isMobile,
    }) => {
      const { token, itemId, row } = await connectedWithACapture(page, context, isMobile);
      await callTool(page, token, 'delete_item', { id: itemId });
      await expect(row).toHaveCount(0);
      await callTool(page, token, 'restore_item', { id: itemId });
      await expect(row).toBeVisible();
    });

    test('Claude changes the title, priority and category and the row shows all three, then clears the category', async ({ page, context, isMobile }) => {
      const { token, said, itemId, row } = await connectedWithACapture(page, context, isMobile);
      // The new title still holds the old words, so `row` still finds it.
      await callTool(page, token, 'update_item', { id: itemId, title: `${said} on Friday`, priority: 'high', category: 'Natuur' });
      await expect(row).toContainText('on Friday');
      await expect(row.getByLabel('High priority')).toBeVisible();
      await expect(row.getByTitle('Category: Natuur')).toBeVisible();
      // What Claude set, it reads back from find_items; clearing it takes the label off the row.
      expect(await callTool(page, token, 'find_items', { text: said })).toContain('Category: Natuur');
      await callTool(page, token, 'update_item', { id: itemId, category: null });
      await expect(row.getByTitle('Category: Natuur')).toBeHidden();
      expect(await callTool(page, token, 'find_items', { text: said })).toContain('Category: none');
    });

    test('Claude adds a small PDF while the Item’s form is open, and the chip appears there and opens the file', async ({
      page,
      context,
      isMobile,
    }) => {
      const { token, itemId, row } = await connectedWithACapture(page, context, isMobile);
      await press(row.getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
      const form = page.getByRole('dialog');
      if (!isMobile) await expect(form.getByRole('tab', { name: 'Attachments', exact: true })).toBeVisible();
      const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
      await callTool(page, token, 'update_item', {
        id: itemId,
        add_files: [{ name: 'quote.pdf', content_type: 'application/pdf', content_base64: pdf.toString('base64') }],
      });
      if (!isMobile) await expect(form.getByRole('tab', { name: 'Attachments 1' })).toBeVisible();
      await openItemTab(form, /^Attachments/, isMobile);
      const list = form.getByRole('tabpanel', { name: /^Attachments/ });
      // A browser may hand a PDF to its viewer or to a download rather than a page, so the chip's own address is fetched.
      const chip = list.getByRole('link', { name: /quote\.pdf/ });
      await expect(chip).toHaveAttribute('href', /\/v1\/attachments\//);
      const opened = await page.request.get((await chip.getAttribute('href'))!);
      expect(opened.status()).toBe(200);
      expect(await opened.body()).toEqual(pdf);
    });
  });

  // "MCP changes and deletes: … name Panels in update_item and create_item, and
  // let create_item set every field", issue 1812. How a Panel is named, what each field lands as and the order
  // built in the store are proved in panels.test.ts and update-item.test.ts;
  // what only a browser shows is the open Panel taking the new row on top.
  test.describe('an Item Claude creates on a Panel of the open Dashboard shows on top of that Panel', () => {
    test('shows the new row above the one already there, with no reload', async ({ page, context, isMobile }) => {
      const { token } = await connectClaude(page, context, isMobile);
      // A Workspace of the walk's own, put back when it ends: a Panel filed onto
      // in the starting workspace would be a most-used Panel under Capture's
      // File on in every later walk, a row that pushes the Captured line down.
      await openFirstWorkspace(page, isMobile);
      const workspace = await giveAWorkspace(page, uniqueTitle('Claude files'));
      await page.reload();
      await switchTo(page, workspace.name, isMobile);
      const board = await giveADashboard(page, uniqueTitle('Claude files'), []);
      const panelName = uniqueTitle('Admin');
      const panel = await giveAPanel(page, board, panelName);
      const already = uniqueTitle('Already on the Panel');
      await giveToAPanel(page, panel, [already]);
      await page.reload();
      await openDashboard(page, board.name, isMobile);
      await showPanel(page, panelName, isMobile);
      await expect.poll(() => itemsOn(page, panelName)).toEqual([already]);
      const created = uniqueTitle('Send Bart the quote');
      await callTool(page, token, 'create_item', {
        message: created,
        workspace: workspace.name,
        panels: [`${board.name} ▸ ${panelName}`],
        priority: 'high',
      });
      await expect.poll(() => itemsOn(page, panelName)).toEqual([created, already]);
    });
  });

  test.describe('the same app reports on a Run sent from a row, and the row follows', () => {
    // "Follow on the row what Claude reports back", issue 1160, the walk standing
    // in for Claude. The stages, refusals and links' rules are proved in
    // apps/api/tests/integration/http/connected-apps.test.ts and the chip's
    // wording in apps/web/tests/unit/agentRunChip.test.ts; what only a browser
    // shows is the row changing without a reload and the arrow opening the result.
    test('the chip shows the session while Claude is on it, then the result with its note', async ({
      page,
      context,
      isMobile,
    }) => {
      test.skip(isMobile, 'a phone has no Send to Claude entry');
      const { token, said, row } = await connectedWithACapture(page, context, isMobile);
      await press(row.getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Send to Claude…' }), isMobile);
      const review = page.getByRole('dialog', { name: `Send “${said}” to Claude` });
      // The prompt names the Run, as it does for Claude. The window fills it in
      // once the Item is restated, so wait for the closing before reading.
      const naming = /report back to Cockpit through its connection, naming this run: (\S+)/;
      await expect(review.getByLabel('Prompt')).toHaveValue(naming);
      const named = naming.exec(await review.getByLabel('Prompt').inputValue());
      if (!named) throw new Error('The prompt does not name the run it was sent as.');
      const runId = named[1]!;
      // The window opens on Code; this walk sends to Cowork.
      await press(review.getByRole('radio', { name: 'Cowork', exact: true }), isMobile);
      await press(review.getByRole('button', { name: /Open in Cowork/ }), isMobile);
      await expect(row.getByText('Sent to Cowork')).toBeVisible();

      await callTool(page, token, 'report_run', { run: runId, stage: 'on_it', session_url: 'https://claude.ai/code/session_01WALK' });
      await expect(row.getByRole('link', { name: 'Cowork is on it ↗' })).toHaveAttribute(
        'href',
        'https://claude.ai/code/session_01WALK',
      );

      await callTool(page, token, 'report_run', {
        run: runId,
        stage: 'ready',
        result_url: 'https://example.com/the-draft',
        note: 'Two drafts, A and B',
      });
      const ready = row.getByRole('link', { name: 'Ready ↗' });
      await expect(ready).toHaveAttribute('href', 'https://example.com/the-draft');
      await expect(ready).toHaveAttribute('rel', 'noopener noreferrer');
      await expect(ready).toHaveAttribute('title', 'Opens example.com - Two drafts, A and B');
    });
  });

  // "See the apps connected to your Cockpit, and disconnect one", issue 600.
  test.describe('a connected app is listed in Settings, and disconnecting it cuts it off while its Item stays', () => {
    test('lists Claude with its address, and Disconnect refuses its token at once, leaving what it captured', async ({
      page,
      context,
      isMobile,
    }) => {
      test.skip(isMobile, 'a phone’s Settings has no window');
      const app = uniqueTitle('Claude');
      const { token, row } = await connectedWithACapture(page, context, isMobile, app);
      const window = await openSettings(page, 'MCP connections', isMobile);
      await expect(window.getByText(new URL(page.url()).origin + '/mcp')).toBeVisible();
      const listed = window.getByRole('listitem').filter({ hasText: app });
      await expect(listed).toContainText(/last captured/);

      await press(listed.getByRole('button', { name: `Actions for ${app}` }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Disconnect' }), isMobile);
      // The row goes before the server has answered, so the token is tried only once the disconnect is applied.
      const disconnected = page.waitForResponse((response) => response.request().method() === 'DELETE' && /\/v1\/connected-apps\//.test(response.url()));
      await press(page.getByRole('button', { name: `Yes, disconnect ${app}` }), isMobile);
      expect((await disconnected).ok()).toBe(true);
      await expect(listed).toHaveCount(0);
      // An empty window would satisfy the count above, so check the section still draws.
      await expect(window.getByText('Only the ones you allowed are listed.')).toBeVisible();

      const refused = await page.request.post('/mcp', {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' },
        data: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      });
      expect(refused.status()).toBe(401);
      await closeSettings(page, isMobile);
      await expect(row).toBeVisible();
    });
  });
});

/**
 * F3, the one walk "Claude runs: a stale or linkless chip can't be cleared without finishing
 * the Item: …", issue 1770, gets: a chip Claude left behind is cleared from
 * the row's menu without finishing the Item, and Undo brings chip and link back.
 * Which Item is touched, what the server guards the Undo by and what the menu
 * holds are proved below this (ending-a-claude-run.test.ts, claudeRunEnd.test.ts);
 * what only a browser shows is the chip leaving a real row and returning with
 * its link. The app is played by the walk, as above.
 */
test.describe('Agents', () => {
  test.describe('a Claude run that was left open is ended from its row, and taken back', () => {
    test('ends a Ready run from the row’s menu, leaving the Item, and Undo brings the chip and its link back', async ({
      page,
      context,
      isMobile,
    }) => {
      test.skip(isMobile, 'the chip’s link and the Claude group of the menu are drawn at desk width');
      const { token } = await connectClaude(page, context, isMobile);
      await openInbox(page, isMobile);
      const title = uniqueTitle('Chase the invoice');
      const runId = randomUUID();
      const [itemId] = await giveToTheInbox(page, [title]);
      await arrange(page, 'send_item_to_claude', { runId, itemId, destination: 'cowork', folder: '' });
      await page.reload();
      const row = inbox(page).getByRole('listitem').filter({ hasText: title });
      await expect(row.getByText('Sent to Cowork')).toBeVisible();

      const report = (args: Record<string, string>) => callTool(page, token, 'report_run', { run: runId, ...args });
      await report({ stage: 'on_it', session_url: 'https://claude.ai/code/session_01WALK' });
      await report({ stage: 'ready', result_url: 'https://example.com/the-draft', note: 'Two drafts' });
      await expect(row.getByRole('link', { name: 'Ready ↗' })).toBeVisible();

      await press(row.getByRole('button', { name: 'Item actions' }), isMobile);
      await expect(page.getByRole('menuitem', { name: 'Open the Claude session ↗' })).toBeVisible();
      await press(page.getByRole('menuitem', { name: 'End Claude run' }), isMobile);

      // The chip is gone at once and the Item stays where it was.
      await expect(row.getByRole('link', { name: 'Ready ↗' })).toHaveCount(0);
      await expect(row).toBeVisible();

      await press(page.getByRole('button', { name: 'Undo' }), isMobile);
      await expect(row.getByRole('link', { name: 'Ready ↗' })).toHaveAttribute('href', 'https://example.com/the-draft');
    });
  });
});
