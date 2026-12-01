import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Item, WorkspaceSnapshot } from '@cockpit/shared';
import type { EmailEntry } from '@cockpit/shared/sent-emails';
import { FollowEmail } from '../../../src/components/FollowEmail';
import { fetchEmails } from '../../../src/api/sentEmails';

vi.mock('../../../src/api/sentEmails', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/sentEmails')>()),
  fetchEmails: vi.fn(),
}));

/**
 * F1: the list *Follow an email…* shows is rows from the server's answer, marked from the copy the tab holds ("Mail follow-up:
 * an existing Item can't follow an email", issue 2073). What the server lists is proved at L1 and L2
 * (packages/connectors/gmail/tests/unit/listing-sent-emails.test.ts,
 * apps/api/tests/integration/connectors/sent-emails-on-the-host.test.ts); what a pick makes is
 * apps/api/tests/integration/http/follow-email.test.ts.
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
const RECEIVED: EmailEntry = {
  ...WROTE,
  conversationId: 'thread-2',
  subject: 'Offer for the office lease',
  to: 'Sofie Maes',
  sentAt: '2026-10-06T14:40:00.000Z',
  byYou: false,
};
const NAMELESS: EmailEntry = { ...RECEIVED, conversationId: 'thread-3', subject: 'No name', to: null, byYou: false };
const NOBODY: EmailEntry = { ...WROTE, conversationId: 'thread-4', subject: 'To nobody', to: null };

const THIS = 'item-this';
const OTHER = 'item-other';

const anItem = (id: string, over: Partial<Item> = {}): Item => ({ id, title: `Title of ${id}`, completedAt: null, deletedAt: null, source: 'internal', ...over }) as unknown as Item;
const follows = (itemId: string, conversationId: string, source = 'gmail') => ({ itemId, source, conversationId }) as never;

function theList(held: { items: Item[]; conversations: unknown[] } | null = null) {
  const onBack = vi.fn();
  const onPick = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (held) client.setQueryData(['snapshot', 'ws-work'], { ...held, filings: [], panels: [] } as unknown as WorkspaceSnapshot);
  render(
    <QueryClientProvider client={client}>
      <FollowEmail workspaceId="ws-work" exceptItem={THIS} onBack={onBack} onPick={onPick} />
    </QueryClientProvider>,
  );
  return { onBack, onPick, user: userEvent.setup() };
}

const rows = () => within(screen.getByRole('list')).getAllByRole('button');

describe('Triage', () => {
describe('Follow an email…', () => {
  beforeEach(() => {
    vi.mocked(fetchEmails).mockReset();
    vi.mocked(fetchEmails).mockResolvedValue({ emails: [WROTE, RECEIVED], failing: [], mailboxes: [] });
  });

  it('lists the conversations as the server ordered them, saying who wrote, whom, how long ago and from which mailbox', async () => {
    theList();

    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(vi.mocked(fetchEmails)).toHaveBeenCalledWith('ws-work', undefined);
    expect(rows()[0]).toHaveTextContent('Lawn mowing schedule');
    expect(rows()[0]).toHaveTextContent('You wrote to Marc Lambrecht');
    expect(rows()[0]).toHaveTextContent('anna@example.com');
    expect(rows()[1]).toHaveTextContent('Sofie Maes wrote');
    expect(rows()[1]).not.toHaveTextContent('You wrote');
  });

  it('says a received email from nobody named as written by someone, and a sent one as to nobody named', async () => {
    vi.mocked(fetchEmails).mockResolvedValue({ emails: [NAMELESS, NOBODY], failing: [], mailboxes: [] });

    theList();

    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[0]).toHaveTextContent('Someone wrote');
    expect(rows()[1]).toHaveTextContent('You wrote to nobody named');
  });

  it('says the mailbox that could not be read, and why, beside the rest', async () => {
    vi.mocked(fetchEmails).mockResolvedValue({
      emails: [WROTE],
      failing: [{ mailbox: 'anna@work.example', why: 'Gmail did not answer. Try again in a moment.' }],
      mailboxes: [],
    });

    theList();

    expect(await screen.findByRole('alert')).toHaveTextContent('anna@work.example could not be read: Gmail did not answer. Try again in a moment.');
    expect(rows()).toHaveLength(1);
  });

  it('says so when there are no emails', async () => {
    vi.mocked(fetchEmails).mockResolvedValue({ emails: [], failing: [], mailboxes: [] });

    theList();

    expect(await screen.findByText('No emails in the connected mailboxes yet.')).toBeVisible();
  });

  it('says so when the list could not be read at all', async () => {
    vi.mocked(fetchEmails).mockRejectedValue(new Error('offline'));

    theList();

    expect(await screen.findByText('Your emails could not be read. Try again in a moment.')).toBeVisible();
  });

  describe('an email another Item follows', () => {
    it('is marked with the Item’s title and offered all the same: picking it moves it here', async () => {
      const { user, onPick } = theList({ items: [anItem(OTHER, { title: 'Ask Bart to start mowing in March' })], conversations: [follows(OTHER, 'thread-1')] });
      await waitFor(() => expect(rows()).toHaveLength(2));

      expect(rows()[0]).toHaveTextContent('Followed by “Ask Bart to start mowing in March”: picking it moves it here');
      expect(rows()[1]).not.toHaveTextContent('Followed by');
      await user.click(rows()[0]!);

      expect(onPick).toHaveBeenCalledWith(WROTE, 'Ask Bart to start mowing in March');
    });

    it('is not marked where this Item follows it', async () => {
      theList({ items: [anItem(THIS)], conversations: [follows(THIS, 'thread-1')] });

      await waitFor(() => expect(rows()).toHaveLength(2));
      expect(rows()[0]).not.toHaveTextContent('Followed by');
    });

    it.each([
      { situation: 'a finished Item', over: { completedAt: '2026-10-07T09:00:00.000Z' } },
      { situation: 'a dismissed Item', over: { deletedAt: '2026-10-07T09:00:00.000Z' } },
    ])('is not marked where only $situation follows it', async ({ over }) => {
      theList({ items: [anItem(OTHER, over)], conversations: [follows(OTHER, 'thread-1')] });

      await waitFor(() => expect(rows()).toHaveLength(2));
      expect(rows()[0]).not.toHaveTextContent('Followed by');
    });

    it('is not marked for the same conversation id at another source', async () => {
      theList({ items: [anItem(OTHER)], conversations: [follows(OTHER, 'thread-1', 'outlook')] });

      await waitFor(() => expect(rows()).toHaveLength(2));
      expect(rows()[0]).not.toHaveTextContent('Followed by');
    });

    it('is said to be kept by its mark at the source, and not offered, where the Item follows it through the source’s own mark', async () => {
      const { user, onPick } = theList({
        items: [anItem(OTHER, { title: 'Ask Bart to start mowing in March', source: 'gmail' })],
        conversations: [follows(OTHER, 'thread-1')],
      });
      await waitFor(() => expect(rows()).toHaveLength(2));

      expect(rows()[0]).toHaveTextContent('Followed by “Ask Bart to start mowing in March” through its mark at the source');
      expect(rows()[0]).toBeDisabled();
      await user.click(rows()[0]!);
      expect(onPick).not.toHaveBeenCalled();
    });
  });

  it('picks a received email, telling nobody it was moved', async () => {
    const { user, onPick } = theList();
    await waitFor(() => expect(rows()).toHaveLength(2));

    await user.click(rows()[1]!);

    expect(onPick).toHaveBeenCalledWith(RECEIVED, null);
  });

  describe('the mailbox choice', () => {
    const ONE = { sourceAccountId: 'src-gmail', mailbox: 'anna@example.com' };
    const TWO = { sourceAccountId: 'src-outlook', mailbox: 'anna@work.example' };
    const choice = () => screen.queryByRole('combobox', { name: 'Mailbox' });

    it('is not there with one mailbox', async () => {
      vi.mocked(fetchEmails).mockResolvedValue({ emails: [WROTE], failing: [], mailboxes: [ONE] });

      theList();

      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(choice()).toBeNull();
    });

    it('is there with two mailboxes, on All, and asks every mailbox', async () => {
      vi.mocked(fetchEmails).mockResolvedValue({ emails: [WROTE], failing: [], mailboxes: [ONE, TWO] });

      theList();

      expect(await screen.findByRole('combobox', { name: 'Mailbox' })).toHaveValue('');
      expect(within(choice()!).getAllByRole('option').map((one) => one.textContent)).toEqual(['All', 'anna@example.com', 'anna@work.example']);
      expect(vi.mocked(fetchEmails)).toHaveBeenCalledWith('ws-work', undefined);
    });

    it('narrows the read to the mailbox chosen, and stays drawn while that is read', async () => {
      vi.mocked(fetchEmails).mockImplementation((_, mailbox) =>
        mailbox ? new Promise(() => {}) : Promise.resolve({ emails: [WROTE, RECEIVED], failing: [], mailboxes: [ONE, TWO] }),
      );
      const { user } = theList();
      await user.selectOptions(await screen.findByRole('combobox', { name: 'Mailbox' }), 'anna@work.example');

      expect(vi.mocked(fetchEmails)).toHaveBeenLastCalledWith('ws-work', 'src-outlook');
      expect(await screen.findByText('Reading your emails…')).toBeVisible();
      expect(choice()).toHaveValue('src-outlook');
    });

    it('says the chosen mailbox is empty, not every mailbox, and keeps the choice drawn', async () => {
      vi.mocked(fetchEmails).mockImplementation((_, mailbox) =>
        Promise.resolve({ emails: mailbox ? [] : [WROTE], failing: [], mailboxes: mailbox ? [TWO] : [ONE, TWO] }),
      );
      const { user } = theList();
      await user.selectOptions(await screen.findByRole('combobox', { name: 'Mailbox' }), 'anna@work.example');

      expect(await screen.findByText('No emails in this mailbox yet.')).toBeVisible();
      expect(choice()).toHaveValue('src-outlook');
    });

    it('is on All again where the window is opened again', async () => {
      vi.mocked(fetchEmails).mockResolvedValue({ emails: [WROTE], failing: [], mailboxes: [ONE, TWO] });
      const first = theList();
      await first.user.selectOptions(await screen.findByRole('combobox', { name: 'Mailbox' }), 'anna@work.example');
      await waitFor(() => expect(vi.mocked(fetchEmails)).toHaveBeenLastCalledWith('ws-work', 'src-outlook'));
      cleanup();

      theList();

      expect(await screen.findByRole('combobox', { name: 'Mailbox' })).toHaveValue('');
      expect(vi.mocked(fetchEmails)).toHaveBeenLastCalledWith('ws-work', undefined);
    });
  });

  it('cancels', async () => {
    const { user, onBack } = theList();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
});
