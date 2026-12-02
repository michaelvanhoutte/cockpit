import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, asUser, inStoreAsItIs, inTheStore, seedRegister, startFromEmpty, storeNamed } from '../seed.js';
import { EMBEDDING_MODEL } from '../../../src/embeddings/index.js';

/**
 * Integration level, through the real Worker (`asUser`), for the reason
 * `panel-items.test.ts` beside this file is: a filing is a real write, and
 * whether it records a choice is a fact about the store, not about a pure
 * function ("Inbox filing suggestions: Cockpit learns only from Panel
 * filings", issue 2038; before it, "Learn where notes belong from where you
 * actually file them", issue 299, which wrote one Panel filing at a time to
 * `decision_history`).
 *
 * What the suggest prompt reads *back* is the AI layer's concern, proved in
 * `note-cleanup.test.ts` and `suggest-a-filing.v1.test.ts`; this file is about
 * what gets written, when, and what the store hands the prompt.
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

const AT = '2026-09-09T10:00:00.000Z';

async function send(command: string, body: Record<string, unknown>) {
  return asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: AT, ...body }),
  });
}

async function aDashboard(): Promise<string> {
  const dashboardId = nextId();
  expect((await send('add_dashboard', { workspaceId: WORKSPACE_ID, dashboardId, panelId: nextId(), name: `Today ${seq}` })).status).toBe(200);
  return dashboardId;
}

async function aPanel(dashboardId: string, name: string): Promise<string> {
  const panelId = nextId();
  expect((await send('add_panel', { workspaceId: WORKSPACE_ID, dashboardId, panelId, name })).status).toBe(200);
  return panelId;
}

/** An Item captured with a note, so it has a captured message to be named by. */
async function anItem(message: string): Promise<string> {
  const itemId = nextId();
  expect((await send('capture_item', { workspaceId: WORKSPACE_ID, itemId, message })).status).toBe(200);
  return itemId;
}

function move(itemId: string, panelId: string | null, order: string[] = panelId ? [itemId] : []) {
  return send('move_item_to_panel', { workspaceId: WORKSPACE_ID, itemId, panelId, order });
}

const putInsideByAdding = (parentId: string, childIds: string[]) => send('add_children', { workspaceId: WORKSPACE_ID, parentId, childIds });

const putInsideByDropping = (parentId: string, childIds: string[]) =>
  send('put_inside', { workspaceId: WORKSPACE_ID, parentId, childIds, order: childIds, leaves: [] });

/** One note merged into another, naming the one it went into, as *Merge into an Item* sends it. */
const mergeInto = (into: string, note: string, extra: Record<string, unknown> = { into }, itemId: string = nextId()) =>
  send('merge_items', { workspaceId: WORKSPACE_ID, itemId, originalIds: [into, note], title: 'Merged', description: 'Merged words', ...extra });

type Suggestion =
  | { kind: 'panel'; panelId: string; category: null; reason: string; sureness: 'sure' | 'likely' | 'maybe' }
  | { kind: 'parent' | 'merge'; itemId: string; reason: string; sureness: 'sure' | 'likely' | 'maybe' };

/** Gives an Item the list it would have been given, by row: the job that makes it is not what is under test. */
async function suggested(itemId: string, list: Suggestion[]): Promise<void> {
  const first = list[0];
  await inTheStore((sql) =>
    sql.exec(
      'UPDATE items SET filing_suggestions = ?, proposed_panel_id = ?, proposed_panel_reason = ? WHERE id = ?',
      JSON.stringify(list),
      first?.kind === 'panel' ? first.panelId : null,
      first?.kind === 'panel' ? first.reason : null,
      itemId,
    ),
  );
}

const aPanelSuggestion = (panelId: string): Suggestion => ({ kind: 'panel', panelId, category: null, reason: 'it fits', sureness: 'likely' });
const aParentSuggestion = (itemId: string): Suggestion => ({ kind: 'parent', itemId, reason: 'part of that work', sureness: 'sure' });
const aMergeSuggestion = (itemId: string): Suggestion => ({ kind: 'merge', itemId, reason: 'adds a detail', sureness: 'maybe' });

