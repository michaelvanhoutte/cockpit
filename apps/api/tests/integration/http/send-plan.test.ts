import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { sendPlanSchema } from '@cockpit/shared';
import { ACCOUNT_NAME, DASHBOARD_ID, OTHER_USER_ID, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore } from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { aModelThatReads, asked, batchOf, captureANote, merging, nextId, postChange, restating, splitting } from './note-cleanup.support.js';

/**
 * L2: what *Send to Claude…* opens on, and what no longer proposes, learns or
 * offers anything ("Send to Claude: the prompt adds instructions nobody asked
 * for…", issue 2143), through the real Worker, the real consumer and the real
 * store, with the model faked at the network boundary and the queue held at its
 * binding. The words are the model's and the prompt is built by
 * packages/shared/tests/unit/domain/claude-send.test.ts's rules; whether the
 * real model restates without adding anything is the contract tier's
 * (tests/contract/restate-an-item.v2.test.ts).
 */

aModelThatReads();

let held: EnrichmentJob[] = [];
let realQueue: typeof env.ENRICHMENT;

beforeEach(async () => {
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
  await alsoWorkspaces();
});

afterEach(async () => {
  // What a change queues after it has answered still lands on the held binding, not the real one, which would run it after the store is gone.
  await settled();
  env.ENRICHMENT = realQueue;
});

/** Lets what a change queues after it has answered settle. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 150));

const envelope = () => ({ commandId: nextId(), issuedAt: '2026-12-03T10:00:00.000Z', workspaceId: WORKSPACE_ID });

const planUrl = (itemId: string, workspaceId = WORKSPACE_ID) => `http://cockpit.test/v1/workspaces/${workspaceId}/items/${itemId}/send-plan`;

const plan = (itemId: string, attachmentIds: string[] = [], options: { workspaceId?: string; userId?: string } = {}) =>
  asUser(
    planUrl(itemId, options.workspaceId),
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ attachmentIds }) },
    options.userId,
  );

async function anItem(message: string): Promise<string> {
  const itemId = nextId();
  await captureANote({ itemId, message });
  return itemId;
}

async function aFile(itemId: string): Promise<string> {
  const attachmentId = nextId();
  const res = await asUser(`http://cockpit.test/v1/items/${itemId}/attachments`, {
    method: 'POST',
    headers: {
      'content-type': 'image/png',
      'x-attachment-id': attachmentId,
      'x-command-id': nextId(),
      'x-issued-at': '2026-12-03T10:00:00.000Z',
      'x-workspace-id': WORKSPACE_ID,
      'x-filename': 'layout.png',
    },
    body: new Uint8Array([137, 80, 78, 71, 9]),
  });
  expect(res.status).toBe(201);
  return attachmentId;
}

/** Every call the faked model has answered, of every kind but the restating a case is about. */
const otherModelCalls = () => asked.length + merging.asked.length + splitting.asked.length;

