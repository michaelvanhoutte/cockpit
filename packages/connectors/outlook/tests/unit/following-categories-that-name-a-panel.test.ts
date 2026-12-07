import { describe, expect, it } from 'vitest';
import type { MirroredOpenStates } from '@cockpit/connector-sdk';
import { CALLS_LEFT_FOR_ARRIVALS } from '../../src/sync.js';
import { FakeHost } from './fake-host.js';
import { GraphWorld, SENT_ITEMS_ID, signedInHost } from './outlook-world.js';
import { MAILBOX } from '../graph-payloads.js';

/**
 * L2, the connector against the fake host and Graph faked at the network: an
 * Outlook connection following categories follows the conversation, and brings in
 * mail categorised `Cockpit` or with a category that names a Panel, from now on
 * ("Connecting mail: an Outlook connection following categories…", issue 2210).
 * Which names name a Panel is the host's answer (`whichNamesNameAPanel`, issue
 * 2209), faked here by the Panels the host holds.
 */

const answered = (answer: MirroredOpenStates): { confirmed: string[]; gaveUp: string[] } =>
  Array.isArray(answer) ? { confirmed: answer, gaveUp: [] } : { confirmed: answer.confirmed ?? [], gaveUp: answer.gaveUp ?? [] };

/** A mailbox with the categories Bills, Home and Holiday in its list. */
function aMailbox(): GraphWorld {
  const world = new GraphWorld();
  world.makeCategory('Bills', 'Home', 'Holiday');
  return world;
}

/** A connection following the category, Panels as given, with the names already baselined (Cockpit and each Panel). */
function following(...panels: string[]): FakeHost {
  const host = signedInHost({ choice: 'category' });
  for (const panel of panels) host.panels.add(panel);
  host.state = { choice: 'category', baselined: true, seen: [], watched: ['cockpit', ...panels.map((one) => one.toLowerCase())] };
  return host;
}

const many = (count: number, prefix = 'm') => Array.from({ length: count }, (_, at) => `${prefix}-${at + 1}`);

