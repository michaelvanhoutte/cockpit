import { describe, expect, it } from 'vitest';
import { SourceError, type OnDemandHost } from '@cockpit/connector-sdk';
import type { FakeHost } from './fake-host.js';
import { ADDRESS, GmailWorld, signedInHost } from './gmail-world.js';
import { message } from '../gmail-payloads.js';
import { EMAILS_PER_STEP } from '../../src/newsletters.js';

/**
 * L1, against a fake host and Gmail faked at the network: the reading digest finds newsletters by the unsubscribe header
 * they carry ("Reading digest: there is nowhere to say what to read…", issue 2445). What the host does with what it is
 * told is proved at L2 (apps/api/tests/integration/digest/looking-through-a-mailbox.test.ts).
 */

function onDemand(host: FakeHost): OnDemandHost {
  return {
    getCredentials: () => host.getCredentials(),
    setCredentials: (credentials) => host.setCredentials(credentials),
    getState: async () => ({ address: ADDRESS }),
    log: (level, text, data) => host.log(level, text, data),
  };
}

const FROM = '2026-09-01T00:00:00Z';
const UNTIL = '2026-10-10T00:00:00Z';

function arrives(world: GmailWorld, id: string, options: Partial<Parameters<typeof message>[1]> = {}): void {
  world.receives(message(`t-${id}`, { id, sentAt: '2026-10-05T08:00:00Z', subject: `Issue ${id}`, labelled: false, ...options }));
}

async function look(world: GmailWorld, page: string | null = null, from = FROM, until = UNTIL) {
  return world.connector().listNewsletterEmails!(onDemand(signedInHost({ choice: 'star' })), { after: from, before: until, page });
}

