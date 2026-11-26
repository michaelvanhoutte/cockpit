import { NOTHING_PICKED, type Selection } from '../selection';

/**
 * What is selected on an opened whiteboard is the Dashboard's pick ("Whiteboard:
 * an Item picked on a Panel isn't marked on the whiteboard and opening or closing
 * the board drops the pick: keep it picked and focused across both", issue
 * 2025), not a second selection kept in step with it.
 *
 * - **Cards selected** pick their Items, the later one last; boxes selected with
 *   them are no Item and change nothing.
 * - **Only boxes, or nothing, selected** ends the pick.
 * - **The cards selected being exactly those the pick already selects** is no
 *   change, so the pick keeps the Items that have no card on this board.
 *
 * `selectedItemIds` are the Items of the selected cards in board order, and
 * `drawnItemIds` the Items this board has a card of.
 */
export function afterSelectingOnTheBoard(was: Selection, selectedItemIds: readonly string[], drawnItemIds: ReadonlySet<string>): Selection {
  const selected = new Set(selectedItemIds);
  const selectedByThePick = [...was.picked].filter((id) => drawnItemIds.has(id));
  if (selected.size === selectedByThePick.length && selectedByThePick.every((id) => selected.has(id))) return was;
  if (selected.size === 0) return NOTHING_PICKED;
  return { picked: selected, reachingFrom: [...selected].at(-1)! };
}
