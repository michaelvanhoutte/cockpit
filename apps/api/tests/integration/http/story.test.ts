import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, inStoreAsItIs } from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { aModelThatReads, batchOf, captureANote, merging, nextId, postChange, writing } from './note-cleanup.support.js';
import { connected, mcp } from './connected-apps.support.js';

/**
 * L2: Claude keeping a parent's story up to date ("Brainstorming: a parent's
 * description goes stale as children join or leave", issue 1827) through the
 * real Worker, the real consumer and the real store, with the model faked at the
 * network boundary and the queue held at its binding, drained by hand. Whether
 * the real model writes a story that holds is the contract tier's
 * (tests/contract/write-a-story.v3.test.ts); the decision on what to do with
 * what it wrote is apps/api/tests/unit/domain/story.test.ts.
 */

aModelThatReads();

let held: EnrichmentJob[] = [];
let realQueue: typeof env.ENRICHMENT;

beforeEach(() => {
  held = [];
  realQueue = env.ENRICHMENT;
  env.ENRICHMENT = {
    send: async (body: EnrichmentJob) => {
      held.push(body);
    },
    sendBatch: async () => {
      throw new Error('nothing here sends a batch');
    },
  } as unknown as typeof env.ENRICHMENT;
});

afterEach(() => {
  env.ENRICHMENT = realQueue;
});

const envelope = () => ({ commandId: nextId(), issuedAt: '2026-11-19T10:00:00.000Z', workspaceId: WORKSPACE_ID });

/** The rewrites asked for so far, whoever's. */
const rewrites = () => held.filter((job) => job.kind === 'rewrite-story');

/** Waits for the rewrites a change queues after it has answered. */
async function untilRewrites(count: number): Promise<void> {
  await vi.waitFor(() => expect(rewrites()).toHaveLength(count), { timeout: 15_000, interval: 25 });
}

/** Lets what a change queues after it has answered settle, for a case that expects nothing more. */
async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 150));
}

/** Delivers every rewrite held, in the order asked, through the real consumer. */
async function delivered(): Promise<void> {
  const asked = rewrites();
  held = held.filter((job) => job.kind !== 'rewrite-story');
  for (const job of asked) await handleQueue(batchOf(job), env);
}

async function aNote(message = 'A note about the crossing'): Promise<string> {
  const itemId = nextId();
  await captureANote({ itemId, message });
  return itemId;
}

/** An Item that holds Items, with its story kept up to date unless said otherwise, and its description Claude's or yours. */
async function aParent({ keeps = true, yours = false }: { keeps?: boolean; yours?: boolean } = {}): Promise<string> {
  const parentId = await aNote('Chapter 3');
  if (keeps) expect((await postChange('set_keeps_story', { ...envelope(), itemId: parentId, keepsStory: true })).status).toBe(200);
  if (yours) {
    expect((await postChange('set_description', { ...envelope(), itemId: parentId, description: 'My own words about chapter 3' })).status).toBe(200);
  }
  held = held.filter((job) => job.kind !== 'rewrite-story');
  return parentId;
}

async function addChildren(parentId: string, childIds: string[]) {
  const response = await postChange('add_children', { ...envelope(), parentId, childIds });
  expect(response.status).toBe(200);
}

async function storyOf(itemId: string) {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ description: string | null; texts_settled_at: string | null; story_proposal: string | null; keeps_story: number }>(
        'SELECT description, texts_settled_at, story_proposal, keeps_story FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
  return rows[0]!;
}

