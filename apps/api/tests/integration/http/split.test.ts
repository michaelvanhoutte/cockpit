import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { itemsInTheInbox, splitBlocksOf, type WorkspaceSnapshot } from '@cockpit/shared';
import { DASHBOARD_ID, WORKSPACE_ID, asUser, inTheStore } from '../seed.js';
import { aModelThatReads, nextId, postChange, splitting } from './note-cleanup.support.js';

/**
 * L2: *Split* ("Brainstorming: a note holding several ideas can't be taken
 * apart", issue 1828) through the real Worker and the real store, with the model
 * faked at the network boundary. Splitting moves rows between an Item, its
 * words, its Additions and its files in one transaction, and Undo moves them
 * back in another, so each holds only against a real store. The dialog that
 * sends them is the browser's (SplitDialog.test.tsx, the F3 walk); whether the
 * real model proposes a split that holds is the contract tier's
 * (tests/contract/propose-a-split.v3.test.ts).
 */

aModelThatReads();

/** What the queue was handed, held at its binding so nothing runs behind a case: what a Split asks for is each new Item read for its meaning and proposed for. */
let held: { kind: string; itemId?: string; triggeredBy?: string }[] = [];
let realQueue: typeof env.ENRICHMENT;

beforeEach(() => {
  held = [];
  realQueue = env.ENRICHMENT;
  env.ENRICHMENT = {
    send: async (body: (typeof held)[number]) => void held.push(body),
    sendBatch: async () => {
      throw new Error('nothing here sends a batch');
    },
  } as unknown as typeof env.ENRICHMENT;
});

/** Lets what a change queues after it has answered settle. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 150));

afterEach(async () => {
  // What a change queues after it has answered still lands on the held binding, not the real one, which would run it after the store is gone.
  await settled();
  env.ENRICHMENT = realQueue;
});

const envelope = () => ({ commandId: nextId(), issuedAt: '2026-11-19T10:00:00.000Z', workspaceId: WORKSPACE_ID });

const THREE_PARAGRAPHS = 'Pay the rent before Friday.\n\nBook the ferry to Texel for the 7:45 boat.\n\nAsk Sam whether the quote is final.';

async function aNote(message = THREE_PARAGRAPHS): Promise<string> {
  const itemId = nextId();
  expect((await postChange('capture_item', { ...envelope(), itemId, message })).status).toBe(200);
  return itemId;
}

async function anAddition(itemId: string, message: string): Promise<string> {
  const additionId = nextId();
  expect((await postChange('append_to_item', { ...envelope(), itemId, additionId, message })).status).toBe(200);
  return additionId;
}

async function aFile(itemId: string, filename: string): Promise<string> {
  const attachmentId = nextId();
  const res = await asUser(`http://cockpit.test/v1/items/${itemId}/attachments`, {
    method: 'POST',
    headers: {
      'content-type': 'image/png',
      'x-attachment-id': attachmentId,
      'x-command-id': nextId(),
      'x-issued-at': '2026-11-19T10:00:00.000Z',
      'x-workspace-id': WORKSPACE_ID,
      'x-filename': encodeURIComponent(filename),
    },
    body: new Uint8Array([1, 2, 3]),
  });
  expect(res.status).toBe(201);
  return attachmentId;
}

/** The device's small copy sent to the thumbnail route, which is how a pick is made. */
async function pickThumbnail(itemId: string, attachmentId: string) {
  const res = await asUser(`http://cockpit.test/v1/items/${itemId}/attachments/${attachmentId}/thumbnail`, {
    method: 'POST',
    headers: { 'content-type': 'image/webp', 'x-command-id': nextId(), 'x-issued-at': '2026-11-19T10:00:00.000Z', 'x-workspace-id': WORKSPACE_ID },
    body: new Uint8Array([1, 2, 3]),
  });
  expect(res.status).toBe(200);
}

const thumb = async (id: string) =>
  (await inTheStore((sql) => sql.exec<{ t: string | null }>('SELECT thumbnail_attachment_id AS t FROM items WHERE id = ?', id).toArray()))[0]!.t;

async function snapshot(): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

const itemOf = async (id: string) => (await snapshot()).items.find((item) => item.id === id);

/** The blocks of an Item as the dialog draws them, read from the snapshot as the browser reads it. */
async function blocksOf(itemId: string) {
  const read = await snapshot();
  const item = read.items.find((one) => one.id === itemId)!;
  return splitBlocksOf(
    item,
    (read.additions ?? []).filter((addition) => addition.itemId === itemId),
    read.attachments.filter((file) => file.itemId === itemId),
  );
}

const split = (
  itemId: string,
  was: string,
  children: { itemId: string; title: string; blockIds: string[]; titleTyped?: boolean }[],
  originalBlockIds?: string[],
) => postChange('split_item', { ...envelope(), itemId, was, children, ...(originalBlockIds ? { originalBlockIds } : {}) });

async function aPanel(name: string): Promise<string> {
  const panelId = nextId();
  expect((await postChange('add_panel', { ...envelope(), dashboardId: DASHBOARD_ID, panelId, name, kind: 'items' })).status).toBe(200);
  return panelId;
}

