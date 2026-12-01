import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { ACCOUNT_NAME, WORKSPACE_ID, asUser, inStoreAsItIs, inTheStore } from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { aModelThatReads, asked, batchOf, captureANote, merging, nextId, offering, postChange, proposing, splitting } from './note-cleanup.support.js';
import { connected, mcp } from './connected-apps.support.js';

/**
 * L2: the parent story is gone ("Parent story: Claude rewrites a parent's
 * description from its children…", issue 2084), through the real Worker, the
 * real consumer and the real store, with the model faked at the network
 * boundary and the queue held at its binding, drained by hand.
 *
 * Every parent here is **one whose stored row still says it keeps its story**
 * and holds a description Claude wrote, as the store of the release before
 * left it: the columns stay in place, unread and unwritten, so nothing may
 * change them. Combine under a new parent asks Claude for nothing.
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

const STORY = 'Claude wrote this when the setting was on.';
const WAITING = 'A new version Claude left for a Review.';

/** Lets what a change queues after it has answered settle, for a case that expects nothing more. */
async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 150));
}

/** What a new Item asks for as any Item does (what to do with it, what it means): neither writes its title or description. */
const TEXT_FREE_JOBS: string[] = ['propose-for-claude', 'read-what-a-note-means'];
/** What a rewrite of a story would have been asked as: none is ever queued now. */
const rewrites = () => held.filter((job) => job.kind === 'rewrite-story');

/** Every call the faked model has answered, of every kind. */
const modelCalls = () => asked.length + proposing.asked.length + offering.asked.length + merging.asked.length + splitting.asked.length;

async function aNote(message = 'A note about the crossing'): Promise<string> {
  const itemId = nextId();
  await captureANote({ itemId, message });
  return itemId;
}

/** A parent as the store of the release before left it: the setting on, a description Claude wrote, and a new version waiting for a Review. */
async function aParentThatOnceKeptItsStory(): Promise<string> {
  const parentId = await aNote('Chapter 3');
  await inTheStore((sql) =>
    sql.exec(
      'UPDATE items SET keeps_story = 1, description = ?, story_proposal = ?, story_proposed_at = ? WHERE id = ?',
      STORY,
      WAITING,
      '2026-11-18T09:00:00.000Z',
      parentId,
    ),
  );
  return parentId;
}

async function rowOf(itemId: string) {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ title: string; description: string | null; texts_settled_at: string | null; keeps_story: number; story_proposal: string | null; story_proposed_at: string | null }>(
        'SELECT title, description, texts_settled_at, keeps_story, story_proposal, story_proposed_at FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
  return rows[0]!;
}

async function combine(childIds: string[], description: string | null = null, extra: Record<string, unknown> = {}): Promise<string> {
  const parentId = nextId();
  const sent = { ...envelope(), parentId, title: 'Storm scene', description, childIds, panelId: null, dashboardId: null, ...extra };
  expect((await postChange('combine_under_new_parent', sent)).status).toBe(200);
  return parentId;
}

