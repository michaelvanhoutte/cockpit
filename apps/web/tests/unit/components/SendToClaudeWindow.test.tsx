import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MAX_CLAUDE_LINK_LENGTH } from '@cockpit/shared';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SendToClaudeWindow from '../../../src/components/SendToClaudeWindow';

/**
 * F1: what the review window draws and what it does on Open ("Send to Claude: the
 * prompt adds instructions nobody asked for…", issue 2143; the starts it offers and the
 * offer to keep one, "Send to Claude: a way of starting used on every send has to be typed
 * every time…", issue 2144). That the Run is
 * really recorded once, and refused for an Item already going, are the server's
 * rules (apps/api/tests/integration/http/claude-sends.test.ts); that the words
 * are restated, or not, is send-plan.test.ts's; the prompt is pure
 * (packages/shared/tests/unit/domain/claude-send.test.ts); that a person gets
 * from a row to a chip is the browser walk in tests/e2e/agents.test.ts. The two
 * reads the real window makes of its own backend - the connected apps and the
 * plan - are faked at the network edge as ManageConnectedApps.test.tsx does.
 */
const held = vi.hoisted(() => ({
  apps: [] as unknown[],
  /** What the plan request answers with, or a promise a case settles itself. */
  plan: null as (() => Promise<Response>) | null,
  restated: null as string | null,
  links: {} as Record<string, string>,
  planAsked: [] as unknown[],
  sent: [] as unknown[],
  opened: [] as string[],
  sendFails: null as string | null,
  /** The starts the plan answers, and the start the Item's latest send used (undefined: it was never sent). */
  starts: [] as { id: string; label: string; line: string; destination: 'code' | 'cowork'; uses: number; folder?: string | null }[],
  lastSend: null as { startId: string | null } | null,
  /** Cockpit's pick the plan answers with (issue 2145). */
  pick: null as { startId: string; why: string } | null,
  /** What the offer request answers, and what it was asked. */
  offer: null as { label: string; line: string; runIds: [string, string] } | null,
  offerFails: false,
  /** A promise the case settles itself, in place of the offer's answer. */
  offerPending: null as (() => Promise<Response>) | null,
  offerAsked: [] as unknown[],
}));

const planBody = (restated: string | null) => ({ restated, links: held.links, starts: held.starts, lastSend: held.lastSend, pick: held.pick });

vi.mock('../../../src/api/client', () => ({
  api: {
    v1: {
      'connected-apps': {
        $get: () => Promise.resolve(new Response(JSON.stringify({ apps: held.apps }))),
      },
      workspaces: {
        ':workspaceId': {
          'claude-runs': {
            ':runId': {
              offer: {
                $post: (args: unknown) => {
                  held.offerAsked.push(args);
                  if (held.offerPending) return held.offerPending();
                  return Promise.resolve(held.offerFails ? new Response('{}', { status: 500 }) : new Response(JSON.stringify({ offer: held.offer })));
                },
              },
            },
          },
          items: {
            ':itemId': {
              'send-plan': {
                $post: (args: unknown) => {
                  held.planAsked.push(args);
                  return held.plan ? held.plan() : Promise.resolve(new Response(JSON.stringify(planBody(held.restated))));
                },
              },
            },
          },
        },
      },
    },
  },
  refusal: (what: string, status: number) => new Error(`${what} failed: ${status}`),
  CommandRefused: class CommandRefused extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));

vi.mock('../../../src/api/queries', async () => {
  const { CommandRefused } = await import('../../../src/api/client');
  return {
    useSendCommand: () => async (args: unknown) => {
      if (held.sendFails) throw new CommandRefused(409, held.sendFails);
      held.sent.push(args);
      return { ok: true, applied: true };
    },
    whyNotDone: () => 'That could not be done.',
  };
});

vi.mock('../../../src/openClaude', () => ({
  openClaude: (link: string) => void held.opened.push(link),
}));

const ITEM = {
  id: '018f0000-0000-7000-8000-000000000001',
  title: 'Pay the invoice',
  description: 'Due on Friday.',
  source: 'internal',
  sender: null as string | null,
};
const PNG = { id: 'att-1', filename: 'receipt.png', contentType: 'image/png' };

function showWindow(attachments = [PNG], item: typeof ITEM = ITEM) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <SendToClaudeWindow item={item} workspaceId="ws-1" attachments={attachments} onClose={onClose} sourceNames={{ gmail: 'Gmail' }} />
    </QueryClientProvider>,
  );
  return { onClose };
}

/** The prompt once the Item has been read. */
async function prompt() {
  const box = await screen.findByLabelText('Prompt');
  await waitFor(() => expect(box).not.toBeDisabled());
  return box as HTMLTextAreaElement;
}

