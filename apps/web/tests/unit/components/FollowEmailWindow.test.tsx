import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Item, WorkspaceSnapshot } from '@cockpit/shared';
import type { EmailEntry } from '@cockpit/shared/sent-emails';
import { CommandRefused } from '../../../src/api/client';
import { fetchEmails } from '../../../src/api/sentEmails';
import { useSendCommand } from '../../../src/api/queries';
import { FollowEmailWindow } from '../../../src/components/FollowEmailWindow';
import { askToFollowAnEmail, stopAskingToFollowAnEmail } from '../../../src/followEmailAsk';
import { UndoWhatJustHappened } from '../../../src/undo';

vi.mock('../../../src/api/sentEmails', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/sentEmails')>()),
  fetchEmails: vi.fn(),
}));
vi.mock('../../../src/api/queries', async (importOriginal) => ({
  whyNotDone: (await importOriginal<typeof import('../../../src/api/queries')>()).whyNotDone,
  useSendCommand: vi.fn(),
  snapshotQuery: (workspaceId: string) => ({ queryKey: ['snapshot', workspaceId], queryFn: () => new Promise<never>(() => {}) }),
}));

/**
 * F2: a pick in the window is one change sent through the tab's queue, which the window does not wait for, and its Undo is a
 * *Stop following* of this Item alone ("Mail follow-up: an existing Item can't follow an email", issue 2073). What the change
 * does to the stored rows is apps/api/tests/integration/http/follow-email.test.ts; what the queue draws ahead is
 * tests/unit/drawnAhead.test.ts.
 */

const WROTE: EmailEntry = {
  sourceAccountId: 'src-gmail',
  connectorId: 'gmail',
  mailbox: 'anna@example.com',
  conversationId: 'thread-1',
  subject: 'Lawn mowing schedule',
  to: 'Marc Lambrecht',
  sentAt: '2026-10-08T09:15:00.000Z',
  link: 'https://mail.google.com/mail/?authuser=anna%40example.com#all/thread-1',
  excerpt: 'Can you start in March?',
  byYou: true,
};
const RECEIVED: EmailEntry = { ...WROTE, conversationId: 'thread-2', subject: 'Offer for the office lease', to: 'Sofie Maes', byYou: false };

const send = vi.fn();

function theWindow(held?: { items: unknown[]; conversations: unknown[] }) {
  vi.mocked(useSendCommand).mockReturnValue(send);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (held) client.setQueryData(['snapshot', 'ws-work'], { ...held, filings: [], panels: [] } as unknown as WorkspaceSnapshot);
  render(
    <QueryClientProvider client={client}>
      <UndoWhatJustHappened>
        <FollowEmailWindow />
      </UndoWhatJustHappened>
    </QueryClientProvider>,
  );
  act(() => askToFollowAnEmail({ workspaceId: 'ws-work', itemId: 'item-1', label: 'Ask Bart to start mowing in March' }));
  return userEvent.setup();
}

const rows = async () => within(await screen.findByRole('list')).getAllByRole('button');

describe('Triage', () => {
describe('Follow an email…', () => {
  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue({ ok: true, applied: true });
    vi.mocked(fetchEmails).mockReset();
    vi.mocked(fetchEmails).mockResolvedValue({ emails: [WROTE, RECEIVED], failing: [], mailboxes: [] });
  });
  afterEach(() => act(() => stopAskingToFollowAnEmail()));

  it('names the Item the window is open for above the list', async () => {
    theWindow();

    expect(await screen.findByText('Ask Bart to start mowing in March')).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'Follow an email' })).toBeVisible();
  });

  it('sends follow_email for the Item with what the list showed, closes at once, and offers an Undo', async () => {
    const user = theWindow();

    await user.click((await rows())[0]!);

    expect(send).toHaveBeenCalledWith({
      name: 'follow_email',
      payload: expect.objectContaining({
        workspaceId: 'ws-work',
        itemId: 'item-1',
        sourceAccountId: 'src-gmail',
        conversationId: 'thread-1',
        link: WROTE.link,
        byYou: true,
        person: 'Marc Lambrecht',
        at: '2026-10-08T09:15:00.000Z',
        excerpt: 'Can you start in March?',
      }),
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText(/follows “Lawn mowing schedule”/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
  });

  it('hands the picked row’s addresses to the change and shows none of them, and hands none for a row that has none', async () => {
    vi.mocked(fetchEmails).mockResolvedValue({
      emails: [{ ...WROTE, addresses: ['marc@example.com', 'els@example.com'] }, RECEIVED],
      failing: [],
      mailboxes: [],
    });
    const user = theWindow();

    expect(screen.queryByText(/marc@example\.com/)).toBeNull();
    await user.click((await rows())[0]!);

    expect(send).toHaveBeenCalledWith({
      name: 'follow_email',
      payload: expect.objectContaining({ conversationId: 'thread-1', addresses: ['marc@example.com', 'els@example.com'] }),
    });
  });

  it('sends a pick of a row with no addresses without the field, as a Worker from before this lists it', async () => {
    const user = theWindow();

    await user.click((await rows())[1]!);

    expect(send.mock.calls[0]![0].payload).not.toHaveProperty('addresses');
  });

  it('sends a received email as theirs', async () => {
    const user = theWindow();

    await user.click((await rows())[1]!);

    expect(send).toHaveBeenCalledWith({ name: 'follow_email', payload: expect.objectContaining({ byYou: false, person: 'Sofie Maes', conversationId: 'thread-2' }) });
  });

  it('does not wait for the server before closing', async () => {
    send.mockReturnValue(new Promise(() => {}));
    const user = theWindow();

    await user.click((await rows())[0]!);

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('undoes a pick by stopping following on this Item alone', async () => {
    const user = theWindow();
    await user.click((await rows())[0]!);

    await user.click(await screen.findByRole('button', { name: 'Undo' }));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenLastCalledWith(
      { name: 'stop_following', payload: expect.objectContaining({ workspaceId: 'ws-work', itemId: 'item-1' }) },
      expect.anything(),
    );
  });

  it('says in the bar which Item the email was moved from, as the list marked it', async () => {
    const other = { id: 'item-2', title: 'Plan the garden', completedAt: null, deletedAt: null, source: 'internal' } as unknown as Item;
    const user = theWindow({ items: [other], conversations: [{ itemId: 'item-2', source: 'gmail', conversationId: 'thread-1' }] });

    await user.click((await rows())[0]!);

    expect(await screen.findByText(/follows “Lawn mowing schedule”, moved from “Plan the garden”/)).toBeVisible();
  });

  it('says why in the bar where the pick is refused, and offers no Undo', async () => {
    send.mockRejectedValue(new CommandRefused(404, 'Not found'));
    const user = theWindow();

    await user.click((await rows())[0]!);

    expect(await screen.findByText(/does not follow “Lawn mowing schedule”/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('closes on Cancel and sends nothing', async () => {
    const user = theWindow();
    await rows();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
});
