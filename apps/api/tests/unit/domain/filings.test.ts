import { describe, expect, it } from 'vitest';
import type { AddItemToPanelCommand, Item, MoveItemToPanelCommand } from '@cockpit/shared';
import {
  decideAddToPanel,
  decideFilingWhereSaid,
  decideMoveToPanel,
  filingRows,
  orderIsNotOfThePanel,
  type FilingDecided,
  type FilingFacts,
  type FilingRefusal,
  type HeldFiling,
} from '../../../src/domain/filings.js';
import { captureItem } from '../../../src/domain/items.js';

/**
 * Unit level: both are pure decisions about a list, with no store in them. What
 * scope they are applied in, and what ends up written, is
 * apps/api/tests/integration/http/panel-items.test.ts.
 */

const AT = '2026-09-01T10:00:00.000Z';

function moving(
  itemId: string,
  panelId: string | null,
  order: string[],
): MoveItemToPanelCommand {
  return {
    commandId: '018f0000-0000-7000-8000-000000000001',
    issuedAt: AT,
    workspaceId: 'ws-work',
    itemId,
    panelId,
    order,
  };
}

const LANDED = '2026-08-30T09:00:00.000Z';

function held(panelId: string, itemIds: string[]): HeldFiling[] {
  return itemIds.map((itemId, position) => ({ panelId, itemId, position, filedAt: LANDED }));
}

describe('Panels', () => {
  describe('a panel keeps its items in the order the last move put them in', () => {
    it('numbers them from the front, in the order the move named them, the arriving one landing now', () => {
      expect(filingRows('tenant-default', moving('b', 'falcon', ['a', 'b', 'c']), held('falcon', ['a', 'c']), AT)).toEqual([
        { tenantId: 'tenant-default', panelId: 'falcon', itemId: 'a', position: 0, createdAt: AT, filedAt: LANDED },
        { tenantId: 'tenant-default', panelId: 'falcon', itemId: 'b', position: 1, createdAt: AT, filedAt: AT },
        { tenantId: 'tenant-default', panelId: 'falcon', itemId: 'c', position: 2, createdAt: AT, filedAt: LANDED },
      ]);
    });

    it('files nothing when the item is going back to the Inbox, which has no order', () => {
      expect(filingRows('tenant-default', moving('b', null, []), [], AT)).toEqual([]);
    });
  });

  describe('an order that is not the panel’s arrangement is refused', () => {
    it.each([
      {
        situation: 'the panel’s items with the arriving one among them',
        onThePanel: ['a', 'c'],
        order: ['a', 'b', 'c'],
        refused: false,
      },
      {
        situation: 'an empty panel taking its first item',
        onThePanel: [],
        order: ['b'],
        refused: false,
      },
      {
        situation: 'a reorder of a panel the item is already on',
        onThePanel: ['a', 'b', 'c'],
        order: ['b', 'a', 'c'],
        refused: false,
      },
      {
        situation: 'an order leaving out an item the panel holds',
        onThePanel: ['a', 'c'],
        order: ['a', 'b'],
        refused: true,
      },
      {
        situation: 'an order naming an item that is not on the panel',
        onThePanel: ['a'],
        order: ['a', 'b', 'somebody else’s'],
        refused: true,
      },
      {
        situation: 'an order of a panel the item has just been moved off',
        onThePanel: ['a', 'b'],
        order: ['a'],
        refused: true,
      },
    ])('$situation', ({ onThePanel, order, refused }) => {
      const why = orderIsNotOfThePanel(held('falcon', onThePanel), moving('b', 'falcon', order));

      expect(why === null).toBe(!refused);
    });

    it('asks nothing of a move to the Inbox, which is not a panel and has no order', () => {
      expect(orderIsNotOfThePanel(held('falcon', ['a', 'b']), moving('b', null, []))).toBeNull();
    });
  });

  describe('a move is checked against the panel’s open and recently finished items only', () => {
    // `x` was finished more than a day ago, so no up-to-date screen holds it.
    it.each([
      { situation: 'an order leaving out an item finished more than a day ago', order: ['a', 'b', 'c'], refused: false },
      { situation: 'an order still naming it, as an app from before sends', order: ['a', 'x', 'b', 'c'], refused: false },
      { situation: 'an order leaving out an open item as well', order: ['a', 'b'], refused: true },
      { situation: 'an order naming an item that is not on the panel beside it', order: ['a', 'b', 'c', 'y'], refused: true },
    ])('$situation', ({ order, refused }) => {
      const why = orderIsNotOfThePanel(held('falcon', ['a', 'x', 'c']), moving('b', 'falcon', order), new Set(['x']));

      expect(why === null).toBe(!refused);
    });

    it('never lets the item arriving be left out, however long ago it was finished', () => {
      expect(orderIsNotOfThePanel(held('falcon', ['a', 'b']), moving('b', 'falcon', ['a']), new Set(['b']))).not.toBeNull();
    });
  });
});

