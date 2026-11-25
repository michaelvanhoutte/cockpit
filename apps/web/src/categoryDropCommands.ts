import { itemLabel, uuidv7 } from '@cockpit/shared';
import type { Item } from '@cockpit/shared';
import type { CommandArgs } from './api/queries';
import { whyNotDone } from './api/queries';
import type { HeadingDrop } from './categoryDrop';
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
 * Sends what letting a row go among a Panel's category headings changes ("Item
 * categories: a Panel can't be grouped by category", issue 1998): the Panel's
 * order (`add_item_to_panel`, which touches no other Panel the Item is on) and
 * the Item's category (`set_item_category`), both drawn at once, with **one
 * Undo** that puts back whatever landed, the status or stage change of a board
 * (`alongside`) included.
 *
 * **Each is answered on its own.** A category refused after its filing was
 * accepted goes back with its reason and the filing stays, which the Undo then
 * covers; nothing is offered to undo what no command landed.
 */
export function sendHeadingDrop(args: {
  send: (command: CommandArgs, behind?: Promise<unknown>) => Promise<unknown>;
  offerToUndo: (change: Undoable) => void;
  workspaceId: string;
  panelId: string;
  item: Item;
  drop: HeadingDrop;
  /** The Panel's filed order as it stands, which the order is sent against and put back to. */
  before: readonly string[];
  /** What the Undo bar says was done. */
  what: string;
  alongside?: Alongside | null;
  /** Hands the filing to the caller's own queue, where it says why one was refused (the list's `file`). */
  file?: (command: Extract<CommandArgs, { name: 'add_item_to_panel' }>) => Promise<unknown>;
}): void {
  const { send, offerToUndo, workspaceId, panelId, item, drop, before, what, alongside = null } = args;
  const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId: item.id });
  const reorders = drop.order.join() !== before.join();
  const recategorises = drop.category !== undefined;
  const wasCategory = item.category ?? null;
  const orderCommand = (order: readonly string[]) =>
    ({ name: 'add_item_to_panel', payload: { ...envelope(), panelId, order: [...order] } }) as Extract<CommandArgs, { name: 'add_item_to_panel' }>;
  // **Behind the status or stage change, which was stamped first**: an Item's changes are last-write-wins by the time they are stamped, so
  // one sent after a later-stamped change is dropped as stale, and the Item would take the category and stay in its column.
  // A refused stage change rejects it (StageRefused), so what waits on it is not sent.
  const behind = alongside?.landed.then((landed) => {
    if (!landed) throw new StageRefused();
  });
  behind?.catch(() => {}); // Said by the stage change itself; this only keeps it from going unhandled.
  const filing = reorders ? (args.file ? args.file(orderCommand(drop.order)) : send(orderCommand(drop.order), behind)) : null;
  const categorising = recategorises
    ? send({ name: 'set_item_category', payload: { ...envelope(), category: drop.category ?? null } }, behind)
    : null;
  // The stage change has said why it was refused; the category waiting behind it adds nothing.
  categorising?.catch((failure: unknown) => {
    if (failure instanceof StageRefused) return;
    offerToUndo({ what: `“${itemLabel(item)}” kept its category. ${whyNotDone(failure)}` });
  });
  const landedAs = (answer: Promise<unknown> | null) => (answer ? answer.then((value) => value !== false, () => false) : Promise.resolve(false));
  const filedLanded = landedAs(filing);
  const categoryLanded = landedAs(categorising);
  const alongsideLanded = alongside ? alongside.landed.catch(() => false) : Promise.resolve(false);
  const anyLanded = Promise.all([filedLanded, categoryLanded, alongsideLanded]).then((all) => all.some(Boolean));
  offerToUndo({
    what,
    // Kept while any part was answered; gone when every part was refused, each of which has said why.
    unlessRefused: anyLanded.then((any) => {
      if (!any) throw new Error('nothing landed');
    }),
    undo: async () => {
      await Promise.all([
        reorders && (await filedLanded) ? send(orderCommand(before)) : undefined,
        recategorises && (await categoryLanded)
          ? send({ name: 'set_item_category', payload: { ...envelope(), category: wasCategory } })
          : undefined,
        alongside?.back(),
      ]);
    },
  });
}