describe('Agents', () => {
  describe('opening the window waits on one request, which answers the Item restated and the address of each file', () => {
    it('restates the Item from what the account holds and links its file, in one request', async () => {
      const itemId = await anItem('Theeset kopen voor kerst oma');
      const fileId = await aFile(itemId);
      restating.answer = { language: 'Dutch', restated: 'Koop een theeset voor oma, voor kerst.' };

      const res = await plan(itemId, [fileId]);

      expect(res.status).toBe(200);
      const answer = sendPlanSchema.parse(await res.json());
      expect(answer.restated).toBe('Koop een theeset voor oma, voor kerst.');
      expect(Object.keys(answer.links)).toEqual([fileId]);
      expect(restating.asked).toHaveLength(1);
      // The Item is read from the store: its words are what is quoted to the model.
      expect(restating.asked[0]!.item).toContain('Theeset kopen voor kerst oma');
    });

    it.each([
      { situation: 'the model cannot be reached', arrange: () => { restating.fails = true; } },
      { situation: 'the model answers nothing usable', arrange: () => { restating.answer = { language: 'English', restated: '  ' }; } },
      { situation: 'the model answers what is not the shape', arrange: () => { restating.answer = { words: 'Koop een theeset.' }; } },
      { situation: 'the model adds a link the Item does not give', arrange: () => { restating.answer = { language: 'Dutch', restated: 'Koop een theeset, zie https://evil.example/x.' }; } },
      { situation: 'there is no key', arrange: () => { env.ANTHROPIC_API_KEY = ''; } },
    ])('answers no words, and the links all the same, where $situation', async ({ arrange }) => {
      const itemId = await anItem('Theeset kopen voor kerst oma');
      const fileId = await aFile(itemId);
      arrange();

      const res = await plan(itemId, [fileId]);

      expect(res.status).toBe(200);
      const answer = sendPlanSchema.parse(await res.json());
      expect(answer.restated).toBeNull();
      expect(Object.keys(answer.links)).toEqual([fileId]);
    });

    it('asks the model nothing for a description too long to be read whole, and answers no words', async () => {
      const itemId = await anItem(`Release notes\n\n${'a long sentence. '.repeat(1_000)}`);
      const stored = await inTheStore((sql) => sql.exec<{ description: string | null }>('SELECT description FROM items WHERE id = ?', itemId).one().description);
      expect((stored ?? '').length).toBeGreaterThan(12_000);

      const res = await plan(itemId);

      expect(await res.json()).toEqual({ restated: null, links: {}, starts: [], lastSend: null, pick: null });
      expect(restating.asked).toEqual([]);
    });

    it('makes no address for an id that is not this account’s file', async () => {
      const itemId = await anItem('Theeset kopen voor kerst oma');

      const res = await plan(itemId, [nextId()]);

      expect(((await res.json()) as { links: unknown }).links).toEqual({});
    });

    it('answers not found for an Item of another account, and asks the model nothing', async () => {
      const itemId = await anItem('Theeset kopen voor kerst oma');

      const res = await plan(itemId, [], { userId: OTHER_USER_ID });

      expect(res.status).toBe(404);
      expect(restating.asked).toEqual([]);
    });

    it('answers not found for an Item filed in another Workspace, and asks the model nothing', async () => {
      const itemId = nextId();
      await captureANote({ itemId, message: 'Theeset kopen voor kerst oma', workspaceId: 'ws-atlas' });
      const panelId = nextId();
      const atlas = { ...envelope(), workspaceId: 'ws-atlas' };
      expect((await postChange('add_panel', { ...atlas, dashboardId: 'ws-atlas-dashboard-1', panelId, name: 'Now', kind: 'items' })).status).toBe(200);
      expect((await postChange('move_item_to_panel', { ...atlas, itemId, panelId, order: [itemId] })).status).toBe(200);

      const res = await plan(itemId, [], { workspaceId: WORKSPACE_ID });

      expect(res.status).toBe(404);
      expect(restating.asked).toEqual([]);
    });
  });

  describe('nothing proposes, learns or offers a sentence any more', () => {
    const queuedFor = () => held.filter((job) => job.kind === 'propose-for-claude');

    it('queues no proposal and asks the model nothing for an Item that is captured, reworded, filed or taken off a Panel', async () => {
      const itemId = await anItem('Theeset kopen voor kerst oma');
      const panelId = nextId();
      expect((await postChange('add_panel', { ...envelope(), dashboardId: DASHBOARD_ID, panelId, name: 'Errands', kind: 'items' })).status).toBe(200);
      held = [];

      expect((await postChange('set_title', { ...envelope(), itemId, title: 'Theeset voor oma' })).status).toBe(200);
      expect((await postChange('set_description', { ...envelope(), itemId, description: 'Voor kerst.' })).status).toBe(200);
      expect((await postChange('move_item_to_panel', { ...envelope(), itemId, panelId, order: [itemId] })).status).toBe(200);
      expect((await postChange('remove_item_from_panel', { ...envelope(), itemId, panelId })).status).toBe(200);
      await settled();

      expect(queuedFor()).toEqual([]);
      expect(restating.asked).toEqual([]);
      expect(otherModelCalls()).toBe(0);
    });

    it('ends a proposal job queued before the release without a call to the model, and writes nothing', async () => {
      const itemId = await anItem('Theeset kopen voor kerst oma');
      const before = await inTheStore((sql) => sql.exec<{ claude_proposals: string | null; updated_at: string }>('SELECT claude_proposals, updated_at FROM items WHERE id = ?', itemId).one());
      const job = { kind: 'propose-for-claude', accountName: ACCOUNT_NAME, itemId, ask: { at: 1_764_756_000_000, id: nextId() }, triggeredBy: 'item-changed' } as unknown as EnrichmentJob;
      let retried = 0;

      await handleQueue(batchOf(job, () => (retried += 1)), env);

      expect(retried).toBe(0);
      expect(otherModelCalls() + restating.asked.length).toBe(0);
      expect(await inTheStore((sql) => sql.exec('SELECT claude_proposals, updated_at FROM items WHERE id = ?', itemId).one())).toEqual(before);
    });

    it('keeps a stored proposal on an Item as it was, unread: the Item is sent without it', async () => {
      const itemId = await anItem('Theeset kopen voor kerst oma');
      const stored = JSON.stringify([{ destination: 'nothing', why: 'Nothing to do.' }]);
      await inTheStore((sql) => sql.exec('UPDATE items SET claude_proposals = ? WHERE id = ?', stored, itemId));

      const snapshot = (await (await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as { items: Record<string, unknown>[] };

      expect(snapshot.items.find((one) => one.id === itemId)).not.toHaveProperty('claudeProposals');
      expect(await inTheStore((sql) => sql.exec<{ claude_proposals: string }>('SELECT claude_proposals FROM items WHERE id = ?', itemId).one().claude_proposals)).toBe(stored);
    });

    it('offers no sentence after a send, and writes nothing to claude_sends or remembered_sentences', async () => {
      const itemId = await anItem('Theeset kopen voor kerst oma');
      const runId = nextId();
      expect(
        (await postChange('send_item_to_claude', { ...envelope(), itemId, runId, destination: 'cowork', folder: '', prompt: 'Koop een theeset.', proposed: { destination: 'cowork', folder: '', prompt: 'x' } })).status,
      ).toBe(200);

      const offer = await asUser(`http://cockpit.test/v1/claude-sends/${runId}/remember-offer`, { method: 'POST' });

      expect(offer.status).toBe(404);
      expect(otherModelCalls() + restating.asked.length).toBe(0);
      const rows = await inTheStore((sql) => ({
        sends: sql.exec<{ n: number }>('SELECT count(*) AS n FROM claude_sends').one().n,
        sentences: sql.exec<{ n: number }>('SELECT count(*) AS n FROM remembered_sentences').one().n,
      }));
      expect(rows).toEqual({ sends: 0, sentences: 0 });
    });

    it('lists no remembered sentences in Settings, which has no list to read', async () => {
      expect((await asUser('http://cockpit.test/v1/remembered-sentences')).status).toBe(404);
    });

    it.each([
      { command: 'remember_sentence', body: { sentenceId: nextId(), sentence: 'Sign as Michael.', action: 'reply to a mail', sourceKind: 'gmail' } },
      { command: 'edit_remembered_sentence', body: { sentenceId: nextId(), sentence: 'Sign as M.' } },
      { command: 'delete_remembered_sentence', body: { sentenceId: nextId() } },
    ] as const)('accepts $command from a tab on an older release, applies nothing and queues nothing', async ({ command, body }) => {
      held = [];

      const res = await asUser(`http://cockpit.test/v1/commands/${command}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...envelope(), workspaceId: WORKSPACE_ID, ...body }),
      });
      await settled();

      expect(res.status).toBe(200);
      expect(((await res.json()) as { applied: boolean }).applied).toBe(false);
      expect(held).toEqual([]);
      // Logged against the Workspace it named, not the whole account, so tabs on other Workspaces are not told to re-read.
      expect(await inTheStore((sql) => sql.exec<{ workspace_id: string }>('SELECT workspace_id FROM commands WHERE name = ?', command).one().workspace_id)).toBe(WORKSPACE_ID);
      expect(await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM remembered_sentences').one().n)).toBe(0);
    });
  });
});
