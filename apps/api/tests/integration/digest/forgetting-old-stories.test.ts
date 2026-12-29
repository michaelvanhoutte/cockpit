import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env, runDurableObjectAlarm } from 'cloudflare:test';
import { fixedLineKindId } from '@cockpit/shared/board';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, asUser, inTheStore, seedRegister, startFromEmpty, storeNamed } from '../seed.js';
import { gmailAnswersAgain, issuerIsForgotten, issuerIsReachable } from '../issuer.js';
import { holdTheQueue, mailboxHolds, nextId, post, releaseTheQueue, deliversEverything } from './digest-world.js';
import { dismissedTitles, digestHolds, held, itemNamed, madeAt, newsletter, noonDaysAgo, startsByHand, storiesNamed } from './stories-world.js';

/**
 * Integration level: what the morning does to the stories left where the digest put them, through the real Worker, the real store and a
 * made-up Gmail ("Reading digest: unread stories pile up and disturb filing suggestions…", issue 2448). A story is made older by writing
 * the day it was made, so the days are counted from the real clock's today on the UTC calendar. Which days make five in another zone is
 * `calendarDaysBetween`'s unit test; here the zone is only shown to be the digest's.
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  holdTheQueue();
  await issuerIsReachable();
});

afterEach(() => {
  releaseTheQueue();
  issuerIsForgotten();
  gmailAnswersAgain();
});

/** A Panel of items, and a whiteboard, on the Dashboard: where a story may be moved to. */
async function somewhereElse(): Promise<{ keep: string; board: string }> {
  const keep = nextId();
  const board = nextId();
  expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: keep, name: 'Keep', kind: 'items' })).status).toBe(200);
  expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: board, name: 'Plan', kind: 'whiteboard' })).status).toBe(200);
  return { keep, board };
}

const note = async (message: string): Promise<string> => {
  const itemId = nextId();
  expect((await post('capture_item', { itemId, message })).status).toBe(200);
  return itemId;
};

/** A story put back on the Panel the digest used, at the top. */
async function movedBackTo(panelId: string, itemId: string): Promise<void> {
  const there = await inTheStore((sql) => [...sql.exec<{ item_id: string }>('SELECT item_id FROM panel_items WHERE panel_id = ? ORDER BY position', panelId)].map((row) => row.item_id));
  expect((await post('move_item_to_panel', { itemId, panelId, order: [itemId, ...there.filter((id) => id !== itemId)] })).status).toBe(200);
}

