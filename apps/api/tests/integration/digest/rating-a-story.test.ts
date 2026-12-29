import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { createAccountDb } from '../../../src/accounts/client.js';
import { repeatsOfTheRead, storiesOfTheRead, thumbsOfTheChoice } from '../../../src/accounts/digest-stories.js';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, keepingPanelOne, seedRegister, startFromEmpty, storeNamed } from '../seed.js';
import { gmailAnswersAgain, issuerIsForgotten, issuerIsReachable } from '../issuer.js';
import {
  addsEvery,
  connectGmail,
  daysAgo,
  deliversEverything,
  holdTheQueue,
  looksThroughTheMailbox,
  mailboxHolds,
  nextId,
  post,
  queuedJobs,
  releaseTheQueue,
  type Mail,
} from './digest-world.js';

/**
 * Integration level: a thumb on a story, what the Workspace's read says of a story, and what the next choice is told of the thumbs,
 * through the real Worker, the real store and a made-up Gmail ("Reading digest: a story does not show its article or newsletters and
 * teaches nothing…", issue 2447; "…thumbs up is the only quick way to mark a story read, and it teaches too much", issue 2501). The
 * way the words of the choice are drawn, and the cut at sixty, are unit tests; what is looked at here is what the store says.
 */

const WANTS = 'practical experience with coding agents';

const newsletter = (id: string, from: string, days = 1, subject = `Issue ${id}`): Mail => ({ id, from, at: daysAgo(days), subject, newsletter: true });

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

/** A digest turned on with Panel 1, and its first morning made: one Item for each newsletter's story. */
async function digestHolds(mails: readonly Mail[]): Promise<{ panelId: string }> {
  const panelId = await keepingPanelOne();
  await connectGmail('anna@example.com');
  mailboxHolds(mails);
  await addsEvery(await looksThroughTheMailbox());
  expect((await post('turn_on_digest', { wants: WANTS, most: 10, outside: 2, categories: [], timeZone: 'UTC', panel: { kind: 'existing', panelId } })).status).toBe(200);
  await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));
  expect(queuedJobs().length).toBeGreaterThan(0);
  await deliversEverything();
  return { panelId };
}

interface StoryFact {
  itemId: string;
  title: string;
  rating: string | null;
  ratedAt: string | null;
  leftAt: string | null;
}

/** The Items the digest made, by title, with what the store holds of each and its story. */
const held = () =>
  inTheStore((sql) => {
    const rows = [
      ...sql.exec<{ id: string; title: string; deleted_at: string | null; updated_at: string; rating: string | null; rated_at: string | null; left_at: string | null; placed: string | null }>(
        `SELECT i.id, i.title, i.deleted_at, i.updated_at, s.rating, s.rated_at, s.left_at, s.placed_panel_id AS placed
           FROM items i JOIN digest_stories s ON s.item_id = i.id ORDER BY i.title`,
      ),
    ];
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      dismissed: row.deleted_at !== null,
      updatedAt: row.updated_at,
      rating: row.rating,
      ratedAt: row.rated_at,
      leftAt: row.left_at,
      placed: row.placed,
    }));
  });

const itemNamed = async (title: string) => (await held()).find((one) => one.title === title)!;

/** What an up, a down and their Undos change of an Item. */
const finishing = (itemId: string) =>
  inTheStore((sql) =>
    sql.exec<{ completed_at: string | null; ending_id: string | null; stage_id: string | null; deleted_at: string | null }>('SELECT completed_at, ending_id, stage_id, deleted_at FROM items WHERE id = ?', itemId).one(),
  );

/** A Claude run the Item is on, and when it ended. */
async function runOn(itemId: string) {
  const runId = nextId();
  await inTheStore((sql) =>
    sql.exec(
      `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at, destination, stage)
       VALUES (?, ?, ?, ?, '', 'working', ?, 'code', 'on_it')`,
      runId,
      ACCOUNT_NAME,
      WORKSPACE_ID,
      itemId,
      later(0),
    ),
  );
  const endedAt = () => inTheStore((sql) => sql.exec<{ ended_at: string | null }>('SELECT ended_at FROM agent_runs WHERE id = ?', runId).one().ended_at);
  return { runId, endedAt };
}

