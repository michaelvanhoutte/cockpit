import { describe, expect, it } from 'vitest';
import { TOO_LONG_TO_REWRITE, type Item, type RewriteHistoryEntry, type WorkspaceSnapshot } from '@cockpit/shared';
import type { CommandArgs } from '../../src/api/queries';
import { drawnOver } from '../../src/drawnAhead';
import { mergeInto } from '../../src/topFiling';
import type { Undoable } from '../../src/undo';

/**
 * F1: a Merge into an Item and its Undo as the screen draws them before the server answers ("Merge: an Item merged
 * into another…", issue 2090). What the server keeps of the Item merged into is apps/api's merge-into-an-item test;
 * the window and the drop are walked in tests/e2e/merge.test.ts.
 */

const WS = 'ws-work';
const HEDGE = '11111111-1111-7111-8111-000000000001';
const GUTTER = '11111111-1111-7111-8111-000000000002';
const LADDER = '11111111-1111-7111-8111-000000000003';
const OWN = '11111111-1111-7111-8111-000000000004';
const PARENT = '11111111-1111-7111-8111-000000000005';

const anItem = (id: string, title: string, over: Partial<Item> = {}): Item =>
  ({ id, title, description: null, completedAt: null, deletedAt: null, category: null, priority: null, childrenCount: 0, childrenDone: 0, ...over }) as unknown as Item;

/** Plant hedge on the Garden Panel with a card and a child of its own; Fix gutter inside a parent, on Garden too, with a child, a file and a card. */
function garden(): WorkspaceSnapshot {
  return {
    workspace: { id: WS, tenantId: 't' },
    items: [
      anItem(HEDGE, 'Plant hedge', { category: 'Natuur', priority: 'high', childrenCount: 1, description: 'Beech, along the back fence' }),
      anItem(GUTTER, 'Fix gutter', { childrenCount: 1, description: 'The left downpipe leaks.' }),
      anItem(LADDER, 'Borrow a ladder'),
      anItem(OWN, 'Buy hedge plants'),
      anItem(PARENT, 'House', { childrenCount: 1 }),
    ],
    filings: [
      { panelId: 'p-garden', itemId: HEDGE, position: 0 },
      { panelId: 'p-garden', itemId: GUTTER, position: 1 },
    ],
    panels: [],
    children: [
      { parentId: HEDGE, childId: OWN, position: 0 },
      { parentId: GUTTER, childId: LADDER, position: 0 },
      { parentId: PARENT, childId: GUTTER, position: 0 },
    ],
    attachments: [{ id: 'f-1', tenantId: 't', itemId: GUTTER, filename: 'gutter.jpg', size: 3, contentType: 'image/jpeg', createdAt: '2026-11-01T08:00:00.000Z' }],
    additions: [],
    whiteboards: {
      layouts: [],
      boxes: [],
      cards: [
        { id: 'card-hedge', panelId: 'p-board', itemId: HEDGE, boxId: null, x: 0, y: 0 },
        { id: 'card-gutter', panelId: 'p-board', itemId: GUTTER, boxId: null, x: 200, y: 0 },
      ],
      lineKinds: [],
      links: [],
      lines: [],
    },
    stageLists: [],
  } as unknown as WorkspaceSnapshot;
}

/** The server's read once Fix gutter is merged: gone, its child, file and words on Plant hedge. */
function readAfterTheMerge(): WorkspaceSnapshot {
  const before = garden();
  return {
    ...before,
    items: before.items
      .filter((item) => item.id !== GUTTER)
      .map((item) => (item.id === HEDGE ? { ...item, childrenCount: 2, description: 'Beech, along the back fence\n\n## Fix gutter\n\nThe left downpipe leaks.' } : item.id === PARENT ? { ...item, childrenCount: 0 } : item)),
    filings: before.filings.filter((filing) => filing.itemId !== GUTTER),
    children: [
      { parentId: HEDGE, childId: OWN, position: 0 },
      { parentId: HEDGE, childId: LADDER, position: 1 },
    ],
    attachments: before.attachments.map((file) => ({ ...file, itemId: HEDGE })),
    additions: [{ id: 'a-1', tenantId: 't', itemId: HEDGE, message: 'Fix gutter', createdAt: '2026-11-01T08:00:00.000Z', fromItemId: GUTTER, fromTitle: 'Fix gutter' }],
    whiteboards: { ...before.whiteboards!, cards: before.whiteboards!.cards.filter((card) => card.itemId !== GUTTER) },
  };
}

