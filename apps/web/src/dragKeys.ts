/**
 * What letting go of a dragged row does, and what the label at the pointer says
 * about it ("Show what a held Shift or Ctrl does as a row is dragged", issue 2030).
 *
 * **One answer for the label and the drop.** The pointer label shows it and the
 * drops (a list's, a board column's) act on it, so the label cannot promise
 * what the drop will not do. Pure: it reads only where the row came from, what
 * is under the pointer and the keys held.
 */

/** The keys held as a row is dragged or let go: Shift moves it, Ctrl (Option on a Mac) adds it, each without asking (issue 1830). */
export interface DropKeys {
  move: boolean;
  add: boolean;
}

/** The keys of a drag event. */
export const keysOf = (event: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean }): DropKeys => ({
  move: event.shiftKey,
  add: event.ctrlKey || event.altKey,
});

/** What is in the air, as far as the answer needs it. */
export interface LetGoFrom {
  /** The Panel it was picked up from; null for a row of the Inbox, of a Filter or of a parent's rows. */
  panelId: string | null;
  /**
   * That it comes from somewhere else than where it is let go, with something to leave: on a Panel, an Item on a Panel
   * this one does not hold; in the Inbox, an Item that is on a Panel; on a row, an Item on a Panel or inside a parent.
   * Read by the target the way its own drop reads it, for a single row and for a selection alike.
   */
  arriving: boolean;
}

/** What is under the pointer. */
export type LetGoOn =
  /** A Panel's list, or a board's column or column tab. `addRefused` where the Item follows another stage list than the Panel. */
  | { kind: 'panel'; panelId: string; addRefused: boolean }
  | { kind: 'inbox' }
  /** A row armed for *Child or merge*. */
  | { kind: 'row' }
  /** A Filter panel, which takes no drop. */
  | { kind: 'filter' }
  /**
   * A whiteboard Panel's board, live or opened ("Whiteboard Panels: a drop on a whiteboard always adds a card where other
   * Panels ask Move or Add", issue 2282): a card is the filing, so an Item that is somewhere else asks as it does on a Panel. A
   * card of this very board moved about it (`from.panelId` is the board) is moved between boxes and open space, which asks nothing.
   */
  | { kind: 'whiteboard'; panelId: string };

export type LettingGo =
  /** The Item leaves where it was. */
  | 'move'
  /** The Item is on one more Panel. */
  | 'add'
  /** The Move-or-Add question opens, and nothing is sent until it is answered. */
  | 'ask'
  /** The row is put in another place among its own Panel's. */
  | 'reorder'
  /** Filed where there is nothing to answer: from the Inbox, or onto the Inbox of an Item on no Panel. */
  | 'file'
  /** An add that the Item's stage list refuses: nothing is sent. */
  | 'refused'
  /** No drop is taken here. */
  | 'nothing';

export interface Answer {
  does: LettingGo;
  /** What the pointer says, or null where no held key changes what letting go does. */
  label: string | null;
}

const MOVE = '→ Move';
const ADD = '+ Add';
/** The label of an add the Item's stage list refuses, drawn greyed since letting go then does nothing. */
export const CANT_ADD = "Can't add";

/** What letting go does where the pointer is, and the label for it. */
export function whatLettingGoDoes(from: LetGoFrom, on: LetGoOn, keys: DropKeys): Answer {
  switch (on.kind) {
    case 'filter':
      return { does: 'nothing', label: null };
    case 'row':
      // Always asked, Child of or Merge into: no held key answers it, so none is said.
      return { does: 'ask', label: null };
    case 'inbox':
      // A row already in the Inbox goes nowhere new; from a Panel it is a move whichever key is held.
      if (!from.arriving) return { does: 'nothing', label: null };
      return { does: 'move', label: keys.move ? MOVE : null };
    case 'whiteboard': {
      if (from.panelId === on.panelId) return { does: 'nothing', label: null };
      // From the Inbox, or already on the board (which keeps its card): nothing to leave, so nothing to ask.
      if (!from.arriving) return { does: 'file', label: null };
      if (keys.move) return { does: 'move', label: MOVE };
      if (keys.add) return { does: 'add', label: ADD };
      return { does: 'ask', label: null };
    }
    case 'panel': {
      if (!from.arriving) return { does: from.panelId === on.panelId ? 'reorder' : 'file', label: null };
      if (keys.move) return { does: 'move', label: MOVE };
      if (keys.add) return on.addRefused ? { does: 'refused', label: CANT_ADD } : { does: 'add', label: ADD };
      return { does: 'ask', label: null };
    }
  }
}
