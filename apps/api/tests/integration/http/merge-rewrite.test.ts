import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { MERGED_WORDS_DID_NOT_FIT, TOO_LONG_TO_REWRITE, type CommandResult } from '@cockpit/shared';
import { ACCOUNT_NAME, WORKSPACE_ID, inStoreAsItIs } from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { aModelThatReads, batchOf, captureANote, merging, nextId, postChange, rewriting } from './note-cleanup.support.js';

/**
 * L2: Claude joining a Merge's description from what its originals said
 * ("Faithful text", issue 2042), and the rewrite a Merge into an Item asks for
 * with its tickbox, the one *Rewrite* on the form asks for ("Merge into an Item:
 * a ticked rewrite is skipped without a word…", issue 2161), through the real
 * Worker, the real consumer and the real store, with the model faked at the
 * network boundary and the queue held at its binding, drained by hand. Whether
 * the real model keeps every fact is the contract tier's
 * (tests/contract/merge-items.v1.test.ts, tests/contract/rewrite-a-description.v1.test.ts).
 */

/** A description of 3,300 characters you wrote, and a note of 2,700: the sizes real notes reach. */
const SKYSCRAPERS = `Skyscrapers partnership.\n\n${'The founder wants a warm tone, and the shipyard archive opens in March. '.repeat(46)}`.slice(0, 3_300).trim();
const STORY = `Open with the 1962 shipyard photo. ${'The underdog feeling carries the story from the first page to the last. '.repeat(40)}`.slice(0, 2_700).trim();

async function descriptionOf(itemId: string): Promise<string | null> {
  return inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec<{ description: string | null }>('SELECT description FROM items WHERE id = ?', itemId).one().description);
}

/** The rewrites of an Item's description, as the store holds them. */
async function rewriteRows(itemId: string) {
  return inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ id: string; status: string; description_before: string | null }>(
        "SELECT id, status, description_before FROM rewrite_history WHERE item_id = ? AND looks_at = 'rewrite' ORDER BY attempted_at",
        itemId,
      )
      .toArray(),
  );
}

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

/** Lets what a change queues after it has answered settle, for a case that expects nothing more. */
async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 150));
}

async function aNote(message = 'A note about the crossing'): Promise<string> {
  const itemId = nextId();
  await captureANote({ itemId, message });
  return itemId;
}

