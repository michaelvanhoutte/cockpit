import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { PossibleDuplicate } from '@cockpit/shared';
import { EMBEDDING_MODEL } from '../../../src/embeddings/index.js';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, asUser, inTheStore, seedRegister, startFromEmpty, storeNamed } from '../seed.js';
import { gmailAnswersAgain, issuerIsForgotten, issuerIsReachable } from '../issuer.js';
import { deliver, holdTheQueue, nextId, post, queuedJobs, releaseTheQueue } from './digest-world.js';
import { digestHolds, itemNamed, storiesNamed } from './stories-world.js';
import { connected, mcp } from '../http/connected-apps.support.js';

/**
 * Integration level: a story the digest still holds takes no part in filing suggestions, similar notes or duplicate marks until it is
 * moved, through the real store, the real routes and a made-up Gmail ("Reading digest: unread stories pile up and disturb filing
 * suggestions…", issue 2448). What each reading means is written by the case, so which notes are alike is the case's to say and the
 * model is no part of it.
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
  env.EMBEDDINGS_STAND_IN = '';
});

const onPanel = (panelId: string) =>
  inTheStore((sql) => [...sql.exec<{ item_id: string }>('SELECT item_id FROM panel_items WHERE panel_id = ? ORDER BY position', panelId)].map((row) => row.item_id));

/** Puts an Item on a Panel at the top, the rest of the Panel as it is. */
async function putOnTop(panelId: string, itemId: string): Promise<void> {
  const there = await onPanel(panelId);
  expect((await post('move_item_to_panel', { itemId, panelId, order: [itemId, ...there.filter((id) => id !== itemId)] })).status).toBe(200);
}

const aNote = async (message: string): Promise<string> => {
  const itemId = nextId();
  expect((await post('capture_item', { itemId, message })).status).toBe(200);
  return itemId;
};

/** What an Item means, written as the model would leave it. */
const meaning = (itemId: string, reading: number[]) =>
  inTheStore((sql) => sql.exec('INSERT OR REPLACE INTO item_meanings (item_id, tenant_id, model, reading, read_at) VALUES (?, ?, ?, ?, ?)', itemId, ACCOUNT_NAME, EMBEDDING_MODEL, JSON.stringify(reading), '2026-12-01T00:00:00.000Z'));

/** A Panel of items beside the one the digest files on. */
async function aPanelNamed(name: string): Promise<string> {
  const panelId = nextId();
  expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId, name, kind: 'items' })).status).toBe(200);
  return panelId;
}

/** What a suggestion for a waiting note reads beside it. */
async function contextFor(noteId: string) {
  const answer = await storeNamed(ACCOUNT_NAME).filingContext(ACCOUNT_NAME, noteId, WORKSPACE_ID, EMBEDDING_MODEL);
  if (answer.status !== 'ok') throw new Error(JSON.stringify(answer));
  const context = answer.value;
  return {
    holds: (panelId: string) => context.panels.find((panel) => panel.id === panelId)?.holds ?? [],
    similar: context.similar.map((one) => one.title).sort(),
    offered: context.items.map((one) => one.title).sort(),
    headings: (panelId: string) => context.panels.find((panel) => panel.id === panelId)?.categories ?? [],
  };
}

/** The pairs the Workspace marks as saying the same thing. */
async function duplicatesShown(): Promise<PossibleDuplicate[]> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  return ((await res.json()) as { duplicates: PossibleDuplicate[] }).duplicates;
}

const pairOf = (one: string, other: string) => (one < other ? { itemId: one, otherItemId: other } : { itemId: other, otherItemId: one });
const markAsDuplicates = (one: string, other: string) => {
  const pair = pairOf(one, other);
  return inTheStore((sql) => sql.exec('INSERT INTO item_duplicates (tenant_id, item_id, other_item_id, how_alike, found_at) VALUES (?, ?, ?, 0.95, ?)', ACCOUNT_NAME, pair.itemId, pair.otherItemId, '2026-12-01T00:00:00.000Z'));
};