/**
 * What a filing decides is pure once the store has been read: the facts are
 * handed in, so every refusal and every record is a row of a table. That the
 * facts are read right, and what is written from the decision, is
 * apps/api/tests/integration/http/panel-items.test.ts.
 */
const MADE = '2026-08-12T10:00:00.000Z';

function anItem(overrides: Partial<Item> = {}): Item {
  return {
    ...captureItem(
      {
        commandId: '018f0000-0000-7000-8000-000000000001',
        workspaceId: 'ws-work',
        issuedAt: MADE,
        itemId: 'b',
        message: 'Reply to Bart',
      },
      'tenant-default',
    ),
    ...overrides,
  };
}

const FALCON = { id: 'falcon', name: 'Falcon', kind: 'items' as const };

function facts(overrides: Partial<FilingFacts> = {}): FilingFacts {
  return {
    item: anItem(),
    workspaceExists: true,
    panel: FALCON,
    held: [],
    alreadyFiled: false,
    proposedPanelNeverPropose: false,
    sources: [],
    ...overrides,
  };
}

function adding(itemId: string, panelId: string, order: string[]): AddItemToPanelCommand {
  const { commandId, issuedAt, workspaceId } = moving(itemId, panelId, order);
  return { commandId, issuedAt, workspaceId, itemId, panelId, order };
}

function decided(outcome: FilingRefusal | FilingDecided): FilingDecided {
  if (outcome.refusal !== null) throw new Error(`refused: ${outcome.refusal}`);
  return outcome;
}