describe('Triage', () => {
  describe("a parent's description never changes when an Item joins or leaves it, whatever its stored setting", () => {
    const addTo = async (parentId: string, childIds: string[]) =>
      expect((await postChange('add_children', { ...envelope(), parentId, childIds })).status).toBe(200);

    it.each([
      {
        situation: 'an Item is put inside it with Add as child of…',
        happens: async (parentId: string) => addTo(parentId, [await aNote('Storm scene')]),
      },
      {
        situation: 'an Item is dragged inside it',
        happens: async (parentId: string) => {
          const child = await aNote('Storm scene');
          expect((await postChange('put_inside', { ...envelope(), parentId, childIds: [child], order: [child], leaves: [] })).status).toBe(200);
        },
      },
      {
        situation: 'an Item is taken out of it',
        happens: async (parentId: string) => {
          const child = await aNote('Storm scene');
          await addTo(parentId, [child]);
          expect((await postChange('remove_child', { ...envelope(), parentId, childId: child })).status).toBe(200);
        },
      },
      {
        situation: 'an Item is moved from it to the Inbox',
        happens: async (parentId: string) => {
          const child = await aNote('Storm scene');
          await addTo(parentId, [child]);
          expect((await postChange('move_item_to_panel', { ...envelope(), itemId: child, panelId: null, order: [] })).status).toBe(200);
        },
      },
      {
        situation: 'a child is dismissed, and brought back',
        happens: async (parentId: string) => {
          const child = await aNote('Storm scene');
          await addTo(parentId, [child]);
          expect((await postChange('set_dismissed', { ...envelope(), itemId: child, dismissed: true })).status).toBe(200);
          expect((await postChange('set_dismissed', { ...envelope(), itemId: child, dismissed: false })).status).toBe(200);
        },
      },
      {
        situation: 'its children are merged, and the Merge is undone',
        happens: async (parentId: string) => {
          const [a, b] = [await aNote('Alpha'), await aNote('Bravo')];
          await addTo(parentId, [a, b]);
          const merged = nextId();
          expect((await postChange('merge_items', { ...envelope(), itemId: merged, originalIds: [a, b], title: 'T', description: 'D' })).status).toBe(200);
          expect((await postChange('unmerge_items', { ...envelope(), itemId: merged, originalIds: [a, b] })).status).toBe(200);
        },
      },
      {
        situation: 'Combine puts the new parent inside it, beside the first Item picked',
        happens: async (parentId: string) => {
          const [first, second] = [await aNote('Storm scene'), await aNote('Ferry scene')];
          await addTo(parentId, [first, second]);
          await combine([first, second]);
        },
      },
      {
        situation: 'a connected app deletes a child over MCP',
        happens: async (parentId: string) => {
          const child = await aNote('Storm scene');
          await addTo(parentId, [child]);
          const { token } = await connected();
          expect((await mcp(token, 'tools/call', { name: 'delete_item', arguments: { id: child } })).status).toBe(200);
        },
      },
      {
        situation: 'a connected app moves a child to the Inbox over MCP',
        happens: async (parentId: string) => {
          const child = await aNote('Storm scene');
          await addTo(parentId, [child]);
          const { token } = await connected();
          expect((await mcp(token, 'tools/call', { name: 'update_item', arguments: { id: child, move_to_panel: 'Inbox' } })).status).toBe(200);
        },
      },
    ])('queues no rewrite and leaves its row as it was where $situation', async ({ happens }) => {
      const parentId = await aParentThatOnceKeptItsStory();
      const before = await rowOf(parentId);

      await happens(parentId);
      await settled();

      expect(rewrites()).toEqual([]);
      expect(await rowOf(parentId)).toEqual(before);
    });
  });

  describe('Combine under a new parent gives it the title the tab sent and, as its description, only what you added, and asks Claude to write neither', () => {
    it('stores what you typed as its description and queues nothing that writes its texts', async () => {
      const [first, second] = [await aNote('Storm scene'), await aNote('Ferry scene')];
      held = [];

      const parentId = await combine([first, second], 'Due Friday');
      await settled();

      expect(await rowOf(parentId)).toMatchObject({ title: 'Storm scene', description: 'Due Friday', keeps_story: 0, story_proposal: null });
      expect(held.filter((job) => job.kind === 'rewrite-story' || ('itemId' in job && job.itemId === parentId && !TEXT_FREE_JOBS.includes(job.kind)))).toEqual([]);
    });

    it('leaves its description empty when nothing was added, and queues nothing that writes its texts', async () => {
      const [first, second] = [await aNote('Storm scene'), await aNote('Ferry scene')];
      held = [];

      const parentId = await combine([first, second]);
      await settled();

      expect(await rowOf(parentId)).toMatchObject({ title: 'Storm scene', description: null });
      expect(held.filter((job) => job.kind === 'rewrite-story' || ('itemId' in job && job.itemId === parentId && !TEXT_FREE_JOBS.includes(job.kind)))).toEqual([]);
    });
  });

  describe('the setting and a waiting story are gone from what the app is sent', () => {
    it('carries neither on the Item whose stored row holds them', async () => {
      const parentId = await aParentThatOnceKeptItsStory();

      const snapshot = (await (await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as { items: Record<string, unknown>[] };
      const item = snapshot.items.find((one) => one.id === parentId)!;

      expect(item.description).toBe(STORY);
      expect(item).not.toHaveProperty('keepsStory');
      expect(item).not.toHaveProperty('storyProposal');
      expect(item).not.toHaveProperty('storyProposedAt');
    });
  });

  describe('a tab on an older release keeps working', () => {
    it.each([
      { command: 'set_keeps_story', body: { keepsStory: false } },
      { command: 'rewrite_story', body: {} },
      { command: 'use_story', body: { story: WAITING } },
      { command: 'keep_my_story', body: { story: WAITING } },
    ] as const)('accepts $command, applies nothing and queues nothing', async ({ command, body }) => {
      const parentId = await aParentThatOnceKeptItsStory();
      await postChange('add_children', { ...envelope(), parentId, childIds: [await aNote('Storm scene')] });
      held = [];
      const before = await rowOf(parentId);

      const response = await asUser(`http://cockpit.test/v1/commands/${command}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...envelope(), itemId: parentId, ...body }),
      });
      await settled();

      expect(response.status).toBe(200);
      expect(((await response.json()) as { applied: boolean }).applied).toBe(false);
      expect(held.filter((job) => job.kind === 'rewrite-story')).toEqual([]);
      expect(await rowOf(parentId)).toEqual(before);
    });

    it('accepts a Combine sent with the old story fields, and drops them unread', async () => {
      const [first, second] = [await aNote('Storm scene'), await aNote('Ferry scene')];

      const parentId = await combine([first, second], 'Due Friday', { keepsStory: true, story: 'ignored' });

      expect(await rowOf(parentId)).toMatchObject({ description: 'Due Friday', keeps_story: 0, story_proposal: null });
    });

    it('keeps only what was added after the older tab\'s "This brings together…" line', async () => {
      const [first, second] = [await aNote('Storm scene'), await aNote('Ferry scene')];

      const parentId = await combine([first, second], 'This brings together “Storm scene” and “Ferry scene”. Due Friday');

      expect(await rowOf(parentId)).toMatchObject({ description: 'Due Friday' });
    });

    it('ends a story job queued before the release without a call and without writing', async () => {
      const parentId = await aParentThatOnceKeptItsStory();
      await postChange('add_children', { ...envelope(), parentId, childIds: [await aNote('Storm scene')] });
      const before = await rowOf(parentId);
      const callsBefore = modelCalls();
      let retried = false;
      const queued = batchOf({
        kind: 'rewrite-story',
        accountName: ACCOUNT_NAME,
        itemId: parentId,
        ask: { at: '2026-11-19T10:00:00.000Z', id: nextId() },
        anyway: true,
        withTitle: true,
        triggeredBy: 'story-changed',
      } as unknown as EnrichmentJob);
      queued.messages[0]!.retry = () => {
        retried = true;
      };

      await handleQueue(queued, env);

      expect(retried).toBe(false);
      expect(modelCalls()).toBe(callsBefore);
      expect(await rowOf(parentId)).toEqual(before);
    });
  });
});
