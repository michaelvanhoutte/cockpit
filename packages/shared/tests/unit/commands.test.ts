import { describe, expect, it } from 'vitest';
import { uuidv7 } from '../../src/ids.js';
import { panelFilterAsStored, panelFilterFrom, type FilterCondition } from '../../src/domain/panel.js';
import {
  captureItemSchema,
  endClaudeRunSchema,
  followConversationSchema,
  recordConversationTurnSchema,
  addItemToPanelSchema,
  moveItemToPanelSchema,
  proposeFilingSuggestionsSchema,
  proposeItemPanelSchema,
  proposeItemTextsSchema,
  putInsideSchema,
  setConnectionDueInDaysSchema,
  setDuplicateSettledSchema,
  setPanelFilterSchema,
  setPanelSettingsSchema,
  setPanelSortSchema,
  setItemCategorySchema,
  setItemColourSchema,
  setRepeatSchema,
  setReplyDaysSchema,
} from '../../src/commands.js';
import { mergeItemsSchema } from '../../src/commands-combine.js';
import { reportClaudeRunSchema } from '../../src/commands-report.js';
import { addressesToCarry } from '../../src/domain/conversation.js';

describe('Capture', () => {
  describe('a capture missing what the app needs to track it, or carrying a type, is refused', () => {
    it.each([
      {
        // Without it a retry could not be recognised as one.
        situation: 'without a request id',
        capture: {
          issuedAt: new Date().toISOString(),
          workspaceId: 'ws-work',
          itemId: uuidv7(),
          message: 'x',
        },
      },
      // A capture carries no Type, and a key Zod does not know would be
      // dropped in silence, so the refusal is the schema's own.
      {
        situation: 'carrying a type id',
        capture: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId: 'ws-work',
          itemId: uuidv7(),
          message: 'x',
          typeId: 'tenant-default-type-action',
        },
      },
      {
        situation: 'carrying an empty type id',
        capture: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId: 'ws-work',
          itemId: uuidv7(),
          message: 'x',
          typeId: '',
        },
      },
    ])('$situation', ({ capture }) => {
      expect(captureItemSchema.safeParse(capture).success).toBe(false);
    });
  });

  describe('what is captured is text, and not more of it than a device can hold', () => {
    // Capped where a description is capped, and for the same reason: it lands
    // in the same snapshot, which every device holds a copy of.
    it.each([
      { situation: 'nothing at all', message: '', accepted: false },
      { situation: 'nothing but blanks', message: '   ', accepted: false },
      { situation: 'a message at the cap', message: 'x'.repeat(60_000), accepted: true },
      { situation: 'a message over the cap', message: 'x'.repeat(60_001), accepted: false },
      // Trimmed before it is measured, so blanks on the ends are not what puts
      // one over: they are not stored either.
      {
        situation: 'a message at the cap with blanks around it',
        message: `  ${'x'.repeat(60_000)}  `,
        accepted: true,
      },
      // The one text that runs to paragraphs on the way in - a dictated note
      // arrives with them - so line breaks are kept rather than refused.
      {
        situation: 'a message over several lines',
        message: 'Ask Novy\n\nabout part 11',
        accepted: true,
      },
    ])('$situation', ({ message, accepted }) => {
      const parsed = captureItemSchema.safeParse({
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId: 'ws-work',
        itemId: uuidv7(),
        message,
      });
      expect(parsed.success).toBe(accepted);
    });
  });

  describe('a capture holds words or files, and one with neither is refused', () => {
    const AFILE = { id: uuidv7(), name: 'Screenshot_20261203-142210.png', type: 'image/png' };
    it.each([
      { situation: 'words and no files', message: 'Ring the plumber', files: undefined, accepted: true },
      { situation: 'a file and no words', message: '', files: [AFILE], accepted: true },
      { situation: 'a file and blanks', message: '   ', files: [AFILE], accepted: true },
      { situation: 'words and a file', message: 'Ring the plumber', files: [AFILE], accepted: true },
      // A capture is never refused for how a file is named: the name is cut instead.
      { situation: 'a file name over 255 characters', message: 'Ring the plumber', files: [{ ...AFILE, name: 'n'.repeat(400) }], accepted: true },
      { situation: 'no words and no files', message: '', files: undefined, accepted: false },
      { situation: 'no words and an empty list of files', message: '', files: [], accepted: false },
      { situation: 'a file with an id that is no id', message: '', files: [{ ...AFILE, id: 'photo' }], accepted: false },
    ])('$situation', ({ message, files, accepted }) => {
      const parsed = captureItemSchema.safeParse({
        commandId: uuidv7(),
        issuedAt: '2026-12-03T14:22:10.000Z',
        workspaceId: 'ws-work',
        itemId: uuidv7(),
        message,
        ...(files ? { files } : {}),
      });
      expect(parsed.success).toBe(accepted);
    });
  });

  describe('a complete capture is accepted', () => {
    it('takes the note as given', () => {
      const parsed = captureItemSchema.safeParse({
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId: 'ws-work',
        itemId: uuidv7(),
        message: 'Make appointment with Novy',
      });
      expect(parsed.success).toBe(true);
    });
  });

  /**
   * The second lock. What Cockpit proposes for a note is already refused
   * against these same rules where the answer is read
   * (apps/api/src/ai/note-texts.ts), so nothing can reach this with a bad
   * value - which is exactly why it is asked here rather than through anything:
   * a lock the way in cannot reach has to be tested where it stands, the way
   * the database's own constraints are.
   */
  describe('a reading that would not fit the two texts it lands in is refused', () => {
    const proposal = (over: Record<string, unknown> = {}) => ({
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(),
      workspaceId: 'ws-work',
      itemId: uuidv7(),
      title: 'Ask Novy about the Part 11 audit trail',
      description: 'A question about the Part 11 audit trail for the validation protocol.',
      readings: [],
      ...over,
    });

    it.each([
      { situation: 'a title longer than a row label may be', over: { title: 'x'.repeat(201) }, accepted: false },
      { situation: 'a title running over two lines', over: { title: 'Part\n11' }, accepted: false },
      { situation: 'a title saying nothing', over: { title: '  ' }, accepted: false },
      { situation: 'a message saying nothing', over: { description: '' }, accepted: false },
      { situation: 'no message at all', over: { description: undefined }, accepted: false },
      { situation: 'both texts as they should be', over: {}, accepted: true },
      { situation: 'no readings at all', over: { readings: undefined }, accepted: false },
      {
        situation: 'a reading offering another title, the note supporting more than one',
        over: {
          readings: [
            { title: 'Call Jan', description: '', meaning: "'jan' is a person's name" },
          ],
        },
        accepted: true,
      },
      {
        situation: 'a reading whose own title would not fit a row label',
        over: { readings: [{ title: 'x'.repeat(201), description: '', meaning: 'too long to offer' }] },
        accepted: false,
      },
    ])('is $situation accepted: $accepted', ({ over, accepted }) => {
      expect(proposeItemTextsSchema.safeParse(proposal(over)).success).toBe(accepted);
    });
  });

  /**
   * The second lock again, for how sure a proposed Panel is ("Propose the
   * closest Panel at capture, and draw a less certain one dashed", issue
   * 1107): the answer's reader already refuses a fit outside the two.
   */
  describe('a proposed panel says how sure it is only as clear or closest, and a withdrawn one says nothing', () => {
    const proposal = (over: Record<string, unknown>) => ({
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(),
      workspaceId: 'ws-work',
      itemId: uuidv7(),
      panelId: uuidv7(),
      reason: 'a compliance question',
      ...over,
    });

    it.each([
      { situation: 'a panel said to be clear', over: { fit: 'clear' }, accepted: true },
      { situation: 'a panel said to be the closest match', over: { fit: 'closest' }, accepted: true },
      { situation: 'a panel that does not say', over: {}, accepted: true },
      { situation: 'a panel said to be likely', over: { fit: 'likely' }, accepted: false },
      { situation: 'a withdrawal', over: { panelId: null, reason: '' }, accepted: true },
      { situation: 'a withdrawal said to be the closest match', over: { panelId: null, reason: '', fit: 'closest' }, accepted: false },
    ])('is $situation accepted: $accepted', ({ over, accepted }) => {
      expect(proposeItemPanelSchema.safeParse(proposal(over)).success).toBe(accepted);
    });
  });
});