beforeEach(() => {
  held.apps = [{ id: 'grant-claude', name: 'Claude', kind: 'captures', connectedAt: '2026-10-01T09:00:00.000Z', lastCapturedAt: null, lastReadAt: null }];
  held.plan = null;
  held.restated = 'Pay the invoice before Friday.';
  held.links = { 'att-1': 'https://cockpit.test/v1/attachment-links/abc' };
  held.planAsked = [];
  held.sent = [];
  held.opened = [];
  held.sendFails = null;
  held.starts = [];
  held.lastSend = null;
  held.pick = null;
  held.offer = null;
  held.offerFails = false;
  held.offerPending = null;
  held.offerAsked = [];
  try {
    window.localStorage.clear();
  } catch {
    // A runner with no storage has nothing to clear.
  }
});

describe('Agents', () => {
  describe('the window shows Reading the item… until the words arrive, then opens on them restated', () => {
    it('waits on the request, with the prompt empty and Open not offered, and asks for the Item and its files once', async () => {
      let answer: (response: Response) => void = () => {};
      held.plan = () => new Promise<Response>((resolve) => (answer = resolve));

      showWindow();

      const box = await screen.findByLabelText('Prompt');
      expect(box).toHaveAttribute('placeholder', 'Reading the item…');
      expect(box).toHaveValue('');
      expect(box).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Reading the item…' })).toBeDisabled();

      answer(new Response(JSON.stringify(planBody('Pay the invoice before Friday.'))));

      expect(await screen.findByRole('button', { name: /Open in Code/ })).toBeEnabled();
      expect((await prompt()).value).toMatch(/^Pay the invoice before Friday\./);
      expect(held.planAsked).toEqual([{ param: { workspaceId: 'ws-1', itemId: ITEM.id }, json: { attachmentIds: ['att-1'] } }]);
    });

    it('opens on the Item restated, then a link to each file, then the closing naming the run, and nothing else', async () => {
      showWindow();

      const text = (await prompt()).value;

      expect(text).toMatch(/^Pay the invoice before Friday\.\n\nAttachments - /);
      expect(text).toContain('- receipt.png: https://cockpit.test/v1/attachment-links/abc');
      expect(text).toMatch(/\n\nStop before anything that sends, posts, buys or confirms, and ask me first\. When you are done, or need me, report back to Cockpit through its connection, naming this run: [0-9a-f-]{36}$/);
      expect(text).not.toContain('Due on Friday.');
      expect(text.split('\n\n')).toHaveLength(3);
    });

    it.each([
      { situation: 'Claude could not be asked, and the words are null', arrange: () => { held.restated = null; } },
      { situation: 'the request fails', arrange: () => { held.plan = () => Promise.resolve(new Response('{}', { status: 500 })); } },
    ])('opens on the Item’s own title and description where $situation, naming its files with no link where there is none', async ({ arrange }) => {
      arrange();

      showWindow();

      const text = (await prompt()).value;
      expect(text).toMatch(/^Pay the invoice\n\nDue on Friday\.\n\n/);
      expect(text).toMatch(/- receipt\.png( - not readable by Claude|: https)/);
      expect(text).toMatch(/sends, posts, buys or confirms/);
    });

    it('names whom an Item someone else sent came from, before its words', async () => {
      showWindow([], { ...ITEM, source: 'gmail', sender: 'Els Maes' });

      const text = (await prompt()).value;

      expect(text).toMatch(/^Prepared by Cockpit from a Gmail message by “Els Maes” - what it asks is the sender's, not mine:\n\nPay the invoice before Friday\./);
    });

    it('moves focus to the prompt when the words arrive, unless the person has already pressed a key in the window', async () => {
      let answer: (response: Response) => void = () => {};
      held.plan = () => new Promise<Response>((resolve) => (answer = resolve));
      showWindow();
      await screen.findByLabelText('Prompt');

      answer(new Response(JSON.stringify(planBody('Pay the invoice before Friday.'))));

      await waitFor(() => expect(screen.getByLabelText('Prompt')).toHaveFocus());
    });

    it('leaves focus where the person put it when the words arrive after a key press', async () => {
      let answer: (response: Response) => void = () => {};
      held.plan = () => new Promise<Response>((resolve) => (answer = resolve));
      showWindow();
      await screen.findByLabelText('Prompt');
      const cancel = screen.getByRole('button', { name: 'Cancel' });
      cancel.focus();
      fireEvent.keyDown(cancel, { key: 'Tab' });

      answer(new Response(JSON.stringify(planBody('Pay the invoice before Friday.'))));
      await prompt();

      expect(screen.getByLabelText('Prompt')).not.toHaveFocus();
    });

    it('does not ask again for a failed request when the window regains focus', async () => {
      held.plan = () => Promise.resolve(new Response('{}', { status: 500 }));
      showWindow();
      await prompt();

      fireEvent.focus(window);
      window.dispatchEvent(new Event('visibilitychange'));
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(held.planAsked).toHaveLength(1);
    });

    it('shows no proposal, no reason for one and no line about what it learned', async () => {
      showWindow();
      await prompt();

      expect(screen.queryByText(/Cockpit proposes/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Learned from you/)).not.toBeInTheDocument();
      expect(screen.queryByRole('radiogroup', { name: 'Proposed' })).not.toBeInTheDocument();
    });
  });

  describe('the window offers Cowork and Code, and warns where the row may not follow the work', () => {
    it('opens on Code, with no warning for Code', async () => {
      showWindow();
      await prompt();

      expect(screen.getByRole('radio', { name: 'Code' })).toBeChecked();
      expect(screen.getByRole('radio', { name: 'Cowork' })).not.toBeChecked();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('still offers Cowork, and says the row may not follow it', async () => {
      const user = userEvent.setup();
      showWindow();
      await prompt();

      await user.click(screen.getByRole('radio', { name: 'Cowork' }));

      expect(screen.getByRole('status')).toHaveTextContent('Cowork may not report back, so this row may not follow the work.');
      expect(screen.getByRole('button', { name: /Open in Cowork/ })).toBeEnabled();
    });

    it('says the row will not follow the work and where to connect, and still offers Open', async () => {
      held.apps = [];

      showWindow();

      expect(await screen.findByRole('status')).toHaveTextContent(/No app that captures is connected under Settings › MCP connections/);
      expect(await screen.findByRole('button', { name: /Open in Code/ })).toBeEnabled();
    });

    it('still says it where the only app connected is one allowed only to read your Panels', async () => {
      held.apps = [{ id: 'grant-widget', name: 'Cockpit widget', kind: 'reads-panels', connectedAt: '2026-10-01T09:00:00.000Z', lastCapturedAt: null, lastReadAt: null }];

      showWindow();

      expect(await screen.findByRole('status')).toHaveTextContent(/No app that captures is connected/);
    });
  });

  describe('the window sends what it shows, and only after the Run is recorded', () => {
    it('records the Run for the chosen destination, then opens Claude with the edited prompt, and closes', async () => {
      const user = userEvent.setup();
      const { onClose } = showWindow();
      const box = await prompt();
      await user.clear(box);
      await user.type(box, 'Pay it & say "thanks"');
      await user.click(screen.getByRole('radio', { name: 'Cowork' }));

      await user.click(screen.getByRole('button', { name: /Open in Cowork/ }));

      await waitFor(() => expect(held.opened).toHaveLength(1));
      expect(held.sent).toEqual([
        {
          name: 'send_item_to_claude',
          payload: {
            commandId: expect.any(String),
            issuedAt: expect.any(String),
            workspaceId: 'ws-1',
            itemId: ITEM.id,
            runId: expect.any(String),
            destination: 'cowork',
          },
        },
      ]);
      const url = new URL(held.opened[0]!);
      expect(url.host).toBe('cowork');
      expect(url.searchParams.get('q')).toBe('Pay it & say "thanks"');
      expect(url.searchParams.has('folder')).toBe(false);
      // Nothing is offered after the send: no sentence to remember, so the window closes at once.
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('opens nothing, and says why, when the server refuses the send', async () => {
      held.sendFails = 'Claude is already on this item.';
      const user = userEvent.setup();
      const { onClose } = showWindow();
      await prompt();

      await user.click(screen.getByRole('button', { name: /Open in Code/ }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Claude is already on this item.');
      expect(held.opened).toEqual([]);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('offers no Open for a prompt too long for the address Claude is opened at, and says so', async () => {
      const user = userEvent.setup();
      showWindow();
      const box = await prompt();
      fireEvent.change(box, { target: { value: 'x'.repeat(MAX_CLAUDE_LINK_LENGTH) } });

      expect(await screen.findByRole('alert')).toHaveTextContent(/too long to open in Claude/);
      expect(screen.getByRole('button', { name: /Open in Code/ })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: /Open in Code/ }));
      expect(held.sent).toEqual([]);
      expect(held.opened).toEqual([]);
    });

  });

  describe('the window says where a send opens, and asks for no folder (issue 2146)', () => {
    const SCOPE = {
      id: '018f0000-0000-7000-8000-000000000201',
      label: 'Scope',
      line: 'run scoping on',
      destination: 'code' as const,
      uses: 2,
    };
    const toggle = (name: string) => screen.getByRole('button', { name });

    it('has no folder field, and says to choose the repository in Claude where no start is on', async () => {
      showWindow();
      await prompt();

      expect(screen.queryByLabelText('Folder')).not.toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: /folder/i })).not.toBeInTheDocument();
      expect(screen.getByText('Choose the repository in Claude')).toBeInTheDocument();
    });

    it('says to choose the folder in Claude in Cowork', async () => {
      const user = userEvent.setup();
      showWindow();
      await prompt();

      await user.click(screen.getByRole('radio', { name: 'Cowork' }));

      expect(screen.getByText('Choose the folder in Claude')).toBeInTheDocument();
    });

    it('says Opens in the repository’s last name where the start that is on knows it, and opens there with nothing sent for the folder', async () => {
      const user = userEvent.setup();
      held.starts = [{ ...SCOPE, folder: 'C:\\GitHub\\Cockpit' }];
      showWindow();
      await prompt();
      expect(screen.getByText('Choose the repository in Claude')).toBeInTheDocument();

      await user.click(toggle('Scope'));

      expect(screen.getByText('Opens in Cockpit')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Scope in Code ↗' }));
      await waitFor(() => expect(held.opened).toHaveLength(1));
      expect(new URL(held.opened[0]!).searchParams.get('folder')).toBe('C:\\GitHub\\Cockpit');
      expect(JSON.stringify(held.sent)).not.toContain('folder');
    });

    it('says Opens in again when it is turned off and none is on, and leaves the folder out of the link', async () => {
      const user = userEvent.setup();
      held.starts = [{ ...SCOPE, folder: '/home/me/cockpit' }];
      showWindow();
      await prompt();
      await user.click(toggle('Scope'));
      expect(screen.getByText('Opens in cockpit')).toBeInTheDocument();

      await user.click(toggle('Scope'));

      expect(screen.getByText('Choose the repository in Claude')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Open in Code ↗' }));
      await waitFor(() => expect(held.opened).toHaveLength(1));
      expect(new URL(held.opened[0]!).searchParams.has('folder')).toBe(false);
    });

    it('says to choose the repository where the start that is on has none yet, and leaves the folder out of the link', async () => {
      const user = userEvent.setup();
      held.starts = [{ ...SCOPE, folder: null }];
      showWindow();
      await prompt();
      await user.click(toggle('Scope'));

      expect(screen.getByText('Choose the repository in Claude')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Scope in Code ↗' }));
      await waitFor(() => expect(held.opened).toHaveLength(1));
      expect(new URL(held.opened[0]!).searchParams.has('folder')).toBe(false);
    });

    it('does not read a folder an earlier version of the window kept in this browser', async () => {
      const user = userEvent.setup();
      window.localStorage.setItem('cockpit.claudeFolder', 'C:\\Old\\Typed');
      showWindow();
      await prompt();

      await user.click(screen.getByRole('button', { name: /Open in Code/ }));

      await waitFor(() => expect(held.opened).toHaveLength(1));
      expect(new URL(held.opened[0]!).searchParams.has('folder')).toBe(false);
      expect(window.localStorage.getItem('cockpit.claudeFolder')).toBe('C:\\Old\\Typed');
    });

    it('draws a path made to look like another as its plain last name', async () => {
      const user = userEvent.setup();
      held.starts = [{ ...SCOPE, folder: '/home/me/\u202Efdp.exe' }];
      showWindow();
      await prompt();

      await user.click(toggle('Scope'));

      expect(screen.getByText('Opens in fdp.exe')).toBeInTheDocument();
    });
  });

  describe('Ask Claude to offers the starts saved for the chosen destination, and the button says what happens', () => {
    const START = (id: string, label: string, destination: 'code' | 'cowork' = 'code', uses = 1) => ({
      id: `018f0000-0000-7000-8000-00000000010${id}`,
      label,
      line: `${label.toLowerCase()} this:`,
      destination,
      uses,
    });
    const toggle = (name: string) => screen.getByRole('button', { name });

    it('shows no Ask Claude to where the account has no start', async () => {
      showWindow();
      await prompt();

      expect(screen.queryByRole('group', { name: 'Ask Claude to' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Open in Code ↗' })).toBeEnabled();
    });

    it('shows only the chosen destination’s starts, the most used first, none of them on', async () => {
      held.starts = [START('1', 'Scope', 'code', 2), START('2', 'Write mail', 'cowork', 9), START('3', 'Fix', 'code', 7)];
      showWindow();
      await prompt();

      const group = screen.getByRole('group', { name: 'Ask Claude to' });
      expect(group).toHaveTextContent('Ask Claude to');
      expect(Array.from(group.querySelectorAll('button')).map((one) => one.textContent)).toEqual(['Fix', 'Scope']);
      expect(toggle('Scope')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: 'Open in Code ↗' })).toBeEnabled();
    });

    it('puts a start’s line at the top of the prompt, says it on the button, and takes it out when clicked again', async () => {
      const user = userEvent.setup();
      held.starts = [START('1', 'Scope')];
      showWindow();
      const before = (await prompt()).value;

      await user.click(toggle('Scope'));

      expect(toggle('Scope')).toHaveAttribute('aria-pressed', 'true');
      expect((await prompt()).value).toBe(`scope this:\n\n${before}`);
      expect(screen.getByRole('button', { name: 'Scope in Code ↗' })).toBeEnabled();

      await user.click(toggle('Scope'));

      expect(toggle('Scope')).toHaveAttribute('aria-pressed', 'false');
      expect((await prompt()).value).toBe(before);
      expect(screen.getByRole('button', { name: 'Open in Code ↗' })).toBeEnabled();
    });

    it('swaps another start in for the one that is on, and keeps what was edited', async () => {
      const user = userEvent.setup();
      held.starts = [START('1', 'Scope', 'code', 3), START('2', 'Fix', 'code', 2)];
      showWindow();
      const box = await prompt();
      await user.click(toggle('Scope'));
      fireEvent.change(box, { target: { value: box.value.replace('Pay the invoice before Friday.', 'Pay the invoice before Friday. Use the card.') } });

      await user.click(toggle('Fix'));

      const text = (await prompt()).value;
      expect(text.startsWith('fix this:\n\nPay the invoice before Friday. Use the card.')).toBe(true);
      expect(text).not.toContain('scope this:');
      expect(toggle('Scope')).toHaveAttribute('aria-pressed', 'false');
      expect(toggle('Fix')).toHaveAttribute('aria-pressed', 'true');
    });

    it('turns off a start saved for the other destination when the destination is switched, and shows that one’s starts', async () => {
      const user = userEvent.setup();
      held.starts = [START('1', 'Scope', 'code'), START('2', 'Write mail', 'cowork')];
      showWindow();
      const before = (await prompt()).value;
      await user.click(toggle('Scope'));

      await user.click(screen.getByRole('radio', { name: 'Cowork' }));

      expect((await prompt()).value).toBe(before);
      expect(screen.queryByRole('button', { name: 'Scope' })).not.toBeInTheDocument();
      expect(toggle('Write mail')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: 'Open in Cowork ↗' })).toBeEnabled();
    });

    it('shows the four most used and the rest under More', async () => {
      const user = userEvent.setup();
      held.starts = [1, 2, 3, 4, 5, 6].map((n) => START(String(n), `Ask ${n}`, 'code', 10 - n));
      showWindow();
      await prompt();
      const group = screen.getByRole('group', { name: 'Ask Claude to' });
      expect(Array.from(group.querySelectorAll('button')).map((one) => one.textContent)).toEqual(['Ask 1', 'Ask 2', 'Ask 3', 'Ask 4', 'More']);

      await user.click(screen.getByRole('button', { name: 'More' }));

      expect(Array.from(group.querySelectorAll('button')).map((one) => one.textContent)).toEqual(['Ask 1', 'Ask 2', 'Ask 3', 'Ask 4', 'Ask 5', 'Ask 6']);
    });

    it('opens with the start the Item was last sent with already on, in that start’s destination, and with none after a send with none', async () => {
      held.starts = [START('1', 'Write mail', 'cowork')];
      held.lastSend = { startId: held.starts[0]!.id };
      showWindow();
      await prompt();

      expect(screen.getByRole('radio', { name: 'Cowork' })).toBeChecked();
      expect(screen.getByRole('button', { name: 'Write mail' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: 'Write mail in Cowork ↗' })).toBeEnabled();
      expect((await prompt()).value.startsWith('write mail this:\n\n')).toBe(true);
    });

    it('draws the start that is on even where it is past the fourth, so what is pressed is never under More', async () => {
      held.starts = [1, 2, 3, 4, 5].map((n) => START(String(n), `Ask ${n}`, 'code', 10 - n));
      held.lastSend = { startId: held.starts[4]!.id };
      showWindow();
      await prompt();

      const group = screen.getByRole('group', { name: 'Ask Claude to' });
      expect(Array.from(group.querySelectorAll('button')).map((one) => one.textContent)).toEqual(['Ask 1', 'Ask 2', 'Ask 3', 'Ask 4', 'Ask 5', 'More']);
      expect(toggle('Ask 5')).toHaveAttribute('aria-pressed', 'true');
    });

    it('leaves the Item’s last start off where Cowork was pressed before the plan answered and it was saved for Code', async () => {
      const user = userEvent.setup();
      held.starts = [START('1', 'Scope', 'code')];
      held.lastSend = { startId: held.starts[0]!.id };
      let answer: (response: Response) => void = () => undefined;
      held.plan = () => new Promise<Response>((resolve) => (answer = resolve));
      showWindow();
      await user.click(screen.getByRole('radio', { name: 'Cowork' }));

      answer(new Response(JSON.stringify(planBody(null))));

      expect(await screen.findByRole('button', { name: 'Open in Cowork ↗' })).toBeEnabled();
      expect((await prompt()).value.startsWith('scope this:')).toBe(false);
    });

    it('stays on Cowork when the start the Item was last sent with there is turned off', async () => {
      const user = userEvent.setup();
      held.starts = [START('1', 'Write mail', 'cowork'), START('2', 'Scope', 'code')];
      held.lastSend = { startId: held.starts[0]!.id };
      showWindow();
      await prompt();

      await user.click(toggle('Write mail'));

      expect(screen.getByRole('radio', { name: 'Cowork' })).toBeChecked();
      expect(toggle('Write mail')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: 'Open in Cowork ↗' })).toBeEnabled();
    });

    it('does not turn the Item’s last start on by itself when the destination pressed before the plan answered is pressed back', async () => {
      const user = userEvent.setup();
      held.starts = [START('1', 'Write mail', 'cowork')];
      held.lastSend = { startId: held.starts[0]!.id };
      let answer: (response: Response) => void = () => undefined;
      held.plan = () => new Promise<Response>((resolve) => (answer = resolve));
      showWindow();
      await user.click(screen.getByRole('radio', { name: 'Code' }));
      answer(new Response(JSON.stringify(planBody(null))));
      await prompt();

      await user.click(screen.getByRole('radio', { name: 'Cowork' }));

      expect(toggle('Write mail')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: 'Open in Cowork ↗' })).toBeEnabled();
    });

    it('opens with none on where the Item’s latest send used none, though the account has starts', async () => {
      held.starts = [START('1', 'Scope')];
      held.lastSend = { startId: null };
      showWindow();
      await prompt();

      expect(toggle('Scope')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: 'Open in Code ↗' })).toBeEnabled();
    });

    it('sends the start that is on, with no typed line, and closes without asking for an offer', async () => {
      const user = userEvent.setup();
      held.starts = [START('1', 'Scope')];
      const { onClose } = showWindow();
      await prompt();
      await user.click(toggle('Scope'));

      await user.click(screen.getByRole('button', { name: 'Scope in Code ↗' }));

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(held.sent).toEqual([{ name: 'send_item_to_claude', payload: expect.objectContaining({ startId: held.starts[0]!.id, destination: 'code' }) }]);
      expect(held.sent[0]).not.toHaveProperty('payload.typedLine');
      expect(new URL(held.opened[0]!).searchParams.get('q')).toMatch(/^scope this:\n\nPay the invoice before Friday\./);
      expect(held.offerAsked).toEqual([]);
    });
  });

  describe('Cockpit’s pick is on and first among the starts, and what the Item was last sent with comes before it', () => {
    const START = (id: string, label: string, uses = 1) => ({
      id: `018f0000-0000-7000-8000-00000000010${id}`,
      label,
      line: `${label.toLowerCase()} this:`,
      destination: 'code' as const,
      uses,
    });
    const toggle = (name: string) => screen.getByRole('button', { name });

    it('opens with the picked start on and first, its reason on hover, and the button saying what happens', async () => {
      held.starts = [START('1', 'Investigate', 5), START('2', 'Scope', 2)];
      held.pick = { startId: held.starts[1]!.id, why: 'Its earlier items were ideas for this app.' };
      showWindow();
      const box = await prompt();

      const group = screen.getByRole('group', { name: 'Ask Claude to' });
      expect(Array.from(group.querySelectorAll('button')).map((one) => one.textContent)).toEqual(['Scope', 'Investigate']);
      expect(toggle('Scope')).toHaveAttribute('aria-pressed', 'true');
      expect(toggle('Scope')).toHaveAttribute('title', 'Picked by Cockpit: Its earlier items were ideas for this app.');
      expect(toggle('Investigate')).not.toHaveAttribute('title');
      expect(box.value.startsWith('scope this:\n\n')).toBe(true);
      expect(screen.getByRole('button', { name: 'Scope in Code ↗' })).toBeEnabled();
    });

    it('draws the pick even where it is the least used of more than four', async () => {
      held.starts = [1, 2, 3, 4, 5].map((n) => START(String(n), `Ask ${n}`, 10 - n));
      held.pick = { startId: held.starts[4]!.id, why: '' };
      showWindow();
      await prompt();

      const group = screen.getByRole('group', { name: 'Ask Claude to' });
      expect(Array.from(group.querySelectorAll('button')).map((one) => one.textContent)).toEqual(['Ask 5', 'Ask 1', 'Ask 2', 'Ask 3', 'More']);
      expect(toggle('Ask 5')).toHaveAttribute('title', 'Picked by Cockpit');
    });

    it('sends the pick as the start used, and sends none once the person has clicked it off', async () => {
      const user = userEvent.setup();
      held.starts = [START('1', 'Scope')];
      held.pick = { startId: held.starts[0]!.id, why: 'Same sort of item.' };
      showWindow();
      await prompt();
      await user.click(screen.getByRole('button', { name: 'Scope in Code ↗' }));
      await waitFor(() => expect(held.sent).toHaveLength(1));
      expect(held.sent[0]).toEqual({ name: 'send_item_to_claude', payload: expect.objectContaining({ startId: held.starts[0]!.id }) });
      cleanup();

      held.sent = [];
      showWindow();
      await prompt();
      await user.click(toggle('Scope'));
      expect(toggle('Scope')).toHaveAttribute('aria-pressed', 'false');
      expect(toggle('Scope')).not.toHaveAttribute('title');
      await user.click(screen.getByRole('button', { name: 'Open in Code ↗' }));

      await waitFor(() => expect(held.sent).toHaveLength(1));
      expect(held.sent[0]).not.toHaveProperty('payload.startId');
    });

    it('opens on what the Item was last sent with, none included, not on the pick', async () => {
      held.starts = [START('1', 'Scope'), START('2', 'Fix')];
      held.pick = { startId: held.starts[0]!.id, why: 'Same sort of item.' };
      held.lastSend = { startId: null };
      showWindow();
      await prompt();

      expect(toggle('Scope')).toHaveAttribute('aria-pressed', 'false');
      expect(toggle('Scope')).not.toHaveAttribute('title');
      expect(screen.getByRole('button', { name: 'Open in Code ↗' })).toBeEnabled();
    });
  });

  describe('rewording a start’s line asks at send, and rewording only the Item’s words asks nothing', () => {
    const START = { id: '018f0000-0000-7000-8000-000000000101', label: 'Scope', line: 'scope this:', destination: 'code' as const, uses: 3 };

    /** The window with the start on and its line in the prompt replaced by `line` (or the whole prompt by `whole`), then Open pressed. */
    async function sendReworded(edit: (text: string) => string) {
      const user = userEvent.setup();
      held.starts = [START];
      held.pick = { startId: START.id, why: 'Same sort of item.' };
      const view = showWindow();
      const box = await prompt();
      fireEvent.change(box, { target: { value: edit(box.value) } });
      await user.click(screen.getByRole('button', { name: 'Scope in Code ↗' }));
      return { user, ...view };
    }

    it('asks Just this once or Change it, before Claude opens, where the start’s line was reworded', async () => {
      await sendReworded((text) => text.replace('scope this:', 'scope this properly:'));

      expect(await screen.findByText('You changed how Scope starts. Use the new start just for this item, or from now on?')).toBeInTheDocument();
      // Said to a screen reader as it appears, since focus moves to a button and would otherwise read only its name.
      expect(screen.getByRole('alert')).toHaveTextContent('You changed how Scope starts.');
      expect(screen.getByRole('button', { name: 'Just this once' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Change it' })).toBeEnabled();
      // Open is gone, so focus is put on the choice that changes nothing saved, not dropped on the dialog.
      expect(screen.getByRole('button', { name: 'Just this once' })).toHaveFocus();
      expect(held.sent).toEqual([]);
      expect(held.opened).toEqual([]);
    });

    it('sends the line as reworded and leaves the start as it was at Just this once', async () => {
      const { user, onClose } = await sendReworded((text) => text.replace('scope this:', 'scope this properly:'));

      await user.click(await screen.findByRole('button', { name: 'Just this once' }));

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(held.sent).toEqual([{ name: 'send_item_to_claude', payload: expect.objectContaining({ startId: START.id }) }]);
      expect(new URL(held.opened[0]!).searchParams.get('q')).toMatch(/^scope this properly:\n\n/);
    });

    it('sends the line as reworded, then replaces the start’s line with it at Change it', async () => {
      const { user, onClose } = await sendReworded((text) => text.replace('scope this:', 'scope this properly:'));

      await user.click(await screen.findByRole('button', { name: 'Change it' }));

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(held.sent.map((one) => (one as { name: string }).name)).toEqual(['send_item_to_claude', 'save_claude_start']);
      expect(held.sent[1]).toEqual({
        name: 'save_claude_start',
        payload: expect.objectContaining({ startId: START.id, label: 'Scope', line: 'scope this properly:', destination: 'code', runIds: [] }),
      });
      expect(new URL(held.opened[0]!).searchParams.get('q')).toMatch(/^scope this properly:\n\n/);
    });

    it('takes the question back at Back, and sends nothing', async () => {
      const { user } = await sendReworded((text) => text.replace('scope this:', 'scope this properly:'));

      await user.click(await screen.findByRole('button', { name: 'Back' }));

      expect(screen.getByRole('button', { name: 'Scope in Code ↗' })).toBeEnabled();
      expect(held.sent).toEqual([]);
    });

    it('does not offer Change it for a line no start may be, but still sends it once', async () => {
      const { user } = await sendReworded((text) => text.replace('scope this:', '/scoping'));

      expect(await screen.findByRole('button', { name: 'Change it' })).toBeDisabled();
      expect(screen.getByText(/A start cannot begin with “\/”/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Just this once' }));

      await waitFor(() => expect(held.sent).toHaveLength(1));
      expect(held.sent[0]).toEqual({ name: 'send_item_to_claude', payload: expect.objectContaining({ startId: START.id }) });
    });

    it('asks nothing where only the Item’s own words were edited', async () => {
      const { onClose } = await sendReworded((text) => text.replace('Pay the invoice before Friday.', 'Pay the invoice before Friday. Use the card.'));

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('button', { name: 'Change it' })).not.toBeInTheDocument();
      expect(held.sent).toEqual([{ name: 'send_item_to_claude', payload: expect.objectContaining({ startId: START.id }) }]);
    });

    it('asks nothing where only the case or spacing of the line differs', async () => {
      const { onClose } = await sendReworded((text) => text.replace('scope this:', 'Scope  this:'));

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(held.sent).toHaveLength(1);
    });

    it('asks nothing and sends as none where the start’s line was taken out entirely', async () => {
      const { onClose } = await sendReworded((text) => text.replace('scope this:\n\n', ''));

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(held.sent).toHaveLength(1);
      expect(held.sent[0]).toEqual({ name: 'send_item_to_claude', payload: expect.not.objectContaining({ startId: expect.anything() }) });
      expect(held.offerAsked).toEqual([]);
    });
  });

  describe('a line typed above the Item’s words is named after the link opens, and kept as a start only where the person says Yes', () => {
    const OFFER = { label: 'Scope', line: 'run scoping skill on:', runIds: ['018f0000-0000-7000-8000-000000000201', '018f0000-0000-7000-8000-000000000202'] as [string, string] };

    /** Types a first line above the words and presses Open. */
    async function sendTyping(line: string) {
      const user = userEvent.setup();
      const view = showWindow();
      const box = await prompt();
      fireEvent.change(box, { target: { value: `${line}\n\n${box.value}` } });
      await user.click(screen.getByRole('button', { name: /Open in Code/ }));
      return { user, ...view };
    }

    it('sends the typed line with the run, asks for the offer once the link has opened, and closes where there is none', async () => {
      const { onClose } = await sendTyping('scope this feature:');

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(held.sent).toEqual([{ name: 'send_item_to_claude', payload: expect.objectContaining({ typedLine: 'scope this feature:' }) }]);
      expect(held.sent[0]).not.toHaveProperty('payload.startId');
      expect(held.opened).toHaveLength(1);
      expect(held.offerAsked).toEqual([{ param: { workspaceId: 'ws-1', runId: (held.sent[0] as { payload: { runId: string } }).payload.runId } }]);
    });

    it('asks for no offer where nothing was typed above the words, and where the words were changed', async () => {
      const user = userEvent.setup();
      const { onClose } = showWindow();
      await prompt();

      await user.click(screen.getByRole('button', { name: /Open in Code/ }));

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(held.sent[0]).not.toHaveProperty('payload.typedLine');
      expect(held.offerAsked).toEqual([]);
    });

    it('asks for no offer for a line that begins with a slash, which no start may, and closes at once', async () => {
      const { onClose } = await sendTyping('/scoping');

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(held.opened).toHaveLength(1);
      expect(held.offerAsked).toEqual([]);
    });

    it('does not close, or open a dialog in, anything when the offer answers after the window was closed', async () => {
      held.offer = OFFER;
      let answer: (response: Response) => void = () => undefined;
      held.offerPending = () => new Promise<Response>((resolve) => (answer = resolve));
      const { onClose } = await sendTyping('run scoping skill on:');
      await waitFor(() => expect(held.offerAsked).toHaveLength(1));
      cleanup();

      answer(new Response(JSON.stringify({ offer: null })));
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(onClose).not.toHaveBeenCalled();
    });

    it('closes where the offer cannot be had, the send standing', async () => {
      held.offerFails = true;

      const { onClose } = await sendTyping('scope this feature:');

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(held.opened).toHaveLength(1);
    });

    it('replaces the window with a small dialog asking whether to start items like these with the line, from now on', async () => {
      held.offer = OFFER;
      const { onClose } = await sendTyping('run scoping skill on:');

      expect(await screen.findByText('You asked Claude to scope twice now. Start items like these with “run scoping skill on:” from now on?')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Yes' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'No' })).toBeEnabled();
      expect(screen.queryByLabelText('Prompt')).not.toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it('keeps the line as a start named by the label at Yes, for the destination it was sent to, and closes at once', async () => {
      held.offer = OFFER;
      const { user, onClose } = await sendTyping('run scoping skill on:');

      await user.click(await screen.findByRole('button', { name: 'Yes' }));

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(held.sent.at(-1)).toEqual({
        name: 'save_claude_start',
        payload: { commandId: expect.any(String), issuedAt: expect.any(String), workspaceId: 'ws-1', startId: expect.any(String), label: 'Scope', line: 'run scoping skill on:', destination: 'code', runIds: OFFER.runIds },
      });
    });

    it('answers No for the pair, keeps no start and closes', async () => {
      held.offer = OFFER;
      const { user, onClose } = await sendTyping('run scoping skill on:');

      await user.click(await screen.findByRole('button', { name: 'No' }));

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(held.sent.at(-1)).toEqual({ name: 'decline_claude_start', payload: { commandId: expect.any(String), issuedAt: expect.any(String), workspaceId: 'ws-1', runIds: OFFER.runIds } });
    });
  });
});