describe('Panels', () => {
  describe('a filing is refused for exactly the reasons it is refused today', () => {
    it.each([
      {
        situation: 'onto a panel that gathers what it shows',
        facts: facts({ panel: { ...FALCON, kind: 'filter' } }),
        refusal: 'panel-holds-something-else',
      },
      {
        situation: 'an order leaving out an item the panel holds',
        facts: facts({ held: held('falcon', ['x']) }),
        refusal: 'order-stale',
      },
      {
        situation: 'an item that does not exist',
        facts: facts({ item: null }),
        refusal: 'item-not-found',
      },
      {
        situation: 'an item another workspace has settled',
        facts: facts({ item: anItem({ workspaceId: 'ws-other', workspaceDecided: true }) }),
        refusal: 'item-not-found',
      },
      {
        situation: 'a panel that no panel of the workspace has',
        facts: facts({ panel: null }),
        refusal: 'panel-not-found',
      },
      {
        situation: 'a workspace that does not exist',
        facts: facts({ workspaceExists: false }),
        refusal: 'workspace-not-found',
      },
    ])('$situation, moved or added', ({ facts: loaded, refusal }) => {
      expect(decideMoveToPanel(moving('b', 'falcon', ['b']), loaded).refusal).toBe(refusal);
      expect(decideAddToPanel(adding('b', 'falcon', ['b']), loaded).refusal).toBe(refusal);
    });

    it('says which panel gathers what it shows, in the words the person is shown', () => {
      const refused = decideMoveToPanel(
        moving('b', 'falcon', ['b']),
        facts({ panel: { ...FALCON, kind: 'filter' } }),
      );

      expect(refused).toEqual({
        refusal: 'panel-holds-something-else',
        why: 'Falcon gathers what it shows, so nothing is filed on it',
      });
    });

    it('refuses a move to the Inbox of a workspace that does not exist', () => {
      expect(
        decideMoveToPanel(moving('b', null, []), facts({ panel: null, workspaceExists: false })).refusal,
      ).toBe('workspace-not-found');
    });

    it('lets a move to the Inbox through, which is not a panel and has none to refuse', () => {
      expect(decideMoveToPanel(moving('b', null, []), facts({ panel: null })).refusal).toBeNull();
    });

    it('lets an item that belongs to no workspace be filed from any of them', () => {
      expect(
        decideMoveToPanel(moving('b', 'falcon', ['b']), facts({ item: anItem({ workspaceDecided: false }) }))
          .refusal,
      ).toBeNull();
    });

    it('refuses a panel to take the item off that belongs to another workspace, and ignores one that is gone', () => {
      const cmd = { ...moving('b', 'falcon', ['b']), fromPanelIds: ['gone', 'theirs'] };
      const sources = (theirs: boolean) => [
        { id: 'gone', exists: false, ofTheWorkspace: false },
        { id: 'theirs', exists: true, ofTheWorkspace: theirs },
      ];

      expect(decideMoveToPanel(cmd, facts({ sources: sources(false) }))).toEqual({
        refusal: 'panel-not-found',
        id: 'theirs',
      });
      expect(decided(decideMoveToPanel(cmd, facts({ sources: sources(true) }))).fromPanelIds).toEqual([
        'theirs',
      ]);
    });
  });

  describe('a move takes the item off the panels it names, and an add takes it off none', () => {
    it.each([
      {
        situation: 'a move naming no panel',
        named: undefined,
        sources: [],
        takesOff: true,
        from: undefined,
      },
      {
        situation: 'a move naming a panel',
        named: ['a'],
        sources: [{ id: 'a', exists: true, ofTheWorkspace: true }],
        takesOff: true,
        from: ['a'],
      },
      {
        situation: 'a move naming only panels deleted since',
        named: ['a'],
        sources: [{ id: 'a', exists: false, ofTheWorkspace: false }],
        takesOff: false,
        from: [],
      },
    ])('$situation', ({ named, sources, takesOff, from }) => {
      const outcome = decided(
        decideMoveToPanel({ ...moving('b', 'falcon', ['b']), fromPanelIds: named }, facts({ sources })),
      );

      expect([outcome.takesItOffPanels, outcome.fromPanelIds]).toEqual([takesOff, from]);
    });

    it('takes an add off no panel', () => {
      expect(decided(decideAddToPanel(adding('b', 'falcon', ['b']), facts())).takesItOffPanels).toBe(false);
    });

    it('takes a move to the Inbox off every panel, whatever it names', () => {
      const outcome = decided(
        decideMoveToPanel(
          { ...moving('b', null, []), fromPanelIds: ['a'] },
          facts({ panel: null, sources: [{ id: 'a', exists: true, ofTheWorkspace: true }] }),
        ),
      );

      expect([outcome.takesItOffPanels, outcome.fromPanelIds, outcome.rows]).toEqual([true, undefined, []]);
    });
  });

  describe('an item finished more than a day ago keeps its place on a panel an order leaves it out of', () => {
    const LONG_AGO = '2026-06-01T10:00:00.000Z';
    const finishedLongAgo = { tenantId: 'tenant-default', panelId: 'falcon', itemId: 'x', position: 1, createdAt: LONG_AGO, filedAt: LONG_AGO };

    it.each([
      {
        situation: 'an order leaving it out writes it back where it was',
        order: ['b', 'a'],
        written: [['b', 0, AT], ['a', 1, AT], ['x', 1, LONG_AGO]],
      },
      {
        situation: 'an order naming it puts it where the order says',
        order: ['x', 'b', 'a'],
        written: [['x', 0, AT], ['b', 1, AT], ['a', 2, AT]],
      },
    ])('$situation', ({ order, written }) => {
      const outcome = decided(
        decideMoveToPanel(
          moving('b', 'falcon', order),
          facts({ held: held('falcon', ['a', 'x']), heldOutOfTheRead: [finishedLongAgo] }),
        ),
      );

      expect(outcome.rows.map((row) => [row.itemId, row.position, row.createdAt])).toEqual(written);
    });

    it('keeps nothing back for a move to the Inbox, which writes no panel’s order', () => {
      const outcome = decided(
        decideMoveToPanel(moving('b', null, []), facts({ panel: null, heldOutOfTheRead: [finishedLongAgo] })),
      );

      expect(outcome.rows).toEqual([]);
    });
  });
});

