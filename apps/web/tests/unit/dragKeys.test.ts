import { describe, expect, it } from 'vitest';
import { keysOf, whatLettingGoDoes, type LetGoFrom, type LetGoOn } from '../../src/dragKeys';

/**
 * "Show what a held Shift or Ctrl does as a row is dragged" (issue 2030): what letting go does is one answer, which the
 * label at the pointer shows and the drops act on. That the lists and boards say and act on it is proved where they are,
 * in components/ItemList.test.tsx and components/StageBoard.test.tsx.
 */

const NONE = {};
const SHIFT = { shiftKey: true };
const CTRL = { ctrlKey: true };
const OPTION = { altKey: true };

/** On Panel A, over Panel B: something to leave, and B does not hold it. */
const FROM_A_TO_B: [LetGoFrom, LetGoOn] = [{ panelId: 'a', arriving: true }, { kind: 'panel', panelId: 'b', addRefused: false }];
/** On Panel A, over Panel A: it is a reorder. */
const FROM_A_TO_A: [LetGoFrom, LetGoOn] = [{ panelId: 'a', arriving: false }, { kind: 'panel', panelId: 'a', addRefused: false }];
/** A row of the Inbox, over Panel B. */
const FROM_THE_INBOX: [LetGoFrom, LetGoOn] = [{ panelId: null, arriving: false }, { kind: 'panel', panelId: 'b', addRefused: false }];

/** On Panel A, over the whiteboard Plan. */
const FROM_A_TO_BOARD: [LetGoFrom, LetGoOn] = [{ panelId: 'a', arriving: true }, { kind: 'whiteboard', panelId: 'plan' }];