describe('Reading digest', () => {
  describe('Gmail lists exactly the emails that carry an unsubscribe header', () => {
    it('lists a newsletter with its sender, subject, time and link, and leaves ordinary mail out', async () => {
      const world = new GmailWorld();
      arrives(world, 'n1', { from: 'Data Notes <news@datanotes.example>', unsubscribe: '<mailto:leave@datanotes.example>', subject: 'Why agents loop' });
      arrives(world, 'o1', { from: 'Pieter Claes <pieter@example.com>', subject: 'Dinner?' });

      const page = await look(world);

      expect(page).toEqual({
        emails: [
          {
            id: 'n1',
            name: 'Data Notes',
            address: 'news@datanotes.example',
            subject: 'Why agents loop',
            at: '2026-10-05T08:00:00.000Z',
            link: 'https://mail.google.com/mail/?authuser=anna%40example.com#all/n1',
          },
        ],
        looked: 2,
        next: null,
      });
    });

    it('gives an email from a sender without a name an empty name, and one without a subject the placeholder', async () => {
      const world = new GmailWorld();
      arrives(world, 'n1', { from: 'plain@sender.example', unsubscribe: '<https://sender.example/u>' });
      world.receives(message('t-n2', { id: 'n2', sentAt: '2026-10-04T08:00:00Z', from: 'Bare <bare@sender.example>', unsubscribe: '<https://sender.example/u>', labelled: false }));

      const { emails } = await look(world);

      expect(emails.map((one) => [one.name, one.address, one.subject])).toEqual([
        ['', 'plain@sender.example', 'Issue n1'],
        ['Bare', 'bare@sender.example', '(no subject)'],
      ]);
    });

    it('lists two newsletters sharing an address as two emails, each with the name it was sent under', async () => {
      const world = new GmailWorld();
      arrives(world, 'a', { from: 'Daily <hello@shared.example>', unsubscribe: '<https://shared.example/u>' });
      arrives(world, 'b', { from: 'Weekly <hello@shared.example>', unsubscribe: '<https://shared.example/u>', sentAt: '2026-10-04T08:00:00Z' });

      const { emails } = await look(world);

      expect(emails.map((one) => [one.name, one.address])).toEqual([
        ['Daily', 'hello@shared.example'],
        ['Weekly', 'hello@shared.example'],
      ]);
    });

    it('asks for headers only, and looks at neither sent mail nor drafts', async () => {
      const world = new GmailWorld();
      arrives(world, 'n1', { from: 'Data Notes <news@datanotes.example>', unsubscribe: '<https://x.example/u>' });
      arrives(world, 'mine', { from: 'Anna <anna@example.com>', unsubscribe: '<https://x.example/u>', sent: true });

      const { emails, looked } = await look(world);

      expect(emails.map((one) => one.id)).toEqual(['n1']);
      expect(looked).toBe(1);
      const asked = world.requests.filter((one) => /messages\/n1/.test(one));
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('format=metadata');
      expect(asked[0]).not.toContain('format=full');
      expect(world.requests.some((one) => one.includes('q=') && one.includes('-in%3Asent') && one.includes('-in%3Adrafts'))).toBe(true);
      expect(world.requests.some((one) => /messages\/mine/.test(one))).toBe(false);
    });

    it('goes on from where the last page stopped, until there is no next one', async () => {
      const world = new GmailWorld();
      world.emailPageSize = 2;
      for (const [index, id] of ['a', 'b', 'c'].entries()) {
        arrives(world, id, { from: `Sender ${id} <${id}@x.example>`, unsubscribe: '<https://x.example/u>', sentAt: `2026-10-0${5 - index}T08:00:00Z` });
      }

      const first = await look(world);
      const second = await look(world, first.next);

      expect(first.emails.map((one) => one.id)).toEqual(['a', 'b']);
      expect(first.next).not.toBeNull();
      expect(second.emails.map((one) => one.id)).toEqual(['c']);
      expect(second.next).toBeNull();
    });

    it('keeps to the period asked: on or after its start, before its end', async () => {
      const world = new GmailWorld();
      arrives(world, 'in', { from: 'A <a@x.example>', unsubscribe: '<https://x.example/u>', sentAt: '2026-10-05T08:00:00Z' });
      arrives(world, 'early', { from: 'A <a@x.example>', unsubscribe: '<https://x.example/u>', sentAt: '2026-08-05T08:00:00Z' });
      arrives(world, 'late', { from: 'A <a@x.example>', unsubscribe: '<https://x.example/u>', sentAt: '2026-10-11T08:00:00Z' });

      const { emails } = await look(world);

      expect(emails.map((one) => one.id)).toEqual(['in']);
    });

    it('spends no more calls than a step of its own budget', async () => {
      const world = new GmailWorld();
      for (let at = 0; at < EMAILS_PER_STEP + 20; at += 1) arrives(world, `e${at}`, { from: 'A <a@x.example>', unsubscribe: '<https://x.example/u>', sentAt: new Date(Date.UTC(2026, 9, 5, 8, 0, at)).toISOString() });

      const { emails, next } = await look(world);

      expect(emails).toHaveLength(EMAILS_PER_STEP);
      expect(next).not.toBeNull();
    });
  });

  describe('Gmail answers a failed look in words for a person', () => {
    it('says Gmail did not answer, without the address asked or any sender or subject', async () => {
      const world = new GmailWorld();
      arrives(world, 'n1', { from: 'Secret Letter <secret@x.example>', unsubscribe: '<https://x.example/u>', subject: 'Private subject' });
      world.failures.push({ prefix: 'messages', status: 503 });

      const failure = await look(world).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(SourceError);
      const said = (failure as SourceError).message;
      expect(said).toMatch(/Gmail/);
      expect(said).not.toMatch(/https?:|secret|Private/i);
    });

    it('says to connect again where the sign-in is lost', async () => {
      const world = new GmailWorld();
      world.acceptedToken = 'another-token';
      world.refreshAnswer = { status: 400, body: { error: 'invalid_grant' } };

      const failure = await look(world).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(SourceError);
      expect((failure as SourceError).message).toMatch(/Connect again/);
    });
  });

  describe('Gmail reads what a newsletter holds', () => {
    it.each([
      ['both', { plain: 'Plain words', html: '<p>Html words</p>' }, { text: 'Plain words', html: '<p>Html words</p>' }],
      ['text only', { plain: 'Plain words' }, { text: 'Plain words', html: null }],
      ['html only', { html: '<p>Html words</p>' }, { text: null, html: '<p>Html words</p>' }],
    ])('an email holding %s', async (_name, parts, wanted) => {
      const world = new GmailWorld();
      arrives(world, 'n1', { from: 'A <a@x.example>', unsubscribe: '<https://x.example/u>', ...parts });

      const read = await world.connector().readNewsletterEmail!(onDemand(signedInHost({ choice: 'star' })), 'n1');

      expect(read).toEqual(wanted);
    });

    it('an email holding neither part reads as nothing in either', async () => {
      const world = new GmailWorld();
      world.receives(message('t-n1', { id: 'n1', sentAt: '2026-10-05T08:00:00Z', labelled: false, unsubscribe: '<https://x.example/u>' }));

      const read = await world.connector().readNewsletterEmail!(onDemand(signedInHost({ choice: 'star' })), 'n1');

      expect(read).toEqual({ text: '', html: null });
    });

    it('an email that is gone reads as null', async () => {
      const world = new GmailWorld();

      const read = await world.connector().readNewsletterEmail!(onDemand(signedInHost({ choice: 'star' })), 'missing');

      expect(read).toBeNull();
    });
  });

  it('says in its manifest that it reads newsletters', () => {
    expect(new GmailWorld().connector().manifest.readsNewsletters).toBe(true);
  });
});
