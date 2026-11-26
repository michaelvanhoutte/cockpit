import { NOTHING_PICKED, type Selection } from '../selection';

/**
 * What is selected on an opened whiteboard is the Dashboard's pick ("Whiteboard:
 * an Item picked on a Panel isn't marked on the whiteboard and opening or closing
 * the board drops the pick: keep it picked and focused across both", issue
 * 2025), not a second selection kept in step with it.
 *
 * - **Cards selected** pick their Items; boxes selected with them are no Item
 *   and change nothing.
 * - **Only boxes, or nothing, selected** ends the pick.
 * - **The cards selected being exactly those the pick already selects** is no
 *   change, so the pick keeps the Items that have no card on this board.
 * - **A card added to the cards the pick selected** (Ctrl-click, Shift-click, or
 *   a rectangle that still takes in every one of them) adds its Item and keeps
 *   the picked Items with no card here. **Any other change** (a plain click on
 *   another card, a rectangle that leaves one of them out) replaces the pick.
 * - **The last picked Item is the one newly added**, since the cards come in
 *   board order and not in the order they were picked; with none added, the one
 *   a Shift-click reaches back from while it is still selected, else the last.
 *
 * `selectedItemIds` are the Items of the selected cards in board order, and
 * `drawnItemIds` the Items this board has a card of.
 */
export function afterSelectingOnTheBoard(was: Selection, selectedItemIds: readonly string[], drawnItemIds: ReadonlySet<string>): Selection {
  const selected = new Set(selectedItemIds);
  const selectedByThePick = [...was.picked].filter((id) => drawnItemIds.has(id));
  if (selected.size === selectedByThePick.length && selectedByThePick.every((id) => selected.has(id))) return was;
  if (selected.size === 0) return NOTHING_PICKED;
  const added = [...selected].filter((id) => !was.picked.has(id));
  // An addition: every card the pick selected is still selected, and there was one.
  const addition = selectedByThePick.length > 0 && selectedByThePick.every((id) => selected.has(id));
  const kept = addition ? [...was.picked] : [...was.picked].filter((id) => selected.has(id));
  const reachingFrom = added.at(-1) ?? (was.reachingFrom !== null && selected.has(was.reachingFrom) ? was.reachingFrom : [...selected].at(-1)!);
  return { picked: new Set([...kept, ...added]), reachingFrom };
}
