import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty, withoutTheGuide } from '../seed.js';

/**
 * L2, through the real Worker: "Merge: an Item merged into another…" (issue 2090). A Merge into an Item writes several
 * tables in one transaction and its Undo reads back the marks it left on them, so each holds only against a real store.
 * The rewrite the tickbox asks for, and Undo after it, is merge-rewrite.test.ts; what the screen draws ahead is the web's mergeDrawn test.
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
});

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

const START = '2026-11-19T10:00:00.000Z';
let tick = 0;
/** A later moment for each change, as a person's changes come one after another. */
const later = () => new Date(Date.parse(START) + ++tick * 1000).toISOString();

async function send(command: string, body: Record<string, unknown>) {
  return asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: later(), workspaceId: WORKSPACE_ID, ...body }),
  });
}

async function ok(command: string, body: Record<string, unknown>) {
  const res = await send(command, body);
  expect(res.status, `${command}: ${await res.clone().text()}`).toBe(200);
  return (await res.json()) as { applied: boolean };
}

async function aNote(message: string): Promise<string> {
  const itemId = nextId();
  await ok('capture_item', { itemId, message });
  return itemId;
}

async function aPanel(name: string, kind: 'items' | 'whiteboard' = 'items'): Promise<string> {
  const panelId = nextId();
  await ok('add_panel', { dashboardId: DASHBOARD_ID, panelId, name, kind });
  return panelId;
}

async function file(itemId: string, panelId: string) {
  const order = await rows<{ item_id: string }>('SELECT item_id FROM panel_items WHERE panel_id = ? ORDER BY position', panelId);
  await ok('add_item_to_panel', { itemId, panelId, order: [itemId, ...order.map((row) => row.item_id)] });
}

async function attach(itemId: string, filename: string) {
  const res = await asUser(`http://cockpit.test/v1/items/${itemId}/attachments`, {
    method: 'POST',
    headers: {
      'content-type': 'image/png',
      'x-attachment-id': nextId(),
      'x-command-id': nextId(),
      'x-issued-at': later(),
      'x-workspace-id': WORKSPACE_ID,
      'x-filename': encodeURIComponent(filename),
    },
    body: new Uint8Array([1, 2, 3]),
  });
  expect(res.status).toBe(201);
}

async function snapshot(): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

const rows = <T,>(query: string, ...bindings: string[]) =>
  inTheStore((sql) => sql.exec<Record<string, string | number | null>>(query, ...bindings).toArray() as T[]);

/** Merges `merged` into `into` as this release's window sends it. */
const mergeInto = (into: string, merged: readonly string[], more: Record<string, unknown> = {}) =>
  send('merge_items', { itemId: into, into, originalIds: [into, ...merged], ...more });

/** The Item a Combine in this file makes. */
const COMBINED = '018f0000-0000-7000-8000-ffffffffffff';

const undo = (into: string, merged: readonly string[]) => send('unmerge_items', { itemId: into, originalIds: merged });

/** Exactly `length` characters of sentences about `theme`, as a real note runs, ending on a full stop. */
function wordsOf(length: number, theme: string): string {
  const sentence = `${theme} needs a call before Friday, with the numbers from the last meeting and a date for the next one. `;
  return `${sentence.repeat(Math.ceil(length / sentence.length)).slice(0, length - 1).trimEnd().padEnd(length - 1, 'x')}.`;
}

/** Notes of the sizes that went missing ("Merge into an Item: the merged words show only on the Details tab…", issue 2155): a 2,700-character note merged into a 3,300-character description. */
const PARTNERSHIP = wordsOf(3_300, 'The tower lease');
const STORY = wordsOf(2_700, 'The underdog angle');
const STORY_BLOCK = `## How to tell my story\n\n${STORY}`;
const LEASE = wordsOf(400, 'The rent review');

async function aNoteWith(title: string, description: string): Promise<string> {
  const itemId = await aNote(title);
  await ok('set_description', { itemId, description });
  return itemId;
}

