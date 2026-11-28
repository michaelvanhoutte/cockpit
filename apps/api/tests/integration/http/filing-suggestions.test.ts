import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { panelFilterAsStored, type FilingSuggestion } from '@cockpit/shared';
import { ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, inStoreAsItIs, storeNamed } from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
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
 * Integration level: a real store, a real queue and a capture through the real
 * Worker, with the model faked at the network boundary - "Inbox filing
 * suggestions: a waiting note only ever gets one Panel proposed" (issue 2037).
 * What the real model ranks is `tests/contract/suggest-a-filing.v1.test.ts`'s.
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
      expect(held.list?.map((one) => one.kind)).toEqual(['merge', 'panel']);
      expect(held.panel).toBeNull();
      expect(await proposalShownFor(note)).toEqual({ proposedPanelId: errands, proposedPanelFit: 'closest' });
      expect((await routingOf(note))?.proposed_panel_reason).toBe('an errand');
    });

    it('proposes the Panel second in a list that starts with a sub-task, and none for a list with no Panel', async () => {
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

    it('reads the Panels, their category headings and the open Items of the Workspace, and not the Panels of another', async () => {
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
      expect(system).not.toContain('ws-personal-panel-1');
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

  describe('a model that cannot be reached, or answers badly, leaves the list the note had', () => {
    it('keeps the previous list, and the capture and its texts are unaffected, where the model fails', async () => {
      const errands = await aPanel('Errands');
      theModelIs({ by: (call) => (isACleanUp(call) ? A_READING : { suggestions: [{ kind: 'panel', target: errands, category: '', reason: 'an errand', sureness: 'sure' }] }) });
      const note = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(note);
      theModelIs('fails');

      await expect(handleQueue(batchOf({ kind: 'suggest-filings', accountName: ACCOUNT_NAME, itemId: note }), env)).resolves.toBeUndefined();

      expect((await carried(note)).list).toEqual([aPanelSuggestion(errands)].map((one) => ({ ...one, reason: 'an errand', sureness: 'sure' })));
    });

    it('keeps the previous list where the answer is not a list of suggestions', async () => {
      const errands = await aPanel('Errands');
      theModelIs({ by: (call) => (isACleanUp(call) ? A_READING : { suggestions: [{ kind: 'panel', target: errands, category: '', reason: 'an errand', sureness: 'sure' }] }) });
      const note = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(note);
      theModelIs({ text: 'Put it on the Errands panel.' });

      await handleQueue(batchOf({ kind: 'suggest-filings', accountName: ACCOUNT_NAME, itemId: note }), env);

      expect((await carried(note)).list).toHaveLength(1);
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
