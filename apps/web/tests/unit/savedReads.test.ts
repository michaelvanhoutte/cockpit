import { describe, expect, it } from 'vitest';
import {
  CARD_WIDTHS,
  cardWidthFor,
  itemSchema,
  panelSchema,
  rewriteHistoryResponseSchema,
  workspaceSnapshotSchema,
} from '@cockpit/shared';
import { checkSavedRead, checkSavedWorkspace, convertsReliably } from '../../src/savedReads';
import {
  aHistoryEntry,
  aHistoryEntrySavedBeforePanelsFiledOn,
  aPanel,
  aWorkspace,
  anItem,
  itemId,
  without,
} from './support/savedReads';

/**
 * L1: what a saved read has to be for this version to draw it offline, over
 * the shared schemas the server's answers are parsed with. Reading it back out
 * of IndexedDB and drawing it is tests/unit/persistence.test.tsx.
 */

describe('Offline', () => {
  describe('a saved read is drawn only where it converts reliably to the current shape', () => {
    it.each([
      {
        situation: 'it has the current shape',
        schema: itemSchema,
        saved: anItem(1),
        drawn: anItem(1),
      },
      {
        situation: 'it holds a property this version no longer has',
        schema: rewriteHistoryResponseSchema,
        saved: { entries: [aHistoryEntry()], nextPage: 2 },
        drawn: undefined,
      },
      {
        situation: 'an Item inside it holds a property this version no longer has',
        schema: workspaceSnapshotSchema,
        saved: aWorkspace([{ ...anItem(1), preview: 'old text' }]),
        drawn: undefined,
      },
      {
        situation: 'it holds a property this version does not know, named like one every object inherits',
        schema: itemSchema,
        saved: JSON.parse(JSON.stringify(anItem(1)).replace('{', '{"__proto__":{},')) as unknown,
        drawn: undefined,
      },
      {
        situation: 'a value does not parse',
        schema: itemSchema,
        saved: anItem(1, { createdAt: 'yesterday' }),
        drawn: undefined,
      },
      {
        situation: 'a value is one this version would quietly replace',
        schema: panelSchema,
        saved: { ...aPanel(), view: 'sketch' },
        drawn: undefined,
      },
      {
        situation: 'an Item’s history entry lacks the Panels it filed on, which has no default',
        schema: rewriteHistoryResponseSchema,
        saved: { entries: [aHistoryEntrySavedBeforePanelsFiledOn()] },
        drawn: undefined,
      },
      {
        // "Recurring items: the old recurring tables and the Item's link to them are stored but no longer read…" (issue 2237).
        situation: 'an Item inside it carries the old recurring item it came from, which the server no longer sends',
        schema: workspaceSnapshotSchema,
        saved: aWorkspace([{ ...anItem(1), seriesId: '11111111-1111-7111-8111-0000000000aa' }]),
        drawn: aWorkspace([{ ...anItem(1), seriesId: '11111111-1111-7111-8111-0000000000aa' }]),
      },
      {
        situation: 'it lacks an optional property',
        schema: workspaceSnapshotSchema,
        saved: without(aWorkspace(), 'sourceNames'),
        drawn: without(aWorkspace(), 'sourceNames'),
      },
      {
        situation: 'it lacks a property with a default',
        schema: workspaceSnapshotSchema,
        saved: without(aWorkspace(), 'attachments'),
        drawn: aWorkspace(),
      },
      {
        // "Board view: a Panel has no stages of its own" (issue 1894): drawn as Panels with none.
        situation: 'a Workspace saved before Panels had stages, with no stage lists and no Panel naming one',
        schema: workspaceSnapshotSchema,
        saved: aWorkspace([anItem(1)], { panels: [without(aPanel(), 'stageListId')] }),
        drawn: aWorkspace([anItem(1)], { panels: [without(aPanel(), 'stageListId')] }),
      },
      {
        situation: 'a Workspace whose Panel names one of its stage lists',
        schema: workspaceSnapshotSchema,
        saved: aWorkspace([anItem(1)], {
          panels: [aPanel({ stageListId: 'list-jobs' })],
          stageLists: [{ id: 'list-jobs', stages: [{ id: 'stage-applied', name: 'Applied', deleted: false }] }],
        }),
        drawn: aWorkspace([anItem(1)], {
          panels: [aPanel({ stageListId: 'list-jobs' })],
          stageLists: [{ id: 'list-jobs', stages: [{ id: 'stage-applied', name: 'Applied', deleted: false }] }],
        }),
      },
    ])('$situation', ({ schema, saved, drawn }) => {
      expect(convertsReliably(schema as typeof itemSchema, saved)).toEqual(drawn);
    });

    it('draws a Workspace saved before whiteboards had a card size, every whiteboard Standard ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302)', () => {
      const saved = aWorkspace([anItem(1)], { panels: [aPanel({ id: 'board-plot', name: 'Plot', kind: 'whiteboard' }), aPanel()] });

      const drawn = convertsReliably(workspaceSnapshotSchema, saved);

      expect(drawn).toEqual(saved);
      expect(drawn!.panels.map((panel) => cardWidthFor(panel.cardSize))).toEqual([CARD_WIDTHS.standard, CARD_WIDTHS.standard]);
    });

    it('never draws a read no schema is named for', () => {
      expect(checkSavedRead(['usage', 30], { days: [] })).toBe('unchecked');
    });
  });

  describe('a Workspace’s read loses only the Items that fail, and counts them', () => {
    const older = { ...anItem(2), preview: 'old text' };

    it.each([
      {
        situation: 'every Item converts',
        saved: aWorkspace([anItem(1), anItem(2), anItem(3)]),
        drawn: [itemId(1), itemId(2), itemId(3)],
        leftOut: 0,
      },
      {
        situation: 'one of three Items fails',
        saved: aWorkspace([anItem(1), older, anItem(3)]),
        drawn: [itemId(1), itemId(3)],
        leftOut: 1,
      },
      {
        situation: 'a Panel fails',
        saved: aWorkspace([anItem(1)], { panels: [{ ...aPanel(), retiredSetting: 3 }] }),
        drawn: undefined,
        leftOut: undefined,
      },
      {
        // "Dashboards: Panels of text go unused" (issue 1932).
        situation: 'a Panel of text was saved, before Panels of text were deleted',
        saved: aWorkspace([anItem(1)], { panels: [aPanel(), { ...aPanel({ id: 'panel-notes', name: 'Notes' }), kind: 'text', format: 'rich', body: 'Weekly agenda', readOnly: true }] }),
        drawn: undefined,
        leftOut: undefined,
      },
      {
        situation: 'a Panel of items was saved with the text settings every Panel then carried',
        saved: aWorkspace([anItem(1)], { panels: [{ ...aPanel(), format: 'plain', body: '', readOnly: false }] }),
        drawn: [itemId(1)],
        leftOut: 0,
      },
      {
        // "Recurring items: ones made in the Recurring items window do not follow the new chip…" (issue 2236).
        situation: 'a Workspace was saved with the old recurring items every snapshot then carried',
        saved: aWorkspace([anItem(1)], {
          series: [
            { id: '11111111-1111-7111-8111-0000000000aa', tenantId: 'tenant', frequency: 'weekly', nextOn: '2026-12-28', dueAfterDays: null, timeZone: 'UTC', stoppedAt: null, title: 'Weekly review', workspaceId: 'ws-work' },
          ],
        }),
        drawn: [itemId(1)],
        leftOut: 0,
      },
      // A Dashboard failing is the same check as a Panel failing: one schema
      // checks every part but the Items together, so it has no path of its own.
    ])('$situation', ({ saved, drawn, leftOut }) => {
      const checked = checkSavedWorkspace(saved);

      expect(checked && (checked.data as { items: { id: string }[] }).items.map((item) => item.id)).toEqual(drawn);
      expect(checked?.itemsLeftOut).toBe(leftOut);
    });

    it('leaves out what named a left-out Item, so nothing points at a row that is not there', () => {
      const saved = aWorkspace([anItem(1), older], {
        filings: [
          { panelId: 'panel-today', itemId: itemId(1), position: 0 },
          { panelId: 'panel-today', itemId: itemId(2), position: 1 },
        ],
        duplicates: [{ itemId: itemId(1), otherItemId: itemId(2) }],
      });

      const data = checkSavedWorkspace(saved)?.data as { filings: unknown[]; duplicates: unknown[] };

      expect(data.filings).toEqual([{ panelId: 'panel-today', itemId: itemId(1), position: 0 }]);
      expect(data.duplicates).toEqual([]);
    });
  });
});