describe('Triage', () => {
  /**
   * "Inbox filing suggestions: a waiting note only ever gets one Panel proposed"
   * (issue 2037): the list a waiting note carries is held to its shape before
   * the store checks what could be done.
   */
  describe('a waiting note carries at most nine suggestions, each of a known kind and sureness with a reason', () => {
    const panel = uuidv7();
    const aSuggestion = (over: Record<string, unknown> = {}) => ({ kind: 'parent', itemId: uuidv7(), reason: 'part of that work', sureness: 'likely', ...over });
    const proposal = (suggestions: unknown[]) => ({
      commandId: uuidv7(),
      issuedAt: '2026-09-09T10:00:00.000Z',
      workspaceId: 'ws-work',
      itemId: uuidv7(),
      suggestions,
    });

    it.each([
      { situation: 'none, which withdraws the list', suggestions: [], accepted: true },
      { situation: 'a Panel under a category', suggestions: [{ kind: 'panel', panelId: panel, category: 'Invoices', reason: 'an invoice', sureness: 'sure' }], accepted: true },
      { situation: 'a Panel with no category', suggestions: [{ kind: 'panel', panelId: panel, category: null, reason: 'an invoice', sureness: 'maybe' }], accepted: true },
      { situation: 'a sub-task and extra information for one Item', suggestions: [aSuggestion(), aSuggestion({ kind: 'merge' })], accepted: true },
      { situation: 'nine', suggestions: Array.from({ length: 9 }, () => aSuggestion()), accepted: true },
      { situation: 'ten', suggestions: Array.from({ length: 10 }, () => aSuggestion()), accepted: false },
      { situation: 'a kind there is not', suggestions: [aSuggestion({ kind: 'delete' })], accepted: false },
      { situation: 'a sureness there is not', suggestions: [aSuggestion({ sureness: 'certain' })], accepted: false },
      { situation: 'no reason', suggestions: [aSuggestion({ reason: '' })], accepted: false },
      { situation: 'a Panel named as an Item', suggestions: [aSuggestion({ kind: 'panel' })], accepted: false },
      { situation: 'a category over one line', suggestions: [{ kind: 'panel', panelId: panel, category: 'a\nb', reason: 'x', sureness: 'sure' }], accepted: false },
    ])('is $situation accepted: $accepted', ({ suggestions, accepted }) => {
      expect(proposeFilingSuggestionsSchema.safeParse(proposal(suggestions)).success).toBe(accepted);
    });
  });
});

