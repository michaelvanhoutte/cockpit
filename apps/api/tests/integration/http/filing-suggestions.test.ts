import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { panelFilterAsStored, type FilingSuggestion } from '@cockpit/shared';
import { ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, inStoreAsItIs, storeNamed } from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import { EMBEDDING_MODEL } from '../../../src/embeddings/index.js';
import { LOOKUP_REASON, NOTES_COMPARED, SIMILAR_NOTES_SHOWN } from '../../../src/domain/filing-suggestions.js';
import {
  A_READING,
  aModelThatReads,
  aPanel,
  asked,
  batchOf,
  captureANote,
  isACleanUp,
  isASuggestion,
  moveOnto,
  neverPropose,
  nextId,
  postChange,
  proposalShownFor,
  reading,
  routingOf,
  theModelIs,
  theSuggestion,
  untilTheNoteHasBeenRead,
  untilTheNoteHasBeenReadAndSuggested,
  untilTheNoteHasBeenSuggested,
} from './note-cleanup.support.js';

/**
 * Integration level, because what a suggestion is worked out from is queries
 * against the account's own store ("Inbox filing suggestions: the suggestion
 * ignores where similar notes sit and what Panels hold", issue 2128): a real store, a real queue and a capture through the real
 * Worker, with the model faked at the network boundary - "Inbox filing
 * suggestions: a waiting note only ever gets one Panel proposed" (issue 2037).
 * What the real model ranks is `tests/contract/suggest-a-filing.v2.test.ts`'s.
 *
 * Every case that arranges a list by hand turns the key off first, so the
 * capture's own jobs queue nothing that could replace the list under it.
 */

aModelThatReads();

/** What the store holds for a note: the list, and the Panel proposed beside it. */
async function carried(itemId: string): Promise<{ list: FilingSuggestion[] | null; panel: string | null }> {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ filing_suggestions: string | null; proposed_panel_id: string | null }>(
        'SELECT filing_suggestions, proposed_panel_id FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
  return { list: rows[0]?.filing_suggestions ? (JSON.parse(rows[0].filing_suggestions) as FilingSuggestion[]) : null, panel: rows[0]?.proposed_panel_id ?? null };
}

/** The list handed to the store as Cockpit's own job hands it. */
async function theStoreIsGiven(itemId: string, suggestions: FilingSuggestion[]) {
  return storeNamed(ACCOUNT_NAME).applyChange(ACCOUNT_NAME, 'propose_filing_suggestions', {
    commandId: nextId(),
    issuedAt: '2026-09-09T10:00:05.000Z',
    workspaceId: WORKSPACE_ID,
    itemId,
    suggestions,
  });
}

/** A reading stored for each note, as the embedding job stores one. */
async function readAlike(...readings: [itemId: string, reading: number[]][]) {
  await inStoreAsItIs(ACCOUNT_NAME, (sql) => {
    for (const [itemId, reading] of readings) {
      sql.exec(
        'INSERT OR REPLACE INTO item_meanings (item_id, tenant_id, model, reading, read_at) VALUES (?, ?, ?, ?, ?)',
        itemId,
        ACCOUNT_NAME,
        EMBEDDING_MODEL,
        JSON.stringify(reading),
        '2026-09-09T10:00:00.000Z',
      );
    }
  });
}

/** What the suggestion job reads beside a note, from the store as the job asks it. */
async function offeredFor(noteId: string, workspaceId = WORKSPACE_ID) {
  const answer = await storeNamed(ACCOUNT_NAME).filingContext(ACCOUNT_NAME, noteId, workspaceId, EMBEDDING_MODEL);
  if (answer.status !== 'ok') throw new Error(`the store did not answer: ${answer.status}`);
  return answer.value;
}

const aPanelSuggestion = (panelId: string): FilingSuggestion => ({ kind: 'panel', panelId, category: null, reason: 'it fits', sureness: 'likely' });
const aParent = (itemId: string): FilingSuggestion => ({ kind: 'parent', itemId, reason: 'part of that work', sureness: 'likely' });
const aMerge = (itemId: string): FilingSuggestion => ({ kind: 'merge', itemId, reason: 'adds a detail', sureness: 'maybe' });

