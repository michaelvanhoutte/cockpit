import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { ACCOUNT_NAME, WORKSPACE_ID, inStoreAsItIs } from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { aModelThatReads, batchOf, captureANote, merging, nextId, postChange } from './note-cleanup.support.js';

/**
 * L2: Claude joining a Merge's description from what its originals said
 * ("Faithful text", issue 2042) through the real Worker, the real consumer and
 * the real store, with the model faked at the network boundary and the queue
 * held at its binding, drained by hand. Whether the real model keeps every fact
 * is the contract tier's (tests/contract/merge-items.v1.test.ts).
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

  describe('Claude rewrites the description of an Item merged into only when the tickbox asked, and Undo restores it only while it is still the rewrite', () => {
    const rewrites = () => held.filter((job) => job.kind === 'rewrite-merge');

    async function delivered(): Promise<void> {
      const asked = rewrites();
      held = held.filter((job) => job.kind !== 'rewrite-merge');
      for (const job of asked) await handleQueue(batchOf(job), env);
    }

    async function descriptionOf(itemId: string): Promise<string | null> {
      return inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec<{ description: string | null }>('SELECT description FROM items WHERE id = ?', itemId).one().description);
    }

    /** Plant hedge with a description you wrote, and Fix gutter merged into it, the tickbox as `rewrite` says. */
    async function merged(rewrite: boolean): Promise<{ hedge: string; gutter: string }> {
      const [hedge, gutter] = [await aNote('Plant hedge'), await aNote('Fix gutter before winter')];
      expect((await postChange('set_description', { ...envelope(), itemId: hedge, description: 'Beech, along the back fence' })).status).toBe(200);
      const merge = { ...envelope(), itemId: hedge, into: hedge, originalIds: [hedge, gutter], ...(rewrite ? { rewrite: true } : {}) };
      expect((await postChange('merge_items', merge)).status).toBe(200);
      return { hedge, gutter };
    }

    const undo = (hedge: string, gutter: string) => postChange('unmerge_items', { ...envelope(), itemId: hedge, originalIds: [gutter] });

    it('queues no rewrite with the tickbox off, and leaves the merged words at the end of the description', async () => {
      const { hedge } = await merged(false);
      await settled();

      expect(rewrites()).toEqual([]);
      expect(await descriptionOf(hedge)).toBe('Beech, along the back fence\n\nFix gutter before winter');
    });

    it('queues one rewrite for the Item merged into with the tickbox on, which replaces even a description you wrote', async () => {
      const { hedge, gutter } = await merged(true);
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });
      // Asked about the description as the merge left it, the merged words at its end.
      expect(rewrites()[0]).toMatchObject({ itemId: hedge, asked: { replacing: 'Beech, along the back fence\n\nFix gutter before winter', mergedIds: [gutter] } });

      await delivered();

      expect(merging.asked).toHaveLength(1);
      expect(merging.asked[0]!.item).toContain('Fix gutter before winter');
      expect(await descriptionOf(hedge)).toBe('A joined description.');
    });

    it('spends no call and keeps the whole description, its words at the end, where your own part is more than one call reads', async () => {
      const [hedge, gutter] = [await aNote('Plant hedge'), await aNote('Fix gutter before winter')];
      const long = 'Beech along the back fence, planted forty to the metre. '.repeat(45).trim();
      expect((await postChange('set_description', { ...envelope(), itemId: hedge, description: long })).status).toBe(200);
      expect((await postChange('merge_items', { ...envelope(), itemId: hedge, into: hedge, originalIds: [hedge, gutter], rewrite: true })).status).toBe(200);
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });

      await delivered();

      expect(merging.asked).toHaveLength(0);
      expect(await descriptionOf(hedge)).toBe(`${long}\n\nFix gutter before winter`);
    });

    it('puts the description from before the merge back when the merge is undone after the rewrite landed', async () => {
      const { hedge, gutter } = await merged(true);
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });
      await delivered();

      expect((await undo(hedge, gutter)).status).toBe(200);

      expect(await descriptionOf(hedge)).toBe('Beech, along the back fence');
    });

    it('keeps your edit made after the rewrite landed when the merge is undone', async () => {
      const { hedge, gutter } = await merged(true);
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });
      await delivered();
      expect((await postChange('set_description', { ...envelope(), itemId: hedge, description: 'Beech and hornbeam' })).status).toBe(200);

      await undo(hedge, gutter);

      expect(await descriptionOf(hedge)).toBe('Beech and hornbeam');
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

    it.each([
      { situation: 'you edited the description first', before: (hedge: string) => postChange('set_description', { ...envelope(), itemId: hedge, description: 'Beech and hornbeam' }), stays: 'Beech and hornbeam' },
      { situation: 'the merge was undone first', before: (hedge: string, gutter: string) => undo(hedge, gutter), stays: 'Beech, along the back fence' },
    ])('writes nothing when $situation, before the rewrite landed', async ({ before, stays }) => {
      const { hedge, gutter } = await merged(true);
      await vi.waitFor(() => expect(rewrites()).toHaveLength(1), { timeout: 15_000, interval: 25 });
      expect((await before(hedge, gutter)).status).toBe(200);

      await delivered();

      expect(await descriptionOf(hedge)).toBe(stays);
    });
  });
});