describe('Panels', () => {
  describe('a move that does not describe one arrangement is refused before it is sent', () => {
    const item = uuidv7();
    const other = uuidv7();
    const panel = uuidv7();
    const envelope = {
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(),
      workspaceId: 'ws-work',
      itemId: item,
    };

    it.each([
      {
        situation: 'an order naming the same item twice',
        move: { ...envelope, panelId: panel, order: [item, other, item] },
      },
      {
        situation: 'an order without the item that moved',
        move: { ...envelope, panelId: panel, order: [other] },
      },
      {
        situation: 'a move to the Inbox carrying an order',
        move: { ...envelope, panelId: null, order: [item] },
      },
    ])('$situation', ({ move }) => {
      expect(moveItemToPanelSchema.safeParse(move).success).toBe(false);
    });

    it.each([
      {
        situation: 'the panel’s whole order with the item in it',
        move: { ...envelope, panelId: panel, order: [other, item] },
      },
      { situation: 'a move to the Inbox with no order', move: { ...envelope, panelId: null, order: [] } },
    ])('accepts $situation', ({ move }) => {
      expect(moveItemToPanelSchema.safeParse(move).success).toBe(true);
    });
  });

  describe('a card let go on a whiteboard is placed on the board or not at all', () => {
    const item = uuidv7();
    const board = uuidv7();
    const envelope = { commandId: uuidv7(), issuedAt: '2026-11-13T09:00:00.000Z', workspaceId: 'ws-work', itemId: item, panelId: board, order: [item] };
    const card = (over: Record<string, unknown>) => ({ cardId: uuidv7(), boxId: null, x: 120, y: 80, ...over });

    it.each([
      { situation: 'a point left of the board', over: { x: -1_000_001 } },
      { situation: 'a point below the board', over: { y: 1_000_001 } },
      { situation: 'a point that is not a number', over: { x: 'left' } },
      { situation: 'a box that is not an id', over: { boxId: 'the People box' } },
      { situation: 'no card id', over: { cardId: undefined } },
    ])('refuses $situation, moving or adding', ({ over }) => {
      expect(moveItemToPanelSchema.safeParse({ ...envelope, card: card(over) }).success).toBe(false);
      expect(addItemToPanelSchema.safeParse({ ...envelope, card: card(over) }).success).toBe(false);
    });

    it.each([
      { situation: 'on open space', over: {} },
      { situation: 'at the very edge of the board', over: { x: -1_000_000, y: 1_000_000 } },
      { situation: 'in a box', over: { boxId: uuidv7() } },
    ])('accepts a card $situation, moving or adding', ({ over }) => {
      expect(moveItemToPanelSchema.safeParse({ ...envelope, card: card(over) }).success).toBe(true);
      expect(addItemToPanelSchema.safeParse({ ...envelope, card: card(over) }).success).toBe(true);
    });
  });

  describe('a Filter is saved as sets, and anything else is refused', () => {
    const save = (extra: Record<string, unknown>) =>
      setPanelFilterSchema.safeParse({
        commandId: uuidv7(),
        issuedAt: '2026-11-13T09:00:00.000Z',
        workspaceId: 'ws-work',
        panelId: uuidv7(),
        ...extra,
      });
    const high: FilterCondition = { field: 'priority', values: ['high'] };
    const agent: FilterCondition = { field: 'agent' };
    /** `count` distinct-enough conditions, in rows of one. */
    const rowsOfOne = (count: number) => Array.from({ length: count }, () => [{ field: 'status' }]);

    it.each([
      { situation: 'two sets', sets: [[[high]], [[agent]]], accepted: true },
      { situation: 'no sets: nothing chosen', sets: [], accepted: true },
      { situation: 'an empty set', sets: [[[high]], []], accepted: false },
      { situation: 'an empty row in a set', sets: [[[high]], [[agent], []]], accepted: false },
      { situation: 'a field twice in one row of the second set', sets: [[[high]], [[agent, agent]]], accepted: false },
      { situation: 'the same field in a row of each set', sets: [[[high]], [[high]]], accepted: true },
      { situation: '50 conditions across two sets', sets: [rowsOfOne(30), rowsOfOne(20)], accepted: true },
      { situation: '51 conditions across two sets', sets: [rowsOfOne(30), rowsOfOne(21)], accepted: false },
    ])('with $situation, the save is accepted: $accepted', ({ sets, accepted }) => {
      expect(save({ sets }).success).toBe(accepted);
    });

    it('refuses a save carrying rows, as a tab on the previous release sends it', () => {
      expect(save({ rows: [[high]] }).success).toBe(false);
    });

    it('keeps the sets in order through the schema, the stored text and the read', () => {
      const saved = save({ sets: [[[high]], [[agent]]], groupBy: 'panel' });
      expect(saved.success).toBe(true);
      if (!saved.success) return;

      expect(panelFilterFrom(panelFilterAsStored(saved.data.sets, saved.data.groupBy))).toEqual({
        sets: [[[high]], [[agent]]],
        groupBy: 'panel',
      });
    });
  });

  describe('a Filter saved with an exclusion and Status values is stored and read back as it was saved', () => {
    const save = (conditions: unknown[]) =>
      setPanelFilterSchema.safeParse({
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId: 'ws-work',
        panelId: uuidv7(),
        sets: [[conditions]],
      });

    it('keeps the exclusion flag and the Status values through the schema, the stored text and the read', () => {
      const conditions: FilterCondition[] = [
        { field: 'priority', values: ['low'], exclude: true },
        { field: 'status', values: ['to_do'], exclude: true },
      ];
      const saved = save(conditions);
      expect(saved.success).toBe(true);
      if (!saved.success) return;

      const read = panelFilterFrom(panelFilterAsStored(saved.data.sets, saved.data.groupBy));

      expect(read?.sets).toEqual([[conditions]]);
    });

    it('keeps a Waiting condition, is and is not, through the schema, the stored text and the read', () => {
      const conditions: FilterCondition[] = [{ field: 'waiting' }, { field: 'status', values: ['to_do'] }];
      const saved = save(conditions);
      expect(saved.success).toBe(true);
      if (!saved.success) return;
      expect(panelFilterFrom(panelFilterAsStored(saved.data.sets, saved.data.groupBy))?.sets).toEqual([[conditions]]);

      const isNot: FilterCondition[] = [{ field: 'waiting', exclude: true }];
      const savedNot = save(isNot);
      expect(savedNot.success).toBe(true);
      if (!savedNot.success) return;
      expect(panelFilterFrom(panelFilterAsStored(savedNot.data.sets, savedNot.data.groupBy))?.sets).toEqual([[isNot]]);
    });

    it('reads a Filter stored with Waiting for reply as a Status value with that value left out and its other values kept', () => {
      const stored = '{"sets":[[[{"field":"status","values":["to_do","waiting"]},{"field":"priority","values":["high"]}]]]}';

      expect(panelFilterFrom(stored)?.sets).toEqual([
        [[{ field: 'status', values: ['to_do'] }, { field: 'priority', values: ['high'] }]],
      ]);
    });

    it('refuses a Status value of Done, which a Filter never draws', () => {
      expect(save([{ field: 'status', values: ['done'] }]).success).toBe(false);
    });
  });

  describe('an Agent running condition is saved and read back like any other', () => {
    const save = (rows: unknown[][]) =>
      setPanelFilterSchema.safeParse({
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        workspaceId: 'ws-work',
        panelId: uuidv7(),
        sets: [rows],
      });
    const agent: FilterCondition = { field: 'agent' };

    it.each([
      { situation: 'alone', rows: [[agent]] },
      {
        situation: 'beside a Panel is not condition in its row, keeping the exclusion',
        rows: [[agent, { field: 'panel', values: ['panel-q3'], exclude: true }]],
      },
      { situation: 'in two rows', rows: [[agent], [{ field: 'status' }, agent]] },
    ])('reads back $situation as it was saved', ({ rows }) => {
      const saved = save(rows);
      expect(saved.success).toBe(true);
      if (!saved.success) return;

      expect(panelFilterFrom(panelFilterAsStored(saved.data.sets, saved.data.groupBy))?.sets).toEqual([rows]);
    });

    it('refuses it twice in one row, as a duplicate field is refused', () => {
      expect(save([[agent, agent]]).success).toBe(false);
    });
  });

  describe('a save naming Type is refused, since neither a Filter nor a Sort goes by Type any more', () => {
    const envelope = {
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(),
      workspaceId: 'ws-work',
      panelId: uuidv7(),
    };

    it.each([
      {
        situation: 'a Filter with a Type condition',
        refused: setPanelFilterSchema.safeParse({ ...envelope, conditions: [{ field: 'type', values: ['type-note'] }] }),
      },
      {
        situation: 'a Sort with a Type criterion',
        refused: setPanelSortSchema.safeParse({ ...envelope, sort: [{ field: 'type', direction: 'asc' }] }),
      },
    ])('refuses $situation', ({ refused }) => {
      expect(refused.success).toBe(false);
    });
  });
});

