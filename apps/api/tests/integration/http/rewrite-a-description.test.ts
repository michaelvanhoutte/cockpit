import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { REWRITE_TEXT_READ, type CommandResult } from '@cockpit/shared';
import { KNOWS_REWRITE_ROWS_HEADER } from '@cockpit/shared';
import { WORKSPACE_ID, asUser, inTheStore } from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { aModelThatReads, batchOf, nextId, postChange, rewriting } from './note-cleanup.support.js';

/**
 * L2: *Rewrite* on an Item's form ("Item form: a description can't be rewritten once words were added at its end…", issue 2160)
 * through the real Worker, the real consumer and the real store, with the model faked at the network boundary and the queue held at its
 * binding, drained by hand. The ask that answers at once, the row of what Cockpit changed it opens, the one job it queues and the guard
 * that writes the result only while the description is still the one asked about are the store's. Whether the real model keeps every
 * fact is the contract tier's (tests/contract/rewrite-a-description.v1.test.ts).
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
/** An edit later than the capture, so it is not read as stale. */
const LATER = '2026-11-19T10:05:00.000Z';

const SKYSCRAPERS = 'Skyscrapers partnership.\n\nThe founder wants a warm tone.\n\n## How to tell my story\n\nOpen with the 1962 shipyard photo.';

async function anItem(description: string = SKYSCRAPERS): Promise<string> {
  const itemId = nextId();
  expect((await postChange('capture_item', { ...envelope(), itemId, message: 'Skyscrapers partnership' })).status).toBe(200);
  expect((await postChange('set_description', { ...envelope(), issuedAt: LATER, itemId, description })).status).toBe(200);
  return itemId;
}

const ask = (itemId: string, attemptId = nextId(), workspaceId = WORKSPACE_ID) =>
  postChange('ask_for_a_rewrite', { ...envelope(), workspaceId, itemId, attemptId });

const jobs = () => held.filter((job) => job.kind === 'rewrite-a-description');

async function waitForJobs(count: number): Promise<void> {
  await vi.waitFor(() => expect(jobs()).toHaveLength(count), { timeout: 15_000, interval: 25 });
}

/** Delivers every rewrite held through the real consumer, one after the other. */
async function deliveredAll(): Promise<void> {
  const asked = jobs();
  held = held.filter((job) => job.kind !== 'rewrite-a-description');
  for (const job of asked) await handleQueue(batchOf(job), env);
}

const shown = async (itemId: string) =>
  (await inTheStore((sql) => sql.exec<{ description: string | null }>('SELECT description FROM items WHERE id = ?', itemId).toArray()))[0]!.description;

/** What Cockpit changed, as the store holds it, for one Item. */
const recorded = async (itemId: string) =>
  inTheStore((sql) =>
    sql
      .exec<{
        id: string;
        status: string;
        looks_at: string | null;
        description_before: string | null;
        description_after: string | null;
        message: string | null;
      }>('SELECT id, status, looks_at, description_before, description_after, message FROM rewrite_history WHERE item_id = ? AND looks_at = ?', itemId, 'rewrite')
      .toArray(),
  );