describe('Triage', () => {
  describe('a filing records what it settles exactly once', () => {
    const proposed = anItem({ proposedPanelId: 'reading', proposedPanelReason: 'it is a book', proposedPanelFit: 'closest' });

    it.each([
      { situation: 'an item’s first filing out of the Inbox', alreadyFiled: false, recorded: true },
      { situation: 'a later move between panels', alreadyFiled: true, recorded: false },
    ])('$situation', ({ alreadyFiled, recorded }) => {
      const outcome = decided(
        decideMoveToPanel(moving('b', 'falcon', ['b']), facts({ item: proposed, alreadyFiled })),
      );

      expect(outcome.decision).toEqual(
        recorded
          ? expect.objectContaining({
              itemId: 'b',
              kind: 'panel',
              topSuggestion: expect.objectContaining({ kind: 'panel', panelId: 'reading', reason: 'it is a book' }),
              chosenPanelId: 'falcon',
              chosenItemId: null,
            })
          : null,
      );
    });

    it('records the same for an add as for a move', () => {
      const outcome = decided(decideAddToPanel(adding('b', 'falcon', ['b']), facts({ item: proposed })));

      expect(outcome.decision).toEqual(expect.objectContaining({ chosenPanelId: 'falcon' }));
    });

    it('records nothing for a filing a source made on its own, and counts it as no Panel used', () => {
      const outcome = decided(decideAddToPanel(adding('b', 'falcon', ['b']), facts({ item: proposed, bySource: true })));

      expect([outcome.decision, outcome.rows.map((row) => row.filedAt)]).toEqual([null, [null]]);
    });

    it('records nothing for a move to the Inbox', () => {
      expect(decided(decideMoveToPanel(moving('b', null, []), facts({ panel: null }))).decision).toBeNull();
    });

    it('records no suggestion where the panel it named is flagged Never propose, whose chip was not drawn', () => {
      const outcome = decided(
        decideMoveToPanel(moving('b', 'falcon', ['b']), facts({ item: proposed, proposedPanelNeverPropose: true })),
      );

      expect(outcome.decision).toEqual(expect.objectContaining({ topSuggestion: null, chosenPanelId: 'falcon' }));
    });

    it('records the head of the list the note carried as what was suggested, whatever kind it is', () => {
      const listed = anItem({
        proposedPanelId: 'reading',
        filingSuggestions: [
          { kind: 'merge', itemId: 'other', reason: 'adds a detail', sureness: 'sure' },
          { kind: 'panel', panelId: 'reading', category: null, reason: 'it is a book', sureness: 'likely' },
        ],
      });

      const outcome = decided(decideMoveToPanel(moving('b', 'falcon', ['b']), facts({ item: listed })));

      expect(outcome.decision).toEqual(expect.objectContaining({ topSuggestion: expect.objectContaining({ kind: 'merge', itemId: 'other' }) }));
    });

    it.each([
      { situation: 'an item with no workspace yet', item: anItem({ workspaceDecided: false }), settled: true },
      { situation: 'an item that already belongs to one', item: anItem(), settled: false },
    ])('decides the workspace of $situation by where it is filed', ({ item, settled }) => {
      const outcome = decided(decideMoveToPanel(moving('b', 'falcon', ['b']), facts({ item })));

      expect(outcome.workspaceSettled?.workspaceId ?? null).toBe(settled ? 'ws-work' : null);
    });
  });
});

describe('Capture', () => {
  /**
   * "File a capture on the panels you name, read from the spoken path" (issue
   * 1116). Pure over the Item and the Panels as loaded; what the store reads
   * and writes around it - a Panel gone, Never propose, two Panels, the
   * proposal withdrawn - is apps/api/tests/integration/http/note-cleanup-path.test.ts.
   */
  describe('a note is filed where it said, at the top, only if nobody has dealt with it first', () => {
    const SAID = { commandId: '018f0000-0000-7000-8000-000000000009', issuedAt: AT };
    const named = (kind: 'items' | 'filter' = 'items') => ({ ...FALCON, kind, held: held('falcon', ['a', 'c']) });

    it.each([
      { situation: 'a note waiting in the Inbox', item: anItem(), panel: named(), filed: true },
      { situation: 'a note you dismissed first', item: anItem({ deletedAt: AT }), panel: named(), filed: false },
      { situation: 'a note you finished with first', item: anItem({ completedAt: AT }), panel: named(), filed: false },
      { situation: 'a note in no workspace yet', item: anItem({ workspaceDecided: false }), panel: named(), filed: false },
      { situation: 'a Filter', item: anItem(), panel: named('filter'), filed: false },
    ])('for $situation', ({ item, panel, filed }) => {
      const outcome = decideFilingWhereSaid(item, SAID, [panel], false);

      expect(outcome === null ? null : outcome.panels[0]!.rows.map((row) => row.itemId)).toEqual(
        filed ? ['b', 'a', 'c'] : null,
      );
    });

    it('files on the first stage list named and skips the Panels of another, saying which (issue 1992)', () => {
      const quiz = { ...named(), id: 'quiz', name: 'Quiz', stageListId: 'quiz-list' };
      const psycholoog = { ...named(), id: 'psycholoog', name: 'Psycholoog', stageListId: 'psy-list' };
      const plain = { ...named(), id: 'plain', name: 'Plain', stageListId: null };

      const outcome = decideFilingWhereSaid(anItem(), SAID, [quiz, psycholoog, plain], false);

      expect(outcome?.panels.map((panel) => panel.panelId)).toEqual(['quiz', 'plain']);
      expect(outcome?.skipped.map((panel) => panel.name)).toEqual(['Psycholoog']);
    });

    it('records the one routing it settles with no proposal, whatever was proposed', () => {
      const item = anItem({ proposedPanelId: 'heron', proposedPanelReason: 'looked like one', proposedPanelFit: 'closest' });

      expect(decideFilingWhereSaid(item, SAID, [named(), null], false)?.decision).toEqual(
        expect.objectContaining({
          workspaceId: 'ws-work',
          kind: 'panel',
          chosenPanelId: 'falcon',
          topSuggestion: null,
        }),
      );
    });
  });
});