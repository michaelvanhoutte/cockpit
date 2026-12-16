import { describe, expect, it } from 'vitest';
import type { MirroredOpenStates } from '@cockpit/connector-sdk';
import type { GmailState } from '../../src/sync.js';
import { GmailWorld, signedInHost } from './gmail-world.js';
import type { FakeHost } from './fake-host.js';

/**
 * L1, against a fake host and Gmail faked at the network: a Gmail connection
 * following labels brings in a conversation that gains `Cockpit` or a label
 * naming a Panel of its Workspace, from then on, onto that Panel; Done takes
 * the labels off and a reopen puts them back ("Connecting mail: a Gmail
 * connection following labels brings in labels that name a Panel", issue
 * 2209). Which names name a Panel is the host's, proved against the real
 * store in pulled-names.test.ts; here the fake host answers from the Panels a
 * case gives it.
 */

function answered(answer: MirroredOpenStates): { confirmed: string[]; gaveUp: string[] } {
  if (Array.isArray(answer)) return { confirmed: answer, gaveUp: [] };
  return { confirmed: answer.confirmed ?? [], gaveUp: answer.gaveUp ?? [] };
}

/** A connection that has made its first check, so what happens next is from now on. */
async function connected(world: GmailWorld, panels: readonly string[] = []): Promise<FakeHost> {
  const host = signedInHost();
  for (const panel of panels) host.panels.add(panel);
  await world.connector().sync(host);
  return host.next();
}