/**
 * Merges Fix gutter into Plant hedge as the window does, keeping what was sent and the Undo offered. `ticked` is the
 * window's tickbox, and the row its rewrite settles as is given once `settle` is called; `unreadable` makes that read fail.
 */
function merged(
  held: WorkspaceSnapshot,
  answer: Record<string, unknown> = { ok: true, applied: true },
  { ticked = false, unreadable = false }: { ticked?: boolean; unreadable?: boolean } = {},
) {
  const sent: CommandArgs[] = [];
  const offered: Undoable[] = [];
  let settle: (row: RewriteHistoryEntry | undefined) => void = () => {};
  const asked: { itemId: string; attemptId: string }[] = [];
  mergeInto(
    {
      workspaceId: WS,
      send: (change) => {
        sent.push(change);
        return Promise.resolve(answer);
      },
      latest: () => Promise.resolve(held),
      offerToUndo: (change) => offered.push(change),
      data: held,
      readEveryInboxAgain: () => undefined,
      rewriteEnded: (itemId, attemptId) => {
        asked.push({ itemId, attemptId });
        if (unreadable) return Promise.reject(new Error('Failed to fetch dynamically imported module'));
        return new Promise((resolve) => (settle = resolve));
      },
    },
    held.items.find((item) => item.id === HEDGE)!,
    [held.items.find((item) => item.id === GUTTER)!],
    { rewrite: ticked },
  );
  return { sent, offered, asked, settle: (row: RewriteHistoryEntry | undefined) => settle(row), undo: () => offered[0]!.undo!() };
}

/** Lets the answers and the rows the test settles reach the bar. */
const answered = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The row a ticked merge's rewrite settles as. */
const aRow = (over: Partial<RewriteHistoryEntry>): RewriteHistoryEntry =>
  ({ id: 'row', itemId: HEDGE, status: 'left-as-is', looksAt: 'rewrite', message: null, descriptionBefore: null, descriptionAfter: null, attemptedAt: '2026-11-01T09:00:00.000Z', ...over }) as RewriteHistoryEntry;

const ids = (copy: WorkspaceSnapshot) => copy.items.map((item) => item.id);
const childrenOf = (copy: WorkspaceSnapshot, parentId: string) =>
  (copy.children ?? []).filter((row) => row.parentId === parentId).map((row) => row.childId);
const cardsOf = (copy: WorkspaceSnapshot) => (copy.whiteboards?.cards ?? []).map((card) => card.id);

