import { describe, expect, it } from 'vitest';
import { SourceError, type OnDemandHost } from '@cockpit/connector-sdk';
import type { FakeHost } from './fake-host.js';
import { ADDRESS, GmailWorld, signedInHost } from './gmail-world.js';
import { recipientsIn, sentEmailIn, sentIds } from '../../src/sent.js';
import { message } from '../gmail-payloads.js';

/**
 * L1, against a fake host and Gmail faked at the network: *Follow a sent
 * email…* lists the newest emails sent from the mailbox ("Follow a sent email…
 * in Capture", issue 1710). Which mailboxes are listed together and what a pick
 * makes are the host's, proved at L2
 * (apps/api/tests/integration/connectors/sent-emails-on-the-host.test.ts).
 */

/** The host a listing is made through: the connection's credential, and the state its last check saved. */
function onDemand(host: FakeHost, state: unknown = { address: ADDRESS }): OnDemandHost {
  return {
    getCredentials: () => host.getCredentials(),
    setCredentials: (credentials) => host.setCredentials(credentials),
    getState: async () => state,
    log: (level, message, data) => host.log(level, message, data),
  };
}

describe('Triage', () => {
  describe('Follow a sent email… lists the newest emails sent from the mailbox', () => {
    it('lists them newest first, each with its conversation, subject, recipients, time and first lines', async () => {
      const world = new GmailWorld();
      world.sends('t-old', 'Offer for the lease', '"Sofie Maes" <sofie@example.com>, legal@example.com', '2026-10-06T14:40:00Z', 'Our offer is below.');
      world.sends('t-new', 'Quote for the kitchen', 'Marc Lambrecht <marc@example.com>', '2026-10-08T09:15:00Z', 'Attached is the quote.');

      const listed = await world.connector().listRecentSent!(onDemand(signedInHost({ choice: 'star' })), 10);

      expect(listed).toEqual([
        {
          conversationId: 't-new',
          subject: 'Quote for the kitchen',
          to: 'Marc Lambrecht',
          sentAt: '2026-10-08T09:15:00.000Z',
          link: 'https://mail.google.com/mail/?authuser=anna%40example.com#all/t-new',
          excerpt: 'Attached is the quote.',
          addresses: ['marc@example.com'],
        },
        {
          conversationId: 't-old',
          subject: 'Offer for the lease',
          to: 'Sofie Maes, legal@example.com',
          sentAt: '2026-10-06T14:40:00.000Z',
          link: 'https://mail.google.com/mail/?authuser=anna%40example.com#all/t-old',
          excerpt: 'Our offer is below.',
          addresses: ['sofie@example.com', 'legal@example.com'],
        },
      ]);
    });

    it('links a reply sent in a conversation to the reply, and lists what it adds, not the email it quotes', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Dinner?', 'Shall we?', []);
      const reply = world.replies('t-1', [], { sent: true, text: 'Yes, Friday.\r\nOn Mon, 2 Nov 2026, Pieter wrote:\r\n> Shall we?' });

      const [listed] = await world.connector().listRecentSent!(onDemand(signedInHost({ choice: 'star' })), 10);

      // The conversation's id is its first email's, which Gmail opens with conversation view off (issue 1720).
      expect(listed).toEqual(
        expect.objectContaining({ link: `https://mail.google.com/mail/?authuser=anna%40example.com#all/${reply}`, excerpt: 'Yes, Friday.' }),
      );
    });

    it('asks for thirty in the Sent label alone, keeps ten conversations, reads each once, and changes nothing', async () => {
      const world = new GmailWorld();
      for (let n = 1; n <= 12; n += 1) {
        world.sends(`t-${n}`, `Mail ${n}`, 'x@example.com', `2026-10-${String(n).padStart(2, '0')}T09:00:00Z`);
      }
      world.arrives('inbox-only', 'Received, not sent', 'Hello.', ['star']);
      world.forget();

      const listed = await world.connector().listRecentSent!(onDemand(signedInHost({ choice: 'star' })), 10);

      expect(listed.map((one) => one.conversationId)).toEqual(['t-12', 't-11', 't-10', 't-9', 't-8', 't-7', 't-6', 't-5', 't-4', 't-3']);
      expect(world.requests.filter((one) => one.startsWith('GET /gmail/v1/users/me/messages?'))).toEqual([
        'GET /gmail/v1/users/me/messages?labelIds=SENT&maxResults=30',
      ]);
      expect(world.requests.every((one) => one.startsWith('GET '))).toBe(true);
      // The list, and one read of each email.
      expect(world.gmailCalls()).toBe(11);
    });

    it('leaves out a draft, an email in the bin and one received', async () => {
      const world = new GmailWorld();
      world.sends('t-kept', 'Kept', 'a@example.com', '2026-10-08T09:00:00Z');
      world.sends('t-binned', 'Binned', 'a@example.com', '2026-10-07T09:00:00Z');
      world.binEmail('t-binned');
      world.drafts('t-kept');
      world.arrives('t-received', 'Received', 'Hello.', ['star']);

      const listed = await world.connector().listRecentSent!(onDemand(signedInHost({ choice: 'star' })), 10);

      expect(listed.map((one) => one.conversationId)).toEqual(['t-kept']);
    });

    it('lists nothing, with no further call, for a mailbox that has sent nothing', async () => {
      const world = new GmailWorld();

      const listed = await world.connector().listRecentSent!(onDemand(signedInHost({ choice: 'star' })), 10);

      expect(listed).toEqual([]);
      expect(world.gmailCalls()).toBe(1);
    });

    it('asks Gmail for the mailbox address when no check has saved it, so the link names it', async () => {
      const world = new GmailWorld();
      world.sends('t-1', 'Hello', 'a@example.com', '2026-10-08T09:00:00Z');

      const [first] = await world.connector().listRecentSent!(onDemand(signedInHost({ choice: 'star' }), null), 10);

      expect(first!.link).toBe('https://mail.google.com/mail/?authuser=anna%40example.com#all/t-1');
    });

    it('refreshes an expired sign-in once and saves the renewed credential', async () => {
      const world = new GmailWorld();
      world.sends('t-1', 'Hello', 'a@example.com', '2026-10-08T09:00:00Z');
      const host = signedInHost({ choice: 'star', expiresAt: '2026-10-09T11:00:00.000Z' });

      const listed = await world.connector().listRecentSent!(onDemand(host), 10);

      expect(listed).toHaveLength(1);
      expect(host.credentialsSaved).toHaveLength(1);
    });
  });

  describe('Follow an email… lists each email with the addresses of everyone on its newest message but you', () => {
    const sentAt = '2026-10-08T09:15:00Z';
    /** One listed email as the list reads its metadata: its labels say whether it was sent from this mailbox. */
    function listed(options: Parameters<typeof message>[1], labels: string[]) {
      const read = { ...message('t-1', options), labelIds: labels };
      return sentEmailIn(read, ADDRESS, true)?.addresses;
    }

    it.each([
      {
        situation: 'a received email',
        options: { id: 'm-1', sentAt, from: 'Bart Peeters <Bart@cubigo.com>', to: ADDRESS, cc: 'Lien <lien@cubigo.com>, Anna <anna@example.com>' },
        labels: ['INBOX'],
        addresses: ['bart@cubigo.com', 'lien@cubigo.com'],
      },
      {
        situation: 'an email you sent',
        options: { id: 'm-1', sentAt, from: `Anna <${ADDRESS}>`, to: 'Bart <bart@cubigo.com>, Els <els@cubigo.com>' },
        labels: ['SENT'],
        addresses: ['bart@cubigo.com', 'els@cubigo.com'],
      },
      { situation: 'an email naming nobody but you', options: { id: 'm-1', sentAt, from: `Anna <${ADDRESS}>`, to: ADDRESS }, labels: ['SENT'], addresses: [] },
    ])('lists $situation by $addresses', ({ options, labels, addresses }) => {
      expect(listed(options, labels)).toEqual(addresses);
    });

    it('asks Gmail for the From and Cc headers with the others, and leaves out an address the mailbox was seen sending from', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Dinner?', 'Shall we?', []);
      world.forget();

      const [email] = await world
        .connector()
        .listRecentEmails!(onDemand(signedInHost({ choice: 'star' }), { address: ADDRESS, sendsFrom: ['pieter@example.com'] }), 10);

      expect(email!.addresses).toEqual([]);
      const reads = world.requests.filter((one) => one.includes('format=metadata'));
      expect(reads).toHaveLength(1);
      expect(reads[0]).toContain('metadataHeaders=From');
      expect(reads[0]).toContain('metadataHeaders=Cc');
    });
  });

  describe('Follow an email… lists the newest conversations, received or sent', () => {
    const listEmails = (world: GmailWorld, limit = 10) => world.connector().listRecentEmails!(onDemand(signedInHost({ choice: 'star' })), limit);

    it('lists sent mail as the one who wrote it, to whom', async () => {
      const world = new GmailWorld();
      world.sends('t-1', 'Quote for the kitchen', 'Marc Lambrecht <marc@example.com>', '2026-10-08T09:15:00Z', 'Attached is the quote.');

      expect(await listEmails(world)).toEqual([
        expect.objectContaining({ conversationId: 't-1', subject: 'Quote for the kitchen', to: 'Marc Lambrecht', byYou: true, excerpt: 'Attached is the quote.' }),
      ]);
    });

    it('lists a received email as written by its sender, from the From header', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Dinner?', 'Shall we?', []);

      const [listed] = await listEmails(world);

      expect(listed).toEqual(expect.objectContaining({ conversationId: 't-1', subject: 'Dinner?', byYou: false, to: 'Pieter Claes' }));
    });

    it('lists a conversation you wrote in and they then replied to as theirs, and the reverse as yours', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Dinner?', 'Shall we?', []);
      world.replies('t-1', [], { sent: true, sentAt: '2026-10-02T08:00:00Z', text: 'Yes, Friday.' });
      world.replies('t-1', [], { sentAt: '2026-10-02T09:00:00Z', text: 'Great.' });
      world.arrives('t-2', 'Lunch?', 'Tomorrow?', []);
      world.replies('t-2', [], { sent: true, sentAt: '2026-10-05T08:00:00Z', text: 'Sure.' });

      const listed = await listEmails(world);

      expect(listed.map((one) => [one.conversationId, one.byYou])).toEqual([
        ['t-2', true],
        ['t-1', false],
      ]);
    });

    it('asks for thirty of all mail but drafts in one call, keeps ten conversations newest first, reads each once, and changes nothing', async () => {
      const world = new GmailWorld();
      for (let n = 1; n <= 12; n += 1) {
        if (n % 2) world.sends(`t-${n}`, `Mail ${n}`, 'x@example.com', `2026-10-${String(n).padStart(2, '0')}T09:00:00Z`);
        else world.arrives(`t-${n}`, `Mail ${n}`, 'Hello.', []);
      }
      world.forget();

      const listed = await listEmails(world);

      expect(listed).toHaveLength(10);
      expect(listed.map((one) => Date.parse(one.sentAt))).toEqual([...listed.map((one) => Date.parse(one.sentAt))].sort((a, b) => b - a));
      expect(world.requests.filter((one) => one.startsWith('GET /gmail/v1/users/me/messages?'))).toEqual([
        'GET /gmail/v1/users/me/messages?q=-in%3Adrafts&maxResults=30',
      ]);
      expect(world.requests.every((one) => one.startsWith('GET '))).toBe(true);
    });

    it('leaves out a draft and an email in the bin', async () => {
      const world = new GmailWorld();
      world.arrives('t-kept', 'Kept', 'Hello.', []);
      world.arrives('t-binned', 'Binned', 'Hello.', []);
      world.binEmail('t-binned');
      world.drafts('t-kept');

      expect((await listEmails(world)).map((one) => one.conversationId)).toEqual(['t-kept']);
    });

    it('lists an archived conversation by its newest message, the reply and not the email you sent before it', async () => {
      const world = new GmailWorld();
      world.sends('t-1', 'Quote', 'marc@example.com', '2026-10-08T09:00:00Z');
      world.replies('t-1', [], { sentAt: '2026-10-09T09:00:00Z', from: 'Marc <marc@example.com>' });
      world.archives('t-1');

      expect((await listEmails(world)).map((one) => [one.conversationId, one.byYou])).toEqual([['t-1', false]]);
    });

    it('does not list the inbox on the sent list, which the previous release asks for', async () => {
      const world = new GmailWorld();
      world.arrives('t-received', 'Received', 'Hello.', []);

      expect(await world.connector().listRecentSent!(onDemand(signedInHost({ choice: 'star' })), 10)).toEqual([]);
    });
  });

  describe('when Gmail cannot be read', () => {
    it('says Gmail did not answer, without the request address', async () => {
      const world = new GmailWorld();
      world.sends('t-1', 'Hello', 'a@example.com', '2026-10-08T09:00:00Z');
      world.failures.push({ prefix: 'messages', status: 503 });

      const failure = await world
        .connector()
        .listRecentSent!(onDemand(signedInHost({ choice: 'star' })), 10)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(SourceError);
      expect((failure as SourceError).message).toBe('Gmail did not answer. Try again in a moment.');
    });

    it('says the sign-in is lost when Google no longer accepts it', async () => {
      const world = new GmailWorld();
      world.acceptedToken = 'another-token';
      world.refreshAnswer = { status: 400, body: { error: 'invalid_grant' } };

      const failure = await world
        .connector()
        .listRecentSent!(onDemand(signedInHost({ choice: 'star' })), 10)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(SourceError);
    });
  });

  describe('recipients', () => {
    it.each([
      ['"Noels, Steven" <steven@example.com>, pieter@example.com', 'Noels, Steven, pieter@example.com'],
      ['<only@example.com>', 'only@example.com'],
      ['   ', null],
      [null, null],
      ['undisclosed-recipients:;', null],
      ['Team: a@example.com, "Noels, Steven" <s@example.com>;', 'a@example.com, Noels, Steven'],
    ])('reads %j as %j', (header, shown) => {
      expect(recipientsIn(header)).toBe(shown);
    });
  });

  describe('one conversation written in more than once', () => {
    it('is listed once, by its newest email, and the rest of the ten are other conversations', () => {
      const answer = {
        messages: [
          { id: 'm-5', threadId: 't-a' },
          { id: 'm-4', threadId: 't-a' },
          { id: 'm-3', threadId: 't-b' },
          { id: 'm-2', threadId: 't-a' },
          { id: 'm-1', threadId: 't-c' },
        ],
      };

      expect(sentIds(answer, 10)).toEqual(['m-5', 'm-3', 'm-1']);
      expect(sentIds(answer, 2)).toEqual(['m-5', 'm-3']);
    });
  });
});