describe('Connector management', () => {
  describe('Gmail says its two modes for Connect to draw as cards, and where its labels are set (issue 2211)', () => {
    it('names the star first and the label, each one of its options, with the help line under its labels', () => {
      const { choice, names } = new GmailWorld().connector().manifest;

      expect(choice?.modes).toMatchObject({
        mark: { value: 'star', title: 'Mail you star', drawn: 'star' },
        name: { value: 'label', title: "Mail you label with a panel's name", drawn: 'chip' },
      });
      const values = choice!.options.map((option) => option.value);
      expect(values).toEqual(expect.arrayContaining([choice!.modes!.mark.value, choice!.modes!.name.value]));
      expect(names?.help).toBe("Label it in Gmail itself; Outlook can't label Gmail mail.");
    });
  });

  describe('a Gmail connection following labels brings in a conversation labelled with a Panel’s name, from now on, onto that Panel', () => {
    it.each([
      { situation: 'Bills added after connecting, with a Bills Panel: an Item carrying Bills', label: 'Bills', panels: ['Bills'], brings: ['Bills'] },
      { situation: 'Cockpit added: an Item, carrying no name', label: 'Cockpit', panels: ['Bills'], brings: [] },
      { situation: 'Holiday added, with no such Panel: nothing', label: 'Holiday', panels: ['Bills'], brings: null },
      { situation: 'Bills added, with no Panel at all: nothing', label: 'Bills', panels: [], brings: null },
    ])('$situation', async ({ label, panels, brings }) => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      const host = await connected(world, panels);

      world.label('t-1', label);
      await world.connector().sync(host);

      expect(host.filed.has('t-1')).toBe(brings !== null);
      expect(host.filed.get('t-1')?.names).toEqual(brings ?? undefined);
    });

    it('brings in nothing for a label already on mail when the connection was made', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      world.label('t-1', 'Bills');
      const host = signedInHost();
      host.panels.add('Bills');

      await world.connector().sync(host);

      expect(host.filed.size).toBe(0);
    });

    it('brings in nothing for a label added before its Panel was made', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      const first = await connected(world);
      world.label('t-1', 'Bills');
      await world.connector().sync(first);

      const second = first.next();
      second.panels.add('Bills');
      await world.connector().sync(second);

      expect(second.filed.size).toBe(0);
    });

    it('brings in a label added after its Panel was made', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      const first = await connected(world);
      first.panels.add('Bills');
      await world.connector().sync(first);

      world.label('t-1', 'Bills');
      const second = first.next();
      await world.connector().sync(second);

      expect([...second.filed.keys()]).toEqual(['t-1']);
    });

    it('brings in one Item for a conversation labelled with two Panels’ names', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      const host = await connected(world, ['Bills', 'Home']);

      world.label('t-1', 'Bills');
      world.label('t-1', 'Home');
      await world.connector().sync(host);

      expect([...host.filed.keys()]).toEqual(['t-1']);
      expect(host.filed.get('t-1')?.names).toEqual(['Bills', 'Home']);
    });

    it('sees every label of a history longer than one page, each once', async () => {
      const world = new GmailWorld();
      world.historyPageSize = 1;
      for (const id of ['t-1', 't-2', 't-3']) world.arrives(id, `Mail ${id}`, undefined, []);
      const host = await connected(world, ['Bills', 'Home']);

      for (const id of ['t-1', 't-2', 't-3']) world.label(id, 'Bills');
      world.label('t-1', 'Home');
      await world.connector().sync(host);

      expect([...host.filed.keys()].sort()).toEqual(['t-1', 't-2', 't-3']);
      expect(host.filed.get('t-1')?.names).toEqual(['Bills', 'Home']);
      // One Item each: a conversation named on two pages is read on both, and the host knows it the second time.
      expect(host.emitted.map((one) => one.sourceId).sort()).toEqual(['t-1', 't-1', 't-2', 't-3']);
    });

    it('brings in nothing for the gap when Gmail has forgotten the history, and keeps a new position', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      const host = await connected(world, ['Bills']);
      const before = (host.state as GmailState).historyId;

      world.label('t-1', 'Bills');
      world.forgetHistory();
      await world.connector().sync(host);

      expect(host.filed.size).toBe(0);
      expect((host.state as GmailState).historyId).not.toBe(before);
      expect((host.state as GmailState).historyId).not.toBeNull();
    });

    it('asks the host once a run, for every label name but Cockpit, and watches no other', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      world.hasUserLabel('Bills');
      world.hasUserLabel('Holiday');
      const host = await connected(world, ['Bills']);
      const asks = host.namesAsked.length;

      world.label('t-1', 'Holiday');
      world.label('t-1', 'Bills');
      await world.connector().sync(host);

      expect(host.namesAsked.length).toBe(asks + 1);
      expect([...host.namesAsked.at(-1)!].sort()).toEqual(['Bills', 'Holiday']);
    });

    it.each([
      { situation: 'the first check', checkedBefore: false },
      { situation: 'a later check', checkedBefore: true },
    ])('brings in a conversation given a label made in Gmail while $situation was running', async ({ checkedBefore }) => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      let host = signedInHost();
      host.panels.add('Bills');
      if (checkedBefore) {
        await world.connector().sync(host);
        host = host.next();
      }
      world.beforeHistoryIsRead = () => world.label('t-1', 'Bills');

      await world.connector().sync(host);

      expect([...host.filed.keys()]).toEqual(['t-1']);
      expect(host.filed.get('t-1')?.names).toEqual(['Bills']);
    });

    it('asks Gmail for its labels once more, and no more than that, for a label deleted since it was put on', async () => {
      const world = new GmailWorld();
      world.historyPageSize = 1;
      for (const id of ['t-1', 't-2', 't-3']) world.arrives(id, `Mail ${id}`, undefined, []);
      const host = await connected(world, ['Bills']);
      for (const id of ['t-1', 't-2', 't-3']) world.label(id, 'Holiday');
      world.deletesLabel('Holiday');
      const before = world.requests.length;

      await world.connector().sync(host);

      expect(world.requests.slice(before).filter((one) => one.endsWith('/labels'))).toHaveLength(2);
      expect(host.filed.size).toBe(0);
    });

    it('closes an Item at the next check once every label that brought it in is taken off in Gmail', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      const host = await connected(world, ['Bills', 'Home']);
      world.label('t-1', 'Bills');
      world.label('t-1', 'Home');
      await world.connector().sync(host);

      const afterOne = host.next();
      world.unlabel('t-1', 'Bills');
      await world.connector().sync(afterOne);
      expect(afterOne.saidOf('t-1')).not.toContain('resolved');

      const afterBoth = afterOne.next();
      world.unlabel('t-1', 'Home');
      await world.connector().sync(afterBoth);
      expect(afterBoth.saidOf('t-1')).toContain('resolved');
    });

    it('brings in a conversation moved from one Panel’s label to another’s within one page', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      world.label('t-1', 'Home');
      const host = await connected(world, ['Bills', 'Home']);

      world.label('t-1', 'Bills');
      world.unlabel('t-1', 'Home');
      await world.connector().sync(host);

      expect([...host.filed.keys()]).toEqual(['t-1']);
      expect(host.filed.get('t-1')?.names).toEqual(['Bills']);
    });

    it('finishes the front of a listing over many labels across runs, rather than starting it over', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      const labels = Array.from({ length: 45 }, (_, index) => `Panel ${index}`);
      const host = signedInHost();
      for (const label of labels) {
        world.hasUserLabel(label);
        host.panels.add(label);
      }

      let last = host;
      for (let run = 0; run < 6 && !last.listings.length; run++) {
        await world.connector().sync(last);
        if (!last.listings.length) last = last.next();
      }

      expect(last.listings.length).toBe(1);
    });

    it('works for a mailbox with no label called Cockpit, as long as a label names a Panel', async () => {
      const world = new GmailWorld();
      world.hasLabel = false;
      world.arrives('t-1', 'Invoice March', undefined, []);
      world.hasUserLabel('Bills');
      const host = await connected(world, ['Bills']);

      world.label('t-1', 'Bills');
      await world.connector().sync(host);

      expect([...host.filed.keys()]).toEqual(['t-1']);
    });
  });

  describe('a connection saved under the version before keeps what it had and brings in nothing old', () => {
    const olderState = (state: unknown, change: Partial<GmailState> | Record<string, unknown>) => ({
      ...(state as Record<string, unknown>),
      version: 3,
      ...change,
    });

    it('a finished listing with a history place saved: reads the place again, closes nothing and brings in no old Panel mail', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March');
      world.arrives('t-2', 'Old bill', undefined, []);
      world.label('t-2', 'Bills');
      const first = signedInHost();
      first.panels.add('Bills');
      await world.connector().sync(first);
      expect(first.filed.has('t-1')).toBe(true);
      expect(first.filed.has('t-2')).toBe(false);

      const next = first.next();
      next.state = olderState(first.state, { history: { pageToken: 'a-token-of-the-filtered-query', done: 1 } });
      await world.connector().sync(next);

      expect(next.filed.has('t-2')).toBe(false);
      expect(next.saidOf('t-1')).not.toContain('resolved');
      expect(next.listings).toEqual([]);
      expect((next.state as GmailState).version).toBe(4);
    });

    it('a first listing that never finished: carries on, brings in what Cockpit labels, and no old Panel mail', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March');
      world.arrives('t-2', 'Old bill', undefined, []);
      world.label('t-2', 'Bills');
      const first = signedInHost();
      first.panels.add('Bills');
      // The position was saved before the listing finished, after all the mail here.
      await world.connector().sync(first);
      const position = (first.state as GmailState).historyId;
      const old = signedInHost();
      old.panels.add('Bills');
      old.state = {
        version: 3,
        choice: 'label',
        address: null,
        historyId: position,
        history: { pageToken: null, done: 0, turns: [], read: [] },
        listing: { pageToken: null, done: 0, seen: [], listed: false },
      };
      await world.connector().sync(old);

      expect([...old.filed.keys()]).toEqual(['t-1']);
      expect(old.listings.length).toBe(1);
      expect(old.listings[0]!.sourceIds).toContain('t-2');
    });
  });

  describe('a mailbox that loses its Cockpit label closes nothing at a listing', () => {
    it('reports no complete listing while the label is missing', async () => {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March');
      world.hasUserLabel('Bills');
      const first = signedInHost();
      first.panels.add('Bills');
      await world.connector().sync(first);
      world.hasLabel = false;
      world.forgetHistory();

      const next = first.next();
      await world.connector().sync(next);

      expect(next.listings).toEqual([]);
    });
  });

  describe('Done takes the labels that brought a Gmail conversation in off it, and a reopen puts them back', () => {
    async function broughtIn(labels: readonly string[], panels: readonly string[] = ['Bills', 'Home']) {
      const world = new GmailWorld();
      world.arrives('t-1', 'Invoice March', undefined, []);
      const host = await connected(world, panels);
      for (const label of labels) world.label('t-1', label);
      await world.connector().sync(host);
      expect(host.filed.has('t-1')).toBe(true);
      return { world, host: host.next() };
    }

    const closes = (host: FakeHost, world: GmailWorld) =>
      world.connector().mirrorOpenState!(host, [{ sourceId: 't-1', open: false }]);
    const reopens = (host: FakeHost, world: GmailWorld) =>
      world.connector().mirrorOpenState!(host, [{ sourceId: 't-1', open: true }]);

    it('takes Bills off a Bills Item and keeps every other label, then puts Bills back on a reopen', async () => {
      const { world, host } = await broughtIn(['Bills', 'Holiday']);

      expect(answered(await closes(host, world)).confirmed).toEqual(['t-1']);
      expect(world.labelNamesOf('t-1')).toContain('Holiday');
      expect(world.labelNamesOf('t-1')).toContain('INBOX');
      expect(world.labelNamesOf('t-1')).not.toContain('Bills');

      expect(answered(await reopens(host.next(), world)).confirmed).toEqual(['t-1']);
      expect(world.labelNamesOf('t-1')).toContain('Bills');
    });

    it('takes every watched label off and puts exactly those back', async () => {
      const { world, host } = await broughtIn(['Bills', 'Home', 'Cockpit']);

      await closes(host, world);
      expect(world.labelNamesOf('t-1')).not.toEqual(expect.arrayContaining(['Bills']));
      expect(world.labelNamesOf('t-1')).not.toContain('Home');
      expect(world.labelNamesOf('t-1')).not.toContain('Cockpit');

      await reopens(host.next(), world);
      expect(world.labelNamesOf('t-1')).toEqual(expect.arrayContaining(['Bills', 'Home', 'Cockpit']));
    });

    it('takes Cockpit off a Cockpit Item, and puts it back, as it always did', async () => {
      const { world, host } = await broughtIn(['Cockpit']);

      await closes(host, world);
      expect(world.labelNamesOf('t-1')).not.toContain('Cockpit');

      await reopens(host.next(), world);
      expect(world.labelNamesOf('t-1')).toContain('Cockpit');
    });

    it('puts Cockpit back, and no other label, when nothing was kept of what Done took off', async () => {
      const { world, host } = await broughtIn(['Bills']);
      await closes(host, world);
      const forgotten = host.next();
      forgotten.state = { ...(forgotten.state as GmailState), took: undefined };

      await reopens(forgotten, world);

      expect(world.labelNamesOf('t-1')).toContain('Cockpit');
      expect(world.labelNamesOf('t-1')).not.toContain('Bills');
    });

    it('puts Cockpit back when a label Done took off was deleted since', async () => {
      const { world, host } = await broughtIn(['Bills', 'Cockpit']);
      await closes(host, world);
      world.deleteUserLabel('Bills');

      expect(answered(await reopens(host.next(), world)).confirmed).toEqual(['t-1']);
      expect(world.labelNamesOf('t-1')).toContain('Cockpit');
    });

    it('closes the Item at the next check once Done has taken its labels off, without reopening it', async () => {
      const { world, host } = await broughtIn(['Bills']);
      await closes(host, world);

      const next = host.next();
      await world.connector().sync(next);

      expect(next.saidOf('t-1')).toEqual(['resolved']);
    });

    it('gives up on a change Gmail refuses for good', async () => {
      const { world, host } = await broughtIn(['Bills']);
      world.modifyStatus = () => 400;

      const answer = answered(await closes(host, world));

      expect(answer).toEqual({ confirmed: [], gaveUp: ['t-1'] });
    });

    it('does not read the conversation first where Cockpit is all that is watched', async () => {
      const { world, host } = await broughtIn(['Cockpit'], []);
      world.forget();

      await closes(host, world);

      expect(world.requests.filter((one) => one.startsWith('POST')).length).toBe(1);
      expect(world.threadReads()).toEqual([]);
    });
  });
});