describe('Triage', () => {
  describe('settling a pair as not a duplicate ("Say a flagged pair is not a duplicate", issue 408)', () => {
    const envelope = {
      commandId: uuidv7(),
      issuedAt: '2026-09-09T10:00:00.000Z',
      workspaceId: 'ws-work',
    };
    const item = uuidv7();
    const other = uuidv7();

    it('refuses a pair naming the same item twice', () => {
      const settled = setDuplicateSettledSchema.safeParse({
        ...envelope,
        itemId: item,
        otherItemId: item,
        settled: true,
      });

      expect(settled.success).toBe(false);
    });

    it('accepts two different items, settled and taken back alike', () => {
      for (const settled of [true, false]) {
        expect(
          setDuplicateSettledSchema.safeParse({
            ...envelope,
            itemId: item,
            otherItemId: other,
            settled,
          }).success,
        ).toBe(true);
      }
    });
  });
});

describe('Connector management', () => {
  describe('a connection gives a due date in a whole number of days from 1 to 365, or none', () => {
    const base = {
      commandId: uuidv7(),
      issuedAt: '2026-10-22T10:00:00.000Z',
      workspaceId: 'ws-work',
      sourceAccountId: 'account-mail',
    };

    it.each([
      { situation: '1', dueInDays: 1, accepted: true },
      { situation: '3', dueInDays: 3, accepted: true },
      { situation: '365', dueInDays: 365, accepted: true },
      { situation: 'none', dueInDays: null, accepted: true },
      { situation: '0', dueInDays: 0, accepted: false },
      { situation: '366', dueInDays: 366, accepted: false },
      { situation: 'a negative number', dueInDays: -3, accepted: false },
      { situation: 'part of a day', dueInDays: 1.5, accepted: false },
      { situation: 'words', dueInDays: 'three', accepted: false },
      { situation: 'no answer at all', dueInDays: undefined, accepted: false },
    ])('is $accepted for $situation', ({ dueInDays, accepted }) => {
      expect(setConnectionDueInDaysSchema.safeParse({ ...base, dueInDays }).success).toBe(accepted);
    });
  });
});

