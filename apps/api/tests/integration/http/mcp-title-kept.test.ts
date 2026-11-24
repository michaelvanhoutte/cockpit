import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { handleQueue } from '../../../src/jobs/index.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { connected, mcp } from './connected-apps.support.js';
import { SOMETHING_ELSE, aModelThatReads, asked, captureANote, isACleanUp, nextId, priorityOf, textsOf, theModelIs } from './note-cleanup.support.js';

/**
 * Integration level: a title an app gives `create_item` is kept ("Capture
 * reading: a note that names a thing, like "Categorie: Natuur", is retitled as a
 * task…", issue 1984). The capture comes in through the connected-app route, the
 * clean-up job is the one the queue hands over (`handleQueue`), and the store is
 * real; what is faked is the model, at the network (`note-cleanup.support.ts`).
 * That the real model writes no verb the note lacks is the contract tier's
 * (apps/api/tests/contract/clean-up-a-note.v20.test.ts).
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

afterEach(() => {
  env.ENRICHMENT = realQueue;
});

/** The clean-up of an Item, held back by the queue above, handed over as the queue would. */
async function cleanedUp(itemId: string): Promise<void> {
  let job: EnrichmentJob | undefined;
  await vi.waitFor(
    () => {
      job = held.find((one) => one.kind === 'clean-up-a-note' && one.itemId === itemId);
      expect(job).toBeDefined();
    },
    { timeout: 10_000, interval: 25 },
  );
  await handleQueue(
    {
      queue: 'cockpit-enrichment',
      messages: [
        {
          id: crypto.randomUUID(),
          timestamp: new Date('2026-11-13T10:00:00.000Z'),
          body: job,
          attempts: 1,
          ack: () => {},
          retry: () => {},
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as Parameters<typeof handleQueue>[0],
    env,
  );
}

/** What `create_item` made of the arguments, as the Item the clean-up then reads. */
async function created(args: Record<string, unknown>): Promise<string> {
  const { token } = await connected();
  const said = await mcp(token, 'tools/call', { name: 'create_item', arguments: { workspace: 'Workspace 1', ...args } });
  expect(said.status).toBe(200);
  const answer = ((await said.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
  expect(answer.isError).toBeFalsy();
  const itemId = /item=([0-9a-f-]{36})/.exec(answer.content.map((one) => one.text).join('\n'))?.[1];
  expect(itemId).toBeDefined();
  return itemId!;
}

describe('Capture', () => {
  describe('a title an app gives is kept for good', () => {
    it('keeps the title and the message as the description, and proposes no Next action, where the model would write others', async () => {
      theModelIs({ says: { ...SOMETHING_ELSE, nextAction: 'Do something else' } });
      const itemId = await created({ title: 'Quizvraag over de toonladder', message: 'Hoeveel noten heeft de pentatonische toonladder?' });

      await cleanedUp(itemId);

      expect(await textsOf(itemId)).toMatchObject({
        title: 'Quizvraag over de toonladder',
        description: 'Hoeveel noten heeft de pentatonische toonladder?',
        next_action: null,
      });
    });

    it('still sets the priority the message states, and leaves the texts as given', async () => {
      theModelIs({ says: { ...SOMETHING_ELSE, priority: 'high' } });
      const itemId = await created({ title: 'Quizvraag over de toonladder', message: 'Urgent: hoeveel noten heeft de pentatonische toonladder?' });

      await cleanedUp(itemId);

      expect((await priorityOf(itemId))?.priority).toBe('high');
      expect((await textsOf(itemId))?.title).toBe('Quizvraag over de toonladder');
    });

    it('makes no model call where every stated field is already given', async () => {
      theModelIs({ says: SOMETHING_ELSE });
      const itemId = await created({ title: 'Quizvraag', message: 'Een vraag', priority: 'normal', due_date: '2026-09-30' });

      await cleanedUp(itemId);

      expect(asked.filter(isACleanUp)).toHaveLength(0);
    });

    it('proposes the texts as before where no title is given', async () => {
      theModelIs({ says: SOMETHING_ELSE });
      const itemId = await created({ message: 'part 11 audit trail q for validation protocol' });

      await cleanedUp(itemId);

      expect((await textsOf(itemId))?.title).toBe(SOMETHING_ELSE.title);
    });

    it('still reads and retitles a title another front door gives, as a mail subject is', async () => {
      theModelIs({ says: SOMETHING_ELSE });
      const itemId = await captureANote({ itemId: nextId(), title: 'Subject of a mail', message: 'The text of the mail' });

      await cleanedUp(itemId);

      expect((await textsOf(itemId))?.title).toBe(SOMETHING_ELSE.title);
    });
  });
});