describe('Triage', () => {
  describe('a merge and its Undo show at once, before the server answers', () => {
    it('takes Fix gutter off the screen and leaves Plant hedge where it is, holding its child and file, and its words at the end of the description', () => {
      const held = garden();
      const { sent } = merged(held);

      const drawn = drawnOver(held, sent);

      expect(ids(drawn)).not.toContain(GUTTER);
      expect(drawn.items.find((item) => item.id === HEDGE)).toMatchObject({
        category: 'Natuur',
        priority: 'high',
        childrenCount: 2,
        description: 'Beech, along the back fence\n\n## Fix gutter\n\nThe left downpipe leaks.',
      });
      expect(drawn.filings.filter((filing) => filing.itemId === HEDGE)).toEqual([{ panelId: 'p-garden', itemId: HEDGE, position: 0 }]);
      expect(cardsOf(drawn)).toEqual(['card-hedge']);
      expect(childrenOf(drawn, HEDGE)).toEqual([OWN, LADDER]);
      expect(drawn.attachments.map((file) => file.itemId)).toEqual([HEDGE]);
      // Its parent counts it out.
      expect(drawn.items.find((item) => item.id === PARENT)?.childrenCount).toBe(0);
    });

    it('draws Fix gutter back with its Panel, parent, child, file and card, and its words out of the description, once Undo is pressed, the read after the merge already in', async () => {
      const held = garden();
      const { sent, undo } = merged(held);
      await undo();

      const drawn = drawnOver(readAfterTheMerge(), sent.slice(1));

      expect(ids(drawn)).toContain(GUTTER);
      expect(drawn.additions).toEqual([]);
      expect(drawn.filings).toEqual(expect.arrayContaining([{ panelId: 'p-garden', itemId: GUTTER, position: 1 }]));
      expect(childrenOf(drawn, PARENT)).toEqual([GUTTER]);
      expect(childrenOf(drawn, GUTTER)).toEqual([LADDER]);
      expect(childrenOf(drawn, HEDGE)).toEqual([OWN]);
      expect(drawn.attachments.map((file) => file.itemId)).toEqual([GUTTER]);
      expect(cardsOf(drawn).sort()).toEqual(['card-gutter', 'card-hedge']);
      expect(drawn.items.find((item) => item.id === HEDGE)).toMatchObject({ childrenCount: 1, description: 'Beech, along the back fence' });
      expect(drawn.items.find((item) => item.id === PARENT)?.childrenCount).toBe(1);
    });

    it('waits for the read to show Fix gutter again when Undo comes after a reload, with no copy kept', () => {
      merged(garden());
      const readAfter = readAfterTheMerge();
      // The Undo the change queue sends again after a reload: this tab never kept a copy for it.
      const replayed: CommandArgs = { name: 'unmerge_items', payload: { commandId: 'never-kept', issuedAt: '2026-11-01T09:00:00.000Z', workspaceId: WS, itemId: HEDGE, originalIds: [GUTTER] } };

      expect(drawnOver(readAfter, [replayed])).toBe(readAfter);
    });
  });

  describe('a merge whose words do not fit in the description says so in the bar ("Merge into an Item: the merged words show only on the Details tab…", issue 2159)', () => {
    it.each([
      { situation: 'the description full', answer: { ok: true, applied: true, descriptionFull: true }, said: { what: 'Merged into “Plant hedge”: its description is full, so what did not fit is on the Details tab only' } },
      { situation: 'room in the description', answer: { ok: true, applied: true }, said: undefined },
    ])('with $situation', async ({ answer, said }) => {
      const { offered } = merged(garden(), answer);

      expect(offered[0]!.what).toBe('Merged into “Plant hedge”');
      expect(await offered[0]!.saidAfter).toEqual(said);
    });
  });

  describe('only the tickbox asks for a rewrite, once for the merge ("Merge into an Item: a ticked rewrite is skipped without a word…", issue 2161)', () => {
    it.each([
      { situation: 'ticked, in the File… window', ticked: true, asks: true },
      { situation: 'not ticked, as a drop on a row, an Inbox chip and File all always merge', ticked: false, asks: false },
    ])('$situation', ({ ticked, asks }) => {
      const { sent } = merged(garden(), undefined, { ticked });

      const merge = sent[0]!.payload as { rewrite?: boolean; attemptId?: string };
      expect(merge.rewrite === true).toBe(asks);
      expect(typeof merge.attemptId === 'string').toBe(asks);
    });
  });

  describe('a ticked rewrite that does not run is said in the bar of the tab that merged, with the words added at the bottom', () => {
    it('says the description was too long to rewrite where the answer says so, keeping the Undo', async () => {
      const { offered } = merged(garden(), { ok: true, applied: true, notRewritten: TOO_LONG_TO_REWRITE }, { ticked: true });

      const said = await offered[0]!.saidAfter;

      expect(said).toEqual({
        what: 'Merged into “Plant hedge”: the description was too long to rewrite, so the words were added at the bottom',
        split: { title: 'Merged into “Plant hedge', rest: '”: too long to rewrite, words at the bottom' },
      });
      expect(offered[0]!.undo).toBeDefined();
    });

    it.each([
      {
        situation: 'the rewrite settles as not rewritten',
        row: aRow({ status: 'left-as-is', message: 'not rewritten: Claude declined to answer' }),
        then: ['The description of “Plant hedge” was not rewritten: Claude declined to answer. The words were added at the bottom'],
      },
      { situation: 'the rewrite settles as failed', row: aRow({ status: 'failed', message: 'not rewritten: Connection error.' }), then: ['The description of “Plant hedge” was not rewritten: Connection error. The words were added at the bottom'] },
      { situation: 'the rewrite lands', row: aRow({ status: 'rewritten', descriptionAfter: 'A rewritten description.' }), then: [] },
    ])('says why once $situation, and nothing more where it landed', async ({ row, then }) => {
      const { offered, asked, settle } = merged(garden(), { ok: true, applied: true }, { ticked: true });
      await answered();
      const sentRow = asked[0]!;

      settle({ ...row, id: sentRow.attemptId });
      await answered();

      expect(sentRow.itemId).toBe(HEDGE);
      expect(offered.slice(1).map((one) => one.what)).toEqual(then);
      // The merge can still be undone from the bar that says it.
      expect(offered.slice(1).every((one) => one.undo !== undefined)).toBe(true);
    });

    it('says nothing of a rewrite that did not run once the merge was undone first', async () => {
      const { offered, settle, undo } = merged(garden(), { ok: true, applied: true }, { ticked: true });
      await answered();
      await undo();

      settle(aRow({ status: 'left-as-is', message: 'not rewritten: you changed the description since it was asked for' }));
      await answered();

      expect(offered).toHaveLength(1);
    });

    it('says the rewrite did not run as well where the description is full', async () => {
      const { offered } = merged(garden(), { ok: true, applied: true, descriptionFull: true, notRewritten: TOO_LONG_TO_REWRITE }, { ticked: true });

      expect(await offered[0]!.saidAfter).toEqual({
        what: 'Merged into “Plant hedge”: its description is full, so what did not fit is on the Details tab only, and it was not rewritten',
      });
    });

    it("says why it was not rewritten where the description is full and the reason is not the description's size", async () => {
      const { offered } = merged(garden(), { ok: true, applied: true, descriptionFull: true, notRewritten: 'a finished Item is not rewritten' }, { ticked: true });

      expect(await offered[0]!.saidAfter).toEqual({
        what: 'Merged into “Plant hedge”: its description is full, so what did not fit is on the Details tab only, and it was not rewritten: a finished Item is not rewritten',
      });
    });

    it('still says why once the rewrite settles where the description is full but the rewrite was asked', async () => {
      const { offered, asked, settle } = merged(garden(), { ok: true, applied: true, descriptionFull: true }, { ticked: true });
      await answered();

      settle(aRow({ id: asked[0]!.attemptId, status: 'left-as-is', message: 'not rewritten: there is no Claude key here' }));
      await answered();

      expect(offered.slice(1).map((one) => one.what)).toEqual(['The description of “Plant hedge” was not rewritten: there is no Claude key here. The words were added at the bottom']);
    });

    it('says nothing more, and leaves no rejection unhandled, where how the rewrite ended cannot be read', async () => {
      const { offered } = merged(garden(), { ok: true, applied: true }, { ticked: true, unreadable: true });
      await answered();
      await answered();

      expect(offered).toHaveLength(1);
    });
  });
});