describe('Panels', () => {
  describe('a save that cannot be a rename, or says nothing, is refused before it is sent', () => {
    const base = {
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(),
      workspaceId: 'ws-work',
      panelId: uuidv7(),
    };

    it.each([
      { situation: 'a name of one character', changes: { name: 'x' }, accepted: true },
      { situation: 'a name of 60 characters', changes: { name: 'x'.repeat(60) }, accepted: true },
      { situation: 'a name of 61 characters', changes: { name: 'x'.repeat(61) }, accepted: false },
      { situation: 'a name of nothing but blanks', changes: { name: '   ' }, accepted: false },
      { situation: 'an empty name', changes: { name: '' }, accepted: false },
      { situation: 'Never propose alone', changes: { neverPropose: false }, accepted: true },
      { situation: 'Read-only, which no Panel has any more', changes: { readOnly: true }, accepted: false },
      { situation: 'Show formatting, which no Panel has any more', changes: { format: 'rich' }, accepted: false },
      { situation: 'a rename from an older tab that also sends Read-only', changes: { name: 'x', readOnly: false }, accepted: false },
      { situation: 'a column width the product offers', changes: { columns: 'wide' }, accepted: true },
      { situation: 'one list, said as null', changes: { columns: null }, accepted: true },
      { situation: 'a column width nothing offers', changes: { columns: 'huge' }, accepted: false },
      { situation: 'a column width in pixels', changes: { columns: 420 }, accepted: false },
      { situation: 'New sections going to the top, alone', changes: { newSectionsAt: 'top' }, accepted: true },
      { situation: 'New sections going to the bottom, said as null', changes: { newSectionsAt: null }, accepted: true },
      { situation: 'New sections going somewhere nothing offers', changes: { newSectionsAt: 'middle' }, accepted: false },
      { situation: 'a whiteboard\'s cards Wide, alone', changes: { cardSize: 'wide' }, accepted: true },
      { situation: 'a whiteboard\'s cards Standard', changes: { cardSize: 'standard' }, accepted: true },
      { situation: 'a card size nothing offers', changes: { cardSize: 'huge' }, accepted: false },
      { situation: 'a card size in pixels', changes: { cardSize: 340 }, accepted: false },
      { situation: 'grouping by date, alone', changes: { groupedBy: 'date' }, accepted: true },
      { situation: 'grouping by category, alone', changes: { groupedBy: 'category' }, accepted: true },
      { situation: 'no grouping, said as none', changes: { groupedBy: 'none' }, accepted: true },
      { situation: 'a grouping nothing offers', changes: { groupedBy: 'colour' }, accepted: false },
      { situation: 'the older switch for categories, from a tab on the older release', changes: { showCategories: true }, accepted: true },
      { situation: 'nothing at all', changes: {}, accepted: false },
    ])('$situation', ({ changes, accepted }) => {
      expect(setPanelSettingsSchema.safeParse({ ...base, ...changes }).success).toBe(accepted);
    });
  });
});

