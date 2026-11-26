import { itemLabel, uuidv7 } from '@cockpit/shared';
import type { Item } from '@cockpit/shared';
import type { CommandArgs } from './api/queries';
import { whyNotDone } from './api/queries';
import { CHANGED_ELSEWHERE } from './bulkEdit';
import type { Undoable } from './undo';

/** What a drop's own change to the Item's status or stage left behind, for the one Undo to put back. */
export interface Alongside {
  /** Whether any of it was answered. */
  landed: Promise<boolean>;
  /** Puts back what landed. */
  back: () => Promise<unknown>;
}

/** What a command waiting on a drop's stage change is refused with where that change was refused, which said why itself. */
class StageRefused extends Error {
  constructor() {
    super('the stage change was refused');
  }
}

/**
 * Sends what letting a row go under a Panel's category heading changes ("Item
 * categories: a card can't be dragged to another category on a sorted Panel…",
 * issue 2018): the Item's category (`set_item_category`), drawn at once, with
 * **one Undo** that puts back what landed, the status or stage change of a board
 * (`alongside`) included. **No order is sent**: the Panel is sorted, so the sort
 * decides the place under the heading.
 *
 * **The category waits behind the stage change**, which was stamped first: an
 * Item's changes are last-write-wins by the time they are stamped, so one sent
 * after a later-stamped change is dropped as stale, and the Item would take the
 * category and stay in its column. A refused stage change refuses it too, with
 * nothing more said, the stage change having said why itself.
 *
 * **Each part is answered on its own, and says what did not happen.** A category
 * refused after the stage change was accepted goes back with its reason and the
 * card stays in its column, which the Undo then covers; nothing is offered to
 * undo what no command landed.
 */
export function sendHeadingDrop(args: {
  send: (command: CommandArgs, behind?: Promise<unknown>) => Promise<unknown>;
  offerToUndo: (change: Undoable) => void;
  workspaceId: string;
  item: Item;
  /** The category the Item takes: null clears it, undefined leaves it as it is. */
  category: string | null | undefined;
  /** What the Undo bar says was done. */
  what: string;
  alongside?: Alongside | null;
}): void {
  const { send, offerToUndo, workspaceId, item, category, what, alongside = null } = args;
  const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId: item.id });
  const recategorises = category !== undefined;
  const wasCategory = item.category ?? null;
  const behind = alongside?.landed.then((landed) => {
    if (!landed) throw new StageRefused();
  });
  behind?.catch(() => {}); // Said by the stage change itself; this only keeps it from going unhandled.
  const categorising = recategorises ? send({ name: 'set_item_category', payload: { ...envelope(), category: category ?? null } }, behind) : null;
  /** What the bar says of a category that did not take, naming it, since the Item may have had none to keep. */
  const notTaken = (why: string) =>
    category === null ? `“${itemLabel(item)}” kept its category ${wasCategory?.trim()}. ${why}` : `“${itemLabel(item)}” did not become ${category}. ${why}`;
  categorising?.then(
    (answer) => {
      if ((answer as { applied?: boolean } | undefined)?.applied === false) offerToUndo({ what: notTaken(CHANGED_ELSEWHERE) });
    },
    (failure: unknown) => {
      // The stage change has said why it was refused; the category waiting behind it adds nothing.
      if (failure instanceof StageRefused) return;
      offerToUndo({ what: notTaken(whyNotDone(failure)) });
    },
  );
  const categoryLanded = categorising
    ? categorising.then(
        (answer) => (answer as { applied?: boolean } | undefined)?.applied !== false,
        () => false,
      )
    : Promise.resolve(false);
  const alongsideLanded = alongside ? alongside.landed.catch(() => false) : Promise.resolve(false);
  const anyLanded = Promise.all([categoryLanded, alongsideLanded]).then((all) => all.some(Boolean));
  offerToUndo({
    what,
    // Kept while any part was answered; gone when every part was refused, each of which has said why.
    unlessRefused: anyLanded.then((any) => {
      if (!any) throw new Error('nothing landed');
    }),
    undo: async () => {
      await Promise.all([
        recategorises && (await categoryLanded) ? send({ name: 'set_item_category', payload: { ...envelope(), category: wasCategory } }) : undefined,
        alongside?.back(),
      ]);
    },
  });
}