describe('Triage', () => {
  describe('a child joining or leaving queues one rewrite per parent, only where Keep its story up to date is on', () => {
    it('queues one for five children added within the window, and writes one story', async () => {
      const parentId = await aParent();
      const children = await Promise.all([1, 2, 3, 4, 5].map((at) => aNote(`Scene ${at}`)));
      for (const child of children) await addChildren(parentId, [child]);
      await untilRewrites(5);

      await delivered();

      // Each ask took the place of the one before: only the last runs the model.
      expect(writing.asked).toHaveLength(1);
      expect(writing.asked[0]!.item).toContain('Scene 5');
      expect((await storyOf(parentId)).description).toBe('A story of what it holds.');
    });

    it('queues none for a parent that does not keep its story up to date', async () => {
      const parentId = await aParent({ keeps: false });

      await addChildren(parentId, [await aNote()]);
      await settled();

      expect(rewrites()).toEqual([]);
    });

    it('queues one when a child leaves', async () => {
      const parentId = await aParent();
      const child = await aNote();
      await addChildren(parentId, [child]);
      await untilRewrites(1);
      held = [];

      expect((await postChange('remove_child', { ...envelope(), parentId, childId: child })).status).toBe(200);

      await untilRewrites(1);
      expect(rewrites()[0]).toMatchObject({ kind: 'rewrite-story', itemId: parentId });
    });

    it('queues none when an Item is filed on, moved between or taken off Panels, a parent that keeps its story among them', async () => {
      const [first, second] = [nextId(), nextId()];
      for (const [panelId, name] of [[first, 'First'], [second, 'Second']] as const) {
        expect((await postChange('add_panel', { ...envelope(), dashboardId: DASHBOARD_ID, panelId, name, kind: 'items' })).status).toBe(200);
      }
      const parentId = await aParent();
      await addChildren(parentId, [await aNote()]);
      await untilRewrites(1);
      held = [];

      for (const itemId of [await aNote(), parentId]) {
        expect((await postChange('add_item_to_panel', { ...envelope(), itemId, panelId: first, order: [itemId] })).status).toBe(200);
        expect((await postChange('move_item_to_panel', { ...envelope(), itemId, panelId: second, order: [itemId] })).status).toBe(200);
        expect((await postChange('remove_item_from_panel', { ...envelope(), itemId, panelId: second })).status).toBe(200);
      }
      await settled();

      expect(rewrites()).toEqual([]);
    });

    it('refuses Keep its story up to date and Rewrite from its children on a Panel, which tells no story', async () => {
      const panelId = nextId();
      expect((await postChange('add_panel', { ...envelope(), dashboardId: DASHBOARD_ID, panelId, name: 'Shelf', kind: 'items' })).status).toBe(200);
      const note = await aNote();
      expect((await postChange('add_item_to_panel', { ...envelope(), itemId: note, panelId, order: [note] })).status).toBe(200);

      expect((await postChange('set_keeps_story', { ...envelope(), itemId: panelId, keepsStory: true })).status).toBe(404);
      expect((await postChange('rewrite_story', { ...envelope(), itemId: panelId })).status).toBe(404);
      await settled();
      expect(rewrites()).toEqual([]);
    });

    it('queues one for the Item a new parent from Combine goes inside, beside the first Item picked', async () => {
      const holder = await aParent();
      const [first, second] = [await aNote('Storm scene'), await aNote('Ferry scene')];
      await addChildren(holder, [first, second]);
      await untilRewrites(1);
      held = [];
      const parentId = nextId();

      expect((await postChange('combine_under_new_parent', { ...envelope(), parentId, title: 'Combined', description: 'Storm and ferry.', childIds: [first, second], panelId: null, dashboardId: null })).status).toBe(200);

      await untilRewrites(2);
      expect(rewrites()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ itemId: parentId, anyway: true }),
          expect.objectContaining({ itemId: holder, anyway: false }),
        ]),
      );
    });

    it('asks for the story of what Combine makes, and of what Rewrite from its children names, whatever the setting', async () => {
      const [first, second] = [await aNote('One'), await aNote('Two')];
      const parentId = nextId();

      expect((await postChange('combine_under_new_parent', { ...envelope(), parentId, title: 'Combined', description: 'This brings together One and Two.', childIds: [first, second], panelId: null, dashboardId: null })).status).toBe(200);
      await untilRewrites(1);
      expect(rewrites()[0]).toMatchObject({ itemId: parentId, anyway: true });
      held = [];

      const loose = await aParent({ keeps: false });
      await addChildren(loose, [await aNote()]);
      expect((await postChange('rewrite_story', { ...envelope(), itemId: loose })).status).toBe(200);
      await untilRewrites(1);
      expect(rewrites()[0]).toMatchObject({ itemId: loose, anyway: true });
    });

    it('queues one when a child is dismissed, and one when it is brought back', async () => {
      const parentId = await aParent();
      const child = await aNote();
      await addChildren(parentId, [child]);
      await untilRewrites(1);
      held = [];

      expect((await postChange('set_dismissed', { ...envelope(), itemId: child, dismissed: true })).status).toBe(200);
      await untilRewrites(1);
      expect(rewrites()[0]).toMatchObject({ itemId: parentId });
      held = [];
      expect((await postChange('set_dismissed', { ...envelope(), itemId: child, dismissed: false })).status).toBe(200);
      await untilRewrites(1);
      expect(rewrites()[0]).toMatchObject({ itemId: parentId });
    });

    it('queues one when a connected app deletes a child over MCP', async () => {
      const parentId = await aParent();
      const child = await aNote();
      await addChildren(parentId, [child]);
      await untilRewrites(1);
      held = [];
      const { token } = await connected();

      expect((await mcp(token, 'tools/call', { name: 'delete_item', arguments: { id: child } })).status).toBe(200);

      await untilRewrites(1);
      expect(rewrites()[0]).toMatchObject({ itemId: parentId });
    });

    it('queues one when a connected app moves a child to the Inbox over MCP', async () => {
      const parentId = await aParent();
      const child = await aNote();
      await addChildren(parentId, [child]);
      await untilRewrites(1);
      held = [];
      const { token } = await connected();

      expect((await mcp(token, 'tools/call', { name: 'update_item', arguments: { id: child, move_to_panel: 'Inbox' } })).status).toBe(200);

      await untilRewrites(1);
      expect(rewrites()[0]).toMatchObject({ itemId: parentId });
    });

    it('queues one when Undo of a move to the Inbox puts a child back in its parent, and none for a reorder', async () => {
      const parentId = await aParent();
      const [a, b] = [await aNote('Alpha'), await aNote('Bravo')];
      await addChildren(parentId, [a, b]);
      await untilRewrites(1);
      expect((await postChange('move_item_to_panel', { ...envelope(), itemId: a, panelId: null, order: [] })).status).toBe(200);
      await untilRewrites(2);
      held = [];

      expect((await postChange('put_inside', { ...envelope(), parentId, childIds: [a], order: [a, b], leaves: [] })).status).toBe(200);
      await untilRewrites(1);
      expect(rewrites()[0]).toMatchObject({ itemId: parentId });
      held = [];

      expect((await postChange('put_inside', { ...envelope(), parentId, childIds: [b], order: [b, a], leaves: [] })).status).toBe(200);
      await settled();
      expect(rewrites()).toEqual([]);
    });

    it('refuses to write a story for an Item that holds nothing, and queues nothing', async () => {
      const leaf = await aNote('A note with nothing under it');

      const refused = await postChange('rewrite_story', { ...envelope(), itemId: leaf });

      expect(refused.status).toBe(400);
      await settled();
      expect(rewrites()).toEqual([]);
    });

    it('queues one when Undo of a Merge puts originals back into a parent that keeps its story, and none for a repeat add', async () => {
      const parentId = await aParent();
      const [a, b] = [await aNote('Alpha'), await aNote('Bravo')];
      await addChildren(parentId, [a, b]);
      await untilRewrites(1);
      held = [];
      await addChildren(parentId, [a]);
      await settled();
      expect(rewrites()).toEqual([]);
      const merged = nextId();
      expect((await postChange('merge_items', { ...envelope(), itemId: merged, originalIds: [a, b], title: 'T', description: 'D' })).status).toBe(200);
      await untilRewrites(1);
      held = [];

      expect((await postChange('unmerge_items', { ...envelope(), itemId: merged, originalIds: [a, b] })).status).toBe(200);

      await untilRewrites(1);
      expect(rewrites()[0]).toMatchObject({ itemId: parentId });
    });

    it('does not rewrite on a run turned off while it waited, unless it was asked for by name', async () => {
      const parentId = await aParent();
      await addChildren(parentId, [await aNote()]);
      await untilRewrites(1);
      expect((await postChange('set_keeps_story', { ...envelope(), itemId: parentId, keepsStory: false })).status).toBe(200);

      await delivered();

      expect(writing.asked).toEqual([]);
    });
  });

  describe('a parent that holds nothing keeps its description when its last child leaves', () => {
    it('writes nothing for the run a leaving child queued', async () => {
      const parentId = await aParent();
      const child = await aNote();
      await addChildren(parentId, [child]);
      await untilRewrites(1);
      await delivered();
      writing.asked.length = 0;
      expect((await postChange('remove_child', { ...envelope(), parentId, childId: child })).status).toBe(200);
      await untilRewrites(1);

      await delivered();

      expect(writing.asked).toEqual([]);
      expect(await storyOf(parentId)).toMatchObject({ description: 'A story of what it holds.' });
    });
  });

  describe('a rewritten description is replaced while it is Claude\'s, and a Review waits once it is yours', () => {
    it('replaces a description nobody has edited, without a Review', async () => {
      const parentId = await aParent();
      await addChildren(parentId, [await aNote('Storm scene')]);
      await untilRewrites(1);

      await delivered();

      expect(await storyOf(parentId)).toMatchObject({ description: 'A story of what it holds.', story_proposal: null, texts_settled_at: null });
    });

    it('keeps a description you edited and holds the new version for a Review', async () => {
      const parentId = await aParent({ yours: true });
      await addChildren(parentId, [await aNote('Storm scene')]);
      await untilRewrites(1);

      await delivered();

      expect(await storyOf(parentId)).toMatchObject({
        description: 'My own words about chapter 3',
        story_proposal: 'A story of what it holds.',
      });
    });

    it('Use it makes it the description, still yours, and Keep mine drops it', async () => {
      const [used, kept] = [await aParent({ yours: true }), await aParent({ yours: true })];
      for (const parentId of [used, kept]) await addChildren(parentId, [await aNote('Storm scene')]);
      await untilRewrites(2);
      await delivered();

      expect((await postChange('use_story', { ...envelope(), itemId: used, story: 'A story of what it holds.' })).status).toBe(200);
      expect((await postChange('keep_my_story', { ...envelope(), itemId: kept, story: 'A story of what it holds.' })).status).toBe(200);

      expect(await storyOf(used)).toMatchObject({ description: 'A story of what it holds.', story_proposal: null });
      expect((await storyOf(used)).texts_settled_at).not.toBeNull();
      expect(await storyOf(kept)).toMatchObject({ description: 'My own words about chapter 3', story_proposal: null });
    });

    it('replaces the stitched description Combine wrote while it is still Claude\'s', async () => {
      const [first, second] = [await aNote('One'), await aNote('Two')];
      const parentId = nextId();
      await postChange('combine_under_new_parent', { ...envelope(), parentId, title: 'Combined', description: 'This brings together One and Two.', childIds: [first, second], panelId: null, dashboardId: null });
      await untilRewrites(1);

      await delivered();

      expect(await storyOf(parentId)).toMatchObject({ description: 'A story of what it holds.', keeps_story: 1 });
    });
  });

  describe('what a story is written from, and what follows it', () => {
    it('writes nothing for a story asked for by name once nothing is held, rather than calling it empty', async () => {
      const parentId = await aParent({ keeps: false });
      const child = await aNote();
      await addChildren(parentId, [child]);
      expect((await postChange('rewrite_story', { ...envelope(), itemId: parentId })).status).toBe(200);
      await untilRewrites(1);
      expect((await postChange('remove_child', { ...envelope(), parentId, childId: child })).status).toBe(200);
      const before = await storyOf(parentId);

      await delivered();

      expect(writing.asked).toEqual([]);
      expect(await storyOf(parentId)).toEqual(before);
    });

    it('asks again what to do with an Item whose description a story replaced, and not where it waits for a Review', async () => {
      const [replaced, reviewed] = [await aParent(), await aParent({ yours: true })];
      for (const parentId of [replaced, reviewed]) await addChildren(parentId, [await aNote('Storm scene')]);
      await untilRewrites(2);
      held = held.filter((job) => job.kind === 'rewrite-story');

      await delivered();

      const proposals = () => held.filter((job) => job.kind === 'propose-for-claude').map((job) => (job as { itemId: string }).itemId);
      await vi.waitFor(() => expect(proposals()).toContain(replaced), { timeout: 15_000 });
      expect(proposals()).not.toContain(reviewed);
    });
  });

  describe("a Merge's description is joined by its own prompt, one call for one merge, never by the story's", () => {
    /** The merge rewrites asked for so far. */
    const mergeRewrites = () => held.filter((job) => job.kind === 'rewrite-merge');

    /** Delivers every merge rewrite held, through the real consumer. */
    async function mergesDelivered(): Promise<void> {
      const asked = mergeRewrites();
      held = held.filter((job) => job.kind !== 'rewrite-merge');
      for (const job of asked) await handleQueue(batchOf(job), env);
    }

    /** What the Item shows: its title, its description, and whose the texts are. */
    async function shown(itemId: string) {
      const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql
          .exec<{ title: string; description: string | null; texts_settled_at: string | null; story_proposal: string | null }>(
            'SELECT title, description, texts_settled_at, story_proposal FROM items WHERE id = ? AND tenant_id = ?',
            itemId,
            ACCOUNT_NAME,
          )
          .toArray(),
      );
      return rows[0]!;
    }

    async function aMerge(): Promise<string> {
      const [dentist, ghent] = [await aNote('Make dentist appointment'), await aNote('make sure I use the Ghent dentist')];
      expect((await postChange('set_description', { ...envelope(), itemId: dentist, description: 'Dr. Peeters, before March' })).status).toBe(200);
      const merged = nextId();
      expect(
        (
          await postChange('merge_items', {
            ...envelope(),
            itemId: merged,
            originalIds: [dentist, ghent],
            title: 'Make dentist appointment',
            description: 'Dr. Peeters, before March\n\nmake sure I use the Ghent dentist',
          })
        ).status,
      ).toBe(200);
      await vi.waitFor(() => expect(mergeRewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });
      return merged;
    }

    it('queues one merge rewrite and no story call for one merge', async () => {
      const merged = await aMerge();
      await settled();

      expect(mergeRewrites()[0]).toMatchObject({ kind: 'rewrite-merge', itemId: merged });
      expect(mergeRewrites()).toHaveLength(1);
      expect(rewrites()).toEqual([]);
    });

    it("asks the merge prompt, never the story's, with every original's words in the order they were written", async () => {
      const merged = await aMerge();

      await mergesDelivered();

      expect(writing.asked).toEqual([]);
      expect(merging.asked).toHaveLength(1);
      const item = merging.asked[0]!.item;
      for (const words of ['Make dentist appointment', 'Dr. Peeters, before March', 'make sure I use the Ghent dentist']) expect(item).toContain(words);
      expect(item.indexOf('Make dentist appointment')).toBeLessThan(item.indexOf('Dr. Peeters'));
      expect(item.indexOf('Dr. Peeters')).toBeLessThan(item.indexOf('Ghent'));
      expect(await shown(merged)).toMatchObject({ title: 'Make dentist appointment' });
    });

    it("shows Claude's description when nothing was edited before the rewrite landed", async () => {
      const merged = await aMerge();

      await mergesDelivered();

      expect(await shown(merged)).toMatchObject({ description: 'A joined description.', texts_settled_at: null, story_proposal: null });
    });

    it('keeps your description and drops the rewrite, holding no Review, when you edited it first', async () => {
      const merged = await aMerge();
      expect((await postChange('set_description', { ...envelope(), itemId: merged, description: 'My own words' })).status).toBe(200);

      await mergesDelivered();

      expect(merging.asked).toEqual([]);
      expect(await shown(merged)).toMatchObject({ description: 'My own words', story_proposal: null });
    });

    it('keeps the stitched description, spending no call, where it holds more than one call can read', async () => {
      const [first, second] = [await aNote('Make dentist appointment'), await aNote('Ghent dentist')];
      const long = `Dr. Peeters ${'x'.repeat(2_100)}`;
      expect((await postChange('set_description', { ...envelope(), itemId: first, description: long })).status).toBe(200);
      const merged = nextId();
      expect((await postChange('merge_items', { ...envelope(), itemId: merged, originalIds: [first, second], title: 'Make dentist appointment', description: long })).status).toBe(200);
      await vi.waitFor(() => expect(mergeRewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });

      await mergesDelivered();

      expect(merging.asked).toEqual([]);
      expect(await shown(merged)).toMatchObject({ description: long });
    });

    it('keeps the stitched description, spending no call, where what was added while merging runs past what one call reads', async () => {
      const [first, second] = [await aNote('Make dentist appointment'), await aNote('Ghent dentist')];
      const added = `Before March, ${'x'.repeat(2_100)}`;
      const merged = nextId();
      expect((await postChange('merge_items', { ...envelope(), itemId: merged, originalIds: [first, second], title: 'Make dentist appointment', description: added })).status).toBe(200);
      await vi.waitFor(() => expect(mergeRewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });

      await mergesDelivered();

      expect(merging.asked).toEqual([]);
      expect(await shown(merged)).toMatchObject({ description: added });
    });

    it('still reads a Merge of long notes whose stitched description is only their own words', async () => {
      const notes = [await aNote(`Make dentist appointment ${'a'.repeat(800)}`), await aNote(`Ghent dentist ${'b'.repeat(800)}`), await aNote(`Bring the card ${'c'.repeat(800)}`)];
      const merged = nextId();
      const stitched = [`Make dentist appointment ${'a'.repeat(800)}`, `Ghent dentist ${'b'.repeat(800)}`, `Bring the card ${'c'.repeat(800)}`].join('\n\n');
      expect((await postChange('merge_items', { ...envelope(), itemId: merged, originalIds: notes, title: 'Make dentist appointment', description: stitched })).status).toBe(200);
      await vi.waitFor(() => expect(mergeRewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });

      await mergesDelivered();

      expect(merging.asked).toHaveLength(1);
    });

    it('keeps the stitched description of long notes, spending no call, where a note typed while merging ends it', async () => {
      const notes = [await aNote(`Make dentist appointment ${'a'.repeat(800)}`), await aNote(`Ghent dentist ${'b'.repeat(800)}`), await aNote(`Bring the card ${'c'.repeat(800)}`)];
      const merged = nextId();
      const stitched = [`Make dentist appointment ${'a'.repeat(800)}`, `Ghent dentist ${'b'.repeat(800)}`, `Bring the card ${'c'.repeat(800)}`, 'Before March'].join('\n\n');
      expect((await postChange('merge_items', { ...envelope(), itemId: merged, originalIds: notes, title: 'Make dentist appointment', description: stitched })).status).toBe(200);
      await vi.waitFor(() => expect(mergeRewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });

      await mergesDelivered();

      expect(merging.asked).toEqual([]);
      expect(await shown(merged)).toMatchObject({ description: stitched });
    });

    it('reads the merged Item for what it means as it was made, whether or not a rewrite ever lands', async () => {
      env.EMBEDDINGS_STAND_IN = 'true';
      try {
        const merged = await aMerge();
        await vi.waitFor(() => expect(held.filter((job) => job.kind === 'read-what-a-note-means' && job.itemId === merged)).toHaveLength(1), { timeout: 15_000, interval: 25 });
      } finally {
        env.EMBEDDINGS_STAND_IN = '';
      }
    });

    it('reads what an original said in the order it was said, where two additions share a time', async () => {
      const [first, second] = [await aNote('Make dentist appointment'), await aNote('Ghent dentist')];
      const at = '2026-11-19T11:00:00.000Z';
      // The ids sort the other way round from the order they were written in.
      expect((await postChange('append_to_item', { ...envelope(), itemId: second, additionId: 'ffffffff-0000-7000-8000-000000000001', message: 'Zebra crossing first', issuedAt: at })).status).toBe(200);
      expect((await postChange('append_to_item', { ...envelope(), itemId: second, additionId: '00000000-0000-7000-8000-000000000002', message: 'Alpine route second', issuedAt: at })).status).toBe(200);
      const merged = nextId();
      expect((await postChange('merge_items', { ...envelope(), itemId: merged, originalIds: [first, second], title: 'Make dentist appointment', description: 'stitched' })).status).toBe(200);
      await vi.waitFor(() => expect(mergeRewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });

      await mergesDelivered();

      const item = merging.asked[0]!.item;
      expect(item.indexOf('Zebra crossing first')).toBeGreaterThan(-1);
      expect(item.indexOf('Zebra crossing first')).toBeLessThan(item.indexOf('Alpine route second'));
    });

    it('leaves the stitched description and the first title where Claude fails, and asks the queue to try again', async () => {
      const merged = await aMerge();
      const before = await shown(merged);
      merging.fails = true;
      let retried = false;
      const failing = batchOf(mergeRewrites()[0]!);
      failing.messages[0]!.retry = () => {
        retried = true;
      };

      await handleQueue(failing, env);

      expect(retried).toBe(true);
      expect(await shown(merged)).toEqual(before);
      expect(before).toMatchObject({ title: 'Make dentist appointment', description: 'Dr. Peeters, before March\n\nmake sure I use the Ghent dentist' });
    });
  });

  describe("a new parent from Combine shows the first Item's title until Claude's proposed one replaces it, while you have not edited it", () => {
    async function aCombine(): Promise<{ parentId: string; story: EnrichmentJob }> {
      const [first, second] = [await aNote('Storm scene'), await aNote('Ferry scene')];
      const parentId = nextId();
      expect(
        (
          await postChange('combine_under_new_parent', {
            ...envelope(),
            parentId,
            title: 'Storm scene',
            description: 'This brings together Storm scene and Ferry scene.',
            childIds: [first, second],
            panelId: null,
            dashboardId: null,
          })
        ).status,
      ).toBe(200);
      await untilRewrites(1);
      return { parentId, story: rewrites()[0]! };
    }

    async function titleOf(itemId: string): Promise<string> {
      const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql.exec<{ title: string }>('SELECT title FROM items WHERE id = ? AND tenant_id = ?', itemId, ACCOUNT_NAME).toArray(),
      );
      return rows[0]!.title;
    }

    it("asks for a title on the one story call, and writes it while the texts are Claude's", async () => {
      const { parentId, story } = await aCombine();
      expect(story).toMatchObject({ itemId: parentId, anyway: true, withTitle: true });
      writing.answer = { language: 'English', story: 'The crossing, in two scenes.', title: 'The crossing' };

      await delivered();

      expect(writing.asked).toHaveLength(1);
      expect(writing.asked[0]!.system).toContain('in the title field');
      expect(await titleOf(parentId)).toBe('The crossing');
      expect(await storyOf(parentId)).toMatchObject({ description: 'The crossing, in two scenes.' });
    });

    it('keeps the title you edited, and holds the story for a Review', async () => {
      const { parentId } = await aCombine();
      expect((await postChange('set_title', { ...envelope(), itemId: parentId, title: 'My chapter' })).status).toBe(200);
      writing.answer = { language: 'English', story: 'The crossing, in two scenes.', title: 'The crossing' };

      await delivered();

      expect(await titleOf(parentId)).toBe('My chapter');
      expect(await storyOf(parentId)).toMatchObject({ story_proposal: 'The crossing, in two scenes.' });
    });

    it("leaves the first Item's title where Claude proposes none usable", async () => {
      const { parentId } = await aCombine();
      writing.answer = { language: 'English', story: 'The crossing, in two scenes.', title: 'Combined: Storm scene +1' };

      await delivered();

      expect(await titleOf(parentId)).toBe('Storm scene');
    });

    it('asks for no title on a story a joining child asks for later', async () => {
      const parentId = await aParent();
      await addChildren(parentId, [await aNote('Storm scene')]);
      await untilRewrites(1);

      expect(rewrites()[0]).not.toHaveProperty('withTitle');
    });
  });

  describe('a failed call is tried again by the queue and changes nothing meanwhile', () => {
    it('leaves the description as it was and asks for the message again, then writes on the next delivery', async () => {
      const parentId = await aParent();
      await addChildren(parentId, [await aNote('Storm scene')]);
      await untilRewrites(1);
      const job = rewrites()[0]!;
      const before = await storyOf(parentId);
      writing.fails = true;
      let retried = false;
      let acked = false;
      const failing = batchOf(job);
      failing.messages[0]!.retry = () => {
        retried = true;
      };
      failing.messages[0]!.ack = () => {
        acked = true;
      };

      await handleQueue(failing, env);

      expect({ retried, acked }).toEqual({ retried: true, acked: false });
      expect(await storyOf(parentId)).toEqual(before);

      writing.fails = false;
      await handleQueue(batchOf(job), env);
      expect((await storyOf(parentId)).description).toBe('A story of what it holds.');
    });
  });
});