describe('Agents', () => {
  describe('Claude’s Needs you report must say what it is asking', () => {
    const base = {
      commandId: uuidv7(),
      issuedAt: '2026-10-20T09:00:00.000Z',
      workspaceId: 'ws-work',
      runId: uuidv7(),
    };

    it.each([
      { situation: 'Needs you with no note', report: { stage: 'needs_you' }, accepted: false },
      { situation: 'Needs you with a blank note', report: { stage: 'needs_you', note: '   ' }, accepted: false },
      { situation: 'Needs you with a question', report: { stage: 'needs_you', note: 'Which tenancy?' }, accepted: true },
      { situation: 'On it with no note', report: { stage: 'on_it' }, accepted: true },
      { situation: 'Ready with no note', report: { stage: 'ready' }, accepted: true },
    ])('$situation', ({ report, accepted }) => {
      expect(reportClaudeRunSchema.safeParse({ ...base, ...report }).success).toBe(accepted);
    });
  });

  describe('the folder of an On it report is a folder, and any other stage is not held to one', () => {
    const base = { commandId: uuidv7(), issuedAt: '2026-10-20T09:00:00.000Z', workspaceId: 'ws-work', runId: uuidv7() };

    it.each([
      { situation: 'On it with a repository', report: { stage: 'on_it', folder: 'C:\\GitHub\\Cockpit' }, accepted: true },
      { situation: 'On it with a blank folder, which is none', report: { stage: 'on_it', folder: '  ' }, accepted: true },
      { situation: 'On it with a relative folder', report: { stage: 'on_it', folder: '.' }, accepted: false },
      { situation: 'On it with a network share', report: { stage: 'on_it', folder: '\\\\server\\share' }, accepted: false },
      { situation: 'Done repeating a relative folder', report: { stage: 'done', folder: '.' }, accepted: true },
    ])('$situation', ({ report, accepted }) => {
      expect(reportClaudeRunSchema.safeParse({ ...base, ...report }).success).toBe(accepted);
    });
  });

  describe('a report names its run, its conversation, or both', () => {
    const base = { commandId: uuidv7(), issuedAt: '2026-10-20T09:00:00.000Z', workspaceId: 'ws-work', stage: 'done' };

    it.each([
      { situation: 'the run alone, as a session from before conversation ids reports', names: { runId: uuidv7() }, accepted: true },
      { situation: 'the conversation alone, as every report after the first does', names: { conversationId: uuidv7() }, accepted: true },
      { situation: 'both, as the first report does', names: { runId: uuidv7(), conversationId: uuidv7() }, accepted: true },
      { situation: 'neither', names: {}, accepted: false },
      { situation: 'a conversation that is no id', names: { conversationId: 'the-session' }, accepted: false },
    ])('$situation', ({ names, accepted }) => {
      expect(reportClaudeRunSchema.safeParse({ ...base, ...names }).success).toBe(accepted);
    });
  });

  describe('an Undo of ending a Claude run names the run it brings back', () => {
    const base = { commandId: uuidv7(), issuedAt: '2026-10-20T09:00:00.000Z', workspaceId: 'ws-work', itemId: uuidv7() };

    it.each([
      { situation: 'an end naming its run', changes: { runId: uuidv7() }, accepted: true },
      { situation: 'an end naming none, for the Item’s open run', changes: {}, accepted: true },
      { situation: 'an Undo naming the run', changes: { runId: uuidv7(), reopen: true }, accepted: true },
      { situation: 'an Undo naming none', changes: { reopen: true }, accepted: false },
    ])('$situation', ({ changes, accepted }) => {
      expect(endClaudeRunSchema.safeParse({ ...base, ...changes }).success).toBe(accepted);
    });
  });
});

describe('Panels', () => {
  describe('a put-inside change that is malformed is refused before it is sent', () => {
    const [parent, one, two] = [uuidv7(), uuidv7(), uuidv7()];
    const base = {
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(), // clock-ok: a value no rule reads
      workspaceId: 'ws-work',
      parentId: parent,
      childIds: [one, two],
      order: [one, two],
      leaves: [] as { itemId: string; parentId?: string; panelId?: string }[],
    };
    const many = Array.from({ length: 51 }, () => uuidv7());

    it.each([
      { situation: 'an Item named twice', put: { ...base, childIds: [one, one], order: [one] } },
      { situation: 'the parent among the Items', put: { ...base, childIds: [one, parent], order: [one, parent] } },
      { situation: '51 Items', put: { ...base, childIds: many, order: many } },
      { situation: 'an order missing one of the Items', put: { ...base, order: [one] } },
      { situation: 'an Item leaving the parent it goes inside', put: { ...base, leaves: [{ itemId: one, parentId: parent }] } },
      { situation: 'an Item leaving nowhere in particular', put: { ...base, leaves: [{ itemId: one }] } },
    ])('refuses $situation', ({ put }) => {
      expect(putInsideSchema.safeParse(put).success).toBe(false);
    });

    it.each([
      { situation: 'the whole order, leaving nothing', put: base },
      { situation: 'an order that keeps what the parent held', put: { ...base, order: [uuidv7(), one, two] } },
      {
        situation: 'Items leaving a parent and a Panel',
        put: { ...base, leaves: [{ itemId: one, parentId: uuidv7() }, { itemId: two, panelId: uuidv7() }] },
      },
    ])('accepts $situation', ({ put }) => {
      expect(putInsideSchema.safeParse(put).success).toBe(true);
    });
  });
});