describe('Capture', () => {
  describe('a category connection follows a conversation while any message in it carries a watched category', () => {
    it('brings in two messages of one conversation categorised Cockpit as one Item that follows it, with no name to file on', async () => {
      const world = aMailbox();
      world.arrives('m-2', { conversation: 'c-1', categories: ['Cockpit'], receivedAt: '2026-10-09T10:00:00Z' });
      world.arrives('m-1', { conversation: 'c-1', categories: ['Cockpit'], receivedAt: '2026-10-09T09:00:00Z' });
      const host = following('Bills');

      await world.connector().sync(host);

      expect([...host.filed.keys()]).toEqual(['conversation:c-1']);
      const item = host.filed.get('conversation:c-1')!;
      expect(item).toMatchObject({ choice: 'category', names: [], followed: 'Cockpit' });
      expect(item.conversation).toMatchObject({ id: 'c-1', messageCount: 2 });
    });

    it('brings in a message categorised Bills onto the Bills Panel, naming it', async () => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', categories: ['Bills'] });
      const host = following('Bills');

      await world.connector().sync(host);

      expect(host.filed.get('conversation:c-1')?.names).toEqual(['Bills']);
    });

    it('brings in nothing for Holiday while no Panel is named that, and not for a name in no list', async () => {
      const world = aMailbox();
      world.arrives('m-1', { categories: ['Holiday'] });
      world.arrives('m-2', { categories: ['Never listed'] });
      const host = following('Bills');

      await world.connector().sync(host);

      expect(host.filed.size).toBe(0);
      expect(host.listings).toEqual([{ choice: 'category', sourceIds: [] }]);
    });

    it('counts a category in any case, as Outlook compares names without regard to it', async () => {
      const world = aMailbox();
      world.arrives('m-1', { categories: ['BILLS'] });
      const host = following('Bills');

      await world.connector().sync(host);

      expect([...host.filed.keys()]).toHaveLength(1);
    });

    it('follows who wrote last: a reply you send is reported as your turn', async () => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', categories: ['Cockpit'], receivedAt: '2026-10-09T09:00:00Z' });
      const first = following();
      await world.connector().sync(first);
      world.arrives('m-2', { conversation: 'c-1', folder: SENT_ITEMS_ID, from: MAILBOX, to: [{ address: 'pieter@example.com' }], receivedAt: '2026-10-09T12:30:00Z' });

      const second = first.next();
      await world.connector({ now: () => new Date('2026-10-09T13:00:00.000Z') }).sync(second);

      expect(second.turns.map((turn) => [turn.messageId, turn.by])).toEqual([['m-2', 'you']]);
    });

    it('lists the conversation until every watched category is off it, and then no longer', async () => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', categories: ['Cockpit'] });
      world.arrives('m-2', { conversation: 'c-1', categories: ['Bills'] });
      const first = following('Bills');
      await world.connector().sync(first);
      world.removeCategory('m-1', 'Cockpit');

      const second = first.next();
      await world.connector().sync(second);
      expect(second.listings.at(-1)?.sourceIds).toEqual(['conversation:c-1']);
      world.removeCategory('m-2', 'Bills');

      const third = second.next();
      await world.connector().sync(third);
      expect(third.listings.at(-1)?.sourceIds).toEqual([]);
    });

    it('reopens the same Item when a message is categorised again after Done', async () => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', categories: ['Cockpit'] });
      const first = following();
      await world.connector().sync(first);
      // Done in Cockpit: the Item stops following, and the category comes off.
      first.following.delete('c-1');
      world.removeCategory('m-1', 'Cockpit');
      const closed = first.next();
      await world.connector().sync(closed);
      world.categorise('m-1', 'Cockpit');

      const again = closed.next();
      await world.connector().sync(again);

      expect(again.saidOf('conversation:c-1')).toEqual(['reopened']);
      expect(again.filed.size).toBe(1);
    });

    it('leaves an Item made per message before as it was: it stays listed under its message, and is not made again', async () => {
      const world = aMailbox();
      world.arrives('old-1', { categories: ['Cockpit'] });
      const host = following();
      host.state = { choice: 'category', baselined: true, seen: ['old-1'], names: { 'old-1': [] } };
      host.filed.set('old-1', { sourceId: 'old-1' } as never);

      await world.connector().sync(host);

      expect(host.listings.at(-1)?.sourceIds).toEqual(['old-1']);
      expect(host.filed.size).toBe(1);
      expect(host.state).toMatchObject({ seen: ['old-1'], watched: ['cockpit'] });
    });
  });

  describe('a category newly watched brings in only mail categorised after it is watched', () => {
    it('brings in nothing of 200 messages categorised Bills when a Bills Panel is made, and records the name as seen', async () => {
      const world = aMailbox();
      for (const id of many(200)) world.arrives(id, { categories: ['Bills'] });
      const host = following();
      host.panels.add('Bills');

      await world.connector().sync(host);

      expect(host.filed.size).toBe(0);
      expect(host.state).toMatchObject({ watched: ['cockpit', 'bills'] });
    });

    it('brings in a message categorised Bills after that, and only that one', async () => {
      const world = aMailbox();
      for (const id of many(5)) world.arrives(id, { categories: ['Bills'] });
      world.arrives('new');
      const first = following();
      first.panels.add('Bills');
      await world.connector().sync(first);
      world.categorise('new', 'Bills');

      const second = first.next();
      await world.connector().sync(second);

      expect([...second.filed.entries()].map(([id, item]) => [id, item.names])).toEqual([['conversation:conversation-of-new', ['Bills']]]);
    });

    it('records nothing and brings nothing in while the listing of Bills is cut short, then baselines it at the next complete one', async () => {
      const world = aMailbox();
      world.pageSize = 2;
      for (const id of many(5)) world.arrives(id, { categories: ['Bills'] });
      const first = following();
      first.panels.add('Bills');
      // The category list, Deleted Items and the empty listing of Cockpit, then two pages of Bills with the arrivals' share left.
      const answer = await world.connector({ callsPerRun: CALLS_LEFT_FOR_ARRIVALS + 5 }).sync(first);

      expect(answer).toEqual({ moreToDo: true });
      expect(first.filed.size).toBe(0);
      expect(first.listings).toEqual([]);
      expect(first.state).toMatchObject({ watched: ['cockpit'] });

      const second = first.next();
      await world.connector().sync(second);
      expect(second.filed.size).toBe(0);
      expect(second.state).toMatchObject({ watched: ['cockpit', 'bills'] });
    });

    it('baselines a name again when it names a Panel again, so a Panel renamed back does not bring its old mail in', async () => {
      const world = aMailbox();
      world.arrives('m-1', { categories: ['Bills'] });
      const first = following();
      await world.connector().sync(first);
      first.panels.add('Bills');
      const named = first.next();
      await world.connector().sync(named);
      expect(named.state).toMatchObject({ watched: ['cockpit', 'bills'] });
      named.panels.delete('Bills');
      const without = named.next();
      await world.connector().sync(without);
      expect(without.state).toMatchObject({ watched: ['cockpit'] });
      world.arrives('m-2', { categories: ['Bills'] });

      without.panels.add('Bills');
      const back = without.next();
      await world.connector().sync(back);

      expect(back.filed.size).toBe(0);
      expect(back.state).toMatchObject({ watched: ['cockpit', 'bills'] });
    });

    it('closes the Item a name brought in once that name names no Panel, without failing the run', async () => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', categories: ['Bills'] });
      const first = following('Bills');
      await world.connector().sync(first);
      expect(first.listings.at(-1)?.sourceIds).toEqual(['conversation:c-1']);

      const second = first.next();
      second.panels.delete('Bills');
      await expect(world.connector().sync(second)).resolves.toBeUndefined();
      expect(second.listings.at(-1)?.sourceIds).toEqual([]);

      // And the category gone from the mailbox's list altogether.
      const third = second.next();
      world.categoryList.length = 0;
      await expect(world.connector().sync(third)).resolves.toBeUndefined();
    });
  });

  describe('a connection saved before names keeps working', () => {
    it('brings in no old mail and closes nothing when the saved state holds a per-message listing and no names', async () => {
      const world = aMailbox();
      world.arrives('old-1', { categories: ['Cockpit'] });
      world.arrives('old-2', { categories: ['Cockpit', 'Bills'] });
      world.arrives('older-bills', { categories: ['Bills'] });
      const host = signedInHost({ choice: 'category' });
      host.panels.add('Bills');
      host.state = { choice: 'category', baselined: true, seen: ['old-1', 'old-2'], names: { 'old-1': [], 'old-2': ['Bills'] } };
      for (const id of ['old-1', 'old-2']) host.filed.set(id, { sourceId: id } as never);

      await world.connector().sync(host);

      expect(host.filed.size).toBe(2);
      expect(host.changes).toEqual([]);
      expect([...host.listings.at(-1)!.sourceIds].sort()).toEqual(['conversation:conversation-of-older-bills', 'old-1', 'old-2']);
      expect((host.state as { seen: string[] }).seen.sort()).toEqual(['old-1', 'old-2']);
      expect(host.state).toMatchObject({ watched: ['cockpit', 'bills'] });
      // The next run still brings in nothing and says the same.
      const next = host.next();
      await world.connector().sync(next);
      expect(next.filed.size).toBe(2);
      expect([...next.listings.at(-1)!.sourceIds].sort()).toEqual(['conversation:conversation-of-older-bills', 'old-1', 'old-2']);
    });

    it('closes nothing when the mailbox loses its Cockpit category from the list, since Cockpit is watched by name', async () => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', categories: ['Cockpit'] });
      const first = following();
      await world.connector().sync(first);
      expect(first.listings.at(-1)?.sourceIds).toEqual(['conversation:c-1']);
      expect(world.categoryList).not.toContain('Cockpit');

      const second = first.next();
      await world.connector().sync(second);

      expect(second.listings.at(-1)?.sourceIds).toEqual(['conversation:c-1']);
    });

    it('still closes an Item when Cockpit comes off it, where Microsoft refuses the list and no Panel name was ever brought in', async () => {
      const world = aMailbox();
      world.categoryListRefused = true;
      world.arrives('m-1', { conversation: 'c-1', categories: ['Cockpit'] });
      const first = signedInHost({ choice: 'category' });
      first.state = { choice: 'category', baselined: true, seen: [] };
      await world.connector().sync(first);
      world.removeCategory('m-1', 'Cockpit');

      const second = first.next();
      await world.connector().sync(second);

      expect(second.listings.at(-1)?.sourceIds).toEqual([]);
    });

    it('does not report a baselined name again for a conversation no Item follows', async () => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', categories: ['Bills'] });
      const first = signedInHost({ choice: 'category' });
      first.panels.add('Bills');
      first.state = { choice: 'category', baselined: true, seen: [], watched: ['cockpit'] };
      await world.connector().sync(first);

      const second = first.next();
      await world.connector().sync(second);

      expect(first.filed.size).toBe(0);
      expect(second.namesReported).toEqual([]);
    });

    it('closes nothing and still brings in Cockpit mail when Microsoft refuses the category list', async () => {
      const world = aMailbox();
      world.categoryListRefused = true;
      world.arrives('m-1', { conversation: 'c-1', categories: ['Cockpit'] });
      const host = following('Bills');

      await expect(world.connector().sync(host)).resolves.toBeUndefined();

      expect([...host.filed.keys()]).toEqual(['conversation:c-1']);
      expect(host.listings).toEqual([]);
      expect(host.state).toMatchObject({ watched: ['cockpit', 'bills'] });
      expect(host.logged.find((one) => one.level === 'warn')?.message).toMatch(/not followed until the connection is connected again/);
    });
  });
});

