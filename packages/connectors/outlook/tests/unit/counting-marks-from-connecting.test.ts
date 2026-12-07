import { describe, expect, it } from 'vitest';
import { GraphWorld, itemOf, signedInHost } from './outlook-world.js';

/**
 * L2, the connector against the fake host and Graph faked at the network: a flag
 * or category counts from connecting, as Gmail's star does ("Connecting mail:
 * Outlook brings in every old flag on connecting", issue 2208). The first
 * complete listing is recorded as seen and brings nothing in.
 */

const many = (count: number, prefix = 'm') => Array.from({ length: count }, (_, at) => `${prefix}-${at + 1}`);

describe('Capture', () => {
  describe('a new connection brings in only the marks made after its first complete listing', () => {
    it('brings in nothing of 300 flagged messages when connected, and records them as seen', async () => {
      const world = new GraphWorld();
      for (const id of many(300)) world.arrives(id, { flag: 'flagged' });
      const host = signedInHost({ baselined: false });

      await world.connector().sync(host);

      expect(host.filed.size).toBe(0);
      expect(world.readsInFull()).toEqual([]);
      expect(host.listings).toHaveLength(1);
      expect(host.listings[0]!.sourceIds).toHaveLength(300);
      expect(host.state).toMatchObject({ choice: 'flag', baselined: true });
    });

    it('brings in one message flagged after the first complete listing, and only that one', async () => {
      const world = new GraphWorld();
      for (const id of many(5)) world.arrives(id, { flag: 'flagged' });
      world.arrives('new');
      const first = signedInHost({ baselined: false });
      await world.connector().sync(first);
      world.forget();
      world.flag('new');

      const second = first.next();
      await world.connector().sync(second);

      expect([...second.filed.keys()]).toEqual([itemOf('new')]);
    });

    it('brings in a message flagged, unflagged and flagged again later, when it is flagged again', async () => {
      const world = new GraphWorld();
      world.arrives('m-1', { flag: 'flagged' });
      const first = signedInHost({ baselined: false });
      await world.connector().sync(first);
      world.unflag('m-1');
      const unflagged = first.next();
      await world.connector().sync(unflagged);
      expect(unflagged.filed.size).toBe(0);
      world.flag('m-1');

      const again = unflagged.next();
      await world.connector().sync(again);

      expect([...again.filed.keys()]).toEqual([itemOf('m-1')]);
    });

    it('does not let the due day of a flag made before connecting date a conversation flagged again after', async () => {
      const world = new GraphWorld();
      world.arrives('old', { flag: 'flagged', conversation: 'c-1', flagDue: { dateTime: '2026-01-05T00:00:00.0000000', timeZone: 'UTC' } });
      world.arrives('new', { conversation: 'c-1' });
      const first = signedInHost({ baselined: false });
      await world.connector().sync(first);
      world.forget();
      world.flag('new');

      const second = first.next();
      await world.connector().sync(second);

      expect(second.filed.get('conversation:c-1')?.dueDay).toBeUndefined();
    });

    it('brings in nothing of 20 messages categorised Cockpit when connected, then one categorised after', async () => {
      const world = new GraphWorld();
      for (const id of many(20)) world.arrives(id, { categories: ['Cockpit'] });
      world.arrives('new');
      const first = signedInHost({ choice: 'category', baselined: false });
      await world.connector().sync(first);
      expect(first.filed.size).toBe(0);
      world.categorise('new', 'Cockpit');

      const second = first.next();
      await world.connector().sync(second);

      expect([...second.filed.keys()]).toEqual([itemOf('new')]);
    });

    it('brings in nothing of the 10 messages flagged when a connection is switched from the category to the flag', async () => {
      const world = new GraphWorld();
      for (const id of many(10)) world.arrives(id, { flag: 'flagged' });
      const following = signedInHost({ choice: 'category' });
      await world.connector().sync(following);
      world.forget();

      const switched = following.next();
      switched.choice = 'flag';
      await world.connector().sync(switched);

      expect(switched.filed.size).toBe(0);
      expect(switched.state).toMatchObject({ choice: 'flag', baselined: true });
    });
  });

  describe('a baseline cut short brings nothing in until it completes', () => {
    // A call for Deleted Items, then a page of two a call.
    const cutShort = (): GraphWorld => {
      const world = new GraphWorld();
      world.pageSize = 2;
      for (const id of many(5)) world.arrives(id, { flag: 'flagged' });
      return world;
    };

    it('brings in nothing, asks for another run and keeps no baseline when the budget is spent on the second page', async () => {
      const world = cutShort();
      const host = signedInHost({ baselined: false });

      const answer = await world.connector({ callsPerRun: 3 }).sync(host);

      expect(answer).toEqual({ moreToDo: true });
      expect(host.filed.size).toBe(0);
      expect(host.listings).toEqual([]);
      expect(host.state).toBeNull();
    });

    it('brings in nothing of the old marks when the next run completes the listing, nor of one flagged between the two runs', async () => {
      const world = cutShort();
      world.arrives('between');
      const first = signedInHost({ baselined: false });
      await world.connector({ callsPerRun: 3 }).sync(first);
      world.flag('between');

      const second = first.next();
      await world.connector().sync(second);

      expect(second.filed.size).toBe(0);
      expect(second.state).toMatchObject({ baselined: true });
      expect(second.listings[0]!.sourceIds).toHaveLength(6);

      // And from then on, a mark made counts.
      world.arrives('after', { flag: 'flagged' });
      const third = second.next();
      await world.connector().sync(third);
      expect([...third.filed.keys()]).toEqual([itemOf('after')]);
    });

    it('keeps nothing of a run that throws mid-listing, so the next run starts the baseline again', async () => {
      const world = cutShort();
      world.failures.push({ prefix: 'v1.0/me/messages', status: 403, after: 1 });
      const first = signedInHost({ baselined: false });

      await expect(world.connector().sync(first)).rejects.toThrow();

      expect(first.state).toBeNull();
      expect(first.filed.size).toBe(0);
      world.failures.length = 0;
      const second = first.next();
      await world.connector().sync(second);
      expect(second.filed.size).toBe(0);
      expect(second.state).toMatchObject({ baselined: true });
    });
  });

  describe('a connection with a listing from before keeps working as before', () => {
    it('brings in one new flag when the saved state holds a seen list from before baselines', async () => {
      const world = new GraphWorld();
      world.arrives('m-1', { flag: 'flagged' });
      world.arrives('m-2');
      const host = signedInHost({ baselined: false });
      host.state = { choice: 'flag', seen: ['m-1'] };
      world.flag('m-2');

      await world.connector().sync(host);

      expect([...host.filed.keys()]).toEqual([itemOf('m-2')]);
    });
  });
});