// "Waiting for reply: ending a wait, or their reply in a followed conversation, leaves the wrong due date" (issue 1952).
describe('Settings', () => {
  describe('the days to answer a reply are a whole number from 0 to 365', () => {
    const base = { commandId: uuidv7(), issuedAt: '2026-11-23T10:00:00.000Z', workspaceId: 'account' };

    it.each([
      { situation: '0, today', days: 0, accepted: true },
      { situation: '365', days: 365, accepted: true },
      { situation: '-1', days: -1, accepted: false },
      { situation: '366', days: 366, accepted: false },
      { situation: 'part of a day', days: 1.5, accepted: false },
      { situation: 'nothing', days: undefined, accepted: false },
    ])('is $accepted for $situation', ({ days, accepted }) => {
      expect(setReplyDaysSchema.safeParse({ ...base, days }).success).toBe(accepted);
    });
  });
});

/**
 * L1: which categories are taken, and as what, is the contract's schema alone ("Item categories: an Item can't be
 * given a category", issue 1997). That one set is what the next read of the Workspace says, and that an Item of
 * another Workspace is refused, need the store: apps/api/tests/integration/http/item-categories.test.ts.
 */
describe('Item editing', () => {
  describe('an Item’s category is what was set, trimmed, of 1 to 40 characters, or none', () => {
    const base = { commandId: uuidv7(), issuedAt: '2026-11-25T10:00:00.000Z', workspaceId: 'ws-work', itemId: uuidv7() };

    it.each([
      { situation: 'a word', given: 'Natuur', kept: 'Natuur' },
      { situation: 'a word with spaces around it', given: ' Natuur  ', kept: 'Natuur' },
      { situation: 'exactly 40 characters', given: 'x'.repeat(40), kept: 'x'.repeat(40) },
      { situation: 'none', given: null, kept: null },
    ])('takes $situation', ({ given, kept }) => {
      const parsed = setItemCategorySchema.safeParse({ ...base, category: given });
      expect(parsed.success && parsed.data.category).toBe(kept);
    });

    it.each([
      { situation: '41 characters', given: 'x'.repeat(41), says: 'A category is at most 40 characters.' },
      // *No category* is how one is cleared, so a typed blank is refused rather than read as none.
      { situation: 'only spaces', given: '   ', says: 'A category needs at least one letter. Choose No category to clear it.' },
      { situation: 'two lines', given: 'Natuur\nWiskunde', says: 'A category is a single line, without tabs or line breaks.' },
    ])('refuses $situation, saying why', ({ given, says }) => {
      const parsed = setItemCategorySchema.safeParse({ ...base, category: given });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([says]);
    });
  });
});

/**
 * L1: which names an Item's colour takes is the contract's schema alone ("Item colour: an Item can't carry a mark of your
 * own", issue 2152). That one set is what the next read says is the store's: apps/api/tests/integration/http/item-colours.test.ts.
 */
describe('Item editing', () => {
  describe('an Item’s colour is one of the eight swatch names, or none', () => {
    const base = { commandId: uuidv7(), issuedAt: '2026-12-03T10:00:00.000Z', workspaceId: 'ws-work', itemId: uuidv7() };

    it.each(['slate', 'teal', 'green', 'amber', 'rose', 'violet', 'sky', 'grey', null])('takes %s', (given) => {
      const parsed = setItemColourSchema.safeParse({ ...base, colour: given });
      expect(parsed.success && parsed.data.colour).toBe(given);
    });

    it.each([{ situation: 'a name that is no swatch', given: 'orange' }, { situation: 'a capital', given: 'Green' }, { situation: 'an empty string', given: '' }, { situation: 'no colour at all', given: undefined }])(
      'refuses $situation',
      ({ given }) => {
        expect(setItemColourSchema.safeParse({ ...base, colour: given }).success).toBe(false);
      },
    );
  });
});

/**
 * L1: what an Item's schedule takes is the contract's schema alone ("Recurring items: there is no way to make an Item
 * repeat from the Item itself", issue 2234); that it is written and followed is the store's:
 * apps/api/tests/integration/http/item-repeats.test.ts.
 */