/** The digest's Panel holding three stories and an ordinary note of the person's own, and a note waiting in the Inbox, all of one meaning. */
async function aDigestPanelAndANoteWaiting() {
  const { panelId } = await digestHolds(storiesNamed('Story one', 'Story two', 'Story three'));
  const own = await aNote('My own note about agents');
  await putOnTop(panelId, own);
  const waiting = await aNote('A note about agents, waiting');
  const stories = { one: (await itemNamed('Story one')).id, two: (await itemNamed('Story two')).id, three: (await itemNamed('Story three')).id };
  for (const id of [own, waiting, ...Object.values(stories)]) await meaning(id, [1, 0]);
  return { panelId, own, waiting, ...stories };
}

describe('Reading digest', () => {
  describe('A story takes part in suggestions and duplicates only once it is moved', () => {
    it('is not a similar note, an Item offered as a parent or a merge, or among a Panel’s newest titles, until it is moved, and is again once moved back', async () => {
      const { panelId, waiting, one, two } = await aDigestPanelAndANoteWaiting();
      const keep = await aPanelNamed('Keep');

      // Left where the digest put it: an ordinary note on the same Panel is seen as before, and the stories are not.
      let seen = await contextFor(waiting);
      expect(seen.holds(panelId)).toEqual(['My own note about agents']);
      expect(seen.similar).toEqual(['My own note about agents']);
      expect(seen.offered).toEqual(['My own note about agents']);

      // Moved: it takes part as any Item does.
      await putOnTop(keep, one);
      seen = await contextFor(waiting);
      expect(seen.holds(keep)).toEqual(['Story one']);
      expect(seen.similar).toEqual(['My own note about agents', 'Story one']);
      expect(seen.offered).toEqual(['My own note about agents', 'Story one']);

      // Moved back to the Panel the digest used, it is the digest's again.
      await putOnTop(panelId, one);
      seen = await contextFor(waiting);
      expect(seen.holds(keep)).toEqual([]);
      expect(seen.similar).toEqual(['My own note about agents']);
      expect(seen.offered).toEqual(['My own note about agents']);

      // Changed but not moved: still left out.
      expect((await post('set_title', { itemId: two, title: 'Story two, renamed by me' })).status).toBe(200);
      seen = await contextFor(waiting);
      expect(seen.offered).toEqual(['My own note about agents']);
    });

    it('leaves a story’s category out of the headings a Panel offers, until it is moved', async () => {
      const { panelId, own, waiting, one } = await aDigestPanelAndANoteWaiting();
      expect((await post('set_item_category', { itemId: one, category: 'Agents' })).status).toBe(200);
      expect((await post('set_item_category', { itemId: own, category: 'Mine' })).status).toBe(200);
      await inTheStore((sql) => sql.exec('UPDATE panels SET grouped_by = \'category\', show_categories = 1 WHERE id = ?', panelId));
      const keep = await aPanelNamed('Keep');

      expect((await contextFor(waiting)).headings(panelId)).toEqual(['Mine']);

      await putOnTop(keep, one);
      await inTheStore((sql) => sql.exec('UPDATE panels SET grouped_by = \'category\', show_categories = 1 WHERE id = ?', keep));
      expect((await contextFor(waiting)).headings(keep)).toEqual(['Agents']);
    });

    it('is no duplicate of anything until it is moved, and an ordinary pair is marked as before', async () => {
      const { panelId, own, waiting, one, two } = await aDigestPanelAndANoteWaiting();
      const keep = await aPanelNamed('Keep');
      await markAsDuplicates(own, waiting);
      await markAsDuplicates(one, own);
      await markAsDuplicates(one, two);

      expect(await duplicatesShown()).toEqual([pairOf(own, waiting)]);

      await putOnTop(keep, one);
      expect((await duplicatesShown()).map((pair) => `${pair.itemId}|${pair.otherItemId}`).sort()).toEqual(
        [pairOf(own, waiting), pairOf(one, own)].map((pair) => `${pair.itemId}|${pair.otherItemId}`).sort(),
      );

      await putOnTop(panelId, one);
      expect(await duplicatesShown()).toEqual([pairOf(own, waiting)]);
    });

    it('is read for what it means once, when moved, and an ordinary Item moved asks for nothing new', async () => {
      env.EMBEDDINGS_STAND_IN = 'true';
      const { panelId, own } = await aDigestPanelAndANoteWaiting();
      const keep = await aPanelNamed('Keep');
      const story = (await itemNamed('Story three')).id;
      await inTheStore((sql) => sql.exec('DELETE FROM item_meanings WHERE item_id = ?', story));
      const readsOf = (id: string) => queuedJobs().filter((job) => job.kind === 'read-what-a-note-means' && job.itemId === id).length;
      const before = readsOf(story);

      // An ordinary Item moved is read as it was, which is no reason to read it now.
      const ordinaryBefore = queuedJobs().filter((job) => job.kind === 'read-what-a-note-means').length;
      await putOnTop(keep, own);
      expect(queuedJobs().filter((job) => job.kind === 'read-what-a-note-means').length).toBe(ordinaryBefore);

      // Left where it is, a story is read for nothing.
      expect(readsOf(story)).toBe(before);

      await putOnTop(keep, story);
      expect(readsOf(story)).toBe(before + 1);

      // Once it is read, going back and forth asks for nothing more.
      const asked = queuedJobs().find((job) => job.kind === 'read-what-a-note-means' && job.itemId === story)!;
      await deliver(asked);
      await putOnTop(panelId, story);
      await putOnTop(keep, story);
      expect(readsOf(story)).toBe(before + 1);
    });

    it('is read for what it means when a connected app moves it, as the app’s own move is', async () => {
      env.EMBEDDINGS_STAND_IN = 'true';
      await aDigestPanelAndANoteWaiting();
      await aPanelNamed('Keep');
      const story = (await itemNamed('Story three')).id;
      await inTheStore((sql) => sql.exec('DELETE FROM item_meanings WHERE item_id = ?', story));
      const readsOf = () => queuedJobs().filter((job) => job.kind === 'read-what-a-note-means' && job.itemId === story).length;
      const before = readsOf();
      const { token } = await connected();

      const moved = await mcp(token, 'tools/call', { name: 'update_item', arguments: { id: story, add_panels: ['Keep'] } });

      const said = ((await moved.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
      expect(said.isError ? said.content[0]!.text : '').toBe('');
      expect(readsOf()).toBe(before + 1);
    });

    it('is read for what it means when a connected app places it on a whiteboard, which is a list applied whole', async () => {
      env.EMBEDDINGS_STAND_IN = 'true';
      await aDigestPanelAndANoteWaiting();
      const board = nextId();
      expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: board, name: 'Plan', kind: 'whiteboard' })).status).toBe(200);
      const story = (await itemNamed('Story three')).id;
      await inTheStore((sql) => sql.exec('DELETE FROM item_meanings WHERE item_id = ?', story));
      const readsOf = () => queuedJobs().filter((job) => job.kind === 'read-what-a-note-means' && job.itemId === story).length;
      const before = readsOf();
      const { token } = await connected();

      const placed = await mcp(token, 'tools/call', { name: 'edit_whiteboard', arguments: { whiteboard: 'Plan', changes: [{ kind: 'place_card', item: story }] } });

      const said = ((await placed.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
      expect(said.isError ? said.content[0]!.text : '').toBe('');
      expect(readsOf()).toBe(before + 1);
    });

    it('is read for what it means when the Panel the digest used is deleted, since it then sits in the Inbox among the notes', async () => {
      env.EMBEDDINGS_STAND_IN = 'true';
      const { panelId } = await aDigestPanelAndANoteWaiting();
      const stories = await Promise.all(['Story one', 'Story two', 'Story three'].map(async (title) => (await itemNamed(title)).id));
      await inTheStore((sql) => sql.exec(`DELETE FROM item_meanings WHERE item_id IN (${stories.map(() => '?').join(', ')})`, ...stories));
      const reads = () => queuedJobs().filter((job) => job.kind === 'read-what-a-note-means' && stories.includes(job.itemId)).length;
      // A story dismissed already is gone, and no reason to read it.
      expect((await post('set_dismissed', { itemId: stories[0]!, dismissed: true })).status).toBe(200);
      const before = reads();

      expect((await post('delete_panel', { panelId })).status).toBe(200);

      expect(reads()).toBe(before + 2);
    });
  });
});