/** Skyscrapers partnership with its description, and How to tell my story with its own. */
async function theTwo(): Promise<{ partnership: string; story: string }> {
  return { partnership: await aNoteWith('Skyscrapers partnership', PARTNERSHIP), story: await aNoteWith('How to tell my story', STORY) };
}

/** The description the Workspace's read gives an Item. */
async function descriptionOf(itemId: string): Promise<string | null> {
  return (await snapshot()).items.find((item) => item.id === itemId)?.description ?? null;
}

/** Everything the store holds of an Item and what hangs off it, to compare before and after. */
async function everythingOf(itemId: string) {
  const [item] = await rows<Record<string, unknown>>('SELECT * FROM items WHERE id = ?', itemId);
  const { children_count: _count, children_done: _done, ...rest } = item!;
  return {
    item: rest,
    panels: await rows('SELECT panel_id, position FROM panel_items WHERE item_id = ? ORDER BY panel_id', itemId),
    parents: await rows('SELECT parent_id FROM item_children WHERE child_id = ? AND deleted_at IS NULL', itemId),
    cards: await rows('SELECT id, x, y, deleted_at FROM board_cards WHERE item_id = ? ORDER BY id', itemId),
    links: await rows('SELECT id, deleted_at FROM item_links WHERE from_item_id = ? OR to_item_id = ? ORDER BY id', itemId, itemId),
    runs: await rows('SELECT id, ended_at FROM agent_runs WHERE item_id = ?', itemId),
    conversations: await rows('SELECT conversation_id FROM item_conversations WHERE item_id = ?', itemId),
  };
}

/** Plant hedge with all a person can give an Item: a category, priority, due date, In progress at a stage, two Panels, a parent, a card and a link on a whiteboard, an email it follows and a run open. */
async function aFullItem(): Promise<{ hedge: string; board: string }> {
  const hedge = await aNote('Plant hedge');
  const [garden, house, board] = [await aPanel('Garden'), await aPanel('House'), await aPanel('Plan', 'whiteboard')];
  await file(hedge, garden);
  await file(hedge, house);
  const parent = await aNote('Outside works');
  await ok('add_children', { parentId: parent, childIds: [hedge] });
  await ok('set_item_category', { itemId: hedge, category: 'Natuur' });
  await ok('set_priority', { itemId: hedge, priority: 'high' });
  await ok('set_due_date', { itemId: hedge, dueDate: '2026-11-27' });
  await ok('set_description', { itemId: hedge, description: 'Beech, along the back fence' });
  await ok('set_started', { itemId: hedge, started: true });
  const other = await aNote('Order beech plants');
  await file(other, garden);
  await ok('place_card', { cardId: nextId(), panelId: board, itemId: hedge, boxId: null, x: 10, y: 20 });
  await ok('place_card', { cardId: nextId(), panelId: board, itemId: other, boxId: null, x: 300, y: 20 });
  await ok('link_items', { linkId: nextId(), fromItemId: hedge, toItemId: other, kindId: `${WORKSPACE_ID}:related` });
  await inTheStore((sql) => {
    // A stage of a list, an email it follows and a run open: written as they stand, since only their sources make them.
    sql.exec("UPDATE items SET stage_id = 'stage-beslist' WHERE id = ?", hedge);
    sql.exec(
      `INSERT INTO item_conversations (tenant_id, item_id, connector_id, external_account_key, conversation_id, link, last_by, last_at, last_excerpt, message_count, started_at)
       VALUES (?, ?, 'gmail', 'google-me', 'thread-hedge', 'https://mail.google.com/mail/#all/thread-hedge', 'them', ?, 'Which beech?', 2, ?)`,
      ACCOUNT_NAME,
      hedge,
      START,
      START,
    );
    sql.exec(
      `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at, destination)
       VALUES ('run-on-hedge', ?, ?, ?, 'claude', 'working', ?, 'code')`,
      ACCOUNT_NAME,
      WORKSPACE_ID,
      hedge,
      START,
    );
  });
  return { hedge, board };
}