describe('Item editing', () => {
  describe('an Item repeats daily, weekly, monthly, quarterly or yearly, or stops repeating', () => {
    const base = { commandId: uuidv7(), issuedAt: '2026-12-21T10:00:00.000Z', workspaceId: 'ws-work', itemId: uuidv7() };

    it.each(['daily', 'weekly', 'monthly', 'quarterly', 'yearly'])('takes %s', (frequency) => {
      expect(setRepeatSchema.safeParse({ ...base, repeat: { frequency, timeZone: 'Europe/Brussels' } }).success).toBe(true);
    });

    it('takes none, which stops it', () => {
      expect(setRepeatSchema.safeParse({ ...base, repeat: null }).success).toBe(true);
    });

    it.each([
      { situation: 'a frequency outside the five', repeat: { frequency: 'fortnightly', timeZone: 'UTC' } },
      { situation: 'no time zone', repeat: { frequency: 'weekly' } },
      { situation: 'no repeat at all', repeat: undefined },
    ])('refuses $situation', ({ repeat }) => {
      expect(setRepeatSchema.safeParse({ ...base, repeat }).success).toBe(false);
    });
  });
});

/**
 * L1: a Merge may say which of its originals the others were added to ("Inbox filing suggestions: Cockpit learns only from
 * Panel filings", issue 2038), and that one is one of them. Whether the choice is recorded is the store's:
 * apps/api/tests/integration/http/filing-decisions.test.ts.
 */
describe('Triage', () => {
  describe('a Merge names the original the others were added to, or none', () => {
    const [first, second, other] = [uuidv7(), uuidv7(), uuidv7()];
    const base = { commandId: uuidv7(), issuedAt: '2026-11-28T10:00:00.000Z', workspaceId: 'ws-work', itemId: uuidv7(), originalIds: [first, second], title: 'Merged', description: 'Merged words' };

    it.each([
      { situation: 'an original', into: first, ok: true },
      { situation: 'none, as Combine sends it', into: undefined, ok: true },
      { situation: 'an Item that is not one of the originals', into: other, ok: false },
    ])('takes or refuses $situation', ({ into, ok }) => {
      expect(mergeItemsSchema.safeParse({ ...base, ...(into === undefined ? {} : { into }) }).success).toBe(ok);
    });
  });

  /**
   * "Inbox filing suggestions: a Gmail email's addresses are dropped when it is brought in…" (issue 2168): a conversation
   * change carries at most 50 lower-case addresses. The store does not check a change it sends itself, so the schema is
   * the one place such a change is refused; that the store keeps what it is given is
   * apps/api/tests/integration/http/item-addresses.test.ts.
   */
  describe('a conversation change carrying more than 50 addresses, or a text that is no address, is refused', () => {
    const followed = {
      commandId: uuidv7(),
      issuedAt: '2026-12-03T10:00:00.000Z',
      workspaceId: 'ws-work',
      itemId: uuidv7(),
      connectorId: 'gmail',
      externalAccountKey: 'anna@example.com',
      conversationId: 't-1',
      link: 'https://mail.google.com/mail/#all/t-1',
      latest: { by: 'them', from: 'Bart', at: '2026-12-03T09:00:00.000Z', excerpt: 'Hi' },
      messageCount: 1,
      startedAt: '2026-12-03T09:00:00.000Z',
      withWhom: 'Bart',
      connectionDays: null,
    };
    const turn = {
      commandId: uuidv7(),
      issuedAt: '2026-12-03T10:00:00.000Z',
      workspaceId: 'ws-work',
      itemId: uuidv7(),
      connectorId: 'gmail',
      externalAccountKey: 'anna@example.com',
      conversationId: 't-1',
      by: 'them',
      from: 'Bart',
      at: '2026-12-03T09:00:00.000Z',
      excerpt: 'Hi',
      connectionDays: null,
    };
    const many = (count: number) => Array.from({ length: count }, (_, at) => `person${at}@cubigo.com`);

    it.each([
      { situation: 'none', addresses: undefined, ok: true },
      { situation: '50 addresses', addresses: many(50), ok: true },
      { situation: '51 addresses', addresses: many(51), ok: false },
      { situation: 'a text that is no address', addresses: ['Bart Peeters'], ok: false },
      { situation: 'an address in capitals', addresses: ['Bart@Cubigo.com'], ok: false },
    ])('follow and turn alike, with $situation: taken $ok', ({ addresses, ok }) => {
      const carrying = addresses === undefined ? {} : { addresses };
      expect(followConversationSchema.safeParse({ ...followed, ...carrying }).success).toBe(ok);
      expect(recordConversationTurnSchema.safeParse({ ...turn, ...carrying }).success).toBe(ok);
    });

    it('is never sent by the host, which keeps the first 50 of an address’s shape, lower-case, each once', () => {
      expect(addressesToCarry([' Bart@Cubigo.com ', 'bart@cubigo.com', 'Bart Peeters', ...many(60)])).toEqual(['bart@cubigo.com', ...many(49)]);
      expect(addressesToCarry(undefined)).toEqual([]);
    });
  });
});