type Choice = {
  kind: string;
  chosen_panel_id: string | null;
  chosen_item_id: string | null;
  top_suggestion: string | null;
};

async function choicesFor(itemId: string): Promise<(Omit<Choice, 'top_suggestion'> & { top_suggestion: Suggestion | null })[]> {
  const rows = await inTheStore((sql) =>
    sql
      .exec<Choice>('SELECT kind, chosen_panel_id, chosen_item_id, top_suggestion FROM filing_decisions WHERE item_id = ? ORDER BY id', itemId)
      .toArray(),
  );
  return rows.map((row) => ({ ...row, top_suggestion: row.top_suggestion === null ? null : (JSON.parse(row.top_suggestion) as Suggestion) }));
}

/** What the store holds of an Item's suggestions: the list, and the Panel proposed beside it. */
async function carried(itemId: string): Promise<{ filing_suggestions: string | null; proposed_panel_id: string | null }> {
  const rows = await inTheStore((sql) =>
    sql.exec<{ filing_suggestions: string | null; proposed_panel_id: string | null }>('SELECT filing_suggestions, proposed_panel_id FROM items WHERE id = ?', itemId).toArray(),
  );
  return rows[0]!;
}

async function theOldHistory(): Promise<number> {
  return (await inTheStore((sql) => sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM decision_history').toArray()))[0]!.n;
}

/** How each filing of these notes says it was made, by note: null where the command said nothing. */
async function howFor(itemId: string): Promise<(string | null)[]> {
  return (await inTheStore((sql) => sql.exec<{ how: string | null }>('SELECT how FROM filing_decisions WHERE item_id = ? ORDER BY id', itemId).toArray())).map((row) => row.how);
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
});

describe('Triage', () => {
  describe('each first filing records how it was made, as the client said, and never guesses it', () => {
    it.each(['suggestion', 'chosen'])('keeps %s on a Panel filing', async (how) => {
      const falcon = await aPanel(await aDashboard(), 'Falcon');
      const itemId = await anItem('Reply to Bart');

      expect((await send('move_item_to_panel', { workspaceId: WORKSPACE_ID, itemId, panelId: falcon, order: [itemId], how })).status).toBe(200);

      expect(await howFor(itemId)).toEqual([how]);
    });

    it('keeps it on an add to a Panel', async () => {
      const falcon = await aPanel(await aDashboard(), 'Falcon');
      const itemId = await anItem('Reply to Bart');

      expect((await send('add_item_to_panel', { workspaceId: WORKSPACE_ID, itemId, panelId: falcon, order: [itemId], how: 'suggestion' })).status).toBe(200);

      expect(await howFor(itemId)).toEqual(['suggestion']);
    });

    it('records unknown where the command says nothing, even when the place was the one suggested', async () => {
      const falcon = await aPanel(await aDashboard(), 'Falcon');
      const itemId = await anItem('Reply to Bart');
      await suggested(itemId, [aPanelSuggestion(falcon)]);

      expect((await move(itemId, falcon)).status).toBe(200);

      expect(await howFor(itemId)).toEqual([null]);
    });

    it('keeps it on a note put inside an Item, by add and by drop', async () => {
      const parent = await anItem('Plan the trip');
      const added = await anItem('Book the train');
      const dropped = await anItem('Pack the bags');

      expect((await send('add_children', { workspaceId: WORKSPACE_ID, parentId: parent, childIds: [added], how: 'suggestion' })).status).toBe(200);
      expect((await send('put_inside', { workspaceId: WORKSPACE_ID, parentId: parent, childIds: [dropped], order: [added, dropped], leaves: [], how: 'chosen' })).status).toBe(200);

      expect(await howFor(added)).toEqual(['suggestion']);
      expect(await howFor(dropped)).toEqual(['chosen']);
    });

    it('keeps it on a note merged into an Item', async () => {
      const into = await anItem('Plan the trip');
      const note = await anItem('The trip is in May');

      expect((await mergeInto(into, note, { into, how: 'suggestion' })).status).toBe(200);

      expect(await howFor(note)).toEqual(['suggestion']);
    });

    it('gives every note filed in one command the same value', async () => {
      const parent = await anItem('Plan the trip');
      const first = await anItem('Book the train');
      const second = await anItem('Pack the bags');

      expect((await send('add_children', { workspaceId: WORKSPACE_ID, parentId: parent, childIds: [first, second], how: 'chosen' })).status).toBe(200);

      expect([await howFor(first), await howFor(second)]).toEqual([['chosen'], ['chosen']]);
    });

    it('refuses a value that is none of the three, and files nothing', async () => {
      const falcon = await aPanel(await aDashboard(), 'Falcon');
      const itemId = await anItem('Reply to Bart');

      const refused = await send('move_item_to_panel', { workspaceId: WORKSPACE_ID, itemId, panelId: falcon, order: [itemId], how: 'guessed' });

      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(await howFor(itemId)).toEqual([]);
      expect(await choicesFor(itemId)).toEqual([]);
    });
  });

  describe('every first filing out of the Inbox is remembered with its kind and what was suggested first', () => {
    it('records a move to a Panel, with the top suggestion the note had', async () => {
      const today = await aDashboard();
      const falcon = await aPanel(today, 'Falcon');
      const anna = await aPanel(today, 'Anna');
      const itemId = await anItem('Reply to Bart');
      await suggested(itemId, [aPanelSuggestion(falcon), aParentSuggestion(anna)]);

      expect((await move(itemId, anna)).status).toBe(200);

      expect(await choicesFor(itemId)).toEqual([{ kind: 'panel', chosen_panel_id: anna, chosen_item_id: null, top_suggestion: aPanelSuggestion(falcon) }]);
    });

    it.each([null, 'clear', 'closest'])('records nothing suggested for a Panel proposed before lists existed (fit %s), which no chip draws any more', async (fit) => {
      const falcon = await aPanel(await aDashboard(), 'Falcon');
      const itemId = await anItem('Reply to Bart');
      await inTheStore((sql) => sql.exec("UPDATE items SET proposed_panel_id = ?, proposed_panel_reason = 'sounds like Falcon', proposed_panel_fit = ? WHERE id = ?", falcon, fit, itemId));

      expect((await move(itemId, falcon)).status).toBe(200);

      expect(await choicesFor(itemId)).toEqual([expect.objectContaining({ kind: 'panel', chosen_panel_id: falcon, top_suggestion: null })]);
    });

    it('records a move with nothing suggested, for a note with no captured message too', async () => {
      const today = await aDashboard();
      const falcon = await aPanel(today, 'Falcon');
      const itemId = await anItem('placeholder');
      await inTheStore((sql) => sql.exec('UPDATE items SET captured_message = NULL WHERE id = ?', itemId));

      expect((await move(itemId, falcon)).status).toBe(200);

      expect(await choicesFor(itemId)).toEqual([{ kind: 'panel', chosen_panel_id: falcon, chosen_item_id: null, top_suggestion: null }]);
    });

    it('records an add to a Panel, where it is the first filing', async () => {
      const today = await aDashboard();
      const falcon = await aPanel(today, 'Falcon');
      const itemId = await anItem('Reply to Bart');

      expect((await send('add_item_to_panel', { workspaceId: WORKSPACE_ID, itemId, panelId: falcon, order: [itemId] })).status).toBe(200);

      expect(await choicesFor(itemId)).toEqual([expect.objectContaining({ kind: 'panel', chosen_panel_id: falcon })]);
    });

    it('records nothing for an Item moved from one Panel to another, to the Inbox, or added to a second Panel', async () => {
      const today = await aDashboard();
      const falcon = await aPanel(today, 'Falcon');
      const anna = await aPanel(today, 'Anna');
      const itemId = await anItem('Reply to Bart');
      await suggested(itemId, [aPanelSuggestion(falcon)]);
      await move(itemId, falcon);

      expect((await move(itemId, anna)).status).toBe(200);
      expect((await send('add_item_to_panel', { workspaceId: WORKSPACE_ID, itemId, panelId: falcon, order: [itemId] })).status).toBe(200);
      expect((await move(itemId, null)).status).toBe(200);

      // The one choice from the first, real filing, and nothing added for what came after, which is not a first filing.
      expect(await choicesFor(itemId)).toEqual([expect.objectContaining({ chosen_panel_id: falcon })]);
    });

    it('records a second choice when an Item is filed again after its only Panel was deleted, without the first filing’s suggestion', async () => {
      const today = await aDashboard();
      const falcon = await aPanel(today, 'Falcon');
      const anna = await aPanel(today, 'Anna');
      const itemId = await anItem('Reply to Bart');
      await suggested(itemId, [aPanelSuggestion(falcon)]);
      await move(itemId, falcon);
      expect((await send('delete_panel', { workspaceId: WORKSPACE_ID, panelId: falcon })).status).toBe(200);

      expect((await move(itemId, anna)).status).toBe(200);

      const rows = await choicesFor(itemId);
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.chosen_panel_id === falcon)?.top_suggestion).toMatchObject({ panelId: falcon });
      expect(rows.find((row) => row.chosen_panel_id === anna)?.top_suggestion).toBeNull();
    });

    it.each([
      { way: 'add_children', putInside: putInsideByAdding },
      { way: 'put_inside', putInside: putInsideByDropping },
    ])('records a note put inside an Item by $way, naming that Item and what was suggested first', async ({ putInside }) => {
      const parent = await anItem('Plan the offsite');
      const note = await anItem('Send Tom my feedback');
      await suggested(note, [aMergeSuggestion(parent), aParentSuggestion(parent)]);

      expect((await putInside(parent, [note])).status).toBe(200);

      expect(await choicesFor(note)).toEqual([{ kind: 'parent', chosen_panel_id: null, chosen_item_id: parent, top_suggestion: aMergeSuggestion(parent) }]);
    });

    it('writes a row for each of several notes put inside at once, each under an id of its own', async () => {
      const parent = await anItem('Plan the offsite');
      const first = await anItem('Book the venue');
      const second = await anItem('Ask for quotes');

      expect((await putInsideByAdding(parent, [first, second])).status).toBe(200);

      expect(await choicesFor(first)).toHaveLength(1);
      expect(await choicesFor(second)).toHaveLength(1);
    });

    it.each([
      {
        situation: 'filed on a Panel',
        arrange: async (note: string) => move(note, await aPanel(await aDashboard(), 'Falcon')),
      },
      {
        situation: 'already inside another Item',
        arrange: async (note: string) => putInsideByAdding(await anItem('Another parent'), [note]),
      },
    ])('records nothing more for a note $situation put inside an Item', async ({ arrange }) => {
      const parent = await anItem('Plan the offsite');
      const note = await anItem('Send Tom my feedback');
      expect((await arrange(note)).status).toBe(200);
      const before = await choicesFor(note);

      expect((await putInsideByAdding(parent, [note])).status).toBe(200);
      expect((await putInsideByDropping(parent, [note])).status).toBe(200);

      expect(await choicesFor(note)).toEqual(before);
    });

    it('records a capture’s model-read filing on a Panel for a note in the Inbox only, not for one already put inside an Item', async () => {
      const falcon = await aPanel(await aDashboard(), 'Falcon');
      const parent = await anItem('Plan the offsite');
      const inside = await anItem('Send Tom my feedback');
      const loose = await anItem('Reply to Bart');
      expect((await putInsideByAdding(parent, [inside])).status).toBe(200);
      const before = await choicesFor(inside);

      for (const itemId of [inside, loose]) {
        const answer = await storeNamed(ACCOUNT_NAME).applyChange(ACCOUNT_NAME, 'propose_item_fields', {
          commandId: nextId(),
          issuedAt: AT,
          workspaceId: WORKSPACE_ID,
          itemId,
          fileOnPanelIds: [falcon],
        });
        expect(answer.status).toBe('ok');
      }

      expect(await choicesFor(inside)).toEqual(before);
      expect(await choicesFor(loose)).toEqual([expect.objectContaining({ kind: 'panel', chosen_panel_id: falcon })]);
    });

    it('leaves a Panel set to Never propose out of what a put-inside overrode', async () => {
      const hidden = await aPanel(await aDashboard(), 'Hands off');
      const parent = await anItem('Plan the offsite');
      const note = await anItem('Send Tom my feedback');
      await suggested(note, [aPanelSuggestion(hidden), aParentSuggestion(parent)]);
      await send('set_panel_never_propose', { workspaceId: WORKSPACE_ID, panelId: hidden, neverPropose: true });

      expect((await putInsideByAdding(parent, [note])).status).toBe(200);

      expect(await choicesFor(note)).toEqual([expect.objectContaining({ kind: 'parent', top_suggestion: aParentSuggestion(parent) })]);
    });

    it('records nothing more when a note put inside an Item is then moved to a Panel', async () => {
      const falcon = await aPanel(await aDashboard(), 'Falcon');
      const parent = await anItem('Plan the offsite');
      const note = await anItem('Send Tom my feedback');
      expect((await putInsideByAdding(parent, [note])).status).toBe(200);
      const before = await choicesFor(note);

      expect((await move(note, falcon)).status).toBe(200);

      expect(await choicesFor(note)).toEqual(before);
    });

    it('records nothing more for a note put inside an Item again after that Item is finished', async () => {
      const parent = await anItem('Plan the offsite');
      const note = await anItem('Send Tom my feedback');
      expect((await putInsideByAdding(parent, [note])).status).toBe(200);
      await inTheStore((sql) => sql.exec("UPDATE items SET completed_at = '2026-09-01T00:00:00.000Z' WHERE id = ?", parent));
      const before = await choicesFor(note);

      expect((await putInsideByAdding(parent, [note])).status).toBe(200);
      expect((await putInsideByDropping(parent, [note])).status).toBe(200);

      expect(await choicesFor(note)).toEqual(before);
    });

    it('records nothing for the Item Combine makes where it files it on a Panel', async () => {
      const falcon = await aPanel(await aDashboard(), 'Falcon');
      const first = await anItem('Make dentist appointment');
      const second = await anItem('Make sure I use the Ghent dentist');
      await move(first, falcon);
      await move(second, falcon, [second, first]);
      const parent = nextId();

      expect(
        (await send('combine_under_new_parent', { workspaceId: WORKSPACE_ID, parentId: parent, title: 'Dentist', description: null, childIds: [first, second], panelId: falcon, dashboardId: null })).status,
      ).toBe(200);

      expect(await choicesFor(parent)).toEqual([]);
    });

    it('records a note merged into an Item it names, against that Item, and nothing for a Merge that names none', async () => {
      const into = await anItem('Make dentist appointment');
      const note = await anItem('Make sure I use the Ghent dentist');
      const combined = await anItem('Another loose note');
      const alsoLoose = await anItem('A last loose note');
      await suggested(note, [aMergeSuggestion(into)]);

      expect((await mergeInto(into, note)).status).toBe(200);
      expect((await mergeInto(combined, alsoLoose, {})).status).toBe(200);

      expect(await choicesFor(note)).toEqual([{ kind: 'merge', chosen_panel_id: null, chosen_item_id: into, top_suggestion: aMergeSuggestion(into) }]);
      expect(await choicesFor(alsoLoose)).toEqual([]);
      expect(await choicesFor(combined)).toEqual([]);
    });

    it('records nothing for the Item a Merge makes where it files it on the Panels its originals were on', async () => {
      const falcon = await aPanel(await aDashboard(), 'Falcon');
      const first = await anItem('Make dentist appointment');
      const second = await anItem('Make sure I use the Ghent dentist');
      await move(first, falcon);
      const made = nextId();

      expect((await mergeInto(first, second, {}, made)).status).toBe(200);

      expect(await choicesFor(made)).toEqual([]);
    });

    it('refuses a Merge that names an Item that is not one of the originals', async () => {
      const into = await anItem('Make dentist appointment');
      const note = await anItem('Make sure I use the Ghent dentist');

      expect((await mergeInto(into, note, { into: nextId() })).status).toBe(400);
    });

    it('records nothing for a note that was already filed when it is merged into an Item', async () => {
      const into = await anItem('Make dentist appointment');
      const note = await anItem('Make sure I use the Ghent dentist');
      await move(note, await aPanel(await aDashboard(), 'Falcon'));

      expect((await mergeInto(into, note)).status).toBe(200);

      expect((await choicesFor(note)).filter((row) => row.kind === 'merge')).toEqual([]);
    });
  });

  describe('a filing of any of the three kinds clears the note’s suggestions', () => {
    it.each([
      { way: 'moved to a Panel', file: async (note: string, _other: string) => move(note, await aPanel(await aDashboard(), 'Falcon')) },
      { way: 'put inside an Item', file: async (note: string, other: string) => putInsideByAdding(other, [note]) },
      { way: 'merged into an Item', file: async (note: string, other: string) => mergeInto(other, note) },
    ])('leaves a note $way with no list and no proposed Panel', async ({ file }) => {
      const other = await anItem('Plan the offsite');
      const note = await anItem('Send Tom my feedback');
      const falcon = await aPanel(await aDashboard(), 'Elsewhere');
      await suggested(note, [aPanelSuggestion(falcon), aParentSuggestion(other)]);

      expect((await file(note, other)).status).toBe(200);

      expect(await carried(note)).toEqual({ filing_suggestions: null, proposed_panel_id: null });
    });
  });

  describe('a choice is written once, from the first filing, and only to the new record', () => {
    it('writes one row when the same filing command is sent twice', async () => {
      const parent = await anItem('Plan the offsite');
      const note = await anItem('Send Tom my feedback');
      const body = { commandId: nextId(), issuedAt: AT, workspaceId: WORKSPACE_ID, parentId: parent, childIds: [note] };
      const once = () =>
        asUser('http://cockpit.test/v1/commands/add_children', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

      await once();
      await once();

      expect(await choicesFor(note)).toHaveLength(1);
    });

    it('keeps the first filing’s choice when two tabs file the same note, the second to a different Item', async () => {
      const first = await anItem('Plan the offsite');
      const second = await anItem('Plan the trip');
      const note = await anItem('Send Tom my feedback');

      expect((await putInsideByAdding(first, [note])).status).toBe(200);
      expect((await putInsideByAdding(second, [note])).status).toBe(200);

      expect(await choicesFor(note)).toEqual([expect.objectContaining({ kind: 'parent', chosen_item_id: first })]);
    });

    it('writes nothing to decision history for a filing of any kind', async () => {
      const today = await aDashboard();
      const falcon = await aPanel(today, 'Falcon');
      const parent = await anItem('Plan the offsite');
      const onAPanel = await anItem('Reply to Bart');
      const inside = await anItem('Send Tom my feedback');
      const merged = await anItem('Use the Ghent dentist');

      await move(onAPanel, falcon);
      await putInsideByAdding(parent, [inside]);
      await mergeInto(parent, merged);

      expect(await theOldHistory()).toBe(0);
    });

    it.each([
      { situation: 'both a Panel and an Item', panel: true, item: true, kind: 'parent' },
      { situation: 'neither', panel: false, item: false, kind: 'panel' },
      { situation: 'an Item for a Panel choice', panel: false, item: true, kind: 'panel' },
      { situation: 'a Panel for a merge', panel: true, item: false, kind: 'merge' },
      { situation: 'a kind that is none of the three', panel: false, item: true, kind: 'rename' },
    ])('is refused by the store for a choice naming $situation', async ({ panel, item, kind }) => {
      const falcon = await aPanel(await aDashboard(), 'Falcon');
      const note = await anItem('Send Tom my feedback');
      const other = await anItem('Plan the offsite');

      await expect(
        inStoreAsItIs(ACCOUNT_NAME, (sql) =>
          sql.exec(
            `INSERT INTO filing_decisions (id, tenant_id, workspace_id, item_id, kind, chosen_panel_id, chosen_item_id, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            nextId(),
            ACCOUNT_NAME,
            WORKSPACE_ID,
            note,
            kind,
            panel ? falcon : null,
            item ? other : null,
            AT,
          ),
        ),
      ).rejects.toThrow();
    });
  });

  describe('Claude learns from the last 50 choices, the oldest record filling in', () => {
    let panel: string;
    let note: string;

    beforeEach(async () => {
      panel = await aPanel(await aDashboard(), 'Falcon');
      note = await anItem('The note a suggestion is asked for');
    });

    const at = (n: number) => `2026-09-01T00:${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000Z`;

    /** Settled choices written straight into the two records, since writing sixty by filing would be sixty round trips. */
    async function choices(table: 'filing_decisions' | 'decision_history', count: number, from: number, onPanel = panel): Promise<void> {
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        for (let n = from; n < from + count; n += 1) {
          const itemId = nextId();
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at) VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?)`,
            itemId,
            ACCOUNT_NAME,
            WORKSPACE_ID,
            `choice-${n}`,
            at(n),
            at(n),
          );
          sql.exec(
            table === 'filing_decisions'
              ? `INSERT INTO filing_decisions (id, tenant_id, workspace_id, item_id, kind, chosen_panel_id, decided_at) VALUES (?, ?, ?, ?, 'panel', ?, ?)`
              : `INSERT INTO decision_history (id, tenant_id, workspace_id, item_id, chosen_panel_id, decided_at) VALUES (?, ?, ?, ?, ?, ?)`,
            nextId(),
            ACCOUNT_NAME,
            WORKSPACE_ID,
            itemId,
            onPanel,
            at(n),
          );
        }
      });
    }

    const learnedFrom = async () => {
      const answer = await storeNamed(ACCOUNT_NAME).filingContext(ACCOUNT_NAME, note, WORKSPACE_ID, EMBEDDING_MODEL);
      if (answer.status !== 'ok') throw new Error(`the store did not answer: ${answer.status}`);
      return answer.value.history;
    };

    it('reads the 10 new choices and the 40 newest old filings, oldest first, when 10 new and 60 old exist', async () => {
      await choices('decision_history', 60, 1);
      await choices('filing_decisions', 10, 100);

      const history = await learnedFrom();

      expect(history).toHaveLength(50);
      expect(history.map((entry) => entry.decidedAt)).toEqual([...Array.from({ length: 40 }, (_, n) => at(21 + n)), ...Array.from({ length: 10 }, (_, n) => at(100 + n))]);
    });

    it('puts an old filing written after newer choices (a release rolled back) in date order among them', async () => {
      await choices('filing_decisions', 3, 1);
      await choices('decision_history', 1, 10);
      await choices('filing_decisions', 1, 20);

      expect((await learnedFrom()).map((entry) => entry.decidedAt)).toEqual([at(1), at(2), at(3), at(10), at(20)]);
    });

    it('keeps an old filing newer than some of 50 new choices, and drops the oldest new one', async () => {
      await choices('filing_decisions', 50, 1);
      await choices('decision_history', 1, 100);

      const dates = (await learnedFrom()).map((entry) => entry.decidedAt);

      expect(dates).toHaveLength(50);
      expect(dates[0]).toBe(at(2));
      expect(dates.at(-1)).toBe(at(100));
    });

    it('reads only the 50 newest new choices when 60 new exist, whatever the old record holds', async () => {
      await choices('decision_history', 5, 1);
      await choices('filing_decisions', 60, 100);

      const history = await learnedFrom();

      expect(history.map((entry) => entry.decidedAt)).toEqual(Array.from({ length: 50 }, (_, n) => at(110 + n)));
    });

    it('leaves out the choice of a dismissed note, and one onto a Panel set to Never propose, and keeps the rest', async () => {
      const never = await aPanel(await aDashboard(), 'Hands off');
      await send('set_panel_never_propose', { workspaceId: WORKSPACE_ID, panelId: never, neverPropose: true });
      await choices('filing_decisions', 3, 1);
      await choices('filing_decisions', 1, 10, never);
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec("UPDATE items SET deleted_at = ? WHERE title = 'choice-2'", at(50)));

      const history = await learnedFrom();

      expect(history.map((entry) => entry.note)).toEqual(['choice-1', 'choice-3']);
    });

    it('leaves out a choice onto a Panel that was deleted, and one into an Item that was dismissed', async () => {
      const falcon = await aPanel(await aDashboard(), 'Falcon');
      const filedThere = await anItem('Reply to Bart');
      const parent = await anItem('Plan the offsite');
      const inside = await anItem('Send Tom my feedback');
      expect((await move(filedThere, falcon)).status).toBe(200);
      expect((await putInsideByAdding(parent, [inside])).status).toBe(200);
      expect(await learnedFrom()).toHaveLength(2);
      expect((await send('delete_panel', { workspaceId: WORKSPACE_ID, panelId: falcon })).status).toBe(200);
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('UPDATE items SET deleted_at = ? WHERE id = ?', at(50), parent));

      expect(await learnedFrom()).toEqual([]);
    });

    it('leaves out the choice of a note merged away once what it was merged into is dismissed', async () => {
      const into = await anItem('Make dentist appointment');
      const filed = await anItem('Book the venue');
      const parent = await anItem('Plan the offsite');
      expect((await putInsideByAdding(parent, [filed])).status).toBe(200);
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('UPDATE items SET deleted_at = ?, merged_into_id = ? WHERE id = ?', at(50), into, filed));
      expect((await learnedFrom()).map((entry) => entry.note)).toEqual(['Book the venue']);

      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('UPDATE items SET deleted_at = ? WHERE id = ?', at(60), into));

      expect(await learnedFrom()).toEqual([]);
    });

    it('keeps a merge choice whose Item was merged away, named by its title, and reads a sub-task choice by its Item', async () => {
      const into = await anItem('Make dentist appointment');
      const merged = await anItem('Make sure I use the Ghent dentist');
      const child = await anItem('Book the venue');
      const parent = await anItem('Plan the offsite');
      await suggested(merged, [aMergeSuggestion(into)]);
      expect((await mergeInto(into, merged)).status).toBe(200);
      expect((await putInsideByAdding(parent, [child])).status).toBe(200);

      const history = await learnedFrom();

      expect(history).toEqual([
        expect.objectContaining({ kind: 'merge', note: 'Make sure I use the Ghent dentist', chosenName: 'Make dentist appointment', suggested: expect.objectContaining({ kind: 'merge', name: 'Make dentist appointment' }) }),
        expect.objectContaining({ kind: 'parent', note: 'Book the venue', chosenName: 'Plan the offsite', suggested: null }),
      ]);
    });

    it('never reads another Workspace’s choices', async () => {
      await alsoWorkspaces();
      await choices('filing_decisions', 2, 1);
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('UPDATE filing_decisions SET workspace_id = ? WHERE decided_at = ?', 'ws-atlas', at(2)));

      const history = await learnedFrom();

      expect(history.map((entry) => entry.note)).toEqual(['choice-1']);
    });
  });
});