describe('Triage', () => {
  describe('asking for a rewrite answers at once, and the description changes only when Claude’s text lands on the description that was asked about', () => {
    it('opens a row holding the description and queues one job, leaving the description as it is', async () => {
      const itemId = await anItem();
      const attemptId = nextId();

      const answer = await ask(itemId, attemptId);

      expect(answer.status).toBe(200);
      expect(await answer.json()).toMatchObject({ applied: true });
      await waitForJobs(1);
      expect(jobs()[0]).toMatchObject({ kind: 'rewrite-a-description', itemId, attemptId });
      expect(await shown(itemId)).toBe(SKYSCRAPERS);
      expect(await recorded(itemId)).toEqual([{ id: attemptId, status: 'pending', looks_at: 'rewrite', description_before: SKYSCRAPERS, description_after: null, message: null }]);
      expect(rewriting.asked).toEqual([]);
    });

    it('writes Claude’s text when the job lands, and the row says it was rewritten, with the words before and after', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      rewriting.answer = { language: 'English', description: 'The founder wants a warm tone, so open with the 1962 shipyard photo.' };

      await deliveredAll();

      expect(await shown(itemId)).toBe('The founder wants a warm tone, so open with the 1962 shipyard photo.');
      expect(await recorded(itemId)).toEqual([
        expect.objectContaining({ status: 'rewritten', description_before: SKYSCRAPERS, description_after: 'The founder wants a warm tone, so open with the 1962 shipyard photo.' }),
      ]);
      expect(rewriting.asked).toHaveLength(1);
      expect(rewriting.asked[0]!.item).toContain('Skyscrapers partnership');
      expect(rewriting.asked[0]!.item).toContain('1962 shipyard photo');
    });

    it('writes nothing when the description was edited between the ask and the landing, and the row says it changed since', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      expect((await postChange('set_description', { ...envelope(), issuedAt: '2026-11-19T10:10:00.000Z', itemId, description: 'Typed after the ask.' })).status).toBe(200);

      await deliveredAll();

      expect(await shown(itemId)).toBe('Typed after the ask.');
      expect(await recorded(itemId)).toEqual([expect.objectContaining({ status: 'left-as-is', description_after: null, message: expect.stringContaining('changed the description since it was asked for') })]);
      expect(rewriting.asked).toEqual([]);
    });

    it('logs the end of a rewrite that wrote nothing as a change, so the stream announces it to a tab reading Rewriting…', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      expect((await postChange('set_description', { ...envelope(), issuedAt: '2026-11-19T10:10:00.000Z', itemId, description: 'Typed after the ask.' })).status).toBe(200);
      const loggedBefore = await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM commands WHERE name = ?', 'settle_a_rewrite').toArray());

      await deliveredAll();

      const logged = await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM commands WHERE name = ?', 'settle_a_rewrite').toArray());
      expect(logged[0]!.n - loggedBefore[0]!.n).toBe(1);
    });

    it('serves a rewrite as a description row to a tab that did not say it knows rewrites, which would fail to read the history otherwise', async () => {
      const itemId = await anItem();
      const attemptId = nextId();
      await ask(itemId, attemptId);
      const read = async (headers: Record<string, string>) =>
        ((await (await asUser(`http://cockpit.test/v1/items/${itemId}/rewrite-history`, { headers })).json()) as { entries: { id: string; looksAt: string }[] }).entries.find((row) => row.id === attemptId)?.looksAt;

      expect(await read({})).toBe('description');
      expect(await read({ [KNOWS_REWRITE_ROWS_HEADER]: '1' })).toBe('rewrite');
    });

    it('leaves a rewrite out of the Workspace-wide history, so it does not crowd out what the Inbox’s notes were proposed', async () => {
      const itemId = await anItem();
      await ask(itemId);

      const entries = ((await (await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/rewrite-history`, { headers: { [KNOWS_REWRITE_ROWS_HEADER]: '1' } })).json()) as { entries: { itemId: string; looksAt: string | null }[] }).entries;

      expect(entries.filter((row) => row.itemId === itemId && row.looksAt === 'rewrite')).toEqual([]);
    });

    it('writes nothing when the description is edited while Claude is reading it', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      rewriting.during = async () => {
        rewriting.during = null;
        expect((await postChange('set_description', { ...envelope(), issuedAt: '2026-11-19T10:10:00.000Z', itemId, description: 'Typed while it read.' })).status).toBe(200);
      };

      await deliveredAll();

      expect(await shown(itemId)).toBe('Typed while it read.');
      expect(await recorded(itemId)).toEqual([expect.objectContaining({ status: 'left-as-is', description_after: null })]);
    });

    it('writes nothing when the Item was dismissed between the ask and the landing', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      expect((await postChange('set_dismissed', { ...envelope(), issuedAt: LATER, itemId, dismissed: true })).status).toBe(200);

      await deliveredAll();

      expect(await shown(itemId)).toBe(SKYSCRAPERS);
      expect(await recorded(itemId)).toEqual([expect.objectContaining({ status: 'left-as-is', description_after: null })]);
      expect(rewriting.asked).toEqual([]);
    });

    it('costs one Claude call when asked twice a few seconds apart', async () => {
      const itemId = await anItem();
      const first = nextId();

      const one = await ask(itemId, first);
      const two = await ask(itemId);
      await settled();
      await deliveredAll();

      expect(await one.json()).toMatchObject({ applied: true });
      expect(await two.json()).toMatchObject({ applied: false });
      expect(await recorded(itemId)).toEqual([expect.objectContaining({ id: first, status: 'rewritten' })]);
      expect(rewriting.asked).toHaveLength(1);
    });

    it('is asked again once a rewrite of it has settled', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      await deliveredAll();

      const again = await ask(itemId);

      expect(await again.json()).toMatchObject({ applied: true });
      expect(await recorded(itemId)).toHaveLength(2);
    });

    it('reads a pending row as lost once its time is up, so a job that never ran does not turn every later ask away', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      // Asked long before the time a job is waited for.
      await inTheStore((sql) => sql.exec('UPDATE rewrite_history SET attempted_at = ? WHERE item_id = ?', '2020-01-01T00:00:00.000Z', itemId));

      const again = await ask(itemId);

      expect(await again.json()).toMatchObject({ applied: true });
    });

    it('writes nothing twice when the job is delivered again after it landed', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      const job = jobs()[0]!;
      await handleQueue(batchOf(job), env);
      const landed = await shown(itemId);
      rewriting.answer = { language: 'English', description: 'A second text that must never land.' };

      await handleQueue(batchOf(job), env);

      expect(await shown(itemId)).toBe(landed);
      expect(rewriting.asked).toHaveLength(1);
      expect(await recorded(itemId)).toEqual([expect.objectContaining({ status: 'rewritten', description_after: landed })]);
    });

    it('refuses a finished Item, and says why', async () => {
      const itemId = await anItem();
      expect((await postChange('set_done', { ...envelope(), issuedAt: LATER, itemId, done: true })).status).toBe(200);

      const answer = (await (await ask(itemId)).json()) as CommandResult;

      expect(answer).toMatchObject({ applied: false, notRewritten: 'a finished Item is not rewritten' });
      await settled();
      expect(jobs()).toEqual([]);
      expect(await recorded(itemId)).toEqual([]);
    });

    it('does not find an Item through another Workspace', async () => {
      const itemId = await anItem();
      const elsewhere = nextId();
      expect((await postChange('create_workspace', { ...envelope(), workspaceId: elsewhere, panelId: nextId(), name: 'Elsewhere' })).status).toBe(200);

      const answer = await ask(itemId, nextId(), elsewhere);

      expect(answer.status).toBe(404);
      await settled();
      expect(jobs()).toEqual([]);
    });
  });

  describe('a rewrite that cannot be whole does not happen, and says why', () => {
    it('refuses a description of 20,001 characters at the ask, with the reason', async () => {
      const itemId = await anItem('a'.repeat(REWRITE_TEXT_READ + 1));

      const answer = (await (await ask(itemId)).json()) as CommandResult;

      expect(answer).toMatchObject({ applied: false, notRewritten: expect.stringContaining('over 20,000 characters') });
      await settled();
      expect(jobs()).toEqual([]);
      expect(await recorded(itemId)).toEqual([]);
    });

    it('runs on exactly 20,000 characters, and sends all of them to Claude', async () => {
      const description = `${'b'.repeat(REWRITE_TEXT_READ - 1)}z`;
      const itemId = await anItem(description);

      expect(await (await ask(itemId)).json()).toMatchObject({ applied: true });
      await waitForJobs(1);
      await deliveredAll();

      expect(rewriting.asked).toHaveLength(1);
      expect(rewriting.asked[0]!.item).toContain(`${'b'.repeat(REWRITE_TEXT_READ - 1)}z"`);
    });

    it('refuses an Item with no description at the ask', async () => {
      const itemId = await anItem('x');
      expect((await postChange('set_description', { ...envelope(), issuedAt: '2026-11-19T10:10:00.000Z', itemId, description: null })).status).toBe(200);

      const answer = (await (await ask(itemId)).json()) as CommandResult;

      expect(answer).toMatchObject({ applied: false, notRewritten: 'there is no description to rewrite' });
      await settled();
      expect(jobs()).toEqual([]);
    });

    it('discards an answer cut off by the token limit, and the row says it was not rewritten', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      // Cut off mid-answer, the text is a part of the description that still parses.
      rewriting.stopReason = 'max_tokens';

      await deliveredAll();

      expect(await shown(itemId)).toBe(SKYSCRAPERS);
      expect(await recorded(itemId)).toEqual([expect.objectContaining({ status: 'left-as-is', description_after: null, message: expect.stringContaining('cut off by the token limit') })]);
    });

    /** One delivery of the job, the queue's `attempts`-th, noting whether it asked to be tried again. */
    async function deliveredAs(job: EnrichmentJob, attempts: number): Promise<{ retried: boolean }> {
      const said = { retried: false };
      const batch = batchOf(job, () => {
        said.retried = true;
      });
      (batch.messages[0] as { attempts: number }).attempts = attempts;
      await handleQueue(batch, env);
      return said;
    }

    it('keeps it Rewriting… where Claude fails and the queue will try again, and rewrites it on the next try', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      const job = jobs()[0]!;
      rewriting.fails = true;

      expect(await deliveredAs(job, 1)).toEqual({ retried: true });
      expect(await recorded(itemId)).toEqual([expect.objectContaining({ status: 'pending' })]);

      rewriting.fails = false;
      rewriting.answer = { language: 'English', description: 'Rewritten on the second try.' };
      expect(await deliveredAs(job, 2)).toEqual({ retried: false });

      expect(await shown(itemId)).toBe('Rewritten on the second try.');
      expect(await recorded(itemId)).toEqual([expect.objectContaining({ status: 'rewritten' })]);
    });

    it('leaves the description as it was, and says so, where Claude fails on the queue’s last try', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      rewriting.fails = true;

      // The delivery after the last retry wrangler.jsonc allows (`QUEUE_RETRIES`, 3).
      await deliveredAs(jobs()[0]!, 4);

      expect(await shown(itemId)).toBe(SKYSCRAPERS);
      expect(await recorded(itemId)).toEqual([expect.objectContaining({ status: 'failed', description_after: null })]);
    });

    it('leaves the description as it was, and says so, where Claude refuses', async () => {
      const itemId = await anItem();
      await ask(itemId);
      await waitForJobs(1);
      rewriting.stopReason = 'refusal';

      await deliveredAll();

      expect(await shown(itemId)).toBe(SKYSCRAPERS);
      expect(await recorded(itemId)).toEqual([expect.objectContaining({ status: 'left-as-is', description_after: null, message: expect.stringContaining('declined') })]);
    });

    it('queues nothing, and says there is no key, where the deployment has none', async () => {
      const itemId = await anItem();
      const key = env.ANTHROPIC_API_KEY ?? '';
      env.ANTHROPIC_API_KEY = '';
      try {
        expect(await (await ask(itemId)).json()).toMatchObject({ applied: true });
        await vi.waitFor(async () => expect((await recorded(itemId))[0]?.status).toBe('left-as-is'), { timeout: 15_000, interval: 25 });
      } finally {
        env.ANTHROPIC_API_KEY = key;
      }

      expect(jobs()).toEqual([]);
      expect(await shown(itemId)).toBe(SKYSCRAPERS);
      expect((await recorded(itemId))[0]!.message).toMatch(/^not rewritten: /);
    });
  });
});
