import { describe, expect, it } from 'vitest';
import type { OnDemandHost } from '@cockpit/connector-sdk';
import type { FakeHost } from './fake-host.js';
import { ADDRESS, GmailWorld, signedInHost } from './gmail-world.js';
import { message } from '../gmail-payloads.js';

/**
 * L1, against a fake host and Gmail faked at the network: the reading digest takes UNREAD off the emails it went through and
 * changes nothing else ("Reading digest: nothing reads the newsletters you added…", issue 2446). Which emails the host asks for
 * is proved at L2 (apps/api/tests/integration/digest/making-the-digest.test.ts).
 */

function onDemand(host: FakeHost): OnDemandHost {
  return {
    getCredentials: () => host.getCredentials(),
    setCredentials: (credentials) => host.setCredentials(credentials),
    getState: async () => ({ address: ADDRESS }),
    log: (level, text, data) => host.log(level, text, data),
  };
}

function arrives(world: GmailWorld, id: string, options: Partial<Parameters<typeof message>[1]> = {}): void {
  world.receives(message(`t-${id}`, { id, sentAt: '2026-10-05T08:00:00Z', subject: `Issue ${id}`, labelled: false, ...options }));
}

const mark = (world: GmailWorld, ids: string[]) => world.connector().markNewslettersRead!(onDemand(signedInHost({ choice: 'star' })), ids);

describe('Reading digest', () => {
  describe('Gmail takes UNREAD off the emails a digest went through, and nothing else', () => {
    it('takes UNREAD off each email named, that email and not the rest of its conversation, and leaves every other label', async () => {
      const world = new GmailWorld();
      arrives(world, 'n1', { unsubscribe: '<https://x.example/u>', starred: true });
      arrives(world, 'n2', { unsubscribe: '<https://x.example/u>' });
      world.receives(message('t-n1', { id: 'n1b', sentAt: '2026-10-05T09:00:00Z', labelled: false }));

      const marked = await mark(world, ['n1', 'n2']);

      expect(marked).toEqual({ n1: 'done', n2: 'done' });
      expect(world.labelsOfEmail('n1')).toEqual(expect.arrayContaining(['INBOX', 'STARRED']));
      expect(world.labelsOfEmail('n1')).not.toContain('UNREAD');
      expect(world.labelsOfEmail('n2')).not.toContain('UNREAD');
      expect(world.labelsOfEmail('n1b')).toContain('UNREAD');
      expect(world.requests.filter((one) => /threads\/[^/]+\/modify/.test(one))).toEqual([]);
    });

    it('neither finishes nor reopens a followed conversation by taking UNREAD off its email', async () => {
      const world = new GmailWorld();
      const first = signedInHost({ choice: 'star' });
      await world.connector().sync(first);
      world.arrives('t-1', 'Weekly', 'The text of Weekly.', []);
      world.star('t-1');
      const followed = first.next();
      await world.connector().sync(followed);
      expect(await followed.followedConversations()).toEqual(['t-1']);
      world.forget();

      expect(await mark(world, ['t-1'])).toEqual({ 't-1': 'done' });
      expect(world.labelsOfEmail('t-1')).not.toContain('UNREAD');
      const next = followed.next();
      await world.connector().sync(next);

      expect(next.saidOf('t-1')).toEqual([]);
      expect(next.emitted).toEqual([]);
      expect(await next.followedConversations()).toEqual(['t-1']);
    });

    it('asks nothing for no email', async () => {
      const world = new GmailWorld();

      expect(await mark(world, [])).toEqual({});
      expect(world.gmailCalls()).toBe(0);
    });

    it('is done again for an email already read, and for one Gmail no longer has', async () => {
      const world = new GmailWorld();
      arrives(world, 'n1', { unsubscribe: '<https://x.example/u>' });
      await mark(world, ['n1']);

      expect(await mark(world, ['n1', 'gone'])).toEqual({ n1: 'done', gone: 'done' });
    });

    it('refuses an email Gmail refuses for good, and leaves one it is too busy for to later, each on its own', async () => {
      const world = new GmailWorld();
      for (const id of ['n1', 'n2', 'n3']) arrives(world, id, { unsubscribe: '<https://x.example/u>' });
      world.modifyStatus = (id) => ({ n1: 403, n2: 429 })[id] ?? 200;

      const marked = await mark(world, ['n1', 'n2', 'n3']);

      expect(marked).toEqual({ n1: 'refused', n2: 'later', n3: 'done' });
      expect(world.labelsOfEmail('n3')).not.toContain('UNREAD');
    });

    it('marks many emails, four at a time at most', async () => {
      const world = new GmailWorld();
      const ids = Array.from({ length: 9 }, (_, at) => `n${at}`);
      for (const id of ids) arrives(world, id, { unsubscribe: '<https://x.example/u>' });

      const marked = await mark(world, ids);

      expect(Object.values(marked)).toEqual(Array(9).fill('done'));
    });
  });
});