describe('Connector management', () => {
  describe('Done takes the categories that brought the Item in off every message of its conversation, and reopen puts them back', () => {
    const aBillsConversation = (): GraphWorld => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', categories: ['Bills', 'Red category'] });
      world.arrives('m-2', { conversation: 'c-1', categories: ['Bills'] });
      world.arrives('m-3', { conversation: 'c-1', categories: ['Bills', 'Blue category'] });
      return world;
    };

    it('takes Bills off all three messages, keeps the other categories, and confirms the Item', async () => {
      const world = aBillsConversation();
      const host = following('Bills');

      const answer = await world.connector().mirrorOpenState!(host, [{ sourceId: 'conversation:c-1', open: false }]);

      expect(answered(answer)).toEqual({ confirmed: ['conversation:c-1'], gaveUp: [] });
      expect(world.categoriesOf('m-1')).toEqual(['Red category']);
      expect(world.categoriesOf('m-2')).toEqual([]);
      expect(world.categoriesOf('m-3')).toEqual(['Blue category']);
      expect(host.state).toMatchObject({ took: { 'conversation:c-1': { 'm-1': ['Bills'], 'm-2': ['Bills'], 'm-3': ['Bills'] } } });
    });

    it('puts Bills back on the messages it was taken from when the Item is reopened, and forgets it', async () => {
      const world = aBillsConversation();
      const host = following('Bills');
      await world.connector().mirrorOpenState!(host, [{ sourceId: 'conversation:c-1', open: false }]);

      const answer = await world.connector().mirrorOpenState!(host.next(), [{ sourceId: 'conversation:c-1', open: true }]);

      expect(answered(answer)).toEqual({ confirmed: ['conversation:c-1'], gaveUp: [] });
      expect(world.categoriesOf('m-1')).toEqual(['Red category', 'Bills']);
      expect(world.categoriesOf('m-2')).toEqual(['Bills']);
      expect(world.categoriesOf('m-3')).toEqual(['Blue category', 'Bills']);
    });

    it('keeps what it took off the messages it reached when the run stops part way', async () => {
      const world = aBillsConversation();
      // The messages are reached newest first; the write to the last one is the first Microsoft will not take.
      world.failures.push({ prefix: 'messages/m-1', status: 503, after: 1 });
      const host = following('Bills');

      await world.connector().mirrorOpenState!(host, [{ sourceId: 'conversation:c-1', open: false }]);

      expect(world.categoriesOf('m-3')).toEqual(['Blue category']);
      expect(world.categoriesOf('m-1')).toEqual(['Bills', 'Red category']);
      expect(host.state).toMatchObject({ took: { 'conversation:c-1': { 'm-3': ['Bills'], 'm-2': ['Bills'] } } });
    });

    it('puts back every category it took off when the category list cannot be read at reopen', async () => {
      const world = aBillsConversation();
      const host = following('Bills');
      await world.connector().mirrorOpenState!(host, [{ sourceId: 'conversation:c-1', open: false }]);
      world.categoryListRefused = true;

      await world.connector().mirrorOpenState!(host.next(), [{ sourceId: 'conversation:c-1', open: true }]);

      expect(world.categoriesOf('m-2')).toEqual(['Bills']);
    });

    it('keeps what Done took off a conversation when one of its messages meets a newly watched name', async () => {
      const world = aBillsConversation();
      const host = following('Bills');
      await world.connector().mirrorOpenState!(host, [{ sourceId: 'conversation:c-1', open: false }]);
      world.arrives('m-4', { conversation: 'c-1', categories: ['Home'] });
      const next = host.next();
      next.panels.add('Home');

      await world.connector().sync(next);

      expect(next.state).toMatchObject({ took: { 'conversation:c-1': { 'm-2': ['Bills'] } } });
    });

    it('reads again and retries a write refused 412 because a message changed, as for one message', async () => {
      const world = aBillsConversation();
      let changed = false;
      world.beforeWrite = (id) => {
        if (id !== 'm-1' || changed) return;
        changed = true;
        world.categorise('m-1', 'Added meanwhile');
      };
      const host = following('Bills');

      const answer = await world.connector().mirrorOpenState!(host, [{ sourceId: 'conversation:c-1', open: false }]);

      expect(answered(answer).confirmed).toEqual(['conversation:c-1']);
      expect(world.categoriesOf('m-1')).toEqual(['Red category', 'Added meanwhile']);
      expect(world.writes.filter((write) => write.id === 'm-1')).toHaveLength(2);
    });

    it('takes off Cockpit as well as the names, each message keeping what it was marked with', async () => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', categories: ['Cockpit'] });
      world.arrives('m-2', { conversation: 'c-1', categories: ['Home', 'Cockpit'] });
      world.arrives('m-3', { conversation: 'c-1', categories: ['Holiday'] });
      const host = following('Home');

      await world.connector().mirrorOpenState!(host, [{ sourceId: 'conversation:c-1', open: false }]);

      expect([world.categoriesOf('m-1'), world.categoriesOf('m-2'), world.categoriesOf('m-3')]).toEqual([[], [], ['Holiday']]);
      await world.connector().mirrorOpenState!(host.next(), [{ sourceId: 'conversation:c-1', open: true }]);
      expect([world.categoriesOf('m-1'), world.categoriesOf('m-2'), world.categoriesOf('m-3')]).toEqual([['Cockpit'], ['Home', 'Cockpit'], ['Holiday']]);
    });

    it('does not fail a reopen when a remembered category has since been deleted: it puts back what is still watched', async () => {
      const world = aBillsConversation();
      const host = following('Bills');
      await world.connector().mirrorOpenState!(host, [{ sourceId: 'conversation:c-1', open: false }]);
      world.categoryList.length = 0;
      const later = host.next();
      later.panels.clear();

      const answer = await world.connector().mirrorOpenState!(later, [{ sourceId: 'conversation:c-1', open: true }]);

      expect(answered(answer)).toEqual({ confirmed: ['conversation:c-1'], gaveUp: [] });
      // Bills names no Panel any more: Cockpit goes on the newest message instead, so the conversation is listed.
      expect(world.categoriesOf('m-3')).toEqual(['Blue category', 'Cockpit']);
      expect(world.categoriesOf('m-1')).toEqual(['Red category']);
    });

    it('puts Cockpit on the newest message of a conversation reopened with nothing remembered', async () => {
      const world = aMailbox();
      world.arrives('m-2', { conversation: 'c-1', receivedAt: '2026-10-09T10:00:00Z' });
      world.arrives('m-1', { conversation: 'c-1', receivedAt: '2026-10-09T09:00:00Z' });

      const answer = await world.connector().mirrorOpenState!(following(), [{ sourceId: 'conversation:c-1', open: true }]);

      expect(answered(answer).confirmed).toEqual(['conversation:c-1']);
      expect([world.categoriesOf('m-1'), world.categoriesOf('m-2')]).toEqual([[], ['Cockpit']]);
    });

    it('does not let a failure to keep what it took off hide what stopped the run', async () => {
      const world = aBillsConversation();
      world.arrives('n-1', { conversation: 'c-2', categories: ['Bills'] });
      // The third call to messages is the second Item's listing: Microsoft then answers 401, and the sign-in cannot be renewed.
      world.acceptedToken = 'another';
      world.refresh = { status: 400, body: { error: 'invalid_grant', error_codes: [70000] } };
      const host = new (class extends FakeHost {
        override async setState(): Promise<void> {
          throw new Error('the store gave out');
        }
      })({ choice: 'category', credential: signedInHost().credential });
      host.panels.add('Bills');
      host.state = { choice: 'category', baselined: true, seen: [] };

      await expect(world.connector().mirrorOpenState!(host, [{ sourceId: 'conversation:c-1', open: false }])).rejects.toThrow(/Microsoft no longer accepts the sign-in/);
    });

    it('leaves an Item made of one message as it was: Cockpit alone comes off that message', async () => {
      const world = aMailbox();
      world.arrives('old-1', { categories: ['Cockpit', 'Bills'] });

      const answer = await world.connector().mirrorOpenState!(following('Bills'), [{ sourceId: 'old-1', open: false }]);

      expect(answered(answer).confirmed).toEqual(['old-1']);
      expect(world.categoriesOf('old-1')).toEqual(['Bills']);
    });
  });

  describe('filing reads the categories of every message of a followed conversation, under both modes', () => {
    it('files a followed Cockpit conversation also on the Panel a reply is categorised with', async () => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', categories: ['Cockpit'], receivedAt: '2026-10-09T09:00:00Z' });
      const first = following('Home');
      await world.connector().sync(first);
      world.arrives('m-2', { conversation: 'c-1', categories: ['Home'], receivedAt: '2026-10-09T10:00:00Z' });

      const second = first.next();
      await world.connector().sync(second);

      expect(second.namesReported).toEqual([{ sourceId: 'conversation:c-1', names: ['Home'], followed: 'Cockpit' }]);
    });

    it('files a flagged conversation brought in also on the Panel a reply is categorised with', async () => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', flag: 'flagged', receivedAt: '2026-10-09T09:00:00Z' });
      world.arrives('m-2', { conversation: 'c-1', categories: ['Bills'], receivedAt: '2026-10-09T10:00:00Z' });
      const host = signedInHost({ choice: 'flag' });
      host.panels.add('Bills');

      await world.connector().sync(host);

      expect(host.filed.get('conversation:c-1')?.names).toEqual(['Bills']);
    });

    it('files a followed flagged conversation on the Panel a later reply is categorised with', async () => {
      const world = aMailbox();
      world.arrives('m-1', { conversation: 'c-1', flag: 'flagged', receivedAt: '2026-10-09T09:00:00Z' });
      const first = signedInHost({ choice: 'flag' });
      first.panels.add('Bills');
      await world.connector().sync(first);
      world.arrives('m-2', { conversation: 'c-1', categories: ['Bills'], receivedAt: '2026-10-09T10:00:00Z' });

      const second = first.next();
      await world.connector().sync(second);

      expect(second.namesReported).toEqual([{ sourceId: 'conversation:c-1', names: ['Bills'] }]);
    });

    it('still drops a name taken off a flagged message where Microsoft refuses the category list', async () => {
      const world = aMailbox();
      world.categoryListRefused = true;
      world.arrives('m-1', { conversation: 'c-1', flag: 'flagged', categories: ['Bills'] });
      const first = signedInHost({ choice: 'flag' });
      first.panels.add('Bills');
      await world.connector().sync(first);
      world.removeCategory('m-1', 'Bills');

      const second = first.next();
      await world.connector().sync(second);

      expect(second.namesReported).toEqual([{ sourceId: 'conversation:c-1', names: [] }]);
    });

    it('reads no category of a conversation no Item follows, however it is categorised', async () => {
      const world = aMailbox();
      world.arrives('m-9', { conversation: 'c-9', categories: ['Bills'] });
      world.arrives('m-1', { conversation: 'c-1', flag: 'flagged' });
      const host = signedInHost({ choice: 'flag' });
      host.panels.add('Bills');

      await world.connector().sync(host);

      expect(host.filed.get('conversation:c-1')?.names).toEqual([]);
      expect(host.filed.has('conversation:c-9')).toBe(false);
    });

    it('files by name whatever the old tick box says: the connector declares it', () => {
      expect(new GraphWorld().connector().manifest.names).toMatchObject({ filesAlways: true });
    });

    it('says its two modes for Connect to draw as cards, each one of its options (issue 2211)', () => {
      const { choice } = new GraphWorld().connector().manifest;
      expect(choice?.modes).toMatchObject({
        mark: { value: 'flag', title: 'Mail you flag', drawn: 'flag' },
        name: { value: 'category', title: "Mail you categorise with a panel's name", drawn: 'tag' },
      });
      const values = choice!.options.map((option) => option.value);
      expect(values).toEqual(expect.arrayContaining([choice!.modes!.mark.value, choice!.modes!.name.value]));
    });
  });

  describe('a run lists at most its budget and says there is more', () => {
    it('answers more to do, closes nothing and prunes nothing, and still brings in a new mark, among 5,000 carrying a watched category', async () => {
      const world = aMailbox();
      const old = many(5000, 'old');
      for (const id of old) world.arrives(id, { categories: ['Cockpit'] });
      world.arrives('fresh', { categories: ['Cockpit'] });
      const host = following();
      host.state = { choice: 'category', baselined: true, seen: [], read: old, watched: ['cockpit'] };

      const answer = await world.connector({ callsPerRun: 45 }).sync(host);

      expect(answer).toEqual({ moreToDo: true });
      expect(host.listings).toEqual([]);
      expect([...host.filed.keys()]).toEqual(['conversation:conversation-of-fresh']);
      expect((host.state as { read: string[] }).read).toHaveLength(5001);
      expect(world.listPages()).toBeLessThanOrEqual(45 - CALLS_LEFT_FOR_ARRIVALS);
    });
  });
});