describe('Reading digest', () => {
  describe('A story nobody touched goes after 5 days, and any other stays', () => {
    it('goes on the fifth calendar day, not the fourth, and on the morning after where the fifth was missed', async () => {
      await digestHolds(storiesNamed('Made 4 days ago', 'Made 5 days ago', 'Made 6 days ago', 'Made today'));
      for (const [title, days] of [['Made 4 days ago', 4], ['Made 5 days ago', 5], ['Made 6 days ago', 6]] as const) await madeAt((await itemNamed(title)).id, noonDaysAgo(days));

      await startsByHand();

      expect(await dismissedTitles()).toEqual(['Made 5 days ago', 'Made 6 days ago']);
    });

    it('goes after an up undone, a like taken off, a down undone, and a later newsletter that repeated it, since none changes the Item', async () => {
      await digestHolds(storiesNamed('Thumbed up', 'Thumbed and taken back', 'Thumbed down and undone', 'Repeated'));
      const [up, back, undone, repeated] = [await itemNamed('Thumbed up'), await itemNamed('Thumbed and taken back'), await itemNamed('Thumbed down and undone'), await itemNamed('Repeated')];
      const rate = (itemId: string, rating: 'up' | 'down' | null, more: Record<string, unknown> = {}) => post('rate_story', { itemId, rating, ...more });
      // Undone, the thumb as it was and the Item open; the second one then has its like taken off.
      await rate(up.id, 'up');
      await rate(up.id, 'up', { reopens: true });
      await rate(back.id, 'up');
      await rate(back.id, 'up', { reopens: true });
      await rate(back.id, null);
      await rate(undone.id, 'down');
      await rate(undone.id, null, { bringsBack: true });
      // A second newsletter with the same subject repeats the story: it is added to it, and the Item is not written.
      mailboxHolds([newsletter('n9', 'Another <o@o.example>', 1, 'Repeated')]);
      await inTheStore((sql) => sql.exec('UPDATE digest_mailboxes SET looked_until = ?', new Date(Date.now() - 2 * 86_400_000).toISOString())); // clock-ok: where the look starts
      await startsByHand();
      await deliversEverything();
      for (const one of [up, back, undone, repeated]) await madeAt(one.id, noonDaysAgo(5));

      await startsByHand();

      expect(await dismissedTitles()).toEqual(['Repeated', 'Thumbed and taken back', 'Thumbed down and undone', 'Thumbed up']);
      // It taught nothing and kept no thumb of its own.
      expect((await held()).find((one) => one.title === 'Repeated')).toMatchObject({ rating: null });
    });

    it('stays when you changed it in any way, and goes when you did none of them', async () => {
      await digestHolds(storiesNamed('Nobody touched it', 'Renamed', 'Described', 'Given a category', 'Given a note', 'Given a due date', 'Given a priority', 'Given a file', 'Given a child', 'Given a link', 'Given a Claude run'));
      const id = async (title: string) => (await itemNamed(title)).id;
      expect((await post('set_title', { itemId: await id('Renamed'), title: 'Renamed by me' })).status).toBe(200);
      expect((await post('set_description', { itemId: await id('Described'), description: 'My words' })).status).toBe(200);
      expect((await post('set_item_category', { itemId: await id('Given a category'), category: 'Mine' })).status).toBe(200);
      expect((await post('append_to_item', { itemId: await id('Given a note'), additionId: nextId(), message: 'A note' })).status).toBe(200);
      expect((await post('set_due_date', { itemId: await id('Given a due date'), dueDate: '2030-01-01' })).status).toBe(200);
      expect((await post('set_priority', { itemId: await id('Given a priority'), priority: 'high' })).status).toBe(200);
      // What the Item keeps beside its own words: none of these is a write to the Item itself.
      const withFile = await id('Given a file');
      await inTheStore((sql) =>
        sql.exec(
          `INSERT INTO attachments (id, tenant_id, item_id, r2_key, filename, size, content_type, created_at) VALUES (?, ?, ?, ?, 'a.png', 3, 'image/png', ?)`,
          nextId(),
          ACCOUNT_NAME,
          withFile,
          `${ACCOUNT_NAME}/${withFile}/a`,
          noonDaysAgo(1),
        ),
      );
      expect((await post('add_children', { parentId: await id('Given a child'), childIds: [await note('A child')] })).status).toBe(200);
      const target = await note('Something it links to');
      expect((await post('link_items', { linkId: nextId(), fromItemId: await id('Given a link'), toItemId: target, kindId: fixedLineKindId(WORKSPACE_ID, 'related') })).status).toBe(200);
      const withRun = await id('Given a Claude run');
      await inTheStore((sql) =>
        sql.exec(
          `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at, destination, stage) VALUES (?, ?, ?, ?, '', 'working', ?, 'code', 'on_it')`,
          nextId(),
          ACCOUNT_NAME,
          WORKSPACE_ID,
          withRun,
          noonDaysAgo(1),
        ),
      );
      for (const one of await held()) await madeAt(one.id, noonDaysAgo(6));

      await startsByHand();

      expect(await dismissedTitles()).toEqual(['Nobody touched it']);
    });

    it('stays when moved to another Panel, a whiteboard or inside an Item, when also on a second Panel and when taken to the Inbox, and goes when moved and moved back', async () => {
      const { panelId } = await digestHolds(storiesNamed('Control', 'To a Panel', 'To a whiteboard', 'Inside an Item', 'Also on a second Panel', 'To the Inbox', 'Moved and back'));
      const { keep, board } = await somewhereElse();
      const id = async (title: string) => (await itemNamed(title)).id;
      expect((await post('move_item_to_panel', { itemId: await id('To a Panel'), panelId: keep, order: [await id('To a Panel')] })).status).toBe(200);
      expect((await post('place_card', { cardId: nextId(), panelId: board, itemId: await id('To a whiteboard'), boxId: null, x: 0, y: 0 })).status).toBe(200);
      expect((await post('add_children', { parentId: await note('A parent'), childIds: [await id('Inside an Item')] })).status).toBe(200);
      const onKeep = await inTheStore((sql) => [...sql.exec<{ item_id: string }>('SELECT item_id FROM panel_items WHERE panel_id = ? ORDER BY position', keep)].map((row) => row.item_id));
      expect((await post('add_item_to_panel', { itemId: await id('Also on a second Panel'), panelId: keep, order: [...onKeep, await id('Also on a second Panel')] })).status).toBe(200);
      expect((await post('move_item_to_panel', { itemId: await id('To the Inbox'), panelId: null, order: [] })).status).toBe(200);
      const onKeepNow = await inTheStore((sql) => [...sql.exec<{ item_id: string }>('SELECT item_id FROM panel_items WHERE panel_id = ? ORDER BY position', keep)].map((row) => row.item_id));
      expect((await post('move_item_to_panel', { itemId: await id('Moved and back'), panelId: keep, order: [await id('Moved and back'), ...onKeepNow] })).status).toBe(200);
      await movedBackTo(panelId, await id('Moved and back'));
      for (const one of await held()) await madeAt(one.id, noonDaysAgo(6));

      await startsByHand();

      expect(await dismissedTitles()).toEqual(['Control', 'Moved and back']);
    });

    it('leaves a finished story and an ordinary Item on the Panel alone, and goes from the Panel the digest used before', async () => {
      const { panelId } = await digestHolds(storiesNamed('Finished already', 'Left on the old Panel'));
      const { keep } = await somewhereElse();
      const ordinary = await note('An ordinary Item of mine');
      expect((await post('move_item_to_panel', { itemId: ordinary, panelId, order: [ordinary, ...(await held()).map((one) => one.id)] })).status).toBe(200);
      expect((await post('set_done', { itemId: (await itemNamed('Finished already')).id, done: true })).status).toBe(200);
      // The digest moves to another Panel; the story on the old one keeps its 5 days there.
      expect((await post('set_digest_settings', { panel: { kind: 'existing', panelId: keep } })).status).toBe(200);
      for (const one of await held()) await madeAt(one.id, noonDaysAgo(6));
      await inTheStore((sql) => sql.exec('UPDATE items SET created_at = ? WHERE id = ?', noonDaysAgo(6), ordinary));

      await startsByHand();

      expect(await dismissedTitles()).toEqual(['Left on the old Panel']);
      const ordinaryLeft = await inTheStore((sql) => sql.exec<{ deleted_at: string | null }>('SELECT deleted_at FROM items WHERE id = ?', ordinary).one().deleted_at);
      expect(ordinaryLeft).toBeNull();
    });

    it('goes as Cockpit’s own change, teaching nothing, is gone from the Workspace, and can be brought back and then stays', async () => {
      await digestHolds(storiesNamed('Old story'));
      const old = await itemNamed('Old story');
      await madeAt(old.id, noonDaysAgo(5));

      await startsByHand();

      expect((await itemNamed('Old story')).dismissed).toBe(true);
      const snapshot = (await (await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as { items: { id: string }[] };
      expect(snapshot.items.some((one) => one.id === old.id)).toBe(false);
      const logged = await inTheStore((sql) => [...sql.exec<{ name: string; payload: string }>("SELECT name, payload FROM commands WHERE name IN ('set_dismissed', 'digest_run') AND payload LIKE '%dismissed%'")]);
      expect(logged.length).toBeGreaterThan(0);
      expect(logged.every((one) => !one.payload.includes('Old story'))).toBe(true);
      expect((await itemNamed('Old story')).rating).toBeNull();

      // Brought back, it has been written since the digest left it, so the next morning leaves it.
      expect((await post('set_dismissed', { itemId: old.id, dismissed: false })).status).toBe(200);
      await startsByHand();
      expect((await itemNamed('Old story')).dismissed).toBe(false);
    });

    it('is the same morning twice: the second dismisses nothing and writes nothing', async () => {
      await digestHolds(storiesNamed('Old story', 'Other old story'));
      for (const one of await held()) await madeAt(one.id, noonDaysAgo(5));
      await startsByHand();
      const once = await inTheStore((sql) => [...sql.exec<{ name: string }>("SELECT name FROM commands WHERE name = 'set_dismissed'")].length);

      await startsByHand();

      expect(once).toBe(2);
      expect(await inTheStore((sql) => [...sql.exec<{ name: string }>("SELECT name FROM commands WHERE name = 'set_dismissed'")].length)).toBe(2);
    });

    it('also goes on a morning with no mail at all', async () => {
      await digestHolds(storiesNamed('Old story'));
      await madeAt((await itemNamed('Old story')).id, noonDaysAgo(5));
      mailboxHolds([]);

      await startsByHand();

      expect(await dismissedTitles()).toEqual(['Old story']);
    });

    it('does not go while the digest is off, and goes on the morning it is turned on again', async () => {
      const { panelId } = await digestHolds(storiesNamed('Old story'));
      await madeAt((await itemNamed('Old story')).id, noonDaysAgo(5));

      expect((await post('turn_off_digest', {})).status).toBe(200);
      await startsByHand();
      expect(await dismissedTitles()).toEqual([]);

      // Turning on makes its first digest, which the timer starts: a morning like any other.
      expect((await post('turn_on_digest', { wants: 'agents', most: 10, outside: 0, categories: [], timeZone: 'UTC', panel: { kind: 'existing', panelId } })).status).toBe(200);
      await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));
      expect(await dismissedTitles()).toEqual(['Old story']);
    });

    it('does not go while the digest is paused for want of its Panel', async () => {
      const { panelId } = await digestHolds(storiesNamed('Old story'));
      await madeAt((await itemNamed('Old story')).id, noonDaysAgo(5));
      expect((await post('delete_panel', { panelId })).status).toBe(200);

      await startsByHand();

      expect(await dismissedTitles()).toEqual([]);
    });

    it('counts the days where the digest is, not where the server is', async () => {
      // A zone 12 hours ahead of UTC with no clock changes: its day starts at 12:00 UTC the day before.
      await digestHolds(storiesNamed('Made at 23:30 there', 'Made at 00:30 the day after'), { timeZone: 'Etc/GMT-12' });
      const now = Date.now(); // clock-ok: the zone's today is read off the real clock
      const localToday = Math.floor((now + 12 * 3_600_000) / 86_400_000);
      const localMidnight = (day: number) => new Date(day * 86_400_000 - 12 * 3_600_000);
      // 23:30 on the local day 5 days back, and 00:30 on the day after it.
      await madeAt((await itemNamed('Made at 23:30 there')).id, new Date(localMidnight(localToday - 4).getTime() - 30 * 60_000).toISOString());
      await madeAt((await itemNamed('Made at 00:30 the day after')).id, new Date(localMidnight(localToday - 4).getTime() + 30 * 60_000).toISOString());

      await startsByHand();

      expect(await dismissedTitles()).toEqual(['Made at 23:30 there']);
    });

    it('keeps a story held from before the digest recorded what it left, since nothing says it is untouched', async () => {
      await digestHolds(storiesNamed('Held from before'));
      const one = await itemNamed('Held from before');
      await inTheStore((sql) => sql.exec('UPDATE digest_stories SET left_at = NULL WHERE item_id = ?', one.id));
      await inTheStore((sql) => sql.exec('UPDATE items SET created_at = ?, updated_at = ? WHERE id = ?', noonDaysAgo(9), noonDaysAgo(9), one.id));

      await startsByHand();

      expect(await dismissedTitles()).toEqual([]);
    });
  });
});