describe('Triage', () => {
  describe('a Split makes each ticked card a child Item holding its blocks, and the original keeps the rest', () => {
    it('makes two children from 3 paragraphs, an Addition and a file, and the original keeps what no card took', async () => {
      const original = await aNote();
      const addition = await anAddition(original, 'The ferry is 12 euro.');
      const file = await aFile(original, 'quote.png');
      const [rent, ferry] = [nextId(), nextId()];
      const blocks = await blocksOf(original);
      expect(blocks.map((block) => block.id)).toEqual(['b0', 'b1', 'b2', `a-${addition}`, `f-${file}`]);

      const answer = await split(original, THREE_PARAGRAPHS, [
        { itemId: rent, title: 'Pay the rent', blockIds: ['b0'] },
        { itemId: ferry, title: 'Book the ferry', blockIds: ['b1', `a-${addition}`, `f-${file}`] },
      ]);

      expect(answer.status).toBe(200);
      const read = await snapshot();
      expect(read.items.find((item) => item.id === original)?.description).toBe('Ask Sam whether the quote is final.');
      expect(read.items.find((item) => item.id === rent)).toMatchObject({ title: 'Pay the rent', description: 'Pay the rent before Friday.' });
      expect(read.items.find((item) => item.id === ferry)).toMatchObject({ title: 'Book the ferry', description: 'Book the ferry to Texel for the 7:45 boat.' });
      expect((read.additions ?? []).filter((one) => one.itemId === ferry).map((one) => one.message)).toEqual(['The ferry is 12 euro.']);
      expect((read.additions ?? []).filter((one) => one.itemId === original)).toEqual([]);
      expect(read.attachments.filter((one) => one.itemId === ferry).map((one) => one.filename)).toEqual(['quote.png']);
      expect(read.attachments.filter((one) => one.itemId === original)).toEqual([]);
      expect((read.children ?? []).filter((row) => row.parentId === original).map((row) => row.childId)).toEqual([rent, ferry]);
      expect(read.items.find((item) => item.id === original)).toMatchObject({ childrenCount: 2 });
    });

    it('leaves a block no card took in the original, as an unticked card does', async () => {
      const original = await aNote();
      const rent = nextId();

      expect((await split(original, THREE_PARAGRAPHS, [{ itemId: rent, title: 'Pay the rent', blockIds: ['b0'] }])).status).toBe(200);

      expect((await itemOf(original))?.description).toBe('Book the ferry to Texel for the 7:45 boat.\n\nAsk Sam whether the quote is final.');
      expect(((await snapshot()).children ?? []).map((row) => row.childId)).toEqual([rent]);
    });

    it('gives each part its blocks in the order sent, a paragraph moved into the middle of a part included, and the original its own order', async () => {
      const original = await aNote('One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.');
      const [first, second] = [nextId(), nextId()];

      // The first part holds Four. and Two. in that order, and the original received Five. above One.
      const answer = await split(
        original,
        'One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.',
        [
          { itemId: first, title: 'Mixed', blockIds: ['b3', 'b1'] },
          { itemId: second, title: 'Three', blockIds: ['b2'] },
        ],
        ['b4', 'b0'],
      );

      expect(answer.status).toBe(200);
      expect((await itemOf(first))?.description).toBe('Four.\n\nTwo.');
      expect((await itemOf(second))?.description).toBe('Three.');
      expect((await itemOf(original))?.description).toBe('Five.\n\nOne.');
    });

    it('writes the original’s words in the order shown where it received a paragraph above its own, though no part took a paragraph', async () => {
      const original = await aNote('One.\n\nTwo.\n\nThree.');
      const file = await aFile(original, 'quote.png');

      expect((await split(original, 'One.\n\nTwo.\n\nThree.', [{ itemId: nextId(), title: 'Quote', blockIds: [`f-${file}`] }], ['b1', 'b0', 'b2'])).status).toBe(200);

      expect((await itemOf(original))?.description).toBe('Two.\n\nOne.\n\nThree.');
    });

    it('leaves the original with nothing where every paragraph is in a part', async () => {
      const original = await aNote('One.\n\nTwo.');

      expect((await split(original, 'One.\n\nTwo.', [{ itemId: nextId(), title: 'All', blockIds: ['b0', 'b1'] }], [])).status).toBe(200);

      expect((await itemOf(original))?.description ?? null).toBeNull();
    });

    it('keeps what no part took, in the note’s order, where an older tab names no order for the original', async () => {
      const original = await aNote('One.\n\nTwo.\n\nThree.');

      expect((await split(original, 'One.\n\nTwo.\n\nThree.', [{ itemId: nextId(), title: 'Two', blockIds: ['b1'] }])).status).toBe(200);

      expect((await itemOf(original))?.description).toBe('One.\n\nThree.');
    });

    it('carries an Addition and a file named in a part to that Item, and keeps the one named for the original', async () => {
      const original = await aNote();
      const [addition, other] = [await anAddition(original, 'Stays.'), await anAddition(original, 'Goes.')];
      const file = await aFile(original, 'quote.png');
      const child = nextId();

      expect(
        (
          await split(
            original,
            THREE_PARAGRAPHS,
            [{ itemId: child, title: 'Ferry', blockIds: ['b1', `a-${other}`, `f-${file}`] }],
            ['b0', 'b2', `a-${addition}`],
          )
        ).status,
      ).toBe(200);

      const read = await snapshot();
      expect((read.additions ?? []).filter((one) => one.itemId === child).map((one) => one.message)).toEqual(['Goes.']);
      expect((read.additions ?? []).filter((one) => one.itemId === original).map((one) => one.message)).toEqual(['Stays.']);
      expect(read.attachments.filter((one) => one.itemId === child).map((one) => one.filename)).toEqual(['quote.png']);
    });

    it.each([
      ['a block named in two parts', [['b0'], ['b0']], ['b1', 'b2']],
      ['a block named in a part and in the original’s order', [['b0']], ['b0', 'b1', 'b2']],
      ['a block the note does not have, named for the original', [['b0']], ['b1', 'b2', 'b9']],
      ['a paragraph named nowhere, which would be lost', [['b0']], ['b1']],
    ])('refuses %s, and nothing moves', async (_situation, parts, kept) => {
      const original = await aNote();

      const answer = await split(
        original,
        THREE_PARAGRAPHS,
        parts.map((blockIds) => ({ itemId: nextId(), title: 'Part', blockIds })),
        kept,
      );

      expect(answer.status).toBe(400);
      expect((await snapshot()).children ?? []).toEqual([]);
      expect((await itemOf(original))?.description).toBe(THREE_PARAGRAPHS);
    });

    it('applies the same split sent twice once', async () => {
      const original = await aNote();
      const rent = nextId();
      const children = [{ itemId: rent, title: 'Pay the rent', blockIds: ['b0'] }];

      expect((await split(original, THREE_PARAGRAPHS, children)).status).toBe(200);
      const again = await split(original, THREE_PARAGRAPHS, children);

      expect(again.status).toBe(200);
      expect(await again.json()).toMatchObject({ applied: false });
      expect(((await snapshot()).children ?? []).filter((row) => row.parentId === original)).toHaveLength(1);
      expect((await itemOf(original))?.description).toBe('Book the ferry to Texel for the 7:45 boat.\n\nAsk Sam whether the quote is final.');
    });

    it('puts the children inside the original and files them on no Panel, so none is in the Inbox, where the original is on a Panel', async () => {
      const original = await aNote();
      const panel = await aPanel('Home');
      expect((await postChange('add_item_to_panel', { ...envelope(), itemId: original, panelId: panel, order: [original] })).status).toBe(200);
      const [rent, ferry] = [nextId(), nextId()];

      expect(
        (
          await split(original, THREE_PARAGRAPHS, [
            { itemId: rent, title: 'Pay the rent', blockIds: ['b0'] },
            { itemId: ferry, title: 'Book the ferry', blockIds: ['b1'] },
          ])
        ).status,
      ).toBe(200);

      const read = await snapshot();
      expect(read.filings.filter((filing) => [rent, ferry].includes(filing.itemId))).toEqual([]);
      expect(await inTheStore((sql) => sql.exec('SELECT 1 FROM panel_items WHERE item_id IN (?, ?)', rent, ferry).toArray())).toEqual([]);
      const inbox = itemsInTheInbox(read.items, read.filings, read.children).map((item) => item.id);
      expect(inbox).not.toContain(rent);
      expect(inbox).not.toContain(ferry);
      expect(inbox).not.toContain(original);
    });

    it('settles an Item no Workspace owned yet in this one', async () => {
      const original = nextId();
      expect((await postChange('capture_item', { ...envelope(), itemId: original, message: THREE_PARAGRAPHS, workspaceDecided: false })).status).toBe(200);
      const rent = nextId();

      expect((await split(original, THREE_PARAGRAPHS, [{ itemId: rent, title: 'Pay the rent', blockIds: ['b0'] }])).status).toBe(200);

      const row = (await inTheStore((sql) => sql.exec<{ workspace_decided: number }>('SELECT workspace_decided FROM items WHERE id = ?', original).toArray()))[0];
      expect(row?.workspace_decided).toBe(1);
    });

    it('makes a card with no block an Item holding its title', async () => {
      const original = await aNote();
      const empty = nextId();

      expect((await split(original, THREE_PARAGRAPHS, [{ itemId: empty, title: 'Call the landlord', blockIds: [] }])).status).toBe(200);

      expect((await itemOf(empty))?.description).toBe('Call the landlord');
      expect((await itemOf(original))?.description).toBe(THREE_PARAGRAPHS);
    });

    it('refuses words that changed since the dialog was drawn, and a block the Item does not have, changing nothing', async () => {
      const original = await aNote();
      const rent = nextId();

      const stale = await split(original, 'Something it said before', [{ itemId: rent, title: 'Pay the rent', blockIds: ['b0'] }]);
      const unknown = await split(original, THREE_PARAGRAPHS, [{ itemId: rent, title: 'Pay the rent', blockIds: ['b7'] }]);

      expect(stale.status).toBe(400);
      expect(unknown.status).toBe(400);
      expect((await snapshot()).children ?? []).toEqual([]);
      expect((await itemOf(original))?.description).toBe(THREE_PARAGRAPHS);
    });

    it('cuts a note that is one list into a block a line, refuses a Split naming the blocks of the cut before list lines were cut, and applies one naming these', async () => {
      const list = '- Pay the rent\n- Book the ferry\n- Ask Sam';
      const original = await aNote(list);
      const [oldChild, newChild] = [nextId(), nextId()];

      const fromAStaleTab = await split(original, list, [{ itemId: oldChild, title: 'Pay the rent', blockIds: ['p0'] }]);

      expect(fromAStaleTab.status).toBe(400);
      expect((await snapshot()).children ?? []).toEqual([]);
      expect((await itemOf(original))?.description).toBe(list);
      expect((await blocksOf(original)).map((block) => block.id)).toEqual(['b0', 'b1', 'b2']);
      expect((await split(original, list, [{ itemId: newChild, title: 'Book the ferry', blockIds: ['b1'] }])).status).toBe(200);
      expect((await itemOf(newChild))?.description).toBe('- Book the ferry');
      expect((await itemOf(original))?.description).toBe('- Pay the rent\n\n- Ask Sam');
    });

    it('queues each new Item and the original to be read for their meaning, once, nothing to be proposed for, and no clean-up over any title', async () => {
      const original = await aNote();
      const [rent, ferry] = [nextId(), nextId()];
      const children = [
        { itemId: rent, title: 'Pay the rent', blockIds: ['b0'] },
        { itemId: ferry, title: 'Book the ferry', blockIds: ['b1'] },
      ];
      held = [];
      // Reading what an Item means is asked only where something can read it (the stand-in counts words).
      env.EMBEDDINGS_STAND_IN = 'true';

      try {
        expect((await split(original, THREE_PARAGRAPHS, children)).status).toBe(200);
        await split(original, THREE_PARAGRAPHS, children);

        // Queued after the answers, so waited for rather than assumed. The original's own capture may still be arriving: only what the Split asked for is looked at.
        await vi.waitFor(
          () => {
            const readings = held.filter((job) => job.kind === 'read-what-a-note-means' && [original, rent, ferry].includes(job.itemId ?? ''));
            expect(readings.map((job) => job.itemId).sort()).toEqual([...new Set([original, rent, ferry])].sort());
          },
          { timeout: 10_000, interval: 25 },
        );
        await settled();
        expect(held.filter((job) => job.kind === 'propose-for-claude')).toEqual([]);
        expect(held.filter((job) => job.kind === 'clean-up-a-note' && job.triggeredBy === 'split-in-app')).toEqual([]);
      } finally {
        env.EMBEDDINGS_STAND_IN = '';
      }
    });

    it('settles the texts of every new Item whether or not a tab says its title was typed, so its title is final as shown', async () => {
      const original = await aNote();
      const [typed, proposed] = [nextId(), nextId()];

      expect(
        (
          await split(original, THREE_PARAGRAPHS, [
            { itemId: typed, title: 'Ferry', blockIds: ['b1'], titleTyped: true },
            { itemId: proposed, title: 'Pay the rent', blockIds: ['b0'] },
          ])
        ).status,
      ).toBe(200);

      const rows = await inTheStore((sql) =>
        sql.exec<{ id: string; title: string; texts_settled_at: string | null }>('SELECT id, title, texts_settled_at FROM items WHERE id IN (?, ?)', typed, proposed).toArray(),
      );
      expect(rows.map((row) => [row.title, row.texts_settled_at !== null]).sort()).toEqual([
        ['Ferry', true],
        ['Pay the rent', true],
      ]);
    });

    it('turns nothing on for the original, and Undo accepts the story setting a tab of the release before still sends, dropping it unread', async () => {
      const [off, on] = [await aNote(), await aNote()];
      await inTheStore((sql) => void sql.exec('UPDATE items SET keeps_story = 1 WHERE id = ?', on));
      const keeps = async (id: string) =>
        (await inTheStore((sql) => sql.exec<{ keeps_story: number }>('SELECT keeps_story FROM items WHERE id = ?', id).toArray()))[0]!.keeps_story;

      for (const [original, before] of [[off, 0], [on, 1]] as const) {
        const child = nextId();
        expect((await split(original, THREE_PARAGRAPHS, [{ itemId: child, title: 'Pay the rent', blockIds: ['b0'] }])).status).toBe(200);
        expect(await keeps(original)).toBe(before);
        // A tab from before sends the setting it knew: dropped, so the stored one is as the Split left it.
        const fromAnOlderTab = {
          ...envelope(),
          itemId: original,
          description: THREE_PARAGRAPHS,
          kept: 'Book the ferry to Texel for the 7:45 boat.\n\nAsk Sam whether the quote is final.',
          keepsStory: true,
          children: [{ itemId: child, additionIds: [], attachmentIds: [] }],
        };
        const undone = await postChange('unsplit_item', fromAnOlderTab);
        expect(undone.status).toBe(200);
        expect(await keeps(original)).toBe(before);
      }
    });

    it('settles the original’s words, even where the cards took only an Addition', async () => {
      const original = await aNote();
      const addition = await anAddition(original, 'The ferry is 12 euro.');

      expect((await split(original, THREE_PARAGRAPHS, [{ itemId: nextId(), title: 'Ferry', blockIds: [`a-${addition}`] }])).status).toBe(200);

      const row = (await inTheStore((sql) => sql.exec<{ texts_settled_at: string | null }>('SELECT texts_settled_at FROM items WHERE id = ?', original).toArray()))[0];
      expect(row?.texts_settled_at).not.toBeNull();
    });

    it('never rewrites the original, even where its row still says it keeps its story', async () => {
      const original = await aNote();
      await inTheStore((sql) => void sql.exec('UPDATE items SET keeps_story = 1 WHERE id = ?', original));
      held = [];

      expect((await split(original, THREE_PARAGRAPHS, [{ itemId: nextId(), title: 'Pay the rent', blockIds: ['b0'] }])).status).toBe(200);
      await settled();

      expect(held.filter((job) => job.kind === 'rewrite-story')).toEqual([]);
    });
  });

  describe('a Split made beside the original puts each new Item where the original is', () => {
    const TWO = (rent: string, ferry: string) => [
      { itemId: rent, title: 'Pay the rent', blockIds: ['b0'] },
      { itemId: ferry, title: 'Book the ferry', blockIds: ['b1'] },
    ];
    const beside = (original: string, rent: string, ferry: string) =>
      postChange('split_item', { ...envelope(), itemId: original, was: THREE_PARAGRAPHS, children: TWO(rent, ferry), originalBlockIds: ['b2'], placement: 'beside' });
    const fileOn = async (itemId: string, panelId: string) => {
      const held = (await snapshot()).filings.filter((filing) => filing.panelId === panelId).map((filing) => filing.itemId);
      expect((await postChange('add_item_to_panel', { ...envelope(), itemId, panelId, order: [itemId, ...held.filter((id) => id !== itemId)] })).status).toBe(200);
    };
    const onPanel = async (panelId: string) => (await snapshot()).filings.filter((filing) => filing.panelId === panelId).sort((a, b) => a.position - b.position).map((filing) => filing.itemId);
    const holders = async (itemId: string) => (await snapshot()).children!.filter((row) => row.childId === itemId).map((row) => row.parentId);

    it.each([
      { situation: 'the original is on Panel A', panels: ['A'], expected: ['A'] },
      { situation: 'the original is on Panels A and B', panels: ['A', 'B'], expected: ['A', 'B'] },
    ])('files each new Item on the Panels the original is on, above what is there, in the order shown, where $situation', async ({ panels, expected }) => {
      const original = await aNote();
      const ids: Record<string, string> = {};
      for (const name of panels) ids[name] = await aPanel(name);
      const there = await aNote('Already on the Panel.');
      for (const name of panels) await fileOn(there, ids[name]!);
      for (const name of panels) await fileOn(original, ids[name]!);
      const [rent, ferry] = [nextId(), nextId()];

      expect((await beside(original, rent, ferry)).status).toBe(200);

      for (const name of expected) {
        const order = await onPanel(ids[name]!);
        expect(order.slice(0, 2)).toEqual([rent, ferry]);
        expect([...order.slice(2)].sort()).toEqual([original, there].sort());
      }
      expect(await holders(rent)).toEqual([]);
      expect(await holders(ferry)).toEqual([]);
    });

    it('puts each new Item inside the Item that holds the original, where the original is on no Panel', async () => {
      const parent = await aNote('The parent.');
      const original = await aNote();
      expect((await postChange('put_inside', { ...envelope(), parentId: parent, childIds: [original], order: [original], leaves: [] })).status).toBe(200);
      const [rent, ferry] = [nextId(), nextId()];

      expect((await beside(original, rent, ferry)).status).toBe(200);

      expect(await holders(rent)).toEqual([parent]);
      expect(await holders(ferry)).toEqual([parent]);
      expect((await snapshot()).children!.some((row) => row.parentId === original)).toBe(false);
      expect((await snapshot()).filings.filter((filing) => [rent, ferry].includes(filing.itemId))).toEqual([]);
    });

    it('puts each new Item inside the holder and on the Panel where the original is both', async () => {
      const parent = await aNote('The parent.');
      const original = await aNote();
      const panel = await aPanel('Home');
      await fileOn(original, panel);
      expect((await postChange('put_inside', { ...envelope(), parentId: parent, childIds: [original], order: [original], leaves: [] })).status).toBe(200);
      const [rent, ferry] = [nextId(), nextId()];

      expect((await beside(original, rent, ferry)).status).toBe(200);

      expect(await holders(rent)).toEqual([parent]);
      expect((await onPanel(panel)).slice(0, 2)).toEqual([rent, ferry]);
    });

    it('leaves each new Item in the Inbox where the original is in the Inbox', async () => {
      const original = await aNote();
      const [rent, ferry] = [nextId(), nextId()];

      expect((await beside(original, rent, ferry)).status).toBe(200);

      const read = await snapshot();
      const inbox = itemsInTheInbox(read.items, read.filings, read.children).map((item) => item.id);
      expect(inbox).toEqual(expect.arrayContaining([original, rent, ferry]));
    });

    it('settles an original no Workspace owned yet in this Workspace with the new Items', async () => {
      const original = nextId();
      expect((await postChange('capture_item', { ...envelope(), itemId: original, message: THREE_PARAGRAPHS, workspaceDecided: false })).status).toBe(200);
      const [rent, ferry] = [nextId(), nextId()];

      expect((await beside(original, rent, ferry)).status).toBe(200);

      const rows = await inTheStore((sql) => sql.exec<{ id: string; workspace_id: string; workspace_decided: number }>('SELECT id, workspace_id, workspace_decided FROM items WHERE id IN (?, ?, ?)', original, rent, ferry).toArray());
      expect(rows).toHaveLength(3);
      for (const row of rows) expect(row).toMatchObject({ workspace_id: WORKSPACE_ID, workspace_decided: 1 });
    });

    it('puts each new Item inside the original, filed nowhere, where the Split says inside or an older tab says nothing', async () => {
      const original = await aNote();
      const panel = await aPanel('Home');
      await fileOn(original, panel);
      const [rent, ferry, other] = [nextId(), nextId(), nextId()];

      expect((await postChange('split_item', { ...envelope(), itemId: original, was: THREE_PARAGRAPHS, children: TWO(rent, ferry), originalBlockIds: ['b2'], placement: 'inside' })).status).toBe(200);
      expect((await split(original, 'Ask Sam whether the quote is final.', [{ itemId: other, title: 'Ask Sam', blockIds: ['b0'] }])).status).toBe(200);

      expect(await holders(rent)).toEqual([original]);
      expect(await holders(ferry)).toEqual([original]);
      expect(await holders(other)).toEqual([original]);
      expect(await onPanel(panel)).toEqual([original]);
    });
  });

  describe('Undo dismisses the new Items and restores the original', () => {
    it('splits and undoes an Item holding more Additions and files than one statement can name', async () => {
      const original = await aNote();
      const additions: string[] = [];
      for (let at = 0; at < 120; at += 1) additions.push(await anAddition(original, `Addition ${at}`));
      const ferry = nextId();
      const blockIds = ['b1', ...additions.map((id) => `a-${id}`)];

      const made = await split(original, THREE_PARAGRAPHS, [{ itemId: ferry, title: 'Book the ferry', blockIds }]);

      expect(made.status).toBe(200);
      expect(((await snapshot()).additions ?? []).filter((one) => one.itemId === ferry)).toHaveLength(120);
      const undone = await postChange('unsplit_item', {
        ...envelope(),
        itemId: original,
        description: THREE_PARAGRAPHS,
        kept: 'Pay the rent before Friday.\n\nAsk Sam whether the quote is final.',
        children: [{ itemId: ferry, additionIds: additions, attachmentIds: [] }],
      });
      expect(undone.status).toBe(200);
      expect(((await snapshot()).additions ?? []).filter((one) => one.itemId === original)).toHaveLength(120);
    });

    it('moves the thumbnail with its file, and gives it back to an original with none on Undo', async () => {
      const original = await aNote();
      const file = await aFile(original, 'quote.png');
      await pickThumbnail(original, file);
      const ferry = nextId();

      expect((await split(original, THREE_PARAGRAPHS, [{ itemId: ferry, title: 'Book the ferry', blockIds: [`f-${file}`] }])).status).toBe(200);

      expect(await thumb(ferry)).toBe(file);
      expect(await thumb(original)).toBeNull();
      const undo = { itemId: original, description: THREE_PARAGRAPHS, kept: THREE_PARAGRAPHS, children: [{ itemId: ferry, additionIds: [], attachmentIds: [file] }] };
      expect((await postChange('unsplit_item', { ...envelope(), ...undo })).status).toBe(200);
      expect(await thumb(original)).toBe(file);
      expect(await thumb(ferry)).toBeNull();
    });

    it('leaves the original’s thumbnail where its file stays', async () => {
      const original = await aNote();
      const [file, other] = [await aFile(original, 'quote.png'), await aFile(original, 'other.png')];
      await pickThumbnail(original, file);
      const ferry = nextId();

      expect((await split(original, THREE_PARAGRAPHS, [{ itemId: ferry, title: 'Book the ferry', blockIds: [`f-${other}`] }])).status).toBe(200);

      expect(await thumb(original)).toBe(file);
      expect(await thumb(ferry)).toBeNull();
    });

    it('keeps a thumbnail the original picked since, and leaves the child pointing at nothing', async () => {
      const original = await aNote();
      const [file, other] = [await aFile(original, 'quote.png'), await aFile(original, 'other.png')];
      await pickThumbnail(original, file);
      const ferry = nextId();
      expect((await split(original, THREE_PARAGRAPHS, [{ itemId: ferry, title: 'Book the ferry', blockIds: [`f-${file}`] }])).status).toBe(200);
      await pickThumbnail(original, other);

      const undone = await postChange('unsplit_item', {
        ...envelope(),
        itemId: original,
        description: THREE_PARAGRAPHS,
        kept: THREE_PARAGRAPHS,
        children: [{ itemId: ferry, additionIds: [], attachmentIds: [file] }],
      });

      expect(undone.status).toBe(200);
      expect(await thumb(original)).toBe(other);
      expect(await thumb(ferry)).toBeNull();
    });

    /** A Split into rent and ferry, and the Undo that would take it back. */
    async function splitInTwo(placement: 'inside' | 'beside', extra: { ferryAddition?: string } = {}) {
      const original = await aNote();
      const [rent, ferry] = [nextId(), nextId()];
      const ferryBlocks = ['b1', ...(extra.ferryAddition ? [`a-${extra.ferryAddition}`] : [])];
      expect(
        (
          await postChange('split_item', {
            ...envelope(),
            itemId: original,
            was: THREE_PARAGRAPHS,
            children: [
              { itemId: rent, title: 'Pay the rent', blockIds: ['b0'] },
              { itemId: ferry, title: 'Book the ferry', blockIds: ferryBlocks },
            ],
            originalBlockIds: ['b2'],
            placement,
          })
        ).status,
      ).toBe(200);
      const undo = () =>
        postChange('unsplit_item', {
          ...envelope(),
          itemId: original,
          description: THREE_PARAGRAPHS,
          kept: 'Ask Sam whether the quote is final.',
          children: [
            { itemId: rent, additionIds: [], attachmentIds: [] },
            { itemId: ferry, additionIds: extra.ferryAddition ? [extra.ferryAddition] : [], attachmentIds: [] },
          ],
        });
      return { original, rent, ferry, undo };
    }

    it.each([
      { situation: 'untouched, made beside', placement: 'beside' as const, after: async () => {} },
      {
        situation: 'one moved to another Panel since, made beside',
        placement: 'beside' as const,
        after: async ({ ferry }: { ferry: string }) => {
          const panel = await aPanel('Elsewhere');
          expect((await postChange('move_item_to_panel', { ...envelope(), itemId: ferry, panelId: panel, order: [ferry] })).status).toBe(200);
        },
      },
      {
        situation: 'one taken out of the original since, made inside',
        placement: 'inside' as const,
        after: async ({ original, ferry }: { original: string; ferry: string }) => {
          expect((await postChange('remove_child', { ...envelope(), parentId: original, childId: ferry })).status).toBe(200);
        },
      },
    ])('dismisses every new Item and makes the original whole again, where $situation', async ({ placement, after }) => {
      const made = await splitInTwo(placement);
      await after(made);

      const undone = await made.undo();

      expect(await undone.json()).toMatchObject({ applied: true });
      const read = await snapshot();
      expect(read.items.some((item) => [made.rent, made.ferry].includes(item.id))).toBe(false);
      expect((await itemOf(made.original))?.description).toBe(THREE_PARAGRAPHS);
    });

    it.each([
      {
        situation: 'one was dismissed since',
        after: async ({ rent }: { rent: string }) => {
          expect((await postChange('set_dismissed', { ...envelope(), itemId: rent, dismissed: true })).status).toBe(200);
        },
      },
    ])('does nothing where $situation', async ({ after }) => {
      const made = await splitInTwo('beside');
      await after(made);

      const undone = await made.undo();

      expect(await undone.json()).toMatchObject({ applied: false });
      expect(await itemOf(made.ferry)).toBeDefined();
      expect((await itemOf(made.original))?.description).toBe('Ask Sam whether the quote is final.');
    });

    it('does nothing where one new Item’s Addition was moved elsewhere since', async () => {
      const original = await aNote();
      const addition = await anAddition(original, 'The ferry is 12 euro.');
      const made = await (async () => {
        const [rent, ferry] = [nextId(), nextId()];
        expect(
          (
            await postChange('split_item', {
              ...envelope(),
              itemId: original,
              was: THREE_PARAGRAPHS,
              children: [
                { itemId: rent, title: 'Pay the rent', blockIds: ['b0'] },
                { itemId: ferry, title: 'Book the ferry', blockIds: ['b1', `a-${addition}`] },
              ],
              originalBlockIds: ['b2'],
              placement: 'beside',
            })
          ).status,
        ).toBe(200);
        return { rent, ferry };
      })();
      await inTheStore((sql) => sql.exec('UPDATE item_additions SET item_id = ? WHERE id = ?', made.rent, addition));

      const undone = await postChange('unsplit_item', {
        ...envelope(),
        itemId: original,
        description: THREE_PARAGRAPHS,
        kept: 'Ask Sam whether the quote is final.',
        children: [
          { itemId: made.rent, additionIds: [], attachmentIds: [] },
          { itemId: made.ferry, additionIds: [addition], attachmentIds: [] },
        ],
      });

      expect(await undone.json()).toMatchObject({ applied: false });
      expect(await itemOf(made.ferry)).toBeDefined();
    });

    it('applies once where Undo is sent twice, made beside', async () => {
      const made = await splitInTwo('beside');

      const first = await made.undo();
      const second = await made.undo();

      expect(await first.json()).toMatchObject({ applied: true });
      expect(await second.json()).toMatchObject({ applied: false });
    });

    it('does not dismiss an Item the Split did not make, even one holding nothing to give back', async () => {
      const original = await aNote();
      const stranger = await aNote('Not a part of any Split.');

      const undone = await postChange('unsplit_item', {
        ...envelope(),
        itemId: original,
        description: THREE_PARAGRAPHS,
        kept: THREE_PARAGRAPHS,
        children: [{ itemId: stranger, additionIds: [], attachmentIds: [] }],
      });

      expect(await undone.json()).toMatchObject({ applied: false });
      expect(await itemOf(stranger)).toBeDefined();
      expect((await itemOf(original))?.description).toBe(THREE_PARAGRAPHS);
    });

    it('does not dismiss an Item named by a resent Split that made nothing', async () => {
      const original = await aNote();
      const stranger = await aNote('Not a part of any Split.');
      const resent = await postChange('split_item', {
        ...envelope(),
        issuedAt: '2026-11-19T10:09:00.000Z',
        itemId: original,
        was: THREE_PARAGRAPHS,
        children: [{ itemId: stranger, title: 'Pay the rent', blockIds: ['b0'] }],
      });
      expect(await resent.json()).toMatchObject({ applied: false });

      const undone = await postChange('unsplit_item', {
        ...envelope(),
        itemId: original,
        description: THREE_PARAGRAPHS,
        kept: THREE_PARAGRAPHS,
        children: [{ itemId: stranger, additionIds: [], attachmentIds: [] }],
      });

      expect(await undone.json()).toMatchObject({ applied: false });
      expect(await itemOf(stranger)).toBeDefined();
    });

    it('still undoes a part holding only words that the person has emptied since', async () => {
      const made = await splitInTwo('beside');
      await inTheStore((sql) => sql.exec('UPDATE items SET description = NULL WHERE id = ?', made.rent));

      const undone = await made.undo();

      expect(await undone.json()).toMatchObject({ applied: true });
      expect(await itemOf(made.rent)).toBeUndefined();
      expect(await itemOf(made.ferry)).toBeUndefined();
    });

    it('brings back its words, Addition and file, dismisses the children, and applies once', async () => {
      const original = await aNote();
      const addition = await anAddition(original, 'The ferry is 12 euro.');
      const file = await aFile(original, 'quote.png');
      const [rent, ferry] = [nextId(), nextId()];
      expect(
        (
          await split(original, THREE_PARAGRAPHS, [
            { itemId: rent, title: 'Pay the rent', blockIds: ['b0'] },
            { itemId: ferry, title: 'Book the ferry', blockIds: ['b1', `a-${addition}`, `f-${file}`] },
          ])
        ).status,
      ).toBe(200);
      const undo = {
        itemId: original,
        description: THREE_PARAGRAPHS,
        kept: 'Ask Sam whether the quote is final.',
        children: [
          { itemId: rent, additionIds: [], attachmentIds: [] },
          { itemId: ferry, additionIds: [addition], attachmentIds: [file] },
        ],
      };

      const first = await postChange('unsplit_item', { ...envelope(), ...undo });
      const second = await postChange('unsplit_item', { ...envelope(), ...undo });

      expect(first.status).toBe(200);
      expect(await second.json()).toMatchObject({ applied: false });
      const read = await snapshot();
      expect(read.items.find((item) => item.id === original)).toMatchObject({ description: THREE_PARAGRAPHS, childrenCount: 0 });
      expect(read.items.some((item) => [rent, ferry].includes(item.id))).toBe(false);
      expect((read.additions ?? []).filter((one) => one.itemId === original).map((one) => one.message)).toEqual(['The ferry is 12 euro.']);
      expect(read.attachments.filter((one) => one.itemId === original).map((one) => one.filename)).toEqual(['quote.png']);
    });

    it('leaves words edited since the Split as they are, and still dismisses the children', async () => {
      const original = await aNote();
      const rent = nextId();
      expect((await split(original, THREE_PARAGRAPHS, [{ itemId: rent, title: 'Pay the rent', blockIds: ['b0'] }])).status).toBe(200);
      expect((await postChange('set_description', { ...envelope(), issuedAt: '2026-11-19T10:05:00.000Z', itemId: original, description: 'My own words now.' })).status).toBe(200);

      const undone = await postChange('unsplit_item', {
        ...envelope(),
        issuedAt: '2026-11-19T10:06:00.000Z',
        itemId: original,
        description: THREE_PARAGRAPHS,
        kept: 'Book the ferry to Texel for the 7:45 boat.\n\nAsk Sam whether the quote is final.',
        children: [{ itemId: rent, additionIds: [], attachmentIds: [] }],
      });

      expect(undone.status).toBe(200);
      expect((await itemOf(original))?.description).toBe('My own words now.');
      expect(await itemOf(rent)).toBeUndefined();
    });
  });

  describe('the proposal cuts at most 40 blocks into whole consecutive runs; with Claude down, the note is left uncut', () => {
    const propose = (itemId: string) => asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/items/${itemId}/split-proposal`, { method: 'POST' });

    it('reads only the first 40 blocks and answers parts that run over them in order', async () => {
      const original = await aNote(Array.from({ length: 45 }, (_, at) => `Paragraph number ${at + 1}`).join('\n\n'));
      await aFile(original, 'secret-contents.png');
      splitting.answer = {
        language: 'English',
        items: [
          { title: 'First', blocks: [1, 2] },
          { title: 'Second', blocks: Array.from({ length: 38 }, (_, n) => n + 3) },
        ],
      };

      const answer = await propose(original);

      expect(answer.status).toBe(200);
      const { cards } = (await answer.json()) as { cards: { title: string; blockIds: string[] }[] };
      expect(cards.map((card) => [card.title, card.blockIds.length])).toEqual([
        ['First', 2],
        ['Second', 38],
      ]);
      expect(cards[0]!.blockIds).toEqual(['b0', 'b1']);
      expect(splitting.asked).toHaveLength(1);
      const sent = splitting.asked[0]!.item;
      expect(sent).toContain('(the first 40 of 46)');
      expect(sent).toContain('Paragraph number 40');
      expect(sent).not.toContain('Paragraph number 41');
      // A file is named, and nothing else of it leaves.
      expect(sent).not.toContain('secret-contents');
    });

    it.each([
      ['the model cannot be reached', () => { splitting.fails = true; }],
      ['the model answers nothing usable', () => { splitting.answer = { language: 'English', items: [] }; }],
      ['the model answers parts that skip a block', () => { splitting.answer = { language: 'English', items: [{ title: 'One', blocks: [1] }, { title: 'Two', blocks: [3] }] }; }],
      ['the model answers a block in two parts', () => { splitting.answer = { language: 'English', items: [{ title: 'One', blocks: [1, 2] }, { title: 'Two', blocks: [2, 3] }] }; }],
    ])('answers no cards, and so the note uncut in the dialog, where %s', async (_what, arrange) => {
      const original = await aNote();
      arrange();

      const answer = await propose(original);

      expect(answer.status).toBe(200);
      expect(await answer.json()).toEqual({ cards: null });
    });

    it('answers no cards, asking nothing, where there is no key or fewer than two blocks', async () => {
      const [one, many] = [await aNote('Just one idea.'), await aNote()];

      expect(await (await propose(one)).json()).toEqual({ cards: null });
      env.ANTHROPIC_API_KEY = '';
      expect(await (await propose(many)).json()).toEqual({ cards: null });

      expect(splitting.asked).toEqual([]);
    });

    it('does not name an Item of another Workspace', async () => {
      const original = await aNote();
      const answer = await asUser(`http://cockpit.test/v1/workspaces/another-workspace/items/${original}/split-proposal`, { method: 'POST' });
      expect(answer.status).toBe(404);
    });
  });
});
