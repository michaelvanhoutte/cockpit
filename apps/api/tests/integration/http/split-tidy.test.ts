import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { ACCOUNT_NAME, WORKSPACE_ID, inTheStore } from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import { enqueueDescriptionTidies, type EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { aModelThatReads, batchOf, nextId, postChange, tidying } from './note-cleanup.support.js';

/**
 * L2: Claude tidying the description of every Item of a Split ("Split: the new Items keep their fragments exactly as cut…", issue
 * 2120) through the real Worker, the real consumer and the real store, with the model faked at the network boundary and the queue
 * held at its binding, drained by hand. The Split's tickbox, the one description-only rewrite each Item is queued, the guard that
 * writes it only while the words are still what they were, and Undo reading what the tidy left are the store's. Whether the real
 * model keeps every fact is the contract tier's (tests/contract/tidy-a-description.v1.test.ts).
 */

aModelThatReads();

let held: EnrichmentJob[] = [];
let realQueue: typeof env.ENRICHMENT;

beforeEach(() => {
  held = [];
  realQueue = env.ENRICHMENT;
  env.ENRICHMENT = {
    send: async (body: EnrichmentJob) => void held.push(body),
    sendBatch: async () => {
      throw new Error('nothing here sends a batch');
    },
  } as unknown as typeof env.ENRICHMENT;
});

/** Lets what a change queues after it has answered settle. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 150));

afterEach(async () => {
  await settled();
  env.ENRICHMENT = realQueue;
});

const envelope = () => ({ commandId: nextId(), issuedAt: '2026-11-19T10:00:00.000Z', workspaceId: WORKSPACE_ID });

const THREE_PARAGRAPHS = 'Pay the rent before friday.\n\nBook the ferry to texel for the 7:45 boat.\n\nAsk Sam whether the quote is final.';
/** What the original holds once the first two paragraphs are taken. */
const WHAT_IS_LEFT = 'Ask Sam whether the quote is final.';

async function aNote(message = THREE_PARAGRAPHS): Promise<string> {
  const itemId = nextId();
  expect((await postChange('capture_item', { ...envelope(), itemId, message })).status).toBe(200);
  return itemId;
}

type Child = { itemId: string; title: string; blockIds: string[] };

/** A Split of the first two paragraphs into an Item each, the tickbox as `tidy` says (absent from an older tab). */
async function splitTwo(original: string, tidy?: boolean): Promise<{ rent: string; ferry: string; children: Child[] }> {
  const [rent, ferry] = [nextId(), nextId()];
  const children = [
    { itemId: rent, title: 'Pay the rent', blockIds: ['b0'] },
    { itemId: ferry, title: 'Book the ferry', blockIds: ['b1'] },
  ];
  const sent = await postChange('split_item', {
    ...envelope(),
    itemId: original,
    was: THREE_PARAGRAPHS,
    children,
    originalBlockIds: ['b2'],
    placement: 'beside',
    ...(tidy === undefined ? {} : { tidy }),
  });
  expect(sent.status).toBe(200);
  return { rent, ferry, children };
}

const tidyJobs = () => held.filter((job) => job.kind === 'tidy-a-description');

/** Delivers every tidy held through the real consumer, one after the other. */
async function tidiesDelivered(): Promise<void> {
  const asked = tidyJobs();
  held = held.filter((job) => job.kind !== 'tidy-a-description');
  for (const job of asked) await handleQueue(batchOf(job), env);
}

async function waitForTidies(count: number): Promise<void> {
  await vi.waitFor(() => expect(tidyJobs()).toHaveLength(count), { timeout: 15_000, interval: 25 });
}

const shown = async (itemId: string) =>
  (await inTheStore((sql) => sql.exec<{ title: string; description: string | null }>('SELECT title, description FROM items WHERE id = ?', itemId).toArray()))[0]!;

/** What Cockpit changed, as the store holds it, for one Item. */
const recorded = async (itemId: string) =>
  inTheStore((sql) =>
    sql
      .exec<{
        status: string;
        looks_at: string | null;
        title_before: string;
        title_after: string | null;
        description_before: string | null;
        description_after: string | null;
        message: string | null;
      }>('SELECT status, looks_at, title_before, title_after, description_before, description_after, message FROM rewrite_history WHERE item_id = ? AND looks_at = ?', itemId, 'description')
      .toArray(),
  );

describe('Triage', () => {
  describe('with the tickbox on, every Item of the Split is queued one description-only rewrite, and no title changes', () => {
    it('queues one for the original and one for each of two new Items', async () => {
      const original = await aNote();

      const { rent, ferry } = await splitTwo(original, true);

      await waitForTidies(3);
      await settled();
      expect(tidyJobs().map((job) => job.itemId).sort()).toEqual([original, rent, ferry].sort());
      expect(tidyJobs()).toHaveLength(3);
    });

    it('queues none where the tickbox is off, and leaves each Item holding its paragraphs as cut', async () => {
      const original = await aNote();

      const { rent } = await splitTwo(original, false);
      await settled();

      expect(tidyJobs()).toEqual([]);
      expect(await shown(rent)).toMatchObject({ title: 'Pay the rent', description: 'Pay the rent before friday.' });
      expect(await shown(original)).toMatchObject({ description: WHAT_IS_LEFT });
    });

    it('queues none, and no clean-up over the titles either, from a tab that sends no choice', async () => {
      const original = await aNote();
      held = [];

      await splitTwo(original);
      await settled();

      expect(tidyJobs()).toEqual([]);
      expect(held.filter((job) => job.kind === 'clean-up-a-note' && (job as { triggeredBy?: string }).triggeredBy === 'split-in-app')).toEqual([]);
    });

    it('queues 21 for a note cut into the 20 Items most a Split makes, and its original', async () => {
      const paragraphs = Array.from({ length: 21 }, (_, at) => `Paragraph number ${at}.`);
      const original = await aNote(paragraphs.join('\n\n'));
      const children = paragraphs.slice(1).map((_, at) => ({ itemId: nextId(), title: `Part ${at + 1}`, blockIds: [`b${at + 1}`] }));

      expect(
        (
          await postChange('split_item', { ...envelope(), itemId: original, was: paragraphs.join('\n\n'), children, originalBlockIds: ['b0'], placement: 'beside', tidy: true })
        ).status,
      ).toBe(200);

      await waitForTidies(21);
      await settled();
      expect(tidyJobs()).toHaveLength(21);
    });

    it('records each as an attempt that looks at the description alone, from the words it holds now', async () => {
      const original = await aNote();

      const { rent } = await splitTwo(original, true);
      await waitForTidies(3);

      expect(await recorded(rent)).toEqual([
        expect.objectContaining({ status: 'pending', looks_at: 'description', title_before: 'Pay the rent', description_before: 'Pay the rent before friday.' }),
      ]);
      expect(await recorded(original)).toEqual([expect.objectContaining({ description_before: WHAT_IS_LEFT })]);
    });
  });

  describe('a tidy writes only while the description is still what it was when it was queued', () => {
    it('writes it, recorded as rewritten with the words before and after, and leaves the title', async () => {
      const original = await aNote();
      const { rent } = await splitTwo(original, true);
      await waitForTidies(3);
      tidying.answer = { language: 'English', description: 'Pay the rent before Friday.' };

      await tidiesDelivered();

      expect(await shown(rent)).toEqual({ title: 'Pay the rent', description: 'Pay the rent before Friday.' });
      expect(await recorded(rent)).toEqual([
        {
          status: 'rewritten',
          looks_at: 'description',
          title_before: 'Pay the rent',
          title_after: 'Pay the rent',
          description_before: 'Pay the rent before friday.',
          description_after: 'Pay the rent before Friday.',
          message: expect.any(String),
        },
      ]);
      // Asked of the words it held, under the title it has.
      expect(tidying.asked.map((call) => call.item).some((sent) => sent.includes('"Pay the rent before friday."') && sent.includes('"Pay the rent"'))).toBe(true);
    });

    it('writes nothing, and says it left it as it was, where the person edited it first', async () => {
      const original = await aNote();
      const { rent } = await splitTwo(original, true);
      await waitForTidies(3);
      expect((await postChange('set_description', { ...envelope(), itemId: rent, description: 'My own words' })).status).toBe(200);

      await tidiesDelivered();

      expect(await shown(rent)).toMatchObject({ description: 'My own words' });
      expect(await recorded(rent)).toEqual([expect.objectContaining({ status: 'left-as-is', description_after: null })]);
    });

    it('writes nothing, and asks nothing, where Undo dismissed the Item first', async () => {
      const original = await aNote();
      const { rent, ferry, children } = await splitTwo(original, true);
      await waitForTidies(3);
      expect(
        (
          await postChange('unsplit_item', {
            ...envelope(),
            itemId: original,
            description: THREE_PARAGRAPHS,
            kept: WHAT_IS_LEFT,
            children: children.map((child) => ({ itemId: child.itemId, additionIds: [], attachmentIds: [] })),
          })
        ).status,
      ).toBe(200);

      await tidiesDelivered();

      expect(await shown(original)).toMatchObject({ description: THREE_PARAGRAPHS });
      expect(await shown(rent)).toMatchObject({ description: 'Pay the rent before friday.' });
      expect(await recorded(ferry)).toEqual([expect.objectContaining({ status: 'left-as-is', description_after: null })]);
      expect(tidying.asked.some((call) => call.item.includes('Pay the rent before friday'))).toBe(false);
    });

    it('writes nothing over the restored words of the original where Undo came before the tidies were queued', async () => {
      const original = await aNote();
      const { rent, ferry, children } = await splitTwo(original, false);
      await postChange('unsplit_item', {
        ...envelope(),
        itemId: original,
        description: THREE_PARAGRAPHS,
        kept: WHAT_IS_LEFT,
        children: children.map((child) => ({ itemId: child.itemId, additionIds: [], attachmentIds: [] })),
      });

      // What the route hands over: the words the Split left, not what the Items hold by the time this runs.
      await enqueueDescriptionTidies(
        env,
        ACCOUNT_NAME,
        [
          { itemId: original, description: WHAT_IS_LEFT },
          { itemId: rent, description: 'Pay the rent before friday.' },
        ],
        'split-in-app',
      );
      await tidiesDelivered();

      expect(await shown(original)).toMatchObject({ description: THREE_PARAGRAPHS });
      expect(await recorded(original)).toEqual([expect.objectContaining({ status: 'left-as-is', description_before: WHAT_IS_LEFT, description_after: null })]);
      expect(tidying.asked.some((call) => call.item.includes('Ask Sam'))).toBe(false);
    });

    it('writes nothing over the original where Undo left its words as they were, before or after the tidies were queued', async () => {
      const original = await aNote();
      const { rent, children } = await splitTwo(original, false);
      await postChange('unsplit_item', {
        ...envelope(),
        itemId: original,
        description: THREE_PARAGRAPHS,
        kept: WHAT_IS_LEFT,
        children: children.map((child) => ({ itemId: child.itemId, additionIds: [], attachmentIds: [] })),
      });

      // The words the Split left for the original are the ones it holds again, as when the Split took only a file.
      await enqueueDescriptionTidies(env, ACCOUNT_NAME, [{ itemId: original, description: THREE_PARAGRAPHS }, { itemId: rent, description: 'Pay the rent before friday.' }], 'split-in-app');
      await tidiesDelivered();

      expect(await shown(original)).toMatchObject({ description: THREE_PARAGRAPHS });
      expect(await recorded(original)).toEqual([expect.objectContaining({ status: 'left-as-is', description_after: null })]);
      expect(tidying.asked).toEqual([]);
    });

    it('queues nothing for a new Item whose words are its title', async () => {
      const original = await aNote();
      const { rent } = await splitTwo(original, false);

      await enqueueDescriptionTidies(env, ACCOUNT_NAME, [{ itemId: original, description: WHAT_IS_LEFT }, { itemId: rent, description: 'Pay the rent' }], 'split-in-app');

      expect(tidyJobs().map((job) => job.itemId)).toEqual([original]);
    });

    it('writes nothing, and says it failed, where Claude fails, asking the queue to try again', async () => {
      const original = await aNote();
      const { rent } = await splitTwo(original, true);
      await waitForTidies(3);
      tidying.fails = true;
      let retried = false;
      const failing = batchOf(tidyJobs().find((job) => job.itemId === rent)!);
      failing.messages[0]!.retry = () => {
        retried = true;
      };

      await handleQueue(failing, env);

      expect(retried).toBe(true);
      expect(await shown(rent)).toMatchObject({ description: 'Pay the rent before friday.' });
      expect(await recorded(rent)).toEqual([expect.objectContaining({ status: 'failed', description_after: null })]);
    });

    it('writes nothing where the description changes while Claude is reading it', async () => {
      const original = await aNote();
      const { rent } = await splitTwo(original, true);
      await waitForTidies(3);
      tidying.during = async () => {
        tidying.during = null;
        expect((await postChange('set_description', { ...envelope(), itemId: rent, description: 'Typed while it read' })).status).toBe(200);
      };

      await handleQueue(batchOf(tidyJobs().find((job) => job.itemId === rent)!), env);

      expect(await shown(rent)).toMatchObject({ description: 'Typed while it read' });
      expect(await recorded(rent)).toEqual([expect.objectContaining({ status: 'left-as-is' })]);
    });

    it('leaves the record of a tidy that landed as it is when the same message is delivered again', async () => {
      const original = await aNote();
      const { rent } = await splitTwo(original, true);
      await waitForTidies(3);
      const job = tidyJobs().find((one) => one.itemId === rent)!;
      await handleQueue(batchOf(job), env);

      await handleQueue(batchOf(job), env);

      expect(await recorded(rent)).toEqual([expect.objectContaining({ status: 'rewritten', description_after: 'A tidied description.' })]);
    });
  });

  describe('Undo puts the original’s text back while it reads as the Split or its own tidy left it', () => {
    const undoOf = (original: string, children: Child[], kept: string | null = WHAT_IS_LEFT) =>
      postChange('unsplit_item', {
        ...envelope(),
        itemId: original,
        description: THREE_PARAGRAPHS,
        kept,
        children: children.map((child) => ({ itemId: child.itemId, additionIds: [], attachmentIds: [] })),
      });

    it('restores it before the tidy lands, and the tidy then writes nothing over it', async () => {
      const original = await aNote();
      const { children } = await splitTwo(original, true);
      await waitForTidies(3);

      expect((await undoOf(original, children)).status).toBe(200);
      await tidiesDelivered();

      expect((await shown(original)).description).toBe(THREE_PARAGRAPHS);
    });

    it('restores it after the tidy landed', async () => {
      const original = await aNote();
      const { children } = await splitTwo(original, true);
      await waitForTidies(3);
      await tidiesDelivered();
      expect((await shown(original)).description).toBe('A tidied description.');

      const undone = await undoOf(original, children);

      expect(await undone.json()).toMatchObject({ applied: true });
      expect((await shown(original)).description).toBe(THREE_PARAGRAPHS);
    });

    it('keeps the person’s edit made after the tidy landed', async () => {
      const original = await aNote();
      const { children } = await splitTwo(original, true);
      await waitForTidies(3);
      await tidiesDelivered();
      expect((await postChange('set_description', { ...envelope(), issuedAt: '2026-11-19T10:05:00.000Z', itemId: original, description: 'My own words now.' })).status).toBe(200);

      expect((await undoOf(original, children)).status).toBe(200);

      expect((await shown(original)).description).toBe('My own words now.');
    });

    it('keeps words a rewrite left that this Split did not queue', async () => {
      const original = await aNote();
      const { children } = await splitTwo(original, true);
      await waitForTidies(3);
      await tidiesDelivered();

      // An Undo naming other words than the ones this tidy started from.
      expect((await undoOf(original, children, 'Words some other Split left.')).status).toBe(200);

      expect((await shown(original)).description).toBe('A tidied description.');
    });
  });
});
