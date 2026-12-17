import type { BrowserContext, Page } from '@playwright/test';
import {
  addressOf,
  expect,
  inbox,
  leaveTheItem,
  MICHAEL,
  openInbox,
  press,
  STARTING_WORKSPACE,
  test,
  uniqueTitle,
  openItemTab,
} from './support/app';

/**
 * F3, the walks this capability gets: an app connecting to Cockpit and
 * capturing through it, with everything real between them - the stub issuer
 * standing in for Google, the consent page, the code exchange, `/mcp`, and the
 * Item in the Inbox ("Connect Claude to Cockpit, and capture an item from it",
 * issue 599). Who may consent, as whom an app acts and what a capture writes
 * are proved below this, in apps/api/tests/integration/http/connected-apps.test.ts;
 * what this alone can show is that a browser gets through the pages between
 * them, signing in on the way, and that the row then says which app it was.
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
 * Inbox on its row. Every walk below starts here, each connecting itself rather than sharing one, since walks run in any order and on different shards.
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
    test('its new title, priority and category, a PDF in the form that is open, and its leaving and coming back when deleted and restored', async ({
      page,
      context,
      isMobile,
    }) => {
      test.skip(isMobile, 'nothing here is drawn or touched differently on a phone, so the desk’s run is enough');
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

      // A file added while the Item's form is open is drawn there, and opens.
      await press(row.getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
      const form = page.getByRole('dialog');
      await expect(form.getByRole('tab', { name: 'Attachments', exact: true })).toBeVisible();
      const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
      await callTool(page, token, 'update_item', {
        id: itemId,
        add_files: [{ name: 'quote.pdf', content_type: 'application/pdf', content_base64: pdf.toString('base64') }],
      });
      await expect(form.getByRole('tab', { name: 'Attachments 1' })).toBeVisible();
      await openItemTab(form, /^Attachments/, isMobile);
      // A browser may hand a PDF to its viewer or to a download rather than a page, so the chip's own address is fetched.
      const chip = form.getByRole('tabpanel', { name: /^Attachments/ }).getByRole('link', { name: /quote\.pdf/ });
      await expect(chip).toHaveAttribute('href', /\/v1\/attachments\//);
      const opened = await page.request.get((await chip.getAttribute('href'))!);
      expect(opened.status()).toBe(200);
      expect(await opened.body()).toEqual(pdf);
      await leaveTheItem(page, isMobile);
      await expect(form).toHaveCount(0);

      await callTool(page, token, 'delete_item', { id: itemId });
      await expect(row).toHaveCount(0);
      await callTool(page, token, 'restore_item', { id: itemId });
      await expect(row).toBeVisible();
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
});