describe('Triage', () => {
  describe("a Merge's description is joined by its own prompt, one call for one merge", () => {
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
          .exec<{ title: string; description: string | null; texts_settled_at: string | null }>(
            'SELECT title, description, texts_settled_at FROM items WHERE id = ? AND tenant_id = ?',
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

    it('queues one merge rewrite for one merge', async () => {
      const merged = await aMerge();
      await settled();

      expect(mergeRewrites()[0]).toMatchObject({ kind: 'rewrite-merge', itemId: merged });
      expect(mergeRewrites()).toHaveLength(1);
    });

    it("asks the merge prompt with every original's words in the order they were written", async () => {
      const merged = await aMerge();

      await mergesDelivered();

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

      expect(await shown(merged)).toMatchObject({ description: 'A joined description.', texts_settled_at: null });
    });

    it('keeps your description and drops the rewrite, holding no Review, when you edited it first', async () => {
      const merged = await aMerge();
      expect((await postChange('set_description', { ...envelope(), itemId: merged, description: 'My own words' })).status).toBe(200);

      await mergesDelivered();

      expect(merging.asked).toEqual([]);
      expect(await shown(merged)).toMatchObject({ description: 'My own words' });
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

  describe('a ticked merge into an Item asks for one rewrite of the description as it stands after the words were added', () => {
    /** The rewrites asked for so far: the job *Rewrite* on the form queues. */
    const rewrites = () => held.filter((job) => job.kind === 'rewrite-a-description');

    async function delivered(): Promise<void> {
      const asked = rewrites();
      held = held.filter((job) => job.kind !== 'rewrite-a-description');
      for (const job of asked) await handleQueue(batchOf(job), env);
    }

    /** Skyscrapers partnership with a description of 3,300 characters you wrote, and How to tell my story, a note of 2,700. */
    async function skyscrapersAndStory(): Promise<{ skyscrapers: string; story: string; storyText: string }> {
      const [skyscrapers, story] = [await aNote('Skyscrapers partnership'), await aNote('How to tell my story')];
      expect((await postChange('set_description', { ...envelope(), itemId: skyscrapers, description: SKYSCRAPERS })).status).toBe(200);
      expect((await postChange('set_description', { ...envelope(), itemId: story, description: STORY })).status).toBe(200);
      return { skyscrapers, story, storyText: STORY };
    }

    const merge = (into: string, notes: readonly string[], ticked: { rewrite?: true; attemptId?: string } = {}) =>
      postChange('merge_items', { ...envelope(), itemId: into, into, originalIds: [into, ...notes], ...ticked });

    it('opens one row holding the description with the merged words, and queues one rewrite of it, with the tickbox on', async () => {
      const { skyscrapers, story } = await skyscrapersAndStory();
      const attemptId = nextId();

      const answer = await merge(skyscrapers, [story], { rewrite: true, attemptId });

      expect(answer.status).toBe(200);
      expect(await answer.json()).not.toHaveProperty('rewriteAsked');
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });
      expect(rewrites()[0]).toMatchObject({ kind: 'rewrite-a-description', itemId: skyscrapers, attemptId });
      const withTheWords = await descriptionOf(skyscrapers);
      expect(withTheWords!.startsWith(SKYSCRAPERS) && withTheWords!.endsWith(STORY)).toBe(true);
      expect(await rewriteRows(skyscrapers)).toEqual([{ id: attemptId, status: 'pending', description_before: withTheWords }]);
      // The merge's own rewrite and its prompt are not asked.
      expect(held.filter((job) => job.kind === 'rewrite-merge')).toEqual([]);
    });

    it('opens no row and queues no rewrite with the tickbox off', async () => {
      const { skyscrapers, story } = await skyscrapersAndStory();

      expect((await merge(skyscrapers, [story])).status).toBe(200);
      await settled();

      expect(rewrites()).toEqual([]);
      expect(held.filter((job) => job.kind === 'rewrite-merge')).toEqual([]);
      expect(await rewriteRows(skyscrapers)).toEqual([]);
    });

    it('rewrites a note of 2,700 characters merged into a description of 3,300, all of it read', async () => {
      const { skyscrapers, story } = await skyscrapersAndStory();
      expect((await merge(skyscrapers, [story], { rewrite: true, attemptId: nextId() })).status).toBe(200);
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });
      rewriting.answer = { language: 'English', description: 'Skyscrapers partnership, its story told from the 1962 shipyard photo.' };

      await delivered();

      expect(rewriting.asked).toHaveLength(1);
      expect(rewriting.asked[0]!.item).toContain(STORY.slice(-200));
      expect(merging.asked).toEqual([]);
      expect(await descriptionOf(skyscrapers)).toBe('Skyscrapers partnership, its story told from the 1962 shipyard photo.');
      expect(await rewriteRows(skyscrapers)).toEqual([expect.objectContaining({ status: 'rewritten' })]);
    });

    it('asks for one rewrite, not three, when three notes are merged at once', async () => {
      const [skyscrapers, ...notes] = [await aNote('Skyscrapers partnership'), await aNote('The 1962 photo'), await aNote('The warm tone'), await aNote('The underdog')];
      expect((await postChange('set_description', { ...envelope(), itemId: skyscrapers, description: SKYSCRAPERS })).status).toBe(200);

      expect((await merge(skyscrapers, notes, { rewrite: true, attemptId: nextId() })).status).toBe(200);
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });
      await settled();

      expect(rewrites()).toHaveLength(1);
      expect(await rewriteRows(skyscrapers)).toHaveLength(1);
    });

    it('opens no row and says it was too long to rewrite, the words at the bottom, where the description with them is over 20,000 characters', async () => {
      const { skyscrapers, story } = await skyscrapersAndStory();
      const long = `${SKYSCRAPERS}\n\n${'The founder wants a warm tone throughout. '.repeat(420).trim()}`;
      expect((await postChange('set_description', { ...envelope(), itemId: skyscrapers, description: long })).status).toBe(200);

      const answer = (await (await merge(skyscrapers, [story], { rewrite: true, attemptId: nextId() })).json()) as CommandResult;
      await settled();

      expect(answer).toMatchObject({ applied: true, notRewritten: TOO_LONG_TO_REWRITE });
      expect(rewrites()).toEqual([]);
      expect(await rewriteRows(skyscrapers)).toEqual([]);
      const withTheWords = await descriptionOf(skyscrapers);
      expect(withTheWords!.startsWith(long) && withTheWords!.endsWith(STORY)).toBe(true);
    });

    it('opens no row and says why where none of the merged words fitted in the description, which is full', async () => {
      const [skyscrapers, huge] = [await aNote('Skyscrapers partnership'), await aNote('The whole archive')];
      expect((await postChange('set_description', { ...envelope(), itemId: skyscrapers, description: SKYSCRAPERS })).status).toBe(200);
      expect((await postChange('set_description', { ...envelope(), itemId: huge, description: 'The shipyard archive, box by box. '.repeat(1_800).slice(0, 59_000) })).status).toBe(200);

      const answer = (await (await merge(skyscrapers, [huge], { rewrite: true, attemptId: nextId() })).json()) as CommandResult;
      await settled();

      expect(answer).toMatchObject({ applied: true, descriptionFull: true, notRewritten: MERGED_WORDS_DID_NOT_FIT });
      expect(rewrites()).toEqual([]);
      expect(await rewriteRows(skyscrapers)).toEqual([]);
      expect(await descriptionOf(skyscrapers)).toBe(SKYSCRAPERS);
    });

    it('asks for the same rewrite for a tab on the release before, which ticks the box and names no row', async () => {
      const { skyscrapers, story } = await skyscrapersAndStory();

      expect((await merge(skyscrapers, [story], { rewrite: true })).status).toBe(200);
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });

      const rows = await rewriteRows(skyscrapers);
      expect(rows).toEqual([expect.objectContaining({ status: 'pending', description_before: await descriptionOf(skyscrapers) })]);
      expect(rewrites()[0]).toMatchObject({ itemId: skyscrapers, attemptId: rows[0]!.id });
    });

    it("leaves Combine's own merge, which makes a new Item, to its own rewrite", async () => {
      const [first, second] = [await aNote('Skyscrapers partnership'), await aNote('How to tell my story')];
      const made = nextId();

      expect((await postChange('merge_items', { ...envelope(), itemId: made, originalIds: [first, second], title: 'Skyscrapers partnership', description: 'stitched' })).status).toBe(200);
      await vi.waitFor(() => expect(held.filter((job) => job.kind === 'rewrite-merge')).toHaveLength(1), { timeout: 15_000, interval: 25 });
      await settled();

      expect(rewrites()).toEqual([]);
      expect(await rewriteRows(made)).toEqual([]);
    });
  });

  describe('Undo of a merge takes back the rewrite it asked for, then the words, and never an edit of yours', () => {
    const rewrites = () => held.filter((job) => job.kind === 'rewrite-a-description');

    async function delivered(answer: string): Promise<void> {
      rewriting.answer = { language: 'English', description: answer };
      const asked = rewrites();
      held = held.filter((job) => job.kind !== 'rewrite-a-description');
      for (const job of asked) await handleQueue(batchOf(job), env);
    }

    /** Skyscrapers partnership, How to tell my story merged into it with the tickbox on, and the rewrite queued. */
    async function mergedAndAsked(): Promise<{ skyscrapers: string; story: string }> {
      const [skyscrapers, story] = [await aNote('Skyscrapers partnership'), await aNote('How to tell my story')];
      expect((await postChange('set_description', { ...envelope(), itemId: skyscrapers, description: SKYSCRAPERS })).status).toBe(200);
      expect((await postChange('set_description', { ...envelope(), itemId: story, description: STORY })).status).toBe(200);
      expect((await postChange('merge_items', { ...envelope(), itemId: skyscrapers, into: skyscrapers, originalIds: [skyscrapers, story], rewrite: true, attemptId: nextId() })).status).toBe(200);
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });
      return { skyscrapers, story };
    }

    const undo = (into: string, note: string) => postChange('unmerge_items', { ...envelope(), itemId: into, originalIds: [note] });

    it('puts back the description from before the merge where the rewrite landed and still stands', async () => {
      const { skyscrapers, story } = await mergedAndAsked();
      await delivered('Skyscrapers partnership, rewritten.');

      expect((await undo(skyscrapers, story)).status).toBe(200);

      expect(await descriptionOf(skyscrapers)).toBe(SKYSCRAPERS);
    });

    it('keeps your edit made after the rewrite, and brings the note back', async () => {
      const { skyscrapers, story } = await mergedAndAsked();
      await delivered('Skyscrapers partnership, rewritten.');
      expect((await postChange('set_description', { ...envelope(), itemId: skyscrapers, description: 'Skyscrapers partnership, rewritten, and my own line.' })).status).toBe(200);

      expect((await undo(skyscrapers, story)).status).toBe(200);

      expect(await descriptionOf(skyscrapers)).toBe('Skyscrapers partnership, rewritten, and my own line.');
      expect(await descriptionOf(story)).toBe(STORY);
    });

    it('takes the words out while it still reads Rewriting…, and the rewrite then writes nothing', async () => {
      const { skyscrapers, story } = await mergedAndAsked();

      expect((await undo(skyscrapers, story)).status).toBe(200);
      expect(await descriptionOf(skyscrapers)).toBe(SKYSCRAPERS);
      await delivered('A rewrite that must never land.');

      expect(await descriptionOf(skyscrapers)).toBe(SKYSCRAPERS);
      expect(await rewriteRows(skyscrapers)).toEqual([expect.objectContaining({ status: 'left-as-is' })]);
    });

    it('leaves the description as the first ticked merge left it when the second into the same Item is undone', async () => {
      const { skyscrapers } = await mergedAndAsked();
      await delivered('Skyscrapers partnership, rewritten once.');
      const tone = await aNote('The warm tone');
      expect((await postChange('set_description', { ...envelope(), itemId: tone, description: 'The founder wants a warm tone.' })).status).toBe(200);
      expect((await postChange('merge_items', { ...envelope(), itemId: skyscrapers, into: skyscrapers, originalIds: [skyscrapers, tone], rewrite: true, attemptId: nextId() })).status).toBe(200);
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });
      await delivered('Skyscrapers partnership, rewritten twice.');
      expect(await descriptionOf(skyscrapers)).toBe('Skyscrapers partnership, rewritten twice.');

      expect((await undo(skyscrapers, tone)).status).toBe(200);

      expect(await descriptionOf(skyscrapers)).toBe('Skyscrapers partnership, rewritten once.');
    });

    it('never puts back a rewrite the merge did not open, where a merge that was not rewritten names an older row of the Item', async () => {
      const [skyscrapers, story] = [await aNote('Skyscrapers partnership'), await aNote('How to tell my story')];
      expect((await postChange('set_description', { ...envelope(), itemId: skyscrapers, description: 'The founder wants a warm tone.' })).status).toBe(200);
      expect((await postChange('set_description', { ...envelope(), itemId: story, description: STORY })).status).toBe(200);
      // Rewrite on the form, landed: just short enough to rewrite again, too long once the story is added.
      const formRow = nextId();
      expect((await postChange('ask_for_a_rewrite', { ...envelope(), itemId: skyscrapers, attemptId: formRow })).status).toBe(200);
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });
      const rewritten = 'The founder wants a warm tone, and the shipyard archive opens in March. '.repeat(270).slice(0, 19_500).trim();
      await delivered(rewritten);
      expect(await descriptionOf(skyscrapers)).toBe(rewritten);
      // A merge naming that row, which is not rewritten as too long.
      const answer = (await (
        await postChange('merge_items', { ...envelope(), itemId: skyscrapers, into: skyscrapers, originalIds: [skyscrapers, story], rewrite: true, attemptId: formRow })
      ).json()) as CommandResult;
      expect(answer).toMatchObject({ applied: true, notRewritten: TOO_LONG_TO_REWRITE });
      // You take the words out by hand, leaving the form's rewrite.
      expect((await postChange('set_description', { ...envelope(), itemId: skyscrapers, description: rewritten })).status).toBe(200);

      expect((await undo(skyscrapers, story)).status).toBe(200);

      expect(await descriptionOf(skyscrapers)).toBe(rewritten);
    });

    it("keeps your edit where an older ticked merge of the same note, undone since, left a rewrite that reads as it", async () => {
      const { skyscrapers, story } = await mergedAndAsked();
      await delivered('Skyscrapers partnership, rewritten.');
      expect((await undo(skyscrapers, story)).status).toBe(200);
      expect(await descriptionOf(skyscrapers)).toBe(SKYSCRAPERS);
      // Merged again, unticked, and then you write the description that rewrite had.
      expect((await postChange('merge_items', { ...envelope(), itemId: skyscrapers, into: skyscrapers, originalIds: [skyscrapers, story] })).status).toBe(200);
      expect((await postChange('set_description', { ...envelope(), itemId: skyscrapers, description: 'Skyscrapers partnership, rewritten.' })).status).toBe(200);

      expect((await undo(skyscrapers, story)).status).toBe(200);

      expect(await descriptionOf(skyscrapers)).toBe('Skyscrapers partnership, rewritten.');
    });

    it('undoes a merge made and rewritten before this ships as it did, the rewrite answered by the job queued then', async () => {
      // Short, as that rewrite read no more than 2,000 characters of description.
      const [skyscrapers, story] = [await aNote('Skyscrapers partnership'), await aNote('How to tell my story')];
      expect((await postChange('set_description', { ...envelope(), itemId: skyscrapers, description: 'The founder wants a warm tone.' })).status).toBe(200);
      expect((await postChange('set_description', { ...envelope(), itemId: story, description: 'Open with the 1962 shipyard photo.' })).status).toBe(200);
      // Merged before this release with the box ticked: its route then queued the merge's own rewrite, delivered after the deploy.
      expect((await postChange('merge_items', { ...envelope(), itemId: skyscrapers, into: skyscrapers, originalIds: [skyscrapers, story] })).status).toBe(200);
      const replacing = await descriptionOf(skyscrapers);
      const queuedBefore: EnrichmentJob = { kind: 'rewrite-merge', accountName: ACCOUNT_NAME, itemId: skyscrapers, ask: { at: Date.parse('2026-11-19T10:00:00.000Z'), id: nextId() }, triggeredBy: 'story-changed', asked: { replacing, mergedIds: [story] } };
      await handleQueue(batchOf(queuedBefore), env);
      expect(await descriptionOf(skyscrapers)).toBe('A joined description.');

      expect((await undo(skyscrapers, story)).status).toBe(200);

      expect(await descriptionOf(skyscrapers)).toBe('The founder wants a warm tone.');
    });

    it.each([
      { situation: 'a merge into an Item, which stays', into: true, readAgain: 1 },
      { situation: 'a Combine, whose new Item is dismissed', into: false, readAgain: 0 },
    ])('reads the Item again for what it means, and asks for nothing to be proposed, once the merge is undone: $situation', async ({ into, readAgain }) => {
      env.EMBEDDINGS_STAND_IN = 'true';
      try {
        const [hedge, gutter] = [await aNote('Plant hedge'), await aNote('Fix gutter before winter')];
        const made = into ? hedge : nextId();
        const merge = into
          ? { ...envelope(), itemId: hedge, into: hedge, originalIds: [hedge, gutter] }
          : { ...envelope(), itemId: made, originalIds: [hedge, gutter], title: 'Plant hedge', description: 'Plant hedge\n\nFix gutter before winter' };
        expect((await postChange('merge_items', merge)).status).toBe(200);
        // What the capture and the merge asked for, cleared once they have all landed.
        await vi.waitFor(() => expect(held.some((job) => job.kind === 'read-what-a-note-means' && job.itemId === made)).toBe(true), { timeout: 15_000, interval: 25 });
        await settled();
        held = [];

        expect((await postChange('unmerge_items', { ...envelope(), itemId: made, originalIds: into ? [gutter] : [hedge, gutter] })).status).toBe(200);
        await settled();

        const after = (kind: EnrichmentJob['kind']) => held.filter((job) => job.kind === kind && 'itemId' in job && job.itemId === made).length;
        expect({ meaning: after('read-what-a-note-means'), proposal: after('propose-for-claude') }).toEqual({ meaning: readAgain, proposal: 0 });
      } finally {
        env.EMBEDDINGS_STAND_IN = '';
      }
    });
  });
});