describe('Panels', () => {
  describe('letting go does what the label at the pointer says', () => {
    it.each([
      { situation: 'from Panel A over Panel B, no key', at: FROM_A_TO_B, keys: NONE, label: null, does: 'ask' },
      { situation: 'from A over B, Shift', at: FROM_A_TO_B, keys: SHIFT, label: '→ Move', does: 'move' },
      { situation: 'from A over B, Ctrl', at: FROM_A_TO_B, keys: CTRL, label: '+ Add', does: 'add' },
      { situation: 'from A over B, Option', at: FROM_A_TO_B, keys: OPTION, label: '+ Add', does: 'add' },
      { situation: 'from A over B, Shift and Ctrl together, which Shift answers', at: FROM_A_TO_B, keys: { shiftKey: true, ctrlKey: true }, label: '→ Move', does: 'move' },
      {
        situation: 'from A over B, Ctrl, the Item follows another stage list',
        at: [FROM_A_TO_B[0], { kind: 'panel', panelId: 'b', addRefused: true }] as [LetGoFrom, LetGoOn],
        keys: CTRL,
        label: "Can't add",
        does: 'refused',
      },
      {
        situation: 'from A over B, Shift, the Item follows another stage list: a move is still possible',
        at: [FROM_A_TO_B[0], { kind: 'panel', panelId: 'b', addRefused: true }] as [LetGoFrom, LetGoOn],
        keys: SHIFT,
        label: '→ Move',
        does: 'move',
      },
      { situation: 'from A over A, Shift', at: FROM_A_TO_A, keys: SHIFT, label: null, does: 'reorder' },
      { situation: 'from A over A, Ctrl', at: FROM_A_TO_A, keys: CTRL, label: null, does: 'reorder' },
      { situation: 'from the Inbox over B, Ctrl', at: FROM_THE_INBOX, keys: CTRL, label: null, does: 'file' },
      { situation: 'from the Inbox over B, Shift', at: FROM_THE_INBOX, keys: SHIFT, label: null, does: 'file' },
      {
        situation: 'from A over the Inbox, Shift',
        at: [{ panelId: 'a', arriving: true }, { kind: 'inbox' }] as [LetGoFrom, LetGoOn],
        keys: SHIFT,
        label: '→ Move',
        does: 'move',
      },
      {
        situation: 'from A over the Inbox, Ctrl: as with no key',
        at: [{ panelId: 'a', arriving: true }, { kind: 'inbox' }] as [LetGoFrom, LetGoOn],
        keys: CTRL,
        label: null,
        does: 'move',
      },
      {
        situation: 'from the Inbox over the Inbox, Shift',
        at: [{ panelId: null, arriving: false }, { kind: 'inbox' }] as [LetGoFrom, LetGoOn],
        keys: SHIFT,
        label: null,
        does: 'nothing',
      },
      // A row armed for Child or merge is always asked: no held key answers it, and none is said.
      ...[
        { key: 'no key', keys: NONE, from: { panelId: 'a', arriving: true } },
        { key: 'Shift', keys: SHIFT, from: { panelId: 'a', arriving: true } },
        { key: 'Ctrl', keys: CTRL, from: { panelId: 'a', arriving: true } },
        { key: 'Option', keys: OPTION, from: { panelId: 'a', arriving: true } },
        { key: 'Shift, for an Item on no Panel and in no parent', keys: SHIFT, from: { panelId: null, arriving: false } },
      ].map(({ key, keys, from }) => ({
        situation: `${key}, resting on a row armed for Child or merge`,
        at: [from, { kind: 'row' }] as [LetGoFrom, LetGoOn],
        keys,
        label: null,
        does: 'ask',
      })),
      ...[SHIFT, CTRL, OPTION, NONE].map((keys) => ({
        situation: `over a Filter panel, ${JSON.stringify(keys)}`,
        at: [{ panelId: 'a', arriving: true }, { kind: 'filter' }] as [LetGoFrom, LetGoOn],
        keys,
        label: null,
        does: 'nothing',
      })),
      // A whiteboard asks as a Panel does ("Whiteboard Panels: a drop on a whiteboard always adds a card where other Panels ask Move or Add", issue 2282).
      { situation: 'from Panel A over a whiteboard, no key', at: FROM_A_TO_BOARD, keys: NONE, label: null, does: 'ask' },
      { situation: 'from A over a whiteboard, Shift', at: FROM_A_TO_BOARD, keys: SHIFT, label: '→ Move', does: 'move' },
      { situation: 'from A over a whiteboard, Ctrl', at: FROM_A_TO_BOARD, keys: CTRL, label: '+ Add', does: 'add' },
      { situation: 'from A over a whiteboard, Option', at: FROM_A_TO_BOARD, keys: OPTION, label: '+ Add', does: 'add' },
      { situation: 'from the Inbox over a whiteboard, Shift: nothing to leave', at: [{ panelId: null, arriving: false }, { kind: 'whiteboard', panelId: 'plan' }] as [LetGoFrom, LetGoOn], keys: SHIFT, label: null, does: 'file' },
      { situation: 'a card of the board moved between its boxes, Shift', at: [{ panelId: 'plan', arriving: true }, { kind: 'whiteboard', panelId: 'plan' }] as [LetGoFrom, LetGoOn], keys: SHIFT, label: null, does: 'nothing' },
      // A selection arrives when any of its rows does, which the list reads before asking.
      { situation: 'a selection from A over B, Ctrl: adds every picked row', at: FROM_A_TO_B, keys: CTRL, label: '+ Add', does: 'add' },
    ])('$situation: label $label, letting go $does', ({ at, keys, label, does }) => {
      const [from, on] = at;

      expect(whatLettingGoDoes(from, on, keysOf({ shiftKey: false, ctrlKey: false, altKey: false, ...keys }))).toEqual({ does, label });
    });

    it('reads Ctrl and Option as the same key, and Shift as another', () => {
      expect(keysOf({ shiftKey: false, ctrlKey: true, altKey: false })).toEqual({ move: false, add: true });
      expect(keysOf({ shiftKey: false, ctrlKey: false, altKey: true })).toEqual({ move: false, add: true });
      expect(keysOf({ shiftKey: true, ctrlKey: false, altKey: false })).toEqual({ move: true, add: false });
    });
  });
});