describe('Triage', () => {
  describe('the store keeps only the suggestions a person could act on', () => {
    async function aNote() {
      env.ANTHROPIC_API_KEY = '';
      return captureANote();
    }

    it('drops a Panel deleted since, a Filter and a Panel set to Never propose, and keeps one that is still there', async () => {
      const note = await aNote();
      const deleted = await aPanel('Gone');
      const filter = await aPanel('Overdue', 'filter');
      const never = await aPanel('Hands off');
      const fine = await aPanel('Errands');
      await neverPropose(never, true);
      await postChange('delete_panel', { commandId: nextId(), issuedAt: '2026-09-09T10:00:01.000Z', workspaceId: WORKSPACE_ID, panelId: deleted });

      await theStoreIsGiven(note, [deleted, filter, never, fine].map(aPanelSuggestion));

      expect((await carried(note)).list).toEqual([aPanelSuggestion(fine)]);
    });

    it.each([
      {
        situation: 'finished',
        arrange: async (target: string) => postChange('set_done', { commandId: nextId(), issuedAt: '2026-09-09T10:00:01.000Z', workspaceId: WORKSPACE_ID, itemId: target, done: true }),
      },
      {
        situation: 'dismissed, as a merge leaves its originals',
        arrange: async (target: string) => postChange('set_dismissed', { commandId: nextId(), issuedAt: '2026-09-09T10:00:01.000Z', workspaceId: WORKSPACE_ID, itemId: target, dismissed: true }),
      },
    ])('drops an Item $situation, and keeps one that is open', async ({ arrange }) => {
      const note = await aNote();
      const closed = await captureANote();
      const open = await captureANote();
      expect((await arrange(closed)).status).toBe(200);

      await theStoreIsGiven(note, [aParent(closed), aParent(open), aMerge(closed)]);

      expect((await carried(note)).list).toEqual([aParent(open)]);
    });

    it('drops an Item of another Workspace', async () => {
      await alsoWorkspaces();
      const note = await aNote();
      const elsewhere = await captureANote({ workspaceId: 'ws-personal' });

      await theStoreIsGiven(note, [aParent(elsewhere)]);

      expect((await carried(note)).list).toEqual([]);
    });

    it('drops the note itself, and an Item inside it, as a parent or a merge', async () => {
      const note = await aNote();
      const inside = await captureANote();
      const put = await postChange('put_inside', {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:01.000Z',
        workspaceId: WORKSPACE_ID,
        parentId: note,
        childIds: [inside],
        order: [inside],
        leaves: [],
      });
      expect(put.status).toBe(200);
      const other = await captureANote();

      await theStoreIsGiven(note, [aParent(note), aMerge(note), aParent(inside), aMerge(inside), aParent(other)]);

      expect((await carried(note)).list).toEqual([aParent(other)]);
    });

    it('drops a merge into an Item from a source, and keeps the same Item as a parent', async () => {
      const note = await aNote();
      const mail = await captureANote();
      // An Item a mailbox made: stored with the connector that made it, as every one from a source is.
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec("UPDATE items SET source_connector = 'gmail' WHERE id = ?", mail));

      await theStoreIsGiven(note, [aMerge(mail), aParent(mail)]);

      expect((await carried(note)).list).toEqual([aParent(mail)]);
    });

    it('drops every merge for a note that is itself from a source, which Merge refuses, and keeps a parent', async () => {
      const note = await aNote();
      const other = await captureANote();
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec("UPDATE items SET source_connector = 'gmail' WHERE id = ?", note));

      await theStoreIsGiven(note, [aMerge(other), aParent(other)]);

      expect((await carried(note)).list).toEqual([aParent(other)]);
    });

    it('drops a parent whose Workspace is undecided, which add_children and put_inside refuse, and keeps it as a merge', async () => {
      const note = await aNote();
      const other = await captureANote();
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('UPDATE items SET workspace_decided = 0 WHERE id = ?', other));

      await theStoreIsGiven(note, [aParent(other), aMerge(other)]);

      expect((await carried(note)).list).toEqual([aMerge(other)]);
    });

    it('is discarded for a note finished while the model was asked', async () => {
      const note = await aNote();
      const other = await captureANote();
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec("UPDATE items SET completed_at = '2026-09-09T10:00:02.000Z' WHERE id = ?", note));

      const answer = await theStoreIsGiven(note, [aMerge(other)]);

      expect(answer).toMatchObject({ status: 'ok', value: { applied: false } });
      expect((await carried(note)).list).toBeNull();
    });

    it('is discarded for a note already put inside another Item', async () => {
      const note = await aNote();
      const parent = await captureANote();
      const put = await postChange('put_inside', {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:01.000Z',
        workspaceId: WORKSPACE_ID,
        parentId: parent,
        childIds: [note],
        order: [note],
        leaves: [],
      });
      expect(put.status).toBe(200);

      const answer = await theStoreIsGiven(note, [aMerge(parent)]);

      expect(answer).toMatchObject({ status: 'ok', value: { applied: false } });
      expect((await carried(note)).list).toBeNull();
    });

    it('keeps the same Item as a parent and as a merge', async () => {
      const note = await aNote();
      const other = await captureANote();

      await theStoreIsGiven(note, [aParent(other), aMerge(other)]);

      expect((await carried(note)).list).toEqual([aParent(other), aMerge(other)]);
    });

    it('keeps the Panel that survives, however far down it was, and leaves the proposed Panel columns as they were', async () => {
      const note = await aNote();
      const other = await captureANote();
      const fine = await aPanel('Errands');
      await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql.exec(
          "UPDATE items SET proposed_panel_id = ?, proposed_panel_reason = 'before', proposed_panel_fit = 'clear' WHERE id = ? AND tenant_id = ?",
          fine,
          note,
          ACCOUNT_NAME,
        ),
      );
      const columns = () =>
        inStoreAsItIs(ACCOUNT_NAME, (sql) =>
          sql
            .exec<{ proposed_panel_id: string | null; proposed_panel_reason: string | null; proposed_panel_fit: string | null }>(
              'SELECT proposed_panel_id, proposed_panel_reason, proposed_panel_fit FROM items WHERE id = ? AND tenant_id = ?',
              note,
              ACCOUNT_NAME,
            )
            .toArray(),
        );
      const as = [{ proposed_panel_id: fine, proposed_panel_reason: 'before', proposed_panel_fit: 'clear' }];

      await theStoreIsGiven(note, [aParent(other), aPanelSuggestion(fine)]);
      expect((await carried(note)).list).toEqual([aParent(other), aPanelSuggestion(fine)]);
      expect(await columns()).toEqual(as);

      // A list with no Panel withdraws nothing from them either: nothing reads them any more.
      await theStoreIsGiven(note, [aParent(other)]);
      expect((await carried(note)).list).toEqual([aParent(other)]);
      expect(await columns()).toEqual(as);
    });

    it('is not an address a signed-in browser could send a list to', async () => {
      const note = await aNote();

      const response = await postChange('propose_filing_suggestions', {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:05.000Z',
        workspaceId: WORKSPACE_ID,
        itemId: note,
        suggestions: [],
      } as never);

      expect(response.status).toBe(404);
    });

    it('is discarded for a note that is already on a Panel', async () => {
      const note = await aNote();
      const panel = await aPanel('Errands');
      await moveOnto(note, panel);

      const answer = await theStoreIsGiven(note, [aPanelSuggestion(panel)]);

      expect(answer).toMatchObject({ status: 'ok', value: { applied: false } });
      expect((await carried(note)).list).toBeNull();
    });
  });

  describe('a note is compared with the notes on its Workspace’s Panels as they sit now', () => {
    const NOTE_READING = [1, 0, 0];
    let errands: string;
    let note: string;
    const titles = async () => (await offeredFor(note)).similar.map((one) => one.title);

    beforeEach(async () => {
      env.ANTHROPIC_API_KEY = '';
      errands = await aPanel('Errands');
      note = await captureANote({ message: 'the waiting note' });
    });

    /** A note placed on `panelId` (none for the Inbox), read as alike to the waiting one. */
    async function aNoteOn(panelId: string | null, message: string, workspaceId = WORKSPACE_ID): Promise<string> {
      const placed = await captureANote({ message, workspaceId });
      if (panelId !== null) await moveOnto(placed, panelId, workspaceId);
      await readAlike([placed, [0.9, 0.1, 0]]);
      return placed;
    }

    it.each([
      {
        situation: 'a finished note still on a Panel',
        arrange: async () => {
          const done = await aNoteOn(errands, 'finished on errands');
          await postChange('set_done', { commandId: nextId(), issuedAt: '2026-09-09T10:00:02.000Z', workspaceId: WORKSPACE_ID, itemId: done, done: true });
          return 'finished on errands';
        },
        compared: true,
      },
      { situation: 'a note in the Inbox', arrange: async () => (await aNoteOn(null, 'still in the inbox'), 'still in the inbox'), compared: false },
      {
        situation: 'a note on a Panel of another Workspace',
        arrange: async () => {
          await alsoWorkspaces();
          const elsewhere = await aNoteOn(null, 'on a personal panel', 'ws-personal');
          // Filed straight into the store: the read is what is asked about, not how the filing got there.
          await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
            sql.exec(
              'INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at, filed_at) VALUES (?, ?, ?, 0, ?, ?)',
              ACCOUNT_NAME,
              'ws-personal-panel-1',
              elsewhere,
              '2026-09-09T10:00:01.000Z',
              '2026-09-09T10:00:01.000Z',
            ),
          );
          return 'on a personal panel';
        },
        compared: false,
      },
      {
        situation: 'a note on a deleted Panel only',
        arrange: async () => {
          const gone = await aPanel('Gone');
          await aNoteOn(gone, 'on a deleted panel');
          await postChange('delete_panel', { commandId: nextId(), issuedAt: '2026-09-09T10:00:03.000Z', workspaceId: WORKSPACE_ID, panelId: gone });
          return 'on a deleted panel';
        },
        compared: false,
      },
      {
        situation: 'an Item inside the note',
        arrange: async () => {
          const inside = await aNoteOn(errands, 'inside the waiting note');
          await postChange('put_inside', { commandId: nextId(), issuedAt: '2026-09-09T10:00:04.000Z', workspaceId: WORKSPACE_ID, parentId: note, childIds: [inside], order: [inside], leaves: [] });
          return 'inside the waiting note';
        },
        compared: false,
      },
    ])('$situation is compared: $compared', async ({ arrange, compared }) => {
      await readAlike([note, NOTE_READING]);
      const message = await arrange();

      expect((await titles()).includes(message)).toBe(compared);
    });

    it('is never compared with itself, even placed', async () => {
      await moveOnto(note, errands);
      await readAlike([note, NOTE_READING]);

      expect(await titles()).toEqual([]);
    });

    it('returns a note on two Panels with both, and ranks both by it', async () => {
      const paperwork = await aPanel('Paperwork');
      const both = await aNoteOn(errands, 'on errands and paperwork');
      expect((await postChange('add_item_to_panel', { commandId: nextId(), issuedAt: '2026-09-09T10:00:05.000Z', workspaceId: WORKSPACE_ID, itemId: both, panelId: paperwork, order: [both] })).status).toBe(200);
      await readAlike([note, NOTE_READING]);

      const offered = await offeredFor(note);

      expect(offered.similar).toEqual([{ title: 'on errands and paperwork', panelIds: [paperwork, errands] }]);
      expect(offered.lookup.map((vote) => vote.panelId).sort()).toEqual([errands, paperwork].sort());
    });

    it('weighs a note by when it was placed, which a later filing onto the same Panel leaves as it was', async () => {
      const paperwork = await aPanel('Paperwork');
      const old = '2026-08-01T09:00:00.000Z';
      // Two notes placed the same day, alike to the waiting one, filed by a source: no person's filing time on the row.
      const placed: string[] = [];
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        for (const panelId of [errands, paperwork]) {
          const itemId = nextId();
          placed.push(itemId);
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at) VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?)`,
            itemId,
            ACCOUNT_NAME,
            WORKSPACE_ID,
            `placed on ${panelId}`,
            old,
            old,
          );
          sql.exec('INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at, filed_at) VALUES (?, ?, ?, 0, ?, NULL)', ACCOUNT_NAME, panelId, itemId, old);
        }
      });
      await readAlike([note, NOTE_READING], [placed[0]!, [0.9, 0.1, 0]], [placed[1]!, [0.9, 0.1, 0]]);
      const shares = async () => Object.fromEntries((await offeredFor(note)).lookup.map((vote) => [vote.panelId, vote.share]));
      const before = await shares();

      // A later note filed onto Errands, which rewrites every row of that Panel.
      const later = await captureANote({ message: 'filed later, with no reading' });
      const moved = await postChange('move_item_to_panel', { commandId: nextId(), issuedAt: '2026-09-09T10:00:06.000Z', workspaceId: WORKSPACE_ID, itemId: later, panelId: errands, order: [placed[0]!, later] });
      expect(moved.status, await moved.clone().text()).toBe(200);

      expect(before[errands]).toBeCloseTo(0.5);
      expect(await shares()).toEqual(before);
    });

    it('leaves out the note whose placement is the 501st newest', async () => {
      await readAlike([note, NOTE_READING]);
      // Written straight into the store, since 501 filings through the Worker would be 501 round trips.
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        for (let n = 0; n <= NOTES_COMPARED; n += 1) {
          const itemId = nextId();
          const placedAt = new Date(Date.UTC(2026, 8, 1, 0, 0, n)).toISOString();
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at) VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?)`,
            itemId,
            ACCOUNT_NAME,
            WORKSPACE_ID,
            n === 0 ? 'the oldest placement, read the same as the note' : `placed ${n}`,
            placedAt,
            placedAt,
          );
          sql.exec('INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at, filed_at) VALUES (?, ?, ?, ?, ?, ?)', ACCOUNT_NAME, errands, itemId, n, placedAt, placedAt);
          sql.exec(
            'INSERT INTO item_meanings (item_id, tenant_id, model, reading, read_at) VALUES (?, ?, ?, ?, ?)',
            itemId,
            ACCOUNT_NAME,
            EMBEDDING_MODEL,
            JSON.stringify(n === 0 ? NOTE_READING : [0.5, 0.5, 0]),
            placedAt,
          );
        }
      });

      const offered = await titles();

      expect(offered).toHaveLength(SIMILAR_NOTES_SHOWN);
      expect(offered).not.toContain('the oldest placement, read the same as the note');
    });

    it('reads a Workspace with more Panels than one query may name', async () => {
      // Written straight into the store: 120 Panels through the Worker would be 120 round trips.
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        for (let n = 0; n < 120; n += 1) {
          sql.exec(
            'INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            `many-${n}`,
            ACCOUNT_NAME,
            `${WORKSPACE_ID}-dashboard-1`,
            `Many ${n}`,
            `many ${n}`,
            '2026-09-09T09:00:00.000Z',
          );
        }
      });
      const onTheLast = await aNoteOn(null, 'on the last of many');
      await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql.exec('INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at, filed_at) VALUES (?, ?, ?, 0, ?, ?)', ACCOUNT_NAME, 'many-119', onTheLast, '2026-09-09T10:00:01.000Z', '2026-09-09T10:00:01.000Z'),
      );
      await readAlike([note, NOTE_READING], [onTheLast, [0.9, 0.1, 0]]);

      const offered = await offeredFor(note);

      expect(offered.panels.length).toBeGreaterThan(120);
      expect(offered.similar).toEqual([{ title: 'on the last of many', panelIds: ['many-119'] }]);
    });

    it('compares nothing and ranks nothing for a note with no reading yet, and still lists the Panels', async () => {
      await aNoteOn(errands, 'on errands');

      const offered = await offeredFor(note);

      expect(offered.similar).toEqual([]);
      expect(offered.lookup).toEqual([]);
      expect(offered.panels.map((one) => one.id)).toContain(errands);
    });
  });

  describe('each Panel is offered with its Dashboard and what it holds', () => {
    it('lists the six notes placed on a Panel most recently, newest first, and nothing for an empty one', async () => {
      env.ANTHROPIC_API_KEY = '';
      const errands = await aPanel('Errands');
      const empty = await aPanel('Empty');
      const note = await captureANote({ message: 'the waiting note' });
      const order: string[] = [];
      for (let n = 1; n <= 9; n += 1) {
        const placed = await captureANote({ message: `errand ${n}` });
        order.push(placed);
        expect(
          (await postChange('add_item_to_panel', { commandId: nextId(), issuedAt: `2026-09-09T11:00:0${n}.000Z`, workspaceId: WORKSPACE_ID, itemId: placed, panelId: errands, order: [...order] })).status,
        ).toBe(200);
      }

      const { panels } = await offeredFor(note);

      expect(panels.find((one) => one.id === errands)).toMatchObject({ dashboard: 'Dashboard 1', holds: ['errand 9', 'errand 8', 'errand 7', 'errand 6', 'errand 5', 'errand 4'] });
      expect(panels.find((one) => one.id === empty)).toMatchObject({ dashboard: 'Dashboard 1', holds: [] });
    });
  });

  describe('a captured note is given its suggestions in the background', () => {
    it('lands the list of a capture from the app, which the Inbox draws from, and writes no proposed Panel', async () => {
      const errands = await aPanel('Errands');
      const open = await captureANote({ message: 'Book the car in for its service' });
      await untilTheNoteHasBeenRead(open);
      theModelIs({
        by: (call) =>
          isACleanUp(call)
            ? A_READING
            : {
                suggestions: [
                  { kind: 'merge', target: open, category: '', reason: 'adds a detail', sureness: 'sure' },
                  { kind: 'panel', target: errands, category: '', reason: 'an errand', sureness: 'likely' },
                ],
              },
      });

      const note = await captureANote({ message: 'ask the garage to check the tyres too' });
      await untilTheNoteHasBeenReadAndSuggested(note);

      const held = await carried(note);
      expect(held.list?.map((one) => one.kind)).toEqual(['panel', 'merge']);
      expect(held.panel).toBeNull();
      expect(await proposalShownFor(note)).toEqual({ proposedPanelId: errands, proposedPanelFit: 'closest' });
      expect((await routingOf(note))?.proposed_panel_reason).toBe('an errand');
    });

    it('proposes the Panel where Claude put a sub-task first, and none for a list with no Panel and nothing like it placed', async () => {
      const errands = await aPanel('Errands');
      const open = await captureANote();
      await untilTheNoteHasBeenRead(open);
      theModelIs({
        by: (call) =>
          isACleanUp(call)
            ? A_READING
            : { suggestions: [{ kind: 'parent', target: open, category: '', reason: 'part of it', sureness: 'sure' }, { kind: 'panel', target: errands, category: '', reason: 'an errand', sureness: 'maybe' }] },
      });
      const withAPanel = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(withAPanel);
      theModelIs({
        by: (call) => (isACleanUp(call) ? A_READING : { suggestions: [{ kind: 'parent', target: open, category: '', reason: 'part of it', sureness: 'sure' }] }),
      });
      const withNone = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(withNone);

      expect((await routingOf(withAPanel))?.proposed_panel_id).toBe(errands);
      expect((await routingOf(withNone))?.proposed_panel_id).toBeNull();
    });

    it('asks no call, and stores an empty list, for a Workspace with no Panels that take Items and no open Items', async () => {
      await alsoWorkspaces();
      // The one Panel the Workspace was made with is a Filter, which takes no Items.
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec("UPDATE panels SET kind = 'filter', filter_conditions = ? WHERE id = ?", panelFilterAsStored([]), 'ws-atlas-panel-1'));
      const note = await captureANote({ workspaceId: 'ws-atlas' });

      await untilTheNoteHasBeenReadAndSuggested(note);

      expect(asked.filter(isASuggestion)).toHaveLength(0);
      expect((await carried(note)).list).toEqual([]);
    });

    it('reads the Panels and the open Items of the Workspace, and not the Panels of another', async () => {
      await alsoWorkspaces();
      await aPanel('Errands');
      const open = await captureANote({ message: 'Write the quarterly report' });
      await untilTheNoteHasBeenReadAndSuggested(open);
      asked.length = 0;

      const note = await captureANote({ message: 'a second, unrelated note' });
      await untilTheNoteHasBeenReadAndSuggested(note);

      const { system } = theSuggestion();
      expect(system).toContain('Errands');
      expect(system).toContain(A_READING.title);
    });

    it('is asked twice by the same job, with one list as the result', async () => {
      const errands = await aPanel('Errands');
      theModelIs({ by: (call) => (isACleanUp(call) ? A_READING : { suggestions: [{ kind: 'panel', target: errands, category: '', reason: 'an errand', sureness: 'sure' }] }) });
      const note = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(note);
      asked.length = 0;

      await handleQueue(batchOf({ kind: 'suggest-filings', accountName: ACCOUNT_NAME, itemId: note }), env);

      expect(asked.filter(isASuggestion)).toHaveLength(1);
      expect((await carried(note)).list).toHaveLength(1);
      expect((await routingOf(note))?.proposed_panel_id).toBe(errands);
    });
  });

  describe('a model that cannot be reached, or answers badly, leaves where similar notes sit as a Guess, and is asked again', () => {
    /** A note filed on `errands` and the waiting one, read alike, so the lookup ranks `errands` first. */
    async function aNoteLikeOneOn(errands: string): Promise<string> {
      env.ANTHROPIC_API_KEY = '';
      const placed = await captureANote({ message: 'buy stamps at the post office' });
      await moveOnto(placed, errands);
      const note = await captureANote({ message: 'post the parcel to Anna' });
      await readAlike([placed, [1, 0, 0]], [note, [0.9, 0.1, 0]]);
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      return note;
    }
    async function suggestNow(itemId: string): Promise<boolean> {
      let retried = false;
      await handleQueue(batchOf({ kind: 'suggest-filings', accountName: ACCOUNT_NAME, itemId }, () => (retried = true)), env);
      return retried;
    }
    const aGuess = (panelId: string): FilingSuggestion => ({ kind: 'panel', panelId, category: null, reason: LOOKUP_REASON, sureness: 'maybe' });

    it.each([
      { situation: 'Claude fails', model: 'fails' as const },
      { situation: 'Claude answers out of schema', model: { text: 'Put it on the Errands panel.' } },
    ])('stores the lookup ranking, each as a Guess, and asks again, where $situation', async ({ model }) => {
      const errands = await aPanel('Errands');
      const note = await aNoteLikeOneOn(errands);
      theModelIs(model);

      expect(await suggestNow(note)).toBe(true);

      expect((await carried(note)).list).toEqual([aGuess(errands)]);
      expect((await proposalShownFor(note))?.proposedPanelId).toBe(errands);
    });

    it('stores a Panel Claude is sure of as Sure where the notes like it sit there too', async () => {
      const errands = await aPanel('Errands');
      const note = await aNoteLikeOneOn(errands);
      theModelIs({ says: { suggestions: [{ kind: 'panel', target: errands, category: '', reason: 'an errand', sureness: 'sure' }] } });

      expect(await suggestNow(note)).toBe(false);

      expect((await carried(note)).list?.[0]).toEqual({ kind: 'panel', panelId: errands, category: null, reason: 'an errand', sureness: 'sure' });
      expect(await proposalShownFor(note)).toEqual({ proposedPanelId: errands, proposedPanelFit: 'clear' });
    });

    it("replaces the Guess with Claude's ranking when it is asked again and answers", async () => {
      const errands = await aPanel('Errands');
      const other = await aPanel('Paperwork');
      const note = await aNoteLikeOneOn(errands);
      theModelIs('fails');
      await suggestNow(note);
      theModelIs({ says: { suggestions: [{ kind: 'panel', target: other, category: '', reason: 'a form to post', sureness: 'likely' }] } });

      expect(await suggestNow(note)).toBe(false);

      expect((await carried(note)).list).toEqual([
        { kind: 'panel', panelId: other, category: null, reason: 'a form to post', sureness: 'likely' },
        aGuess(errands),
      ]);
    });

    it('leaves the list a note has where a refresh after a filing fails, which nothing asks again, and gives Guesses to a note with none', async () => {
      const errands = await aPanel('Errands');
      const paperwork = await aPanel('Paperwork');
      const listed = await aNoteLikeOneOn(errands);
      theModelIs({ says: { suggestions: [{ kind: 'panel', target: paperwork, category: '', reason: 'a form to post', sureness: 'likely' }] } });
      await suggestNow(listed);
      const before = (await carried(listed)).list;
      env.ANTHROPIC_API_KEY = '';
      const unlisted = await captureANote({ message: 'post the tax form' });
      await readAlike([unlisted, [0.95, 0.05, 0]]);
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      theModelIs('fails');

      await handleQueue(batchOf({ kind: 're-propose-panels', accountName: ACCOUNT_NAME, workspaceId: WORKSPACE_ID }), env);

      expect(before?.[0]).toMatchObject({ panelId: paperwork });
      expect((await carried(listed)).list).toEqual(before);
      expect((await carried(unlisted)).list).toEqual([aGuess(errands)]);
    });

    it('keeps the previous list, stores nothing, and asks again, where Claude fails and the note has no reading', async () => {
      const errands = await aPanel('Errands');
      theModelIs({ by: (call) => (isACleanUp(call) ? A_READING : { suggestions: [{ kind: 'panel', target: errands, category: '', reason: 'an errand', sureness: 'sure' }] }) });
      const note = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(note);
      theModelIs('fails');

      expect(await suggestNow(note)).toBe(true);

      // No lookup to agree, so the Sure Claude gave is shown as Likely.
      expect((await carried(note)).list).toEqual([{ ...aPanelSuggestion(errands), reason: 'an errand', sureness: 'likely' }]);
    });

    it('replaces the list with an empty one where the model says nothing fits', async () => {
      const errands = await aPanel('Errands');
      theModelIs({ by: (call) => (isACleanUp(call) ? A_READING : { suggestions: [{ kind: 'panel', target: errands, category: '', reason: 'an errand', sureness: 'sure' }] }) });
      const note = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(note);
      theModelIs({ by: (call) => (isACleanUp(call) ? A_READING : { suggestions: [] }) });

      await handleQueue(batchOf({ kind: 'suggest-filings', accountName: ACCOUNT_NAME, itemId: note }), env);

      expect(await carried(note)).toEqual({ list: [], panel: null });
    });

    it('asks nothing for a note that is gone', async () => {
      await aPanel('Errands');

      await handleQueue(batchOf({ kind: 'suggest-filings', accountName: ACCOUNT_NAME, itemId: nextId() }), env);

      expect(asked.filter(isASuggestion)).toHaveLength(0);
    });

    it('waits on nothing: the capture is answered before any suggestion is asked for', async () => {
      await aPanel('Errands');
      let released: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        released = resolve;
      });
      reading.during = async (call) => {
        if (isASuggestion(call)) await held;
      };

      const note = await captureANote();
      await untilTheNoteHasBeenRead(note);
      expect((await carried(note)).list).toBeNull();

      released();
      await untilTheNoteHasBeenSuggested(note);
    });
  });
});