/** Seconds after the real clock's now: a person's press made a moment later. */
const later = (seconds: number): string => new Date(new Date().getTime() + seconds * 1000).toISOString(); // clock-ok: the store stamps the Items it makes by the real clock

const rate = (itemId: string, rating: 'up' | 'down' | null, more: Record<string, unknown> = {}) => post('rate_story', { itemId, rating, ...more });

async function snapshot(): Promise<WorkspaceSnapshot & { stories?: { itemId: string; rating: string | null; link: string | null; mails: { name: string; subject: string; receivedAt: string; link: string | null }[] }[]; digestPanelId?: string | null }> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as never;
}

describe('Reading digest', () => {
  describe('Thumbs up likes a story and finishes it, as one change', () => {
    const one = [newsletter('n1', 'A <a@a.example>', 2, 'Story one')];

    it('stores the thumb and marks the Item done with no ending, ending its run, and its Undo gives back the thumb, the stage and the run', async () => {
      const { panelId } = await digestHolds(one);
      const first = await itemNamed('Story one');
      const stageId = nextId();
      expect((await post('set_panel_stages', { panelId, stages: { use: 'own', listId: nextId(), stages: [{ id: stageId, name: 'Reading' }] } })).status).toBe(200);
      expect((await post('set_started', { itemId: first.id, started: true, stageId })).status).toBe(200);
      const run = await runOn(first.id);

      expect((await rate(first.id, 'up', { issuedAt: later(5) })).status).toBe(200);
      expect(await itemNamed('Story one')).toMatchObject({ rating: 'up', dismissed: false });
      expect(await finishing(first.id)).toMatchObject({ completed_at: expect.any(String), ending_id: null });
      expect(await run.endedAt()).not.toBeNull();

      expect((await rate(first.id, null, { issuedAt: later(6), reopens: true, stageId, reopensRunId: run.runId })).status).toBe(200);
      expect((await itemNamed('Story one')).rating).toBeNull();
      expect(await finishing(first.id)).toMatchObject({ completed_at: null, stage_id: stageId });
      expect(await run.endedAt()).toBeNull();
    });

    it.each([
      { situation: 'open', done: false },
      { situation: 'finished already', done: true },
    ])('gives back a thumb down with its Undo and does not dismiss the Item again: a story that was $situation', async ({ done }) => {
      await digestHolds(one);
      const first = await itemNamed('Story one');
      expect((await rate(first.id, 'down', { issuedAt: later(1) })).status).toBe(200);
      expect((await post('set_dismissed', { itemId: first.id, dismissed: false, issuedAt: later(2) })).status).toBe(200);
      if (done) expect((await post('set_done', { itemId: first.id, done: true, issuedAt: later(3) })).status).toBe(200);
      expect((await rate(first.id, 'up', { issuedAt: later(4) })).status).toBe(200);

      expect((await rate(first.id, 'down', { issuedAt: later(5), reopens: !done })).status).toBe(200);

      expect(await itemNamed('Story one')).toMatchObject({ rating: 'down', dismissed: false });
      expect((await finishing(first.id)).completed_at !== null).toBe(done);
    });

    it('is not a change of yours, so the story still goes after its 5 days once undone, and stays where you had changed it before the press', async () => {
      await digestHolds([...one, newsletter('n2', 'B <b@b.example>', 2, 'Story two')]);
      const first = await itemNamed('Story one');
      const second = await itemNamed('Story two');
      expect((await post('set_title', { itemId: second.id, title: 'Mine now', issuedAt: later(1) })).status).toBe(200);

      for (const item of [first, second]) {
        await rate(item.id, 'up', { issuedAt: later(2) });
        await rate(item.id, null, { issuedAt: later(3), reopens: true });
      }

      const untouched = await itemNamed('Story one');
      expect(untouched.leftAt).toBe(untouched.updatedAt);
      const mine = await itemNamed('Mine now');
      expect(mine.updatedAt > mine.leftAt!).toBe(true);
    });

    it('finishes a story on a second Panel and one filed elsewhere', async () => {
      await digestHolds([...one, newsletter('n2', 'B <b@b.example>', 2, 'Story two')]);
      const first = await itemNamed('Story one');
      const second = await itemNamed('Story two');
      const elsewhere = nextId();
      expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: elsewhere, name: 'Keep', kind: 'items' })).status).toBe(200);
      expect((await post('add_item_to_panel', { itemId: first.id, panelId: elsewhere, order: [first.id] })).status).toBe(200);
      expect((await post('move_item_to_panel', { itemId: second.id, panelId: elsewhere, order: [first.id, second.id] })).status).toBe(200);

      await rate(first.id, 'up', { issuedAt: later(5) });
      await rate(second.id, 'up', { issuedAt: later(5) });

      expect((await finishing(first.id)).completed_at).not.toBeNull();
      expect((await finishing(second.id)).completed_at).not.toBeNull();
    });

    it('makes the next Item of a story that repeats', async () => {
      await digestHolds(one);
      const first = await itemNamed('Story one');
      expect((await post('set_repeat', { itemId: first.id, repeat: { frequency: 'weekly', timeZone: 'UTC' } })).status).toBe(200);
      const items = () => inTheStore((sql) => sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM items').one().n);
      const before = await items();

      await rate(first.id, 'up', { issuedAt: later(5) });

      expect(await items()).toBe(before + 1);
    });

    it('keeps when a finished story finished, takes the like off with the lit thumb and leaves it done, and keeps the like of one reopened', async () => {
      await digestHolds(one);
      const first = await itemNamed('Story one');
      expect((await post('set_done', { itemId: first.id, done: true, issuedAt: later(1) })).status).toBe(200);
      const finished = (await finishing(first.id)).completed_at;

      await rate(first.id, 'up', { issuedAt: later(2) });
      expect((await finishing(first.id)).completed_at).toBe(finished);
      await rate(first.id, null, { issuedAt: later(3) });
      expect((await itemNamed('Story one')).rating).toBeNull();
      expect((await finishing(first.id)).completed_at).toBe(finished);

      await rate(first.id, 'up', { issuedAt: later(4) });
      expect((await post('set_done', { itemId: first.id, done: false, issuedAt: later(5) })).status).toBe(200);
      expect(await itemNamed('Story one')).toMatchObject({ rating: 'up' });
      expect((await finishing(first.id)).completed_at).toBeNull();

      // Liked and open, as one liked before this is: the lit thumb takes the like off and leaves it open.
      await rate(first.id, null, { issuedAt: later(6) });
      expect((await itemNamed('Story one')).rating).toBeNull();
      expect((await finishing(first.id)).completed_at).toBeNull();
    });

    it('brings a story dismissed elsewhere back, as done', async () => {
      await digestHolds(one);
      const first = await itemNamed('Story one');
      await rate(first.id, 'down', { issuedAt: later(1) });

      await rate(first.id, 'up', { issuedAt: later(2) });

      expect(await itemNamed('Story one')).toMatchObject({ rating: 'up', dismissed: false });
      expect((await finishing(first.id)).completed_at).not.toBeNull();
    });
  });

  describe('A thumb down dismisses, and the last press holds', () => {
    it('dismisses the Item with a down, and brings it back with the thumb it had when Undo is sent, the one change each way', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const first = await itemNamed('Story one');
      expect((await rate(first.id, 'up', { issuedAt: later(1) })).status).toBe(200);

      expect((await rate(first.id, 'down', { issuedAt: later(2) })).status).toBe(200);
      expect(await itemNamed('Story one')).toMatchObject({ rating: 'down', dismissed: true });
      expect((await snapshot()).items.some((one) => one.id === first.id)).toBe(false);

      // Undo of the down: the thumb there was, and the Item with it, finished as the up left it.
      expect((await rate(first.id, 'up', { issuedAt: later(3), bringsBack: true })).status).toBe(200);
      expect(await itemNamed('Story one')).toMatchObject({ rating: 'up', dismissed: false });
      expect((await snapshot()).items.some((one) => one.id === first.id)).toBe(true);
    });

    it('ends the Claude run the Item is on with a down, and has it back with the Undo that names it', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const first = await itemNamed('Story one');
      const runId = nextId();
      await inTheStore((sql) =>
        sql.exec(
          `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at, destination, stage)
           VALUES (?, ?, ?, ?, '', 'working', ?, 'code', 'on_it')`,
          runId,
          ACCOUNT_NAME,
          WORKSPACE_ID,
          first.id,
          later(0),
        ),
      );
      const endedAt = () => inTheStore((sql) => sql.exec<{ ended_at: string | null }>('SELECT ended_at FROM agent_runs WHERE id = ?', runId).one().ended_at);

      expect((await rate(first.id, 'down', { issuedAt: later(1) })).status).toBe(200);
      expect(await endedAt()).not.toBeNull();

      expect((await rate(first.id, null, { issuedAt: later(2), bringsBack: true, reopensRunId: runId })).status).toBe(200);
      expect(await endedAt()).toBeNull();
    });

    it('takes the thumb off and brings the Item back when Undo of a down on a story with no thumb is sent', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const first = await itemNamed('Story one');

      expect((await rate(first.id, 'down', { issuedAt: later(1) })).status).toBe(200);
      expect((await rate(first.id, null, { issuedAt: later(2), bringsBack: true })).status).toBe(200);

      expect(await itemNamed('Story one')).toMatchObject({ rating: null, dismissed: false });
    });

    it('is the same when a press is sent twice', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const first = await itemNamed('Story one');
      const body = JSON.stringify({ commandId: nextId(), issuedAt: later(1), workspaceId: WORKSPACE_ID, itemId: first.id, rating: 'down' });
      const send = () => asUser('http://cockpit.test/v1/commands/rate_story', { method: 'POST', headers: { 'content-type': 'application/json' }, body });

      expect((await send()).status).toBe(200);
      const once = await itemNamed('Story one');
      expect((await send()).status).toBe(200);

      expect(await itemNamed('Story one')).toEqual(once);
    });

    it.each([
      { situation: 'the up arriving first, the down the later press', order: ['up', 'down'], later: 'down' },
      { situation: 'the down arriving first, the up the later press', order: ['down', 'up'], later: 'up' },
      { situation: 'the up arriving last, the down the later press', order: ['down', 'up'], later: 'down' },
      { situation: 'the down arriving last, the up the later press', order: ['up', 'down'], later: 'up' },
    ] as const)('holds the later press of two tabs in both the thumb and the Item: $situation', async ({ order, later: last }) => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const first = await itemNamed('Story one');

      for (const rating of order) expect((await rate(first.id, rating, { issuedAt: later(rating === last ? 20 : 10) })).status).toBe(200);

      expect(await itemNamed('Story one')).toMatchObject({ rating: last, dismissed: last === 'down' });
      if (last === 'up') expect((await finishing(first.id)).completed_at).not.toBeNull();
    });

    it.each(['up', 'down'] as const)('changes neither the thumb nor the Item when the Item was changed after the %s was made', async (rating) => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const first = await itemNamed('Story one');
      expect((await post('set_title', { itemId: first.id, title: 'Renamed', issuedAt: later(30) })).status).toBe(200);

      expect((await rate(first.id, rating, { issuedAt: later(10) })).status).toBe(200);

      expect(await itemNamed('Renamed')).toMatchObject({ rating: null, dismissed: false });
      expect((await finishing(first.id)).completed_at).toBeNull();
    });

    it('dismisses a finished Item and one moved to another Panel, with the thumb on each', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 3, 'Story one'), newsletter('n2', 'B <b@b.example>', 2, 'Story two')]);
      const one = await itemNamed('Story one');
      const two = await itemNamed('Story two');
      const elsewhere = nextId();
      expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: elsewhere, name: 'Keep', kind: 'items' })).status).toBe(200);
      expect((await post('set_done', { itemId: one.id, done: true })).status).toBe(200);
      expect((await post('move_item_to_panel', { itemId: two.id, panelId: elsewhere, order: [two.id] })).status).toBe(200);

      expect((await rate(one.id, 'down', { issuedAt: later(5) })).status).toBe(200);
      expect((await rate(two.id, 'down', { issuedAt: later(5) })).status).toBe(200);

      expect(await itemNamed('Story one')).toMatchObject({ rating: 'down', dismissed: true });
      expect(await itemNamed('Story two')).toMatchObject({ rating: 'down', dismissed: true });
    });

    it('refuses an Item that is no story, and a story of another Workspace', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const first = await itemNamed('Story one');
      const note = nextId();
      expect((await post('capture_item', { itemId: note, message: 'A note of my own' })).status).toBe(200);
      await alsoWorkspaces();

      expect((await rate(note, 'up')).status).toBe(404);
      expect((await post('rate_story', { itemId: first.id, rating: 'up' }, 'ws-atlas')).status).toBe(404);
      expect(await itemNamed('Story one')).toMatchObject({ rating: null });
    });

    it('counts neither a thumb nor a down with its Undo as a change of yours to the Item, and does count your own', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const first = await itemNamed('Story one');
      // As the digest left it: the story's own left-at is the Item's last-changed time.
      expect(first.leftAt).toBe(first.updatedAt);

      await rate(first.id, 'up', { issuedAt: later(1) });
      await rate(first.id, 'down', { issuedAt: later(2) });
      await rate(first.id, 'up', { issuedAt: later(3), bringsBack: true });
      const after = await itemNamed('Story one');
      expect(after.leftAt).toBe(after.updatedAt);

      expect((await post('set_title', { itemId: first.id, title: 'Mine now', issuedAt: later(10) })).status).toBe(200);
      const edited = await itemNamed('Mine now');
      expect(edited.updatedAt).not.toBe(edited.leftAt);
      // A thumb after your own change moves neither.
      await rate(first.id, 'up', { issuedAt: later(11) });
      await rate(first.id, 'down', { issuedAt: later(12) });
      await rate(first.id, 'up', { issuedAt: later(13), bringsBack: true });
      const last = await itemNamed('Mine now');
      expect(last.leftAt).toBe(edited.leftAt);
    });

    it('is a change only a person sends: no connected app, tool or widget has it, and the log keeps no title', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const first = await itemNamed('Story one');
      await rate(first.id, 'down', { issuedAt: later(1) });

      const logged = await inTheStore((sql) => [...sql.exec<{ name: string; payload: string }>("SELECT name, payload FROM commands WHERE name = 'rate_story'")]);

      expect(logged).toHaveLength(1);
      expect(logged[0]!.payload).not.toContain('Story one');
      expect(logged[0]!.payload).toContain(first.id);
    });
  });

  describe('Only your thumbs reach the next choice', () => {
    /** A second morning started and held at its choice, which then answers what it would be shown. */
    async function theChoiceIsShown(mails: readonly Mail[]) {
      mailboxHolds(mails);
      await inTheStore((sql) => sql.exec('UPDATE digest_mailboxes SET looked_until = ?', daysAgo(2)));
      await storeNamed(ACCOUNT_NAME).startDigestRun(ACCOUNT_NAME, WORKSPACE_ID, 'by-hand');
      await deliversEverything({ holding: ['choose-stories', 'mark-newsletters-read'] });
      const runs = await inTheStore((sql) => [...sql.exec<{ id: string; step: string; ended_at: string | null; failure: string | null }>('SELECT id, step, ended_at, failure FROM digest_runs ORDER BY started_at DESC')]);
      const run = runs.find((one) => one.ended_at === null);
      if (!run) throw new Error(JSON.stringify({ runs, queued: queuedJobs().map((job) => job.kind) }));
      const answer = await storeNamed(ACCOUNT_NAME).digestChoiceAsk(ACCOUNT_NAME, WORKSPACE_ID, run.id);
      expect(answer.status).toBe('ok');
      return answer.status === 'ok' ? answer.value!.taste : null;
    }

    const MAILS = [newsletter('n1', 'A <a@a.example>', 5, 'Story one'), newsletter('n2', 'B <b@b.example>', 4, 'Story two'), newsletter('n3', 'C <c@c.example>', 3, 'Story three')];
    const NEXT = [...MAILS, newsletter('n9', 'A <a@a.example>', 1, 'Story nine')];

    it('says up is liked, one from before this included, and down is disliked', async () => {
      await digestHolds(MAILS);
      await rate((await itemNamed('Story one')).id, 'up', { issuedAt: later(1) });
      await rate((await itemNamed('Story two')).id, 'down', { issuedAt: later(2) });
      // As a like from before this release is held: the thumb, on an Item left open.
      await inTheStore((sql) => sql.exec("UPDATE digest_stories SET rating = 'up', rated_at = ? WHERE title = 'Story three'", daysAgo(1)));

      expect(await theChoiceIsShown(NEXT)).toEqual({ liked: ['Story one', 'Story three'], disliked: ['Story two'] });
    });

    it('says nothing of a story finished, filed, dismissed, or of a thumb taken off or undone', async () => {
      await digestHolds([...MAILS, newsletter('n4', 'D <d@d.example>', 3, 'Story four'), newsletter('n5', 'E <e@e.example>', 3, 'Story five')]);
      const [one, two, three, four, five] = await Promise.all(['one', 'two', 'three', 'four', 'five'].map((n) => itemNamed(`Story ${n}`)));
      const keep = nextId();
      const board = nextId();
      expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: keep, name: 'Keep', kind: 'items' })).status).toBe(200);
      expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: board, name: 'Plan', kind: 'whiteboard' })).status).toBe(200);
      expect((await post('set_done', { itemId: one!.id, done: true })).status).toBe(200);
      expect((await post('move_item_to_panel', { itemId: two!.id, panelId: keep, order: [two!.id] })).status).toBe(200);
      expect((await post('place_card', { cardId: nextId(), panelId: board, itemId: two!.id, boxId: null, x: 0, y: 0 })).status).toBe(200);
      expect((await post('add_children', { parentId: two!.id, childIds: [three!.id] })).status).toBe(200);
      expect((await post('set_dismissed', { itemId: four!.id, dismissed: true })).status).toBe(200);
      await rate(five!.id, 'up', { issuedAt: later(1) });
      await rate(five!.id, null, { issuedAt: later(2), reopens: true });

      expect(await theChoiceIsShown(NEXT)).toEqual({ liked: [], disliked: [] });
    });

    it('looks at the newest 500 thumbs of this Workspace and no further, through the index of rated stories', async () => {
      await digestHolds(MAILS);
      await alsoWorkspaces();
      await inTheStore((sql) => {
        const edition = sql.exec<{ id: string }>('SELECT id FROM digest_editions LIMIT 1').one().id;
        const rated = (id: string, workspaceId: string, rating: 'up' | 'down', at: number) =>
          sql.exec(
            `INSERT INTO digest_stories (id, tenant_id, workspace_id, edition_id, position, title, summary, created_at, rating, rated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            id,
            ACCOUNT_NAME,
            workspaceId,
            edition,
            at + 10,
            id,
            'Never filed',
            '2026-01-01T00:00:00.000Z',
            rating,
            new Date(Date.UTC(2026, 0, 1, 0, 0, at)).toISOString(),
          );
        rated('older-dislike', WORKSPACE_ID, 'down', 0);
        for (let n = 1; n <= 500; n += 1) rated(`like-${n}`, WORKSPACE_ID, 'up', n);
        rated('theirs', 'ws-atlas', 'down', 600);
      });

      const read = await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        const statement = thumbsOfTheChoice(createAccountDb(state.storage), ACCOUNT_NAME, WORKSPACE_ID);
        const { sql, params } = statement.toSQL();
        return {
          rows: statement.all(),
          plan: state.storage.sql.exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...(params as never[])).toArray().map((row) => row.detail),
        };
      });

      expect(read.rows).toHaveLength(500);
      expect(read.rows.every((row) => row.rating === 'up')).toBe(true);
      expect(read.plan).toContainEqual(expect.stringMatching(/USING INDEX digest_stories_rated/));
    });
  });

  describe('A Workspace’s read holds the story of each Item that has one', () => {
    it('says one newsletter, with its name, subject, time and where its source shows it, and which Panel is the digest’s', async () => {
      const { panelId } = await digestHolds([newsletter('n1', 'Data Notes <news@datanotes.example>', 2, 'Story one')]);
      const first = await itemNamed('Story one');
      await inTheStore((sql) => sql.exec('UPDATE digest_stories SET link = ? WHERE item_id = ?', 'https://www.datanotes.example/a/1', first.id));

      const read = await snapshot();

      expect(read.digestPanelId).toBe(panelId);
      expect(read.stories).toHaveLength(1);
      expect(read.stories![0]).toMatchObject({
        itemId: first.id,
        rating: null,
        link: 'https://www.datanotes.example/a/1',
        mails: [{ name: 'Data Notes', subject: 'Story one', link: expect.stringMatching(/^https:\/\//) }],
      });
      expect(read.stories![0]!.mails[0]!.receivedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    });

    it('says two newsletters, and a story repeated by a later day’s email as one more email, oldest first, each email once', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 3, 'One story'), newsletter('n2', 'B <b@b.example>', 2, 'One story')]);
      // The next day a third email repeats it.
      mailboxHolds([newsletter('n1', 'A <a@a.example>', 3, 'One story'), newsletter('n2', 'B <b@b.example>', 2, 'One story'), newsletter('n3', 'A <a@a.example>', 1, 'One story')]);
      await inTheStore((sql) => sql.exec('UPDATE digest_mailboxes SET looked_until = ?', daysAgo(2)));
      await storeNamed(ACCOUNT_NAME).startDigestRun(ACCOUNT_NAME, WORKSPACE_ID, 'by-hand');
      await deliversEverything();

      const read = await snapshot();

      expect(read.stories).toHaveLength(1);
      expect(read.stories![0]!.mails.map((mail) => mail.name)).toEqual(['A', 'B', 'A']);
      expect(read.stories![0]!.link).toBeNull();
    });

    it('says nothing of an Item that is no story, and the Item is in the read as any is', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const note = nextId();
      expect((await post('capture_item', { itemId: note, message: 'A note of my own' })).status).toBe(200);

      const read = await snapshot();

      expect(read.items.some((one) => one.id === note)).toBe(true);
      expect(read.stories!.map((one) => one.itemId)).not.toContain(note);
    });

    it('is the same read with a thousand stories that have no Item, and finds stories through the indexes', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const asRead = await snapshot();
      await inTheStore((sql) => {
        const edition = sql.exec<{ id: string }>('SELECT id FROM digest_editions LIMIT 1').one().id;
        for (let n = 0; n < 1000; n += 1) {
          sql.exec(
            `INSERT INTO digest_stories (id, tenant_id, workspace_id, edition_id, position, title, summary, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            `crowd-${n}`,
            ACCOUNT_NAME,
            WORKSPACE_ID,
            edition,
            n + 10,
            `Crowd ${n}`,
            'Never filed',
            '2026-01-01T00:00:00.000Z',
          );
        }
      });

      expect((await snapshot()).stories).toEqual(asRead.stories);

      await inTheStore(() => undefined);
      const plans = await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        const db = createAccountDb(state.storage);
        const explain = (statement: { toSQL: () => { sql: string; params: unknown[] } }) => {
          const { sql, params } = statement.toSQL();
          return state.storage.sql
            .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...(params as never[]))
            .toArray()
            .map((row) => row.detail);
        };
        return { own: explain(storiesOfTheRead(db, ACCOUNT_NAME, WORKSPACE_ID, 'every')), repeats: explain(repeatsOfTheRead(db, ACCOUNT_NAME, WORKSPACE_ID, 'every')) };
      });
      expect(plans.own).toContainEqual(expect.stringMatching(/digest_stories USING INDEX digest_stories_item/));
      expect(plans.repeats).toContainEqual(expect.stringMatching(/digest_stories USING INDEX digest_stories_same_as/));
    });

    it('opens a saved copy from before, which has no stories and no digest Panel', async () => {
      await digestHolds([newsletter('n1', 'A <a@a.example>', 2, 'Story one')]);
      const { stories: _stories, digestPanelId: _panel, ...saved } = await snapshot();
      const { workspaceSnapshotSchema } = await import('@cockpit/shared');

      const parsed = workspaceSnapshotSchema.safeParse(saved);

      expect(parsed.success).toBe(true);
    });
  });
});