describe('Triage', () => {
  describe('merging into an Item leaves that Item itself in place: nothing of it is replaced or copied, and its description only gains the merged words at its end', () => {
    it('keeps its title, category, priority, due date, status, stage, Panels, parent, card, link, email and run', async () => {
      const { hedge } = await aFullItem();
      const gutter = await aNote('Fix gutter');
      const before = await everythingOf(hedge);

      await ok('merge_items', { itemId: hedge, into: hedge, originalIds: [hedge, gutter] });

      const after = await everythingOf(hedge);
      const { description: _was, updated_at: _changed, ...kept } = before.item;
      expect({ ...after, item: { ...after.item, description: undefined, updated_at: undefined } }).toEqual({ ...before, item: { ...kept, description: undefined, updated_at: undefined } });
      expect(after.item.description).toBe('Beech, along the back fence\n\nFix gutter');
      expect(before.item).toMatchObject({ title: 'Plant hedge', category: 'Natuur', priority: 'high', due_date: '2026-11-27', stage_id: 'stage-beslist' });
      expect(before.item.started_at).not.toBeNull();
      expect(before.cards).toHaveLength(1);
      expect(before.links).toHaveLength(1);
      expect(before.runs).toEqual([{ id: 'run-on-hedge', ended_at: null }]);
      // The same Item, and nothing made beside it.
      expect((await snapshot()).items.map((item) => item.title).sort()).toEqual(['Order beech plants', 'Outside works', 'Plant hedge']);
    });
  });

  describe("the merged Item's words, files and children go to the Item merged into, each marked as coming from it; its own Panels, parents and cards go with it", () => {
    it('shows its captured note and its addition on the Item merged into, each as Added from it', async () => {
      const [hedge, gutter] = [await aNote('Plant hedge'), await aNote('Fix gutter')];
      await ok('append_to_item', { itemId: gutter, additionId: nextId(), message: 'The left downpipe too' });

      await ok('merge_items', { itemId: hedge, into: hedge, originalIds: [hedge, gutter] });

      const added = ((await snapshot()).additions ?? []).filter((addition) => addition.itemId === hedge);
      expect(added.map(({ message, fromItemId, fromTitle }) => ({ message, fromItemId, fromTitle }))).toEqual([
        { message: 'Fix gutter', fromItemId: gutter, fromTitle: 'Fix gutter' },
        { message: 'The left downpipe too', fromItemId: gutter, fromTitle: 'Fix gutter' },
      ]);
    });

    it('moves its two files to the Item merged into, each remembering where from', async () => {
      const [hedge, gutter] = [await aNote('Plant hedge'), await aNote('Fix gutter')];
      await attach(gutter, 'front.png');
      await attach(gutter, 'back.png');

      await ok('merge_items', { itemId: hedge, into: hedge, originalIds: [hedge, gutter] });

      expect(await rows('SELECT filename, item_id, moved_from_item_id FROM attachments ORDER BY filename')).toEqual([
        { filename: 'back.png', item_id: hedge, moved_from_item_id: gutter },
        { filename: 'front.png', item_id: hedge, moved_from_item_id: gutter },
      ]);
    });

    it('puts its two children inside the Item merged into, each link marked as from it', async () => {
      const [hedge, gutter, ladder, clips] = [await aNote('Plant hedge'), await aNote('Fix gutter'), await aNote('Borrow a ladder'), await aNote('Buy clips')];
      await ok('add_children', { parentId: gutter, childIds: [ladder, clips] });

      await ok('merge_items', { itemId: hedge, into: hedge, originalIds: [hedge, gutter] });

      expect(await rows('SELECT child_id, merged_from_id FROM item_children WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position', hedge)).toEqual([
        { child_id: ladder, merged_from_id: gutter },
        { child_id: clips, merged_from_id: gutter },
      ]);
      expect((await snapshot()).items.find((item) => item.id === hedge)).toMatchObject({ childrenCount: 2 });
    });

    it('takes it off its Panel and the board, dismissed as merged into the Item', async () => {
      const [hedge, gutter] = [await aNote('Plant hedge'), await aNote('Fix gutter')];
      const [garden, board] = [await aPanel('Garden'), await aPanel('Plan', 'whiteboard')];
      await file(gutter, garden);
      await file(hedge, garden);
      await ok('place_card', { cardId: nextId(), panelId: board, itemId: gutter, boxId: null, x: 0, y: 0 });

      await ok('merge_items', { itemId: hedge, into: hedge, originalIds: [hedge, gutter] });

      const read = await snapshot();
      expect(read.items.map((item) => item.id)).not.toContain(gutter);
      expect(read.whiteboards?.cards.map((card) => card.itemId)).toEqual([]);
      expect(await rows('SELECT merged_into_id, deleted_at IS NOT NULL AS dismissed FROM items WHERE id = ?', gutter)).toEqual([{ merged_into_id: hedge, dismissed: 1 }]);
    });

    it("marks each of three merged at once with its own name: its words, files and children", async () => {
      const [hedge, a, b, c] = [await aNote('Plant hedge'), await aNote('Alpha'), await aNote('Bravo'), await aNote('Charlie')];
      const [childOfA, childOfC] = [await aNote('Under alpha'), await aNote('Under charlie')];
      await ok('add_children', { parentId: a, childIds: [childOfA] });
      await ok('add_children', { parentId: c, childIds: [childOfC] });
      await attach(b, 'bravo.png');

      await ok('merge_items', { itemId: hedge, into: hedge, originalIds: [hedge, a, b, c] });

      expect(await rows('SELECT message, from_item_id FROM item_additions WHERE item_id = ? ORDER BY message', hedge)).toEqual([
        { message: 'Alpha', from_item_id: a },
        { message: 'Bravo', from_item_id: b },
        { message: 'Charlie', from_item_id: c },
      ]);
      expect(await rows('SELECT moved_from_item_id FROM attachments WHERE item_id = ?', hedge)).toEqual([{ moved_from_item_id: b }]);
      expect(await rows('SELECT child_id, merged_from_id FROM item_children WHERE parent_id = ? ORDER BY position', hedge)).toEqual([
        { child_id: childOfA, merged_from_id: a },
        { child_id: childOfC, merged_from_id: c },
      ]);
    });

    it.each([
      { situation: 'merged into another Item', merge: (garden: string, hedge: string) => mergeInto(garden, [hedge]), into: (garden: string) => garden },
      {
        situation: 'combined with another Item into a new one',
        merge: (garden: string, hedge: string) => send('merge_items', { itemId: COMBINED, originalIds: [garden, hedge], title: 'Garden', description: 'Garden and hedge' }),
        into: () => COMBINED,
      },
    ])('keeps its own captured words once something was merged into it, and it is then $situation', async ({ merge, into }) => {
      const [hedge, gutter, garden] = [await aNote('Plant a beech hedge along the back'), await aNote('Fix gutter'), await aNote('Garden')];
      await ok('merge_items', { itemId: hedge, into: hedge, originalIds: [hedge, gutter] });

      expect((await merge(garden, hedge)).status).toBe(200);

      expect(await rows('SELECT message FROM item_additions WHERE item_id = ? AND from_item_id = ? ORDER BY created_at, rowid', into(garden), hedge)).toEqual([
        { message: 'Plant a beech hedge along the back' },
        { message: 'Fix gutter' },
      ]);
    });

    it('refuses an Item from a source, naming it, and changes nothing', async () => {
      const [hedge, mail] = [await aNote('Plant hedge'), await aNote('Gutter quote')];
      await inTheStore((sql) => {
        sql.exec("UPDATE items SET source_connector = 'gmail' WHERE id = ?", mail);
      });

      const res = await mergeInto(hedge, [mail]);

      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain('Gutter quote');
      expect(await rows('SELECT id FROM items WHERE deleted_at IS NOT NULL')).toEqual([]);
      expect(await rows('SELECT id FROM item_additions')).toEqual([]);
    });

    it('refuses an Item of another Workspace and changes nothing', async () => {
      await alsoWorkspaces();
      const hedge = await aNote('Plant hedge');
      const elsewhere = nextId();
      await ok('capture_item', { itemId: elsewhere, message: 'Fix gutter', workspaceId: 'ws-personal' });

      const res = await mergeInto(hedge, [elsewhere]);

      expect(res.status).toBe(404);
      expect(await rows('SELECT id FROM items WHERE deleted_at IS NOT NULL')).toEqual([]);
    });
  });

  describe('Undo takes back exactly what the merge added, and brings the merged Items back', () => {
    it('brings Fix gutter back with its Panel, place, card, words and files, and takes them off the Item merged into', async () => {
      const [hedge, gutter] = [await aNote('Plant hedge'), await aNote('Fix gutter')];
      const [garden, board] = [await aPanel('Garden'), await aPanel('Plan', 'whiteboard')];
      await file(gutter, garden);
      await file(hedge, garden);
      await ok('place_card', { cardId: nextId(), panelId: board, itemId: gutter, boxId: null, x: 0, y: 0 });
      await attach(gutter, 'gutter.png');
      await ok('merge_items', { itemId: hedge, into: hedge, originalIds: [hedge, gutter] });

      expect((await undo(hedge, [gutter])).status).toBe(200);

      const read = await snapshot();
      // Both, the Item merged into staying where it was.
      expect(read.items.map((item) => item.id).sort()).toEqual([hedge, gutter].sort());
      expect(read.filings.filter((filing) => filing.panelId === garden).map((filing) => filing.itemId)).toEqual([hedge, gutter]);
      expect(read.whiteboards?.cards.map((card) => card.itemId)).toEqual([gutter]);
      expect(read.attachments.map((one) => one.itemId)).toEqual([gutter]);
      expect((read.additions ?? []).filter((addition) => addition.itemId === hedge)).toEqual([]);
    });

    it("puts Fix gutter's two children back under it alone, keeps a child Plant hedge already held, and leaves Plant hedge's own children, words and files", async () => {
      const [hedge, gutter, ladder, clips, shared, own] = [
        await aNote('Plant hedge'),
        await aNote('Fix gutter'),
        await aNote('Borrow a ladder'),
        await aNote('Buy clips'),
        await aNote('Ask the neighbour'),
        await aNote('Buy beech plants'),
      ];
      await ok('add_children', { parentId: hedge, childIds: [own, shared] });
      await ok('add_children', { parentId: gutter, childIds: [ladder, clips, shared] });
      await ok('append_to_item', { itemId: hedge, additionId: nextId(), message: 'Before winter' });
      await attach(hedge, 'hedge.png');
      await ok('merge_items', { itemId: hedge, into: hedge, originalIds: [hedge, gutter] });

      await undo(hedge, [gutter]);

      const under = (parentId: string) =>
        rows<{ child_id: string }>('SELECT child_id FROM item_children WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position', parentId).then((found) => found.map((row) => row.child_id));
      expect(await under(gutter)).toEqual([ladder, clips, shared]);
      expect(await under(hedge)).toEqual([own, shared]);
      expect(await rows('SELECT message FROM item_additions WHERE item_id = ?', hedge)).toEqual([{ message: 'Before winter' }]);
      expect(await rows('SELECT filename FROM attachments WHERE item_id = ?', hedge)).toEqual([{ filename: 'hedge.png' }]);
      const counts = (await snapshot()).items.filter((item) => item.id === hedge || item.id === gutter).map((item) => [item.title, item.childrenCount]);
      expect(counts.sort()).toEqual([
        ['Fix gutter', 3],
        ['Plant hedge', 2],
      ]);
    });

    it('brings nothing back the second time it is sent', async () => {
      const [hedge, gutter] = [await aNote('Plant hedge'), await aNote('Fix gutter')];
      await ok('merge_items', { itemId: hedge, into: hedge, originalIds: [hedge, gutter] });
      await ok('unmerge_items', { itemId: hedge, originalIds: [gutter] });

      const again = await ok('unmerge_items', { itemId: hedge, originalIds: [gutter] });

      expect(again.applied).toBe(false);
      expect((await snapshot()).items.map((item) => item.title).sort()).toEqual(['Fix gutter', 'Plant hedge']);
    });
  });

  describe("a merge into an Item writes each merged Item's words at the end of its description, and changes nothing above them", () => {
    it('writes How to tell my story whole after the whole description of Skyscrapers partnership, a blank line between', async () => {
      const { partnership, story } = await theTwo();

      const answer = await ok('merge_items', { itemId: partnership, into: partnership, originalIds: [partnership, story] });

      const description = await descriptionOf(partnership);
      expect(description).toBe(`${PARTNERSHIP}\n\n${STORY_BLOCK}`);
      expect([PARTNERSHIP.length, STORY.length, description!.length]).toEqual([3_300, 2_700, 3_300 + 2 + STORY_BLOCK.length]);
      expect(answer).not.toHaveProperty('descriptionFull');
    });

    it("no longer counts the description as what Claude proposed, so editing it afterwards is not learned as correcting Claude's words", async () => {
      const { partnership, story } = await theTwo();
      await inTheStore((sql) => {
        sql.exec("UPDATE items SET texts_proposed_at = '2026-11-19T09:00:00.000Z' WHERE id = ?", partnership);
      });

      await mergeInto(partnership, [story]);

      expect(await rows('SELECT texts_proposed_at FROM items WHERE id = ?', partnership)).toEqual([{ texts_proposed_at: null }]);
    });

    it('writes the words alone into an Item with no description', async () => {
      const [partnership, story] = [await aNote('Skyscrapers partnership'), await aNoteWith('How to tell my story', STORY)];

      await mergeInto(partnership, [story]);

      expect(await descriptionOf(partnership)).toBe(STORY_BLOCK);
    });

    it('writes three merged at once in the order they were merged', async () => {
      const { partnership, story } = await theTwo();
      const [lease, gutter] = [await aNoteWith('Lease terms', LEASE), await aNote('Fix gutter')];

      await mergeInto(partnership, [story, lease, gutter]);

      expect(await descriptionOf(partnership)).toBe(`${PARTNERSHIP}\n\n${STORY_BLOCK}\n\n## Lease terms\n\n${LEASE}\n\nFix gutter`);
    });

    it('keeps each merged Item on the Details tab as Added from it, as before', async () => {
      const { partnership, story } = await theTwo();

      await mergeInto(partnership, [story]);

      const added = ((await snapshot()).additions ?? []).filter((addition) => addition.itemId === partnership);
      expect(added.map(({ message, fromTitle }) => ({ message, fromTitle }))).toEqual([
        { message: 'How to tell my story', fromTitle: 'How to tell my story' },
        { message: STORY, fromTitle: 'How to tell my story' },
      ]);
    });

    it('leaves out a note added to the merged Item later, which reaches the Details tab only', async () => {
      const { partnership, story } = await theTwo();
      await ok('append_to_item', { itemId: story, additionId: nextId(), message: 'Ask Dana for the photos' });

      await mergeInto(partnership, [story]);

      expect(await descriptionOf(partnership)).toBe(`${PARTNERSHIP}\n\n${STORY_BLOCK}`);
      expect(((await snapshot()).additions ?? []).map((addition) => addition.message)).toContain('Ask Dana for the photos');
    });

    it('writes the words for a merge sent by a tab on the release before', async () => {
      const { partnership, story } = await theTwo();

      await ok('merge_items', { itemId: nextId(), into: partnership, originalIds: [partnership, story], title: 'Skyscrapers partnership', description: 'Merged words' });

      expect(await descriptionOf(partnership)).toBe(`${PARTNERSHIP}\n\n${STORY_BLOCK}`);
    });

    it('goes through with the words on the Details tab only, and says the description is full, where they would take it past 60,000 characters', async () => {
      const nearlyFull = wordsOf(59_950, 'The tower lease');
      const [partnership, story] = [await aNoteWith('Skyscrapers partnership', nearlyFull), await aNoteWith('How to tell my story', wordsOf(100, 'The underdog angle'))];

      const answer = await ok('merge_items', { itemId: partnership, into: partnership, originalIds: [partnership, story] });

      expect(answer).toMatchObject({ applied: true, descriptionFull: true });
      expect(await descriptionOf(partnership)).toBe(nearlyFull);
      expect((await snapshot()).items.map((item) => item.id)).toEqual([partnership]);
      expect(((await snapshot()).additions ?? []).filter((addition) => addition.fromItemId === story)).toHaveLength(2);
    });
  });

  describe("Undo takes each merged Item's words back out of the description where they still stand word for word, and leaves everything else", () => {
    it('puts back the description from before the merge, to the last character, when nothing was touched since', async () => {
      const { partnership, story } = await theTwo();
      await mergeInto(partnership, [story]);
      expect(await descriptionOf(partnership)).toBe(`${PARTNERSHIP}\n\n${STORY_BLOCK}`);

      expect((await undo(partnership, [story])).status).toBe(200);

      expect(await descriptionOf(partnership)).toBe(PARTNERSHIP);
    });

    it('leaves no description where there was none before', async () => {
      const [partnership, story] = [await aNote('Skyscrapers partnership'), await aNoteWith('How to tell my story', STORY)];
      await mergeInto(partnership, [story]);

      await undo(partnership, [story]);

      expect(await descriptionOf(partnership)).toBeNull();
    });

    it('keeps an edit made elsewhere in the description since, and takes the words out', async () => {
      const { partnership, story } = await theTwo();
      await mergeInto(partnership, [story]);
      await ok('set_description', { itemId: partnership, description: `Signed on Monday.\n\n${PARTNERSHIP}\n\n${STORY_BLOCK}` });

      await undo(partnership, [story]);

      expect(await descriptionOf(partnership)).toBe(`Signed on Monday.\n\n${PARTNERSHIP}`);
    });

    it('leaves the words as edited, one character changed inside them, and brings the merged Item back', async () => {
      const { partnership, story } = await theTwo();
      await mergeInto(partnership, [story]);
      const edited = `${PARTNERSHIP}\n\n${STORY_BLOCK.slice(0, -1)}!`;
      await ok('set_description', { itemId: partnership, description: edited });

      await undo(partnership, [story]);

      expect(await descriptionOf(partnership)).toBe(edited);
      expect((await snapshot()).items.map((item) => item.id).sort()).toEqual([partnership, story].sort());
    });

    it('takes the words out where they now stand, moved up by hand unchanged', async () => {
      const { partnership, story } = await theTwo();
      await mergeInto(partnership, [story]);
      await ok('set_description', { itemId: partnership, description: `${STORY_BLOCK}\n\n${PARTNERSHIP}` });

      await undo(partnership, [story]);

      expect(await descriptionOf(partnership)).toBe(PARTNERSHIP);
    });

    it('takes out only the first merge’s words when the first of two merges is undone', async () => {
      const { partnership, story } = await theTwo();
      const lease = await aNoteWith('Lease terms', LEASE);
      await mergeInto(partnership, [story]);
      await mergeInto(partnership, [lease]);

      await undo(partnership, [story]);

      expect(await descriptionOf(partnership)).toBe(`${PARTNERSHIP}\n\n## Lease terms\n\n${LEASE}`);
    });

    it('takes out the words of all three merged at once', async () => {
      const { partnership, story } = await theTwo();
      const [lease, gutter] = [await aNoteWith('Lease terms', LEASE), await aNote('Fix gutter')];
      await mergeInto(partnership, [story, lease, gutter]);

      await undo(partnership, [story, lease, gutter]);

      expect(await descriptionOf(partnership)).toBe(PARTNERSHIP);
    });

    it('changes nothing the second time it is sent', async () => {
      const { partnership, story } = await theTwo();
      await mergeInto(partnership, [story]);
      await undo(partnership, [story]);
      await ok('set_description', { itemId: partnership, description: `${PARTNERSHIP}\n\n${STORY_BLOCK}` });

      const again = await ok('unmerge_items', { itemId: partnership, originalIds: [story] });

      expect(again.applied).toBe(false);
      expect(await descriptionOf(partnership)).toBe(`${PARTNERSHIP}\n\n${STORY_BLOCK}`);
    });
  });

  describe('two tabs never lose words to each other over a merge', () => {
    it("writes the words after tab B's edit of the description, which landed just before tab A's merge", async () => {
      const { partnership, story } = await theTwo();
      const mergedAt = later();
      await ok('set_description', { itemId: partnership, description: `Signed on Monday.\n\n${PARTNERSHIP}` });

      await ok('merge_items', { issuedAt: mergedAt, itemId: partnership, into: partnership, originalIds: [partnership, story] });

      expect(await descriptionOf(partnership)).toBe(`Signed on Monday.\n\n${PARTNERSHIP}\n\n${STORY_BLOCK}`);
    });

    it('answers as stale an edit tab B made to the description it held from before the merge, and keeps the words', async () => {
      const { partnership, story } = await theTwo();
      const editedAt = later();
      await mergeInto(partnership, [story]);

      const edit = await ok('set_description', { issuedAt: editedAt, itemId: partnership, description: `Signed on Monday.\n\n${PARTNERSHIP}` });

      expect(edit.applied).toBe(false);
      expect(await descriptionOf(partnership)).toBe(`${PARTNERSHIP}\n\n${STORY_BLOCK}`);
    });

    it("refuses another Workspace's Item named as the one merged into, and changes nothing", async () => {
      await alsoWorkspaces();
      const story = await aNoteWith('How to tell my story', STORY);
      const elsewhere = nextId();
      await ok('capture_item', { itemId: elsewhere, message: 'Skyscrapers partnership', workspaceId: 'ws-personal' });

      const res = await mergeInto(elsewhere, [story]);

      expect(res.status).toBe(404);
      expect(await rows('SELECT description FROM items WHERE id = ?', elsewhere)).toEqual([{ description: null }]);
      expect(await rows('SELECT id FROM items WHERE deleted_at IS NOT NULL')).toEqual([]);
    });
  });

  describe('a merge made before this ships still undoes as it did', () => {
    it('dismisses the Item a merge made and brings its originals back', async () => {
      const [hedge, gutter] = [await aNote('Plant hedge'), await aNote('Fix gutter')];
      const made = nextId();
      // The release before made a new Item of both, as Combine still does.
      await ok('merge_items', { itemId: made, into: undefined, originalIds: [hedge, gutter], title: 'Plant hedge', description: 'Plant hedge\n\nFix gutter' });

      await ok('unmerge_items', { itemId: made, originalIds: [hedge, gutter] });

      const read = await snapshot();
      expect(read.items.map((item) => item.id).sort()).toEqual([hedge, gutter].sort());
      expect(await rows('SELECT deleted_at IS NOT NULL AS dismissed FROM items WHERE id = ?', made)).toEqual([{ dismissed: 1 }]);
    });

    it('merges into the Item a tab of the release before names, and undoes it from the new Item that tab names', async () => {
      const [hedge, gutter] = [await aNote('Plant hedge'), await aNote('Fix gutter')];
      await ok('set_item_category', { itemId: hedge, category: 'Natuur' });
      const never = nextId();

      await ok('merge_items', { itemId: never, into: hedge, originalIds: [hedge, gutter], title: 'Plant hedge', description: 'Plant hedge\n\nFix gutter' });

      const read = await snapshot();
      expect(read.items.map((item) => [item.title, item.category])).toEqual([['Plant hedge', 'Natuur']]);
      expect(await rows('SELECT id FROM items WHERE id = ?', never)).toEqual([]);

      await ok('unmerge_items', { itemId: never, originalIds: [hedge, gutter] });

      expect((await snapshot()).items.map((item) => item.title).sort()).toEqual(['Fix gutter', 'Plant hedge']);
    });
  });
});
