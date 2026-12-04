import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MAX_CLAUDE_LINK_LENGTH } from '@cockpit/shared';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SendToClaudeWindow from '../../../src/components/SendToClaudeWindow';

/**
 * F1: what the review window draws and what it does on Open ("Send to Claude: the
 * prompt adds instructions nobody asked for…", issue 2143). That the Run is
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
}));

vi.mock('../../../src/api/client', () => ({
  api: {
    v1: {
      'connected-apps': {
        $get: () => Promise.resolve(new Response(JSON.stringify({ apps: held.apps }))),
      },
      workspaces: {
        ':workspaceId': {
          items: {
            ':itemId': {
              'send-plan': {
                $post: (args: unknown) => {
                  held.planAsked.push(args);
                  return held.plan ? held.plan() : Promise.resolve(new Response(JSON.stringify({ restated: held.restated, links: held.links })));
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

      answer(new Response(JSON.stringify({ restated: 'Pay the invoice before Friday.', links: held.links })));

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

      answer(new Response(JSON.stringify({ restated: 'Pay the invoice before Friday.', links: held.links })));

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

      answer(new Response(JSON.stringify({ restated: 'Pay the invoice before Friday.', links: held.links })));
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

      expect(await screen.findByRole('status')).toHaveTextContent(/No app that captures is connected under Settings › Connected apps/);
      expect(await screen.findByRole('button', { name: /Open in Code/ })).toBeEnabled();
    });

    it('still says it where the only app connected is one allowed only to read your Panels', async () => {
      held.apps = [{ id: 'grant-widget', name: 'Cockpit widget', kind: 'reads-panels', connectedAt: '2026-10-01T09:00:00.000Z', lastCapturedAt: null, lastReadAt: null }];

      showWindow();

      expect(await screen.findByRole('status')).toHaveTextContent(/No app that captures is connected/);
    });
  });

  describe('the window sends what it shows, and only after the Run is recorded', () => {
    it('records the Run for the chosen destination and folder, then opens Claude with the edited prompt, and closes', async () => {
      const user = userEvent.setup();
      const { onClose } = showWindow();
      const box = await prompt();
      await user.clear(box);
      await user.type(box, 'Pay it & say "thanks"');
      await user.click(screen.getByRole('radio', { name: 'Cowork' }));
      await user.type(screen.getByLabelText('Folder'), 'C:\\GitHub\\Cockpit');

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
            folder: 'C:\\GitHub\\Cockpit',
          },
        },
      ]);
      const url = new URL(held.opened[0]!);
      expect(url.host).toBe('cowork');
      expect(url.searchParams.get('q')).toBe('Pay it & say "thanks"');
      expect(url.searchParams.get('folder')).toBe('C:\\GitHub\\Cockpit');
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

    it('offers the folder last sent to the next time it opens', async () => {
      const user = userEvent.setup();
      showWindow();
      await prompt();
      await user.type(screen.getByLabelText('Folder'), '/home/me/app');
      await user.click(screen.getByRole('button', { name: /Open in Code/ }));
      await waitFor(() => expect(held.opened).toHaveLength(1));

      showWindow();

      expect((await screen.findAllByLabelText('Folder')).at(-1)).toHaveValue('/home/me/app');
    });
  });
});
